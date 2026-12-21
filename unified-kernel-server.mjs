import { constants as osConstants, setPriority } from "node:os";
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { registerUnifiedEndpoint, clearUnifiedEndpoint } from './kernel-endpoint.mjs';
export { registerUnifiedEndpoint, clearUnifiedEndpoint };
import { assertLegacyWriterStopped } from './desktop-employee-kernel.mjs';
import { readJob } from './jobs.mjs';
import { createDirectoryJobs } from './directory-jobs.mjs';
import { readPublicConversation } from './public-conversation.mjs';
import { TALK_IMAGE_MAX_BYTES } from './talk-attachments.mjs';
import { createUnifiedEmployeeKernel } from './unified-employee-kernel.mjs';
import { getWorkerRegistrySnapshot } from './worker-registry-snapshot.mjs';
import { isUnifiedCatalogRead } from './unified-read-routes.mjs';
import { markUnifiedWorkerRead, projectUnifiedUnread } from './unified-unread.mjs';

const SECRET_RE = /^[0-9a-f]{64}$/i;
const UUID_RE = /^[0-9a-f-]{36}$/i;
const JOB_ID_RE = /^[\p{L}\p{N}_-]{1,160}$/u;
const SAFE_AVATAR_RE = /^\/api\/avatars\/[\w.-]+\.(?:png|jpe?g|webp|gif|svg)$/i;

