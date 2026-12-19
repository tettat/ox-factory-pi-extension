'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { randomBytes, randomUUID } = require('node:crypto');

const { SessionStore } = require('../src/core/store.cjs');
const { DirectEmployee } = require('../src/core/direct-employee.cjs');
const { EmployeeBridge } = require('../src/core/employee-bridge.cjs');
const { LocalFlowDriver } = require('../src/flows/local-driver.cjs');

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('DirectEmployee v2 + EmployeeBridge + LocalFlowDriver work end-to-end (multi-worker, images, model switch, queue control, flows)', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-desktop-v2-kernel-'));
  const profileDir = path.join(tmp, 'profile');
  const workersDir = path.join(tmp, 'workers');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(path.join(workersDir, 'jobs'), { recursive: true });
  fs.mkdirSync(path.join(workersDir, 'events'), { recursive: true });
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

  const secret = randomBytes(32).toString('hex');
  const jobsByOp = new Map();
  const uploadedAttachments = new Map();
  const switches = new Map();
  const queueCalls = [];
  const workerState = {
    '阿吉': { name: '阿吉', displayName: '阿吉', backend: 'agy', model: 'gemini-4-neon-high', thinking: 'high', codexBound: true },
    '小码': { name: '小码', displayName: '小码', backend: 'codex', model: 'gpt-6.2-astra', thinking: 'high', codexBound: true },
  };

  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization;
    if (auth !== 'Bearer ' + secret) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const send = (code, val) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(val));
      };
      if (u.pathname === '/status' && req.method === 'GET') {
        const w = u.searchParams.get('worker');
        if (w) {
          const info = workerState[w];
          if (!info) return send(404, { error: 'not found' });
          return send(200, { ...info, worker: w, online: true, canSend: true, version: 2 });
        }
        return send(200, { version: 2, online: true, canSend: true, workers: Object.values(workerState) });
      }
      if (u.pathname === '/attachments' && req.method === 'POST') {
        const id = 'timg_test_' + randomBytes(8).toString('hex');
        const mimeType = String(req.headers['content-type'] || 'image/png').split(';')[0];
        uploadedAttachments.set(id, { id, name: u.searchParams.get('name') || 'pic.png', mimeType, size: raw.length });
        return send(201, { ok: true, attachment: uploadedAttachments.get(id) });
      }
      if (u.pathname === '/talk' && req.method === 'POST') {
        const body = JSON.parse(raw.toString('utf8'));
        const jobId = 'job_' + randomBytes(6).toString('hex');
        const eventFile = path.join(workersDir, 'events', jobId + '.jsonl');
        const reply = `[${body.worker}] ${body.text} (imgs=${(body.attachmentIds || []).length})`;
        fs.writeFileSync(eventFile, JSON.stringify({ type: 'text', text: reply, time: new Date().toISOString() }) + '\n');
        const job = {
          id: jobId,
          worker: body.worker,
          operationId: body.operationId,
          status: 'done',
          kind: 'talk',
          task: body.text,
          fullOutput: reply,
          summary: reply,
          eventFile,
          createdAt: new Date().toISOString(),
        };
        fs.writeFileSync(path.join(workersDir, 'jobs', jobId + '.json'), JSON.stringify(job));
        jobsByOp.set(body.operationId, job);
        return send(202, { jobId, worker: body.worker, status: 'accepted' });
      }
      if (u.pathname === '/receipt' && req.method === 'GET') {
        const opId = u.searchParams.get('operationId');
        const job = jobsByOp.get(opId);
        if (!job) return send(404, { error: 'not found' });
        return send(200, { jobId: job.id, worker: job.worker, status: 'completed' });
      }
      if (u.pathname === '/speech' && req.method === 'GET') {
        return send(200, { blocks: [{ id: 'b1', type: 'text', text: 'stream-ok' }], nextOffset: 1 });
      }
      if (u.pathname === '/model-switch' && req.method === 'GET') {
        const sid = u.searchParams.get('id');
        if (sid) return switches.has(sid) ? send(200, switches.get(sid)) : send(404, { error: 'missing' });
        const w = u.searchParams.get('worker');
        const info = workerState[w];
        return info ? send(200, { worker: w, ...info, pending: null }) : send(404, { error: 'missing' });
      }
      if (u.pathname === '/model-switch' && req.method === 'POST') {
        const body = JSON.parse(raw.toString('utf8'));
        if (body.operation === 'cancel') {
          const rec = switches.get(body.id);
          if (!rec) return send(404, { error: 'missing' });
          rec.status = 'cancelled';
          return send(200, rec);
        }
        const id = randomUUID();
        const rec = { id, worker: body.worker, backend: body.backend, model: body.model, thinking: body.thinking, status: 'done' };
        switches.set(id, rec);
        workerState[body.worker] = { ...workerState[body.worker], backend: body.backend, model: body.model, thinking: body.thinking };
        return send(200, rec);
      }
      if (u.pathname.startsWith('/queue/') && req.method === 'POST') {
        const action = u.pathname.slice('/queue/'.length);
        const body = JSON.parse(raw.toString('utf8'));
        queueCalls.push({ action, body });
        return send(200, { ok: true, status: action === 'cancel' ? 'aborted' : action === 'promote' ? 'steer-requested' : 'edited' });
      }
      return send(404, { error: 'unknown' });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  t.after(() => server.close());

  // Write v2 multi-worker employee-kernel.json
  fs.writeFileSync(path.join(profileDir, 'employee-kernel.json'), JSON.stringify({
    version: 2,
    workers: '*',
    root: workersDir,
    port,
    secret,
  }));

  const store = new SessionStore(':memory:');
  t.after(() => store.close());
  // Attach mock ChatMedia for binary image staging
  const staged = new Map();
  store.media = {
    bind: (_scope, ids, op) => { for (const id of ids) staged.set(id, { ...staged.get(id), op }); },
    forgetBinding: () => {},
    forOp: (_scope, op) => [...staged.values()].filter(x => x.op === op),
    bytes: async () => PNG_1X1,
    remoteId: (id, remote) => { staged.get(id).remote = remote; },
  };

  const direct = new DirectEmployee(profileDir);
  const bridge = new EmployeeBridge(store, {
    listener: async () => null, // legacy 8787 offline!
    request: async () => { throw new Error('must not call legacy 8787 when v2 direct kernel covers *'); },
    direct,
  });

  // 1. Roster loads ALL employees directly from v2 kernel even with legacy 8787 offline
  const roster = await bridge.roster(workersDir, true);
  assert.deepEqual(roster.map(w => w.name).sort(), ['小码', '阿吉']);

  // 2. Talk WITH image attachment over v2 direct kernel
  const empAgi = { id: 'a'.repeat(64), name: '阿吉', providerId: 'agy', root: workersDir };
  const empMa = { id: 'b'.repeat(64), name: '小码', providerId: 'codex', root: workersDir };
  const imgId = randomUUID();
  staged.set(imgId, { id: imgId, name: 'ui.png', mime: 'image/png', remote: null });
  const opImg = randomUUID();
  const talkRes = await bridge.talk(workersDir, empAgi, {
    id: empAgi.id,
    operationId: opImg,
    text: '看截图',
    mode: 'queue',
    attachmentIds: [imgId],
  });
  assert.equal(talkRes.status, 'accepted');
  assert(talkRes.jobId);
  assert.equal(uploadedAttachments.size, 1);

  const recImg = await bridge.receipt(workersDir, empAgi, { id: empAgi.id, operationId: opImg });
  assert.equal(recImg.status, 'completed');

  // 3. Model switching over v2 direct kernel
  const msStatus = await bridge.modelSwitchStatus(workersDir, empAgi, { id: empAgi.id });
  assert.equal(msStatus.supported, true);
  assert.equal(msStatus.direct, true);
  assert.equal(msStatus.backend, 'agy');
  const msDo = await bridge.modelSwitch(workersDir, empAgi, {
    id: empAgi.id,
    backend: 'codex',
    model: 'gpt-6.2-astra',
    thinking: 'max',
  });
  assert.equal(msDo.ok, true);
  assert.equal(msDo.record.status, 'done');
  assert.equal(workerState['阿吉'].backend, 'codex');

  // 4. Queue control (edit / promote / cancel) over v2 direct kernel
  const editRes = await bridge.queueControl(workersDir, empAgi, {
    id: empAgi.id, action: 'edit', operationId: opImg, task: '改后的消息',
  });
  assert.equal(editRes.ok, true);
  const promRes = await bridge.queueControl(workersDir, empAgi, {
    id: empAgi.id, action: 'promote', operationId: opImg,
  });
  assert.equal(promRes.ok, true);
  const cancelRes = await bridge.queueControl(workersDir, empAgi, {
    id: empAgi.id, action: 'cancel', operationId: opImg,
  });
  assert.equal(cancelRes.ok, true);
  assert.deepEqual(queueCalls.map(c => c.action), ['edit', 'promote', 'cancel']);

  // 5. LocalFlowDriver runs multi-employee collaboration + outsource temporary session over v2 kernel!
  const fakeSessions = new Map();
  const fakeRt = {
    store: { prefs: { resolve: () => ({ providerId: 'codex', model: 'gpt-6.2-astra' }) } },
    providers: async () => [{ id: 'codex', name: 'Codex', found: true, adapter: 'chat' }],
    create: ({ providerId, model, title }) => {
      const id = 'sess_' + randomBytes(4).toString('hex');
      const s = { id, providerId, model, title, turns: [] };
      fakeSessions.set(id, s);
      return s;
    },
    send: ({ sessionId, operationId, text }) => {
      fakeSessions.get(sessionId).turns.push({ operationId, state: 'completed', answer: '外包评审通过: ' + text });
    },
    get: ({ id }) => ({ session: fakeSessions.get(id), turns: fakeSessions.get(id).turns }),
  };
  const fakeLib = {
    root: workersDir,
    employee: async (id) => id === empAgi.id ? empAgi : empMa,
  };
  const driver = new LocalFlowDriver({ rt: fakeRt, lib: fakeLib, bridge });

  const flowOpA = randomUUID();
  const flowOpB = randomUUID();
  const [subA, subB] = await Promise.all([
    driver.submitOwner({
      run: { title: '发布流程', bindings: { r1: { id: empAgi.id } } },
      role: { id: 'r1', kind: 'binding' },
      operationId: flowOpA,
      prompt: '后端开发',
    }),
    driver.submitOwner({
      run: { title: '发布流程', bindings: { r2: { id: empMa.id } } },
      role: { id: 'r2', kind: 'binding' },
      operationId: flowOpB,
      prompt: '前端开发',
    }),
  ]);
  const [resA, resB] = await Promise.all([
    driver.inspectOwner({ handle: subA.handle }),
    driver.inspectOwner({ handle: subB.handle }),
  ]);
  assert.equal(resA.state, 'completed');
  assert.match(resA.output, /\[阿吉\] 后端开发/);
  assert.equal(resB.state, 'completed');
  assert.match(resB.output, /\[小码\] 前端开发/);

  // Outsource temporary session clearly tagged
  const outSub = await driver._submitSession({
    run: { title: '发布流程', sessions: {} },
    role: { id: 'r_out', name: '独立评审', kind: 'freshSession' },
    operationId: randomUUID(),
    prompt: '请评审',
    fresh: true,
  });
  assert.equal(outSub.conversation.outsourceTemporarySession, true);
  assert.match(outSub.conversation.badge, /外包.*临时会话/);
});
