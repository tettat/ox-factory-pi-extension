import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { grantPermission, listMessages, sendAuthorizedMessage } from '../comm.mjs';
import { createTalkAttachment, bindTalkAttachments } from '../talk-attachments.mjs';
import { createWorkerTaskRequest, getWorkerTaskRequest } from '../task-requests.mjs';
import { createUnifiedEmployeeKernel } from '../unified-employee-kernel.mjs';
import { createUnifiedKernelServer } from '../unified-kernel-server.mjs';
import {
  createWebTalkJobControlRequest, createWebTalkRequest,
  getWebTalkJobControlRequest, getWebTalkRequest,
} from '../web-talk.mjs';
import { readWorkerOverrides } from '../worker-registry-snapshot.mjs';
import { appendJobEvent, createJob } from '../jobs.mjs';
import { buildWorkerJobUnreadSummary } from '../web-job-read.mjs';
import { resolveCodexPhoneInvocation } from '../mobile/device-tools-runtime.mjs';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function makeWorkersMap() {
  return new Map([
    ['阿吉', {
      id: '阿吉', role: 'backend', backend: 'agy', model: 'gemini-4-neon-high', thinking: 'high',
      agyConversationId: '11111111-1111-4111-8111-111111111111', agySessionInitialized: true, agyCwd: process.cwd(),
      codexThreadId: 'thr_existing_agi', codexThreadInitialized: true, status: 'idle',
    }],
    ['小码', {
      id: '小码', role: 'frontend', backend: 'codex', model: 'gpt-6.2-astra', thinking: 'high',
      codexThreadId: 'thr_xiaoma_1', codexThreadInitialized: true, status: 'idle',
    }],
    ['小奇', {
      id: '小奇', role: 'analyst', backend: 'kimi', model: 'kimi-k2', status: 'idle',
    }],
    ['小智', {
      id: '小智', role: 'qa', backend: 'zcode', model: 'glm-5', status: 'idle',
    }],
    ['老派', {
      id: '老派', role: 'ops', backend: 'pi', model: 'sonnet', status: 'idle',
    }],
  ]);
}

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ox-unified-kernel-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a mobile-origin Codex turn is authorized by its exact running job in the unified kernel', async t => {
  const dir = makeTempDir(t), workers = makeWorkersMap();
  const threadId = randomUUID(), turnId = randomUUID();
  workers.get('小码').codexThreadId = threadId;
  const source = {kind:'android',deviceId:'phone_test12345',name:'测试手机',hubOrigin:'https://factory.example.com'};
  let sawJob, ready;
  const verified = new Promise(r => { ready = r; });
  const kernel = createUnifiedEmployeeKernel({
    workersDir: dir, workers, enablePollers:false,
    backends:{codex:{run:async (_opts, emit)=>{
      try{
        emit({type:'codex_turn',threadId,turnId});
        sawJob=resolveCodexPhoneInvocation(dir,threadId);
        return {exitCode:0,output:'ok'};
      }finally { ready(); }
    }}},
  });
  t.after(() => kernel.close({force:true}));
  const request=createWebTalkRequest(dir,{worker:'小码',message:'来自手机'},{trustedSourceDevice:source});
  await kernel.drainWebTalkRequests();
  await verified;
  assert.deepEqual(sawJob?.sourceDevice,source);
  assert.equal(sawJob?.turnId,turnId);
  assert.equal(sawJob?.jobId,getWebTalkRequest(dir,request.id).jobId);
});

