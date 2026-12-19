'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const liveTalk = require('../src/core/live-talk.cjs');
const { Library } = require('../src/core/library.cjs');
const { EmployeeBridge } = require('../src/core/employee-bridge.cjs');

const time = n => new Date(1700000000000 + n * 1000).toISOString();

test('live-talk assigned-task classification and public-only projection', () => {
  const assigned = {
    id: '20261211083508-_-hlnmy0',
    worker: '豹拉',
    kind: 'assigned-task',
    project: 'factory-task',
    status: 'running',
    createdAt: time(10),
    updatedAt: time(15),
    task: '你收到一项来自 牛来 的工厂派活。\n\ntask request id: wtask_demo\n\n任务内容：\n排查本机客户端配额\n\n请直接执行任务。完成后不需要手动发消息；系统会把本 job 的结果回传给派活者 牛来。'
  };
  assert.equal(liveTalk.isTalk(assigned), false);
  assert.equal(liveTalk.isAssignedTask(assigned), true);
  assert.equal(liveTalk.extractAssignedBy(assigned), '牛来');
  assert.equal(liveTalk.extractAssignedTaskBody(assigned), '排查本机客户端配额');

  const summary = liveTalk.summarizeAssignedTask(assigned);
  assert.equal(summary.title, '牛来派活');
  assert.equal(summary.status, 'running');
  assert.equal(summary.active, true);
  assert.equal(summary.project, 'factory-task');

  const blocks = [
    { id: '20261211083508-_-hlnmy0:0', type: 'thinking', text: '绝密思考内容', time: time(11) },
    { id: '20261211083508-_-hlnmy0:1', type: 'tool_result', text: '内部工具输出', time: time(12) },
    { id: '20261211083508-_-hlnmy0:2', type: 'steer', text: '内部插话', time: time(13) },
    { id: '20261211083508-_-hlnmy0:3', type: 'mail', text: '站内信内容', time: time(14) },
    { id: '20261211083508-_-hlnmy0:4', type: 'text', text: '正在检查额度接口…', time: time(15) },
    { id: 'other-job:0', type: 'text', text: '串台输出', time: time(15) }
  ];
  const detail = liveTalk.projectAssignedTask(assigned, blocks);
  assert.deepEqual(
    detail.progressBlocks.map(b => b.text),
    ['正在检查额度接口…']
  );
  assert.equal(detail.finalOutput, '');

  // Talk-channel assigned tasks stay in talk, not duplicated in assigned-task strip
  assert.equal(liveTalk.isAssignedTask({ ...assigned, displayChannel: 'talk' }), false);
  assert.equal(liveTalk.isTalk({ ...assigned, displayChannel: 'talk' }), true);
  assert.equal(liveTalk.isAssignedTask({ ...assigned, kind: 'talk' }), false);
  assert.equal(liveTalk.isAssignedTask({ ...assigned, kind: 'maintenance' }), false);

  // Explicit English assigner formatting
  const codexTask = { ...assigned, assignedBy: 'Codex', status: 'done', fullOutput: '已完成核查。' };
  const codexDetail = liveTalk.projectAssignedTask(codexTask, blocks);
  assert.equal(codexDetail.title, 'Codex 派活');
  assert.equal(codexDetail.status, 'done');
  assert.equal(codexDetail.active, false);
  assert.equal(codexDetail.finalOutput, '已完成核查。');
  assert.deepEqual(codexDetail.progressBlocks, []);
});