function sendJson(res, code, data) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readStreamBounded(req, maxBytes, tooLargeMessage) {
  return new Promise((resolveDone, rejectDone) => {
    const chunks = [];
    let size = 0;
    let exceeded = false;
    req.on('data', (chunk) => {
      if (exceeded) return;
      size += chunk.length;
      if (size > maxBytes) {
        exceeded = true;
        chunks.length = 0;
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', rejectDone);
    req.on('aborted', () => rejectDone(Object.assign(new Error('请求被中断'), { statusCode: 400 })));
    req.on('end', () => {
      if (exceeded) {
        rejectDone(Object.assign(new Error(tooLargeMessage), { statusCode: 413 }));
        return;
      }
      resolveDone(Buffer.concat(chunks));
    });
  });
}

async function readJsonBody(req, maxBytes = 256 * 1024) {
  const buf = await readStreamBounded(req, maxBytes, '请求体过大');
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('无效的 JSON 请求体'), { statusCode: 400 });
  }
}

async function readBinaryBody(req, maxBytes = TALK_IMAGE_MAX_BYTES) {
  return readStreamBounded(req, maxBytes, '图片超出大小限制');
}

function sanitizeAvatar(avatar) {
  return typeof avatar === 'string' && SAFE_AVATAR_RE.test(avatar) && !avatar.includes('..') ? avatar : undefined;
}

export function publicReceipt(job) {
  if (!job) return null;
  const statusMap = {
    queued: 'accepted',
    running: 'processing',
    done: job.steerDelivery === 'confirmed' ? 'delivered' : 'completed',
    failed: 'failed',
    stale: 'failed',
    aborted: 'cancelled',
    cancelled: 'cancelled',
  };
  return {
    jobId: job.id,
    worker: job.worker,
    status: statusMap[job.status] || 'unknown',
    ...(job.errorMessage || job.error ? { error: String(job.errorMessage || job.error).slice(0, 500) } : {}),
  };
}

function buildWorkerSummary(worker, recentJobsByWorker) {
  const avatar = sanitizeAvatar(worker.avatar);
  const lastJob = recentJobsByWorker?.get(worker.name) || null;
  return {
    name: worker.name,
    id: worker.name,
    worker: worker.name,
    displayName: worker.displayName || worker.name,
    role: worker.role || null,
    backend: worker.backend || 'pi',
    model: worker.model || null,
    thinking: worker.thinking || null,
    status: worker.status || 'idle',
    codexBound: Boolean(worker.codexBound),
    agyBound: Boolean(worker.agyBound),
    queueLength: worker.queueLength || 0,
    activeJobId: worker.activeJobId || null,
    ...(avatar ? { avatar } : {}),
    ...(lastJob ? {
      lastInteractionAt: lastJob.updatedAt || lastJob.finishedAt || lastJob.createdAt || null,
      lastTalkReply: lastJob.status === 'done' ? {
        jobId: lastJob.id,
        status: 'done',
        updatedAt: lastJob.finishedAt || lastJob.updatedAt || lastJob.createdAt || null,
        contentPreview: String(lastJob.summary || lastJob.fullOutput || '').slice(0, 240),
      } : null,
    } : {}),
  };
}

export function createUnifiedKernelServer({
  kernel,
  secret,
  defaultWorker = null,
  assertExclusive = () => {},
  allowLoopbackMobileApi = true,
}) {
  if (!SECRET_RE.test(secret || '')) throw new Error('凭据格式无效');
  const expectedAuth = Buffer.from(`Bearer ${secret}`);
  // Reuse existing verified catalogue/document/token handlers without
  // launching the legacy Web process or scheduler.
  let catalog;

  function hasValidBearer(req) {
    const supplied = Buffer.from(req.headers.authorization || '');
    return supplied.length === expectedAuth.length && timingSafeEqual(supplied, expectedAuth);
  }

  function isLoopback(req) {
    return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress || '');
  }

  // Only historical previews are indexed. Never cache lane state or ownership.
  const directory = createDirectoryJobs(kernel.workersDir, { watchChanges: true });
  function latestJobsIndex(jobs) {
    const map = new Map();
    try {
      for (const j of jobs.slice(-400)) {
        if (!j.worker) continue;
        const prev = map.get(j.worker);
        const curTs = String(j.updatedAt || j.finishedAt || j.createdAt || '');
        const prevTs = prev ? String(prev.updatedAt || prev.finishedAt || prev.createdAt || '') : '';
        if (!prev || curTs >= prevTs) map.set(j.worker, j);
      }
      for (const [name, meta] of map) {
        if (meta.status === 'done') map.set(name, directory.materialize(meta));
      }
    } catch { map.clear(); }
    return map;
  }

  function isSafeLoopbackHost(req) {
    if (!isLoopback(req)) return false;
    if (req.headers.origin) return false;
    if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'none') return false;
    const rawHost = String(req.headers.host || '').trim();
    if (!rawHost) return false;
    try {
      const hostUrl = new URL(`http://${rawHost}`);
      return ['127.0.0.1', 'localhost', '[::1]'].includes(hostUrl.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  const server = createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return sendJson(res, 400, { error: '无效的请求 URL' });
    }

    // Loopback read-only gateway routes for Mobile adapter (/api/health, /api/workers, /api/jobs/:id)
    // Protected against DNS rebinding via strict loopback Host + no-Origin + Sec-Fetch-Site check.
    if (allowLoopbackMobileApi && url.pathname.startsWith('/api/') && req.method === 'GET') {
      if (!isSafeLoopbackHost(req)) return sendJson(res, 403, { error: '仅允许本机非跨站回环访问' });
      // Require Bearer if caller isn't a local read; allow loopback GET for mobile adapter compatibility.
      try {
        if (url.pathname === '/api/health') {
          return sendJson(res, 200, {
            ok: true,
            service: 'ox-factory-unified-kernel',
            ownerInstanceId: kernel.ownerInstanceId,
            features: {
              workerTalkRequests: true,
              workerTalkLongText: true,
              modelSwitch: true,
              queueControl: true,
              multiWorker: true,
            },
          });
        }
        if (url.pathname === '/api/workers') {
          const includeRemote = url.searchParams.get('includeRemote') === '1';
          const jobMap = !includeRemote && req.headers['x-ox-roster'] === 'live-only'
            ? null : latestJobsIndex(await directory.recent(400));
          const list = includeRemote
            ? await kernel.listAllWorkers({ includeRemote: true })
            : await kernel.listWorkers();
          const workers = list.map(w => w.remote ? w : buildWorkerSummary(w, jobMap));
          return sendJson(res, 200, { ok: true, workers });
        }
        if (url.pathname.startsWith('/api/jobs/') && url.searchParams.get('conversation') === '1') {
          const jobId = decodeURIComponent(url.pathname.slice('/api/jobs/'.length));
          if (!JOB_ID_RE.test(jobId)) return sendJson(res, 400, { error: '无效的任务 ID' });
          const job = await kernel.getJob(jobId);
          if (!job) return sendJson(res, 404, { error: '无此任务' });
          const tail = url.searchParams.get('tail') === '1';
          const offset = Number(url.searchParams.get('offset'));
          const conv = readPublicConversation(job, {
            page: true,
            tail: tail || !Number.isFinite(offset),
            offset: Number.isFinite(offset) ? offset : undefined,
            limit: 20,
          });
          return sendJson(res, 200, { id: job.id, ...conv });
        }
        if (isUnifiedCatalogRead(url.pathname)) {
          catalog ||= import('./web-server.mjs')
            .then(({buildRouter})=>buildRouter({workersDir:kernel.workersDir}))
            .catch(error=>{catalog=null;throw error;});
          return await (await catalog)(req,res);
        }
      } catch (err) {
        return sendJson(res, err.statusCode || 500, { error: err.message });
      }
    }

    // All direct kernel routes require Bearer authentication and forbid browser CORS Origin.
    if (!hasValidBearer(req)) return sendJson(res, 401, { error: '未授权' });
    if (req.headers.origin) return sendJson(res, 403, { error: '此入口不接受浏览器请求' });

    try {
      if (url.pathname === '/status' && req.method === 'GET') {
        const requestedWorker = url.searchParams.get('worker') || defaultWorker || '';
        if (!requestedWorker && url.searchParams.get('probe') === '1') {
          // Same authenticated writer-fence check as /status, no directory or job I/O.
          let canSend = true;
          try { assertExclusive(null); } catch { canSend = false; }
          return sendJson(res, 200, { version: 2, online: true, canSend });
        }
        const recent = await directory.recent(1000);
        const jobMap = latestJobsIndex(recent);
        if (requestedWorker) {
          const w = (await kernel.listWorkers()).find(x => x.name === requestedWorker);
          if (!w) return sendJson(res, 404, { error: '未找到托管员工' });
          let canSend = true;
          try { assertExclusive(w.name); } catch { canSend = false; }
          return sendJson(res, 200, {
            ...buildWorkerSummary(w, jobMap),
            online: true,
            canSend,
            version: 2,
            features: { images: true, modelSwitch: true, queueControl: true, comm: true, crossDevice: true },
          });
        }
        let canSend = true;
        try { assertExclusive(null); } catch { canSend = false; }
        const unread = url.searchParams.get('unread') === '1' ? projectUnifiedUnread(kernel.workersDir, recent) : null;
        const workers = (await kernel.listWorkers()).map(w => ({ ...buildWorkerSummary(w, jobMap), ...unread?.(w.name) }));
        return sendJson(res, 200, {
          version: 2,
          online: true,
          canSend,
          workers,
          features: { multiWorker: true, images: true, modelSwitch: true, queueControl: true, comm: true, crossDevice: true },
        });
      }

      if (url.pathname === '/read' && req.method === 'POST') {
        const { worker, observedAt } = await readJsonBody(req, 4096);
        if (typeof worker !== 'string' || !(await kernel.listWorkers()).some(w => w.name === worker)) {
          return sendJson(res, 404, { error: '未找到托管员工' });
        }
        const ok = markUnifiedWorkerRead(kernel.workersDir, worker, observedAt);
        return sendJson(res, ok ? 200 : 409, { ok, worker });
      }

      if (url.pathname === '/attachments' && req.method === 'POST') {
        assertExclusive(null);
        const mimeType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        const originalName = url.searchParams.get('name') || 'image.png';
        const data = await readBinaryBody(req, TALK_IMAGE_MAX_BYTES);
        const attachment = await kernel.uploadAttachment({ data, mimeType, originalName });
        return sendJson(res, 201, {
          ok: true,
          attachment: {
            id: attachment.id,
            name: attachment.name,
            mimeType: attachment.mimeType,
            size: attachment.size,
            sha256: attachment.sha256,
          },
        });
      }

      if (url.pathname === '/talk' && req.method === 'POST') {
        const body = await readJsonBody(req, 256 * 1024);
        const workerId = String(body.worker || defaultWorker || '').trim();
        if (!workerId) return sendJson(res, 400, { error: '缺少 worker 参数' });
        if (!UUID_RE.test(String(body.operationId || ''))) return sendJson(res, 400, { error: '无效的 operationId' });
        const text = typeof body.text === 'string' ? body.text : '';
        const attachmentIds = Array.isArray(body.attachmentIds) ? body.attachmentIds : [];
        if (!text.trim() && !attachmentIds.length) return sendJson(res, 400, { error: '消息内容和图片不能同时为空' });
        const mode = body.mode || 'queue';
        if (!['queue', 'steer', 'message', 'auto'].includes(mode)) return sendJson(res, 400, { error: '无效的投递模式' });
        assertExclusive(workerId);
        const job = await kernel.submit({
          worker: workerId,
          operationId: body.operationId,
          task: text,
          mode,
          attachmentIds,
          project: typeof body.project === 'string' && body.project.trim() ? body.project.trim() : 'talk',
        });
        return sendJson(res, 202, publicReceipt(job));
      }

      if (url.pathname === '/receipt' && req.method === 'GET') {
        const opId = url.searchParams.get('operationId') || '';
        if (!UUID_RE.test(opId)) return sendJson(res, 400, { error: '无效的 operationId' });
        const job = await kernel.status(opId);
        const expectedWorker = url.searchParams.get('worker') || defaultWorker || '';
        if (!job || (expectedWorker && job.worker !== expectedWorker)) {
          return sendJson(res, 404, { error: '无此任务' });
        }
        return sendJson(res, 200, publicReceipt(job));
      }

      if (url.pathname === '/speech' && req.method === 'GET') {
        const id = url.searchParams.get('id') || '';
        if (!JOB_ID_RE.test(id)) return sendJson(res, 400, { error: '无效的任务 ID' });
        const expectedWorker = url.searchParams.get('worker') || defaultWorker || '';
        const file = join(kernel.workersDir, 'jobs', `${id}.json`);
        let job;
        try { job = readJob(file); } catch { job = null; }
        if (!job || (expectedWorker && job.worker !== expectedWorker)
          || resolve(job.eventFile || '') !== resolve(kernel.workersDir, 'events', `${id}.jsonl`)) {
          return sendJson(res, 404, { error: '无此任务' });
        }
        const offset = Number(url.searchParams.get('offset'));
        const tail = url.searchParams.get('tail') === '1' || !Number.isFinite(offset);
        return sendJson(res, 200, readPublicConversation(job, {
          page: true,
          tail,
          offset: Number.isFinite(offset) ? offset : undefined,
          limit: 20,
        }));
      }

      if (url.pathname === '/model-switch' && req.method === 'GET') {
        const switchId = url.searchParams.get('id') || '';
        if (switchId) {
          const rec = await kernel.getModelSwitch(switchId);
          return rec ? sendJson(res, 200, rec) : sendJson(res, 404, { error: '未找到切换请求' });
        }
        const workerId = url.searchParams.get('worker') || defaultWorker || '';
        if (!workerId) return sendJson(res, 400, { error: '缺少 worker 参数' });
        const status = await kernel.getModelSwitchStatus(workerId);
        return status ? sendJson(res, 200, status) : sendJson(res, 404, { error: '未找到托管员工' });
      }

      if (url.pathname === '/model-switch' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (body.operation === 'cancel') {
          const rec = await kernel.cancelModelSwitch(String(body.id || ''));
          return sendJson(res, 200, rec);
        }
        const workerId = String(body.worker || defaultWorker || '').trim();
        if (!workerId) return sendJson(res, 400, { error: '缺少 worker 参数' });
        assertExclusive(workerId);
        const rec = await kernel.requestModelSwitch(workerId, {
          backend: body.backend,
          model: body.model,
          thinking: body.thinking,
          providedHandoff: body.providedHandoff,
        });
        return sendJson(res, rec?.status === 'pending' ? 202 : 200, rec);
      }

      if (url.pathname === '/queue/cancel' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const workerId = body.worker || defaultWorker || undefined;
        assertExclusive(workerId || null);
        const result = await kernel.cancel({
          worker: workerId,
          operationId: body.operationId,
          jobId: body.jobId,
          queuedOnly: Boolean(body.queuedOnly),
        });
        return sendJson(res, result.ok ? 200 : 409, result);
      }

      if (url.pathname === '/queue/promote' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const workerId = body.worker || defaultWorker || undefined;
        assertExclusive(workerId || null);
        const result = await kernel.promote({
          worker: workerId,
          operationId: body.operationId,
          jobId: body.jobId,
        });
        return sendJson(res, result.ok ? 200 : 409, result);
      }

      if (url.pathname === '/queue/edit' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const workerId = body.worker || defaultWorker || undefined;
        assertExclusive(workerId || null);
        const result = await kernel.edit({
          worker: workerId,
          operationId: body.operationId,
          jobId: body.jobId,
          task: body.task,
        });
        return sendJson(res, result.ok ? 200 : 409, result);
      }

      if (url.pathname === '/comm/inbox' && req.method === 'GET') {
        const workerId = url.searchParams.get('worker') || defaultWorker || '';
        if (!workerId) return sendJson(res, 400, { error: '缺少 worker 参数' });
        const messages = await kernel.listInbox(workerId, {
          unreadOnly: url.searchParams.get('unreadOnly') === '1',
          includeSent: url.searchParams.get('includeSent') === '1',
          limit: Number(url.searchParams.get('limit')) || 50,
        });
        return sendJson(res, 200, { ok: true, worker: workerId, messages });
      }

      if (url.pathname === '/comm/send' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const message = await kernel.sendMessage({ from: body.from, to: body.to, content: body.content });
        return sendJson(res, 201, { ok: true, message });
      }

      if (url.pathname === '/comm/assign' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const request = await kernel.assignTask({
          from: body.from,
          to: body.to,
          task: body.task,
          project: body.project,
          cwd: body.cwd,
          mode: body.mode,
          source: body.source || 'kernel',
        });
        return sendJson(res, 202, { ok: true, request });
      }

      if (url.pathname === '/remote/workers' && req.method === 'GET') {
        const workers = await kernel.listAllWorkers({ includeRemote: true, refreshHub: url.searchParams.get('refresh') === '1' });
        return sendJson(res, 200, { ok: true, workers });
      }

      if (url.pathname === '/remote/command' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = await kernel.remoteCommand(body);
        return sendJson(res, 200, result);
      }

      if (url.pathname === '/remote/result' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = await kernel.remoteResult(body);
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { error: '无此入口' });
    } catch (err) {
      const code = Number.isInteger(err.statusCode) ? err.statusCode : 409;
      return sendJson(res, code, { error: err.message || String(err) });
    }
  });
  server.once('close', () => directory.close());
  return server;
}