test('authenticated V2 read sync acknowledges only the observed job events in the shared ledger', async t => {
  const dir = makeTempDir(t);
  const kernel = createUnifiedEmployeeKernel({ workersDir: dir, workers: makeWorkersMap(), enablePollers: false });
  t.after(() => kernel.close({ force: true }));
  const job = createJob(dir, { worker: '小码', kind: 'talk', task: 'read' });
  const secret = randomBytes(32).toString('hex');
  const server = createUnifiedKernelServer({ kernel, secret });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address();
  const now = Date.now();
  appendJobEvent(job, { type: 'text', text: 'first', time: new Date(now).toISOString() });
  let roster = (await httpJson(port, '/status?unread=1', { secret })).value.workers.find(w => w.name === '小码');
  assert.equal(roster.humanUnreadCount, 1);
  assert.equal(Date.parse(roster.lastUnreadAt), now);
  let body = { worker: '小码', observedAt: now };
  assert.equal((await httpJson(port, '/read', { method: 'POST', body })).code, 401);
  appendJobEvent(job, { type: 'text', text: 'second', time: new Date(now + 10).toISOString() });
  assert.equal((await httpJson(port, '/read', { method: 'POST', secret, body })).code, 409);
  body = { ...body, observedAt: now + 10 };
  assert.equal((await httpJson(port, '/read', { method: 'POST', secret, body })).code, 200);
  assert.equal(buildWorkerJobUnreadSummary(dir, [job]).byWorker.get('小码').unreadJobs, 0);
  assert.equal((await httpJson(port, '/api/connectors', { secret })).code, 200);
  appendJobEvent(job, { type: 'text', text: 'third', time: new Date(now + 20).toISOString() });
  roster = (await httpJson(port, '/status?unread=1', { secret })).value.workers.find(w => w.name === '小码');
  assert.equal(roster.humanUnreadCount, 1);
  assert.equal(Date.parse(roster.lastUnreadAt), now + 20);
});

async function httpJson(port, path, { method = 'GET', secret, body, headers = {} } = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      ...(secret ? { authorization: `Bearer ${secret}` } : {}),
      ...(body !== undefined && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body)),
  });
  return { code: res.status, value: await res.json() };
}

test('hosts all 5 backends concurrently while serializing each employee lane', async (t) => {
  const dir = makeTempDir(t);
  const calls = [];
  let maxConcurrent = 0;
  let active = 0;

  const makeRunner = (name) => ({
    run: async ({ worker, task }, onEvent) => {
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      calls.push({ backend: name, worker: worker.id, task });
      await new Promise(r => setTimeout(r, 40));
      onEvent({ type: 'text', text: `[${name}:${worker.id}] ${task}` });
      active--;
      return { exitCode: 0, output: `[${name}:${worker.id}] ${task}` };
    },
    canSteer: () => false,
  });

  const kernel = createUnifiedEmployeeKernel({
    workersDir: dir,
    workers: makeWorkersMap(),
    enablePollers: false,
    backends: {
      agy: makeRunner('agy'),
      codex: makeRunner('codex'),
      kimi: makeRunner('kimi'),
      zcode: makeRunner('zcode'),
      pi: makeRunner('pi'),
    },
  });
  t.after(async () => { await kernel.close({ force: true }); });

  const ops = [
    ['阿吉', randomUUID(), 'task-agy'],
    ['小码', randomUUID(), 'task-codex'],
    ['小奇', randomUUID(), 'task-kimi'],
    ['小智', randomUUID(), 'task-zcode'],
    ['老派', randomUUID(), 'task-pi'],
  ];
  for (const [worker, operationId, task] of ops) {
    kernel.submit({ worker, operationId, task, mode: 'queue' });
  }
  const results = await Promise.all(ops.map(([, opId]) => kernel.wait(opId)));
  assert.equal(results.length, 5);
  assert(results.every(j => j.status === 'done'));
  assert(maxConcurrent >= 2, `expected parallel execution across employees, saw maxConcurrent=${maxConcurrent}`);
  assert.equal(calls.length, 5);
  assert.equal(results[0].fullOutput, '[agy:阿吉] task-agy');
  assert.equal(results[1].fullOutput, '[codex:小码] task-codex');
  assert.equal(results[4].fullOutput, '[pi:老派] task-pi');
});