test('Library assignedTasks discovers newly arrived jobs incrementally without polluting talk/watch/unread or rescanning settled files', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'oxdesk-assigned-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, '.pi', 'workers');
  for (const n of ['jobs', 'events']) await fs.mkdir(path.join(root, n), { recursive: true });

  async function saveJob(j) {
    await fs.writeFile(path.join(root, 'jobs', j.id + '.json'), JSON.stringify(j));
  }

  // Settled historical talk job + settled historical other-worker assigned job
  await saveJob({
    id: '20261210010000-talk-1',
    worker: '豹拉',
    kind: 'talk',
    project: 'talk',
    status: 'done',
    createdAt: time(1),
    finishedAt: time(2),
    task: '你好豹拉',
    fullOutput: '我在，有什么需要？'
  });
  await saveJob({
    id: '20261210020000-other-assigned',
    worker: '暴击米',
    kind: 'assigned-task',
    project: 'factory-task',
    status: 'running',
    createdAt: time(3),
    task: '你收到一项来自 牛来 的工厂派活。\n\n任务内容：\n给暴击米的任务'
  });

  let liveBlocks = [];
  const bridge = new EmployeeBridge({ db: null }, {
    listener: async () => root,
    request: async route => {
      if (route === '/api/health') {
        return { code: 200, value: { service: 'ox-factory-web-dashboard', features: { workerTalkRequests: true } } };
      }
      if (route.startsWith('/api/jobs/20261211090000-live-task?conversation=1')) {
        return { code: 200, value: { id: '20261211090000-live-task', blocks: liveBlocks, nextOffset: liveBlocks.length } };
      }
      return { code: 404, value: {} };
    }
  });

  const lib = new Library(tmp, { roots: [root], publicBlocks: (r, j) => bridge.publicBlocks(r, j) });
  const listRes = await lib.list({ limit: 20 }, { previews: true });
  const baola = listRes.items.find(e => e.title === '豹拉');
  assert.ok(baola, '豹拉 should exist in directory');
  assert.equal(baola.lastMessagePreview, '我在，有什么需要？');

  // Before any assigned task exists for 豹拉
  const initialAssigned = await lib.assignedTasks({ id: baola.id });
  assert.deepEqual(initialAssigned.items, []);
  assert.equal(initialAssigned.hasActive, false);

  // Confirm settled historical files are already indexed and won't be re-read on incremental discovery
  const origOpen = fs.open;
  const openedFiles = [];
  fs.open = async function wrappedOpen(p, ...rest) {
    openedFiles.push(path.basename(String(p)));
    return origOpen.call(this, p, ...rest);
  };
  t.after(() => { fs.open = origOpen; });

  // Newly arrived queued assigned task written while page is open
  const liveJobId = '20261211090000-live-task';
  const liveEventFile = path.join(root, 'events', liveJobId + '.jsonl');
  await fs.writeFile(liveEventFile, '');
  await saveJob({
    id: liveJobId,
    worker: '豹拉',
    kind: 'assigned-task',
    project: 'factory-task',
    status: 'queued',
    createdAt: time(20),
    updatedAt: time(20),
    eventFile: liveEventFile,
    task: '你收到一项来自 牛来 的工厂派活。\n\n任务内容：\n核对生产包状态'
  });

  openedFiles.length = 0;
  const queuedRes = await lib.assignedTasks({ id: baola.id });
  assert.equal(queuedRes.hasActive, true);
  assert.equal(queuedRes.items.length, 1);
  assert.equal(queuedRes.items[0].id, liveJobId);
  assert.equal(queuedRes.items[0].title, '牛来派活');
  assert.equal(queuedRes.items[0].status, 'queued');
  assert.equal(queuedRes.items[0].active, true);
  // Only the brand-new file should have been opened (never the settled talk job or other settled files)
  assert.ok(openedFiles.includes(liveJobId + '.json'));
  assert.ok(!openedFiles.includes('20261210010000-talk-1.json'), 'must not re-read settled historical job files');

  // Verify talk history, watchJobs, and preview stay 100% isolated from the assigned task
  const chatView = await lib.get({ id: baola.id, limit: 20 });
  assert.deepEqual(chatView.watchJobs, []);
  assert.ok(!chatView.messages.some(m => m.jobId === liveJobId), 'assigned task must never enter chat messages');
  assert.equal((await lib.list({ limit: 20 }, { previews: true })).items.find(e => e.id === baola.id).lastMessagePreview, '我在，有什么需要？');

  // Security isolation: cannot read other employee's assigned task or a normal chat job via assignedTaskDetail
  await assert.rejects(lib.assignedTaskDetail({ id: baola.id, jobId: '20261210020000-other-assigned' }), err => err.code === 'denied');
  await assert.rejects(lib.assignedTaskDetail({ id: baola.id, jobId: '20261210010000-talk-1' }), err => err.code === 'denied');

  // Transition queued -> running with streaming public output + private thinking/tool blocks
  await saveJob({
    id: liveJobId,
    worker: '豹拉',
    kind: 'assigned-task',
    project: 'factory-task',
    status: 'running',
    createdAt: time(20),
    updatedAt: time(25),
    eventFile: liveEventFile,
    task: '你收到一项来自 牛来 的工厂派活。\n\n任务内容：\n核对生产包状态'
  });
  liveBlocks = [
    { id: `${liveJobId}:0`, type: 'thinking', text: '不应该泄露的思考', time: time(24) },
    { id: `${liveJobId}:1`, type: 'text', text: '已找到当前版本 0.1.29，继续核对校验值。', time: time(25) }
  ];

  const runningList = await lib.assignedTasks({ id: baola.id });
  assert.equal(runningList.items[0].status, 'running');
  const runningDetail = await lib.assignedTaskDetail({ id: baola.id, jobId: liveJobId });
  assert.equal(runningDetail.task.status, 'running');
  assert.deepEqual(runningDetail.task.progressBlocks.map(b => b.text), ['已找到当前版本 0.1.29，继续核对校验值。']);
  assert.equal(runningDetail.task.finalOutput, '');

  // Transition running -> done with finalOutput
  await saveJob({
    id: liveJobId,
    worker: '豹拉',
    kind: 'assigned-task',
    project: 'factory-task',
    status: 'done',
    createdAt: time(20),
    finishedAt: time(30),
    eventFile: liveEventFile,
    task: '你收到一项来自 牛来 的工厂派活。\n\n任务内容：\n核对生产包状态',
    fullOutput: '核对完成：生产包与校验值一致。'
  });

  const doneDetail = await lib.assignedTaskDetail({ id: baola.id, jobId: liveJobId });
  assert.equal(doneDetail.task.status, 'done');
  assert.equal(doneDetail.task.active, false);
  assert.equal(doneDetail.task.finalOutput, '核对完成：生产包与校验值一致。');

  // Subsequent incremental call opens ZERO files now that the job is settled
  openedFiles.length = 0;
  const settledList = await lib.assignedTasks({ id: baola.id });
  assert.equal(settledList.hasActive, false);
  assert.equal(settledList.items[0].status, 'done');
  assert.equal(openedFiles.length, 0, 'settled assigned task must not be re-read on subsequent ticks');
});