export function buildWriterFence(dir, cfg) {
  const legacyFile = join(dir, '..', 'service', 'pi-process.json');
  return (workerId = null) => {
    if (cfg.legacyPaused === true && workerId) {
      const w = getWorkerRegistrySnapshot(dir).get(workerId);
      if (w && w.status === 'vacation') return;
    }
    assertLegacyWriterStopped(legacyFile);
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const file = process.argv[2];
    if (!file) throw new Error('用法: node unified-kernel-server.mjs <本机启动配置.json>');
    const cfg = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (![1, 2].includes(cfg.version) || !SECRET_RE.test(cfg.secret || '') || !Number.isInteger(cfg.port) || cfg.port < 1024 || cfg.port > 65535) {
      throw new Error('统一内核启动配置无效');
    }
    if (process.platform === "win32") { try { setPriority(0, osConstants.priority.PRIORITY_HIGH); } catch { /* scheduling hint, not startup requirement */ } }
    const dir = resolve(cfg.workersDir);
    const allowedWorkers = cfg.version === 2 ? (cfg.workers ?? '*') : [cfg.worker];
    const defaultWorker = cfg.version === 1 ? cfg.worker : (Array.isArray(cfg.workers) && cfg.workers.length === 1 ? cfg.workers[0] : null);

    const assertExclusive = buildWriterFence(dir, cfg);

    assertExclusive(defaultWorker);
    const kernel = createUnifiedEmployeeKernel({
      workersDir: dir,
      allowedWorkers,
      deferDispatch: cfg.version===2 && cfg.splitControl!==false,
      productionFence: { assertExclusive },
      defaultCwd: cfg.cwd || resolve(dir, '..', '..'),
    });
    if (cfg.version === 2 && cfg.splitControl !== false) {
      const { startExecutionHost } = await import('./execution-host.mjs');
      await startExecutionHost({ kernel, cfg, assertExclusive, defaultWorker,
        onReady: () => console.log(JSON.stringify({version:2,port:cfg.port,
          workers:kernel.listWorkers().length,scope:allowedWorkers,ready:true,splitControl:true})),
      });
    } else {
      const server = createUnifiedKernelServer({
        kernel,
        secret: cfg.secret,
        defaultWorker,
        assertExclusive,
        allowLoopbackMobileApi: cfg.allowLoopbackMobileApi !== false,
      });
      server.once('error', async (err) => {
        console.error(err.message);
        await kernel.close({ force: true }).catch(() => {});
        process.exitCode = 1;
      });
      server.listen(cfg.port, '127.0.0.1', () => {
        try { registerUnifiedEndpoint(dir, { port: cfg.port, ownerInstanceId: kernel.ownerInstanceId }); } catch {}
        console.log(JSON.stringify({
          version: 2,
          port: cfg.port,
          workers: kernel.listWorkers().length,
          scope: allowedWorkers,
          ready: true,
        }));
      });
      const shutdown = () => {
        clearUnifiedEndpoint(dir, kernel.ownerInstanceId);
        server.close(async () => {
          try { await kernel.close({ force: true }); }
          catch (err) { console.error(err.message); }
        });
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