test('does not consume legacy Web or worker task requests when dispatch ownership is lost', async t => {
  const dir = makeTempDir(t);
  let ownsDispatch = true;
  let turns = 0;
  const kernel = createUnifiedEmployeeKernel({
    workersDir: dir,
    workers: makeWorkersMap(),
    enablePollers: false,
    productionFence: { assertExclusive() { if (!ownsDispatch) throw new Error('another dispatcher owns the ledger'); } },
    backends: { codex: { run: async () => { turns++; return { exitCode: 0, output: 'ok' }; } } },
  });
  t.after(() => kernel.close({ force: true }));
  grantPermission(dir, { subject: '阿吉', actions: ['work:assign'], targets: ['小码'] });
  const talk = createWebTalkRequest(dir, { worker: '小码', message: 'hello' });
  const task = createWorkerTaskRequest(dir, { from: '阿吉', to: '小码', task: 'assigned' });

  ownsDispatch = false;
  await kernel.drainAll();
  assert.equal(getWebTalkRequest(dir, talk.id).status, 'pending');
  assert.equal(getWorkerTaskRequest(dir, task.id).status, 'pending');
  assert.equal(turns, 0);

  ownsDispatch = true;
  await kernel.drainAll();
  assert.equal(getWebTalkRequest(dir, talk.id).status, 'accepted');
  assert.equal(getWorkerTaskRequest(dir, task.id).status, 'accepted');
  await kernel.wait(`wt_${talk.id}`);
  await kernel.wait(`wtask_${task.id}`);
  assert.equal(turns, 2);
});

test('supports binary image upload and attachment delivery over HTTP and rejects unsupported backends', async (t) => {
  const dir = makeTempDir(t);
  const receivedAttachments = [];
  const secret = randomBytes(32).toString('hex');

  const kernel = createUnifiedEmployeeKernel({
    workersDir: dir,
    workers: makeWorkersMap(),
    enablePollers: false,
    backends: {
      codex: {
        run: async ({ worker, attachments }, onEvent) => {
          receivedAttachments.push({ worker: worker.id, count: attachments.length, path: attachments[0]?.path });
          onEvent({ type: 'text', text: `saw ${attachments.length} image(s)` });
          return { exitCode: 0, output: `saw ${attachments.length} image(s)` };
        },
        canSteer: () => false,
      },
      kimi: {
        run: async () => ({ exitCode: 0, output: 'ok' }),
        canSteer: () => false,
      },
    },
  });
  const server = createUnifiedKernelServer({ kernel, secret });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  t.after(async () => { server.close(); await kernel.close({ force: true }); });

  // Upload PNG attachment
  const up = await httpJson(port, '/attachments?name=shot.png', {
    method: 'POST',
    secret,
    headers: { 'content-type': 'image/png' },
    body: PNG_1X1,
  });
  assert.equal(up.code, 201);
  assert.equal(up.value.ok, true);
  const attId = up.value.attachment.id;
  assert.match(attId, /^timg_/);

  // Send image talk to Codex worker
  const opId = randomUUID();
  const talk = await httpJson(port, '/talk', {
    method: 'POST',
    secret,
    body: { worker: '小码', operationId: opId, text: '看这张图', mode: 'queue', attachmentIds: [attId] },
  });
  assert.equal(talk.code, 202);
  const doneJob = await kernel.wait(opId);
  assert.equal(doneJob.status, 'done');
  assert.equal(doneJob.fullOutput, 'saw 1 image(s)');
  assert.equal(receivedAttachments.length, 1);
  assert.equal(receivedAttachments[0].count, 1);
  assert(existsSync(receivedAttachments[0].path));

  // Upload another image and confirm Kimi rejects image input cleanly
  const up2 = await httpJson(port, '/attachments?name=shot2.png', {
    method: 'POST',
    secret,
    headers: { 'content-type': 'image/png' },
    body: PNG_1X1,
  });
  const badTalk = await httpJson(port, '/talk', {
    method: 'POST',
    secret,
    body: { worker: '小奇', operationId: randomUUID(), text: '看图', mode: 'queue', attachmentIds: [up2.value.attachment.id] },
  });
  assert.equal(badTalk.code, 409);
  assert.match(badTalk.value.error, /不支持图片/);
});

