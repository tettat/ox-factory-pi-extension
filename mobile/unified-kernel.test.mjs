import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createUnifiedEmployeeKernel } from '../unified-employee-kernel.mjs';
import { createUnifiedKernelServer, registerUnifiedEndpoint, clearUnifiedEndpoint } from '../unified-kernel-server.mjs';
import { createFactoryAdapter } from './factory-adapter.mjs';
import { commandDigest, validateAction } from './protocol.mjs';
import { upsertProject } from '../projects.mjs';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('Mobile factory-adapter works end-to-end against Unified Multi-Employee Kernel with legacy 8787 offline', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ox-mobile-unified-'));
  const workersDir = join(root, 'workers');
  const stateDir = join(root, 'mobile-state');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const workersMap = new Map([
    ['小码', {
      id: '小码', role: 'dev', backend: 'codex', model: 'gpt-6.2-astra', thinking: 'high',
      codexThreadId: 'thr_m1', codexThreadInitialized: true, status: 'idle',
    }],
  ]);

  let releaseFirst;
  const firstStarted = new Promise(r => { releaseFirst = r; });
  let finishFirst;
  const firstGate = new Promise(r => { finishFirst = r; });

  const kernel = createUnifiedEmployeeKernel({
    workersDir,
    workers: workersMap,
    enablePollers: false,
    backends: {
      codex: {
        run: async ({ task, attachments, signal }, onEvent) => {
          if (task === '阻塞长任务') {
            releaseFirst();
            await new Promise(ok => {
              signal.addEventListener('abort', () => ok(), { once: true });
              firstGate.then(() => ok());
            });
            if (signal.aborted) return { exitCode: 1, errorMessage: 'aborted' };
            onEvent({ type: 'text', text: '长任务完成' });
            return { exitCode: 0, output: '长任务完成' };
          }
          const reply = `收到:${task} (图=${attachments.length})`;
          onEvent({ type: 'text', text: reply });
          return { exitCode: 0, output: reply };
        },
        canSteer: () => false,
      },
    },
  });

  const secret = randomBytes(32).toString('hex');
  const server = createUnifiedKernelServer({ kernel, secret, allowLoopbackMobileApi: true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  registerUnifiedEndpoint(workersDir, { port, ownerInstanceId: kernel.ownerInstanceId });
  t.after(async () => {
    clearUnifiedEndpoint(workersDir, kernel.ownerInstanceId);
    server.close();
    await kernel.close({ force: true });
  });

  // Deliberately offline legacy service. Count attempted requests as well:
  // probing 8787 first and then succeeding on the kernel is a regression.
  let legacyReads = 0;
  const adapter = createFactoryAdapter({
    workersDir,
    stateDir,
    factoryUrl: 'http://127.0.0.1:1',
    factoryFetch(url, options) { if (url.port === '1') legacyReads++; return fetch(url, options); },
    grants: { phone1: { actor: '用户', role: 'owner' } },
  });

  const makeCmd = (action, rawBody) => {
    const body = validateAction(action, rawBody);
    return {
      id: randomUUID(),
      principalId: 'phone1',
      role: 'owner',
      action,
      body,
      digest: commandDigest(action, body),
      expiresAt: Date.now() + 60_000,
    };
  };

  // 1. Snapshot discovers workers and advertises talk-queue-control-v1
  const snap = await adapter.snapshot();
  assert.equal(snap.reachable, true);
  assert.equal(snap.workers.length, 1);
  assert.equal(adapter.getDirectorySource(), 'unified-kernel');
  assert.equal(snap.workers[0].effectiveAttention, 'follow');
  assert.equal(snap.workers[0].id, '小码');
  assert(snap.capabilities.includes('talk-queue-control-v1'), 'mobile must see queue control capability');
  const project=upsertProject(workersDir,{id:'migration-fixture',name:'迁移测试项目'});
  const detail=await adapter.execute(makeCmd('project.detail',{projectId:project.id}));
  assert.equal(detail.project.id,project.id);
  const usage=await adapter.execute(makeCmd('usage.read',{date:'2026-12-10',days:7}));
  assert.ok(usage);
  const blocked=await fetch(`http://127.0.0.1:${port}/api/projects`,{headers:{Origin:'https://unrelated.invalid'}});
  assert.equal(blocked.status,403);

  // 2. Upload image + send talk from Mobile -> Unified Kernel drains and executes!
  const upRes = await adapter.execute(makeCmd('image.upload', {
    worker: '小码', name: 'phone.png', mimeType: 'image/png', data: PNG_1X1.toString('base64'),
  }));
  const send = makeCmd('talk.send', {
    worker: '小码', message: '手机发图测试', mode: 'queue', attachmentIds: [upRes.attachment.id],
  });
  const talkRes = await adapter.execute(send);
  assert(talkRes.request.id);
  assert.deepEqual(await adapter.execute(send), talkRes);
  await kernel.drainWebTalkRequests();
  const doneJob = await kernel.wait(`wt_${talkRes.request.id}`);
  assert.equal(doneJob.status, 'done');
  assert.equal(doneJob.fullOutput, '收到:手机发图测试 (图=1)');
  const received = await adapter.execute(makeCmd('job.detail', { jobId: doneJob.id }));
  assert.equal(received.reply, doneJob.fullOutput);
  const settings = makeCmd('worker.attention.update', { worker: '小码', attention: 'mute' });
  await assert.rejects(adapter.execute({ ...settings, role: 'viewer' }), { code: 'LOCAL_GRANT_DENIED' });
  assert.equal((await adapter.execute(settings)).worker.effectiveAttention, 'mute');
  assert.equal((await adapter.execute(makeCmd('worker.attention.read', {}))).workers[0].attention, 'mute');
  assert.equal((await adapter.snapshot()).workers[0].humanUnreadCount, 0);

  // 3. Queue control from Mobile: start blocking job, queue second talk, cancel second via Mobile!
  const longOp = randomUUID();
  kernel.submit({ worker: '小码', operationId: longOp, task: '阻塞长任务', mode: 'queue' });
  await firstStarted;
  const queuedCmd = makeCmd('talk.send', { worker: '小码', message: '待取消的手机消息', mode: 'queue', attachmentIds: [] });
  const queuedRes = await adapter.execute(queuedCmd);
  await kernel.drainWebTalkRequests();
  const ctlRes = await adapter.execute(makeCmd('talk.queue.control', {
    worker: '小码', requestId: queuedRes.request.id, originalId: queuedCmd.id, intent: 'cancel',
  }));
  assert.equal(ctlRes.state, 'submitted');
  await kernel.drainWebTalkJobControls();
  const ctlStatus = await adapter.execute(makeCmd('talk.queue.status', {
    worker: '小码', requestId: queuedRes.request.id, originalId: queuedCmd.id, controlId: ctlRes.controlId,
  }));
  assert.equal(ctlStatus.state, 'cancelled');
  finishFirst();
  await kernel.wait(longOp);

  // 4. Task assign from Mobile -> Unified Kernel drains and completes!
  const assignRes = await adapter.execute(makeCmd('task.assign', {
    worker: '小码', message: '手机派活任务', project: 'mobile-app', mode: 'queue',
  }));
  assert(assignRes.request.id);
  await kernel.drainWorkerTaskRequests();
  const assignJob = await kernel.wait(`wtask_${assignRes.request.id}`);
  assert.equal(assignJob.status, 'done');
  assert.match(assignJob.fullOutput, /收到:/);
  assert.equal(legacyReads, 0);
});