test('read-only verification on real repro record 20261211083508-_-hlnmy0.json when present', async t => {
  const reproPath = 'C:\\Users\\Shift\\code\\ox-factory-device-hub\\.pi\\workers\\jobs\\20261211083508-_-hlnmy0.json';
  if (!fsSync.existsSync(reproPath)) {
    t.skip('real repro record not present in this environment');
    return;
  }
  const raw = JSON.parse(await fs.readFile(reproPath, 'utf8'));
  assert.equal(raw.id, '20261211083508-_-hlnmy0');
  assert.equal(raw.worker, '豹拉');
  assert.equal(raw.kind, 'assigned-task');
  assert.equal(liveTalk.isTalk(raw), false, 'repro record stays out of normal talk');
  assert.equal(liveTalk.isAssignedTask(raw), true, 'repro record is recognized as an inter-employee assigned task');

  const summary = liveTalk.summarizeAssignedTask(raw);
  assert.equal(summary.assignedBy, 'Codex');
  assert.equal(summary.title, 'Codex 派活');
  assert.equal(summary.project, 'factory-task');

  const detail = liveTalk.projectAssignedTask(raw, []);
  assert.ok(detail.taskBody.length > 0, 'task body extracted cleanly');
  assert.ok(!detail.taskBody.startsWith('你收到一项来自'), 'envelope boilerplate stripped');
  assert.ok(detail.finalOutput.length > 0 || detail.active, 'public output or active state present');
});

test('an in-flight assigned job read cannot populate the index of a newly selected factory', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'oxdesk-assigned-source-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const rootA = path.join(tmp, 'a', '.pi', 'workers');
  const rootB = path.join(tmp, 'b', '.pi', 'workers');
  for (const root of [rootA, rootB]) await fs.mkdir(path.join(root, 'jobs'), { recursive: true });
  const lib = new Library(tmp, { roots: [rootA] });
  await lib.init();
  const id = '20261211090000-source-test';
  const file = path.join(rootA, 'jobs', id + '.json');
  await fs.writeFile(file, JSON.stringify({
    id, worker: 'A', kind: 'assigned-task', project: 'factory-task', status: 'running', createdAt: time(10)
  }));
  const origOpen = fs.open;
  fs.open = async (p, ...rest) => {
    if (p === file) await lib.choose(rootB);
    return origOpen.call(fs, p, ...rest);
  };
  try {
    await assert.rejects(lib._syncAssignedFor({ name: 'A', root: rootA }), { code: 'conflict' });
    assert.equal(lib.root, rootB);
    assert.equal(lib.index.has(id + '.json'), false);
  } finally {
    fs.open = origOpen;
  }
});