for (const [hasCodexThread, offline] of [[true, false], [false, false], [false, true]]) test(`same-backend switch and AGY handoff to Codex (existing thread: ${hasCodexThread}, offline: ${offline})`, async (t) => {
  const dir = makeTempDir(t);
  const observedTurns = [];
  const workers = makeWorkersMap();
  if (!hasCodexThread) {
    delete workers.get('阿吉').codexThreadId;
    delete workers.get('阿吉').codexThreadInitialized;
  }
  let provisions = 0;
  const kernel = createUnifiedEmployeeKernel({
    workersDir: dir,
    workers,
    enablePollers: false,
    validators: {
      validateCodex: async () => {},
      validateAgy: async () => {},
      provisionCodexThread: async ({ worker }) => {
        provisions++;
        assert.equal(worker.backend, 'codex');
        assert.match(worker.modelSwitchHandoff, /项目A正在收尾/);
        return { threadId: 'thr_new_agi', model: worker.model, serverUrl: 'ws://127.0.0.1:48183' };
      },
    },
    backends: {
      codex: {
        run: async ({ worker, task, additionalContext }, onEvent) => {
          observedTurns.push({ backend: 'codex', worker: worker.id, model: worker.model, thinking: worker.thinking, additionalContext });
          onEvent({ type: 'text', text: `codex(${worker.model}/${worker.thinking}): ${task}` });
          return { exitCode: 0, output: `codex(${worker.model}/${worker.thinking}): ${task}` };
        },
        canSteer: () => false,
      },
      agy: {
        run: async ({ worker, task }, onEvent) => {
          observedTurns.push({ backend: 'agy', worker: worker.id, model: worker.model, task });
          const out = task.includes('只为模型切换撰写交接')
            ? '交接摘要：项目A正在收尾，下一步跑测试，token=sk-secret1234567890。'
            : `agy(${worker.model}): ${task}`;
          onEvent({ type: 'text', text: out });
          return { exitCode: 0, output: out };
        },
        canSteer: () => false,
      },
    },
  });
  t.after(async () => { await kernel.close({ force: true }); });

  // 1) Same-backend hot switch on 小码 (codex -> codex, thinking high -> max)
  const sw1 = kernel.requestModelSwitch('小码', { backend: 'codex', model: 'gpt-6.2-astra', thinking: 'max' });
  await kernel.drainModelSwitches();
  assert.equal(kernel.getModelSwitch(sw1.id).status, 'done');
  assert.equal(readWorkerOverrides(dir)['小码'].thinking, 'max');
  assert.equal(kernel.getWorker('小码').codexThreadId, 'thr_xiaoma_1');

  const op1 = randomUUID();
  kernel.submit({ worker: '小码', operationId: op1, task: 'hello max', mode: 'queue' });
  const j1 = await kernel.wait(op1);
  assert.equal(j1.fullOutput, 'codex(gpt-6.2-astra/max): hello max');

  // 2) Cross-backend switch on 阿吉 (agy -> codex)
  const sw2 = kernel.requestModelSwitch('阿吉', {
    backend: 'codex', model: 'gpt-6.2-astra', thinking: 'high',
    ...(offline ? { providedHandoff: '项目A正在收尾；token=sk-secret1234567890' } : {}),
  });
  // Wait for maintenance handoff job + switch commit
  for (let i = 0; i < 60 && kernel.getModelSwitch(sw2.id).status === 'pending'; i++) {
    await kernel.drainModelSwitches();
    await new Promise(r => setTimeout(r, 20));
  }
  const sw2Final = kernel.getModelSwitch(sw2.id);
  assert.equal(sw2Final.status, 'done', `expected cross-backend switch done, got ${JSON.stringify(sw2Final)}`);
  if (offline) {
    assert.equal(sw2Final.summaryJobId, undefined);
    assert.equal(observedTurns.some(turn => turn.backend === 'agy'), false);
  }
  const agiAfter = kernel.getWorker('阿吉');
  assert.equal(agiAfter.backend, 'codex');
  assert.equal(agiAfter.model, 'gpt-6.2-astra');
  assert.equal(agiAfter.agyConversationId, '11111111-1111-4111-8111-111111111111');
  assert.equal(agiAfter.codexThreadId, hasCodexThread ? 'thr_existing_agi' : 'thr_new_agi');
  assert.equal(provisions, hasCodexThread ? 0 : 1);
  assert.match(agiAfter.modelSwitchHandoff, /项目A正在收尾/);
  assert(!agiAfter.modelSwitchHandoff.includes('sk-secret1234567890'), 'handoff must scrub secrets');

  // Next turn on 阿吉 runs on Codex with handoff context and clears modelSwitchHandoff after success
  const op2 = randomUUID();
  kernel.submit({ worker: '阿吉', operationId: op2, task: '继续干活', mode: 'queue' });
  const j2 = await kernel.wait(op2);
  assert.equal(j2.status, 'done');
  const lastTurn = observedTurns.at(-1);
  assert.equal(lastTurn.backend, 'codex');
  assert.match(lastTurn.additionalContext || '', /模型切换交接/);
  assert.equal(kernel.getWorker('阿吉').modelSwitchHandoff, null);
});

test('supports queue control (edit, promote -> live steer, cancel queued & running) + Mobile web-talk ingestion', async (t) => {
  const dir = makeTempDir(t);
  let releaseFirst;
  const firstStarted = new Promise(r => { releaseFirst = r; });
  let finishFirst;
  const firstGate = new Promise(r => { finishFirst = r; });
  const steeredTexts = [];

  const kernel = createUnifiedEmployeeKernel({
    workersDir: dir,
    workers: makeWorkersMap(),
    enablePollers: false,
    backends: {
      codex: {
        run: async ({ task, signal }, onEvent) => {
          if (task === 'first-long') {
            releaseFirst();
            await new Promise((resolveDone) => {
              signal.addEventListener('abort', () => resolveDone(), { once: true });
              firstGate.then(() => resolveDone());
            });
            if (signal.aborted) return { exitCode: 1, errorMessage: 'aborted' };
            onEvent({ type: 'text', text: 'first-done' });
            return { exitCode: 0, output: 'first-done' };
          }
          onEvent({ type: 'text', text: `ran:${task}` });
          return { exitCode: 0, output: `ran:${task}` };
        },
        canSteer: () => true,
        steer: async ({ job, onSent }) => {
          onSent?.();
          steeredTexts.push(job.task);
          return { exitCode: 0, output: 'Steer accepted' };
        },
      },
    },
  });
  t.after(async () => { await kernel.close({ force: true }); });

  // Verify queue-steer-runtime.json marker is present for Mobile
  const marker = JSON.parse(readFileSync(join(dir, 'queue-steer-runtime.json'), 'utf8'));
  assert.equal(marker.supported, true);
  assert.equal(marker.queueControlV1, true);
  assert.equal(marker.pid, process.pid);

  // Start long turn + 2 queued turns
  const opFirst = randomUUID();
  const opEdit = randomUUID();
  const opCancel = randomUUID();
  kernel.submit({ worker: '小码', operationId: opFirst, task: 'first-long', mode: 'queue' });
  await firstStarted;
  kernel.submit({ worker: '小码', operationId: opEdit, task: 'draft-text', mode: 'queue' });
  const cancelJob = kernel.submit({ worker: '小码', operationId: opCancel, task: 'drop-me', mode: 'queue' });

  // Edit queued task, then promote it to live steer!
  const edited = kernel.edit({ worker: '小码', operationId: opEdit, task: 'urgent-edited-steer' });
  assert.equal(edited.ok, true);
  const promoted = kernel.promote({ worker: '小码', operationId: opEdit });
  assert.equal(promoted.ok, true);
  const steeredDone = await kernel.wait(opEdit);
  assert.equal(steeredDone.status, 'done');
  assert.equal(steeredDone.steerDelivery, 'confirmed');
  assert.deepEqual(steeredTexts, ['urgent-edited-steer']);

  // Cancel queued job via Mobile's web-talk-job-controls.jsonl path!
  const ctl = createWebTalkJobControlRequest(dir, {
    worker: '小码', jobId: cancelJob.id, action: 'cancel-queued', from: 'mobile',
  });
  await kernel.drainWebTalkJobControls();
  assert.equal(getWebTalkJobControlRequest(dir, ctl.id).status, 'accepted');
  assert.equal(kernel.status(opCancel).status, 'aborted');

  // Abort active running turn
  const abortRes = await kernel.cancel({ worker: '小码', operationId: opFirst });
  assert.equal(abortRes.ok, true);
  assert.equal(kernel.status(opFirst).status, 'aborted');
  finishFirst();

  // Mobile web-talk-requests.jsonl ingestion (with attachment!)
  const att = createTalkAttachment(dir, { data: PNG_1X1, declaredMimeType: 'image/png', originalName: 'mobile.png' });
  const wt = createWebTalkRequest(dir, { worker: '小码', from: 'phone', message: '来自手机', mode: 'queue', attachments: [att] });
  bindTalkAttachments(dir, [att], { requestId: wt.id });
  await kernel.drainWebTalkRequests();
  const accepted = getWebTalkRequest(dir, wt.id);
  assert.equal(accepted.status, 'accepted');
  assert(accepted.jobId);
  const mobileJob = await kernel.wait(`wt_${wt.id}`);
  assert.equal(mobileJob.status, 'done');
  assert.equal(mobileJob.fullOutput, 'ran:来自手机');
});

test('supports employee-to-employee comm inbox injection and work:assign permission + result callback', async (t) => {
  const dir = makeTempDir(t);
  const seenContext = [];
  const kernel = createUnifiedEmployeeKernel({
    workersDir: dir,
    workers: makeWorkersMap(),
    enablePollers: false,
    backends: {
      codex: {
        run: async ({ task, additionalContext }, onEvent) => {
          seenContext.push(additionalContext || '');
          const out = `完成派活: ${task.slice(0, 30)}`;
          onEvent({ type: 'text', text: out });
          return { exitCode: 0, output: out };
        },
        canSteer: () => false,
      },
    },
  });
  t.after(async () => { await kernel.close({ force: true }); });

  // Unauthorized assign is rejected cleanly
  const deniedReq = createWorkerTaskRequest(dir, { from: '阿吉', to: '小码', task: '未授权任务' });
  await kernel.drainWorkerTaskRequests();
  assert.equal(getWorkerTaskRequest(dir, deniedReq.id).status, 'failed');

  // Grant bidirectional message:send + work:assign
  grantPermission(dir, { subject: '阿吉', actions: ['message:send', 'work:assign'], targets: ['小码'] });
  sendAuthorizedMessage(dir, { from: '阿吉', to: '小码', content: '同步一下接口字段名' });

  const assignReq = createWorkerTaskRequest(dir, { from: '阿吉', to: '小码', task: '请修复按钮样式', project: 'ui' });
  await kernel.drainWorkerTaskRequests();
  const accepted = getWorkerTaskRequest(dir, assignReq.id);
  assert.equal(accepted.status, 'accepted');
  const assignedJob = await kernel.wait(`wtask_${assignReq.id}`);
  assert.equal(assignedJob.status, 'done');

  // Unread comm message was injected and marked read
  assert.match(seenContext[0], /同步一下接口字段名/);
  assert.equal(listMessages(dir, { worker: '小码', unreadOnly: true }).length, 0);

  // Task result was reported back to 阿吉's inbox
  const reported = getWorkerTaskRequest(dir, assignReq.id);
  assert.equal(reported.status, 'reported');
  const agiInbox = listMessages(dir, { worker: '阿吉', unreadOnly: true });
  assert.equal(agiInbox.length, 1);
  assert.equal(agiInbox[0].kind, 'task_result');
  assert.match(agiInbox[0].content, /完成派活/);
});

test('scheduled quiet polling notices new work and never hides pending jobs while ownership changes',async t=>{
  const dir=makeTempDir(t);
  let owns=true,turns=0;
  const kernel=createUnifiedEmployeeKernel({
    workersDir:dir,workers:makeWorkersMap(),pollIntervalMs:30,enablePollers:true,
    productionFence:{assertExclusive(){if(!owns)throw new Error('fixture temporarily lost ownership');}},
    backends:{codex:{run:async()=>{turns++;return {exitCode:0,output:'ok'};}}},
  });
  t.after(()=>kernel.close({force:true}));
  grantPermission(dir,{subject:'阿吉',actions:['work:assign'],targets:['小码']});
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  await wait(140); // at least two quiet scheduled polls
  owns=false;
  const a=createWebTalkRequest(dir,{worker:'小码',message:'fixture'});
  const b=createWorkerTaskRequest(dir,{from:'阿吉',to:'小码',task:'fixture'});
  await wait(140);
  assert.equal(turns,0);
  assert.equal(getWebTalkRequest(dir,a.id).status,'pending');
  assert.equal(getWorkerTaskRequest(dir,b.id).status,'pending');
  owns=true; // no journal write is needed to unlock pending work
  for(let i=0;i<120&&turns!==2;i++)await wait(40);
  assert.equal(turns,2);
  await kernel.wait('wt_'+a.id);await kernel.wait('wtask_'+b.id);
  await wait(100);assert.equal(turns,2);
});
