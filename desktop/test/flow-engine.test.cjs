'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SessionStore } = require('../src/core/store.cjs');
const { Coordinator } = require('../src/flows/coordinator.cjs');
const { openBusiness } = require('../src/service/business.cjs');
const { LocalFlowDriver } = require('../src/flows/local-driver.cjs');

function makeSampleGraph() {
  return {
    title: '强 Review 开发流程',
    brief: '开发完成后由独立临时会话审查，不通过打回重做，最多三轮。',
    owner: 'r_owner',
    roles: [
      { id: 'r_owner', name: '豹拉', kind: 'employee', occupancy: 'exclusive', employee: { sourceId: 'local', id: 'emp-baola', name: '豹拉' } },
      { id: 'r_dev1', name: '开发 A', kind: 'employee', occupancy: 'exclusive', employee: { sourceId: 'local', id: 'emp-baochong', name: '豹冲' } },
      { id: 'r_dev2', name: '开发 B（动态）', kind: 'binding', occupancy: 'exclusive', occupancyNote: '启动时指派员工' },
      { id: 'r_rev', name: '独立 Review', kind: 'freshSession', occupancy: 'shared', modelHint: '随意的 gemini 模型' },
      { id: 'r_summary', name: '汇总会话', kind: 'session', occupancy: 'shared', providerId: 'codex', model: 'gpt-5.4' }
    ],
    groups: [
      { id: 'g_loop', title: '最多循环三次', brief: '审查不过则打回开发', x: 240, y: 80, width: 520, height: 240 }
    ],
    nodes: [
      { id: 'n_start', kind: 'start', title: '任务入口', x: 40, y: 120, executors: [] },
      { id: 'n_dev', kind: 'task', title: '功能开发', brief: '两个席位同时独立实现', x: 280, y: 120, groupId: 'g_loop', executors: ['r_dev1', 'r_dev2'] },
      { id: 'n_rev', kind: 'task', title: '代码 Review', brief: '全新上下文严格审查', x: 540, y: 120, groupId: 'g_loop', executors: ['r_rev'] },
      { id: 'n_end', kind: 'end', title: '交付汇总', x: 820, y: 120, executors: ['r_summary'] }
    ],
    edges: [
      { id: 'e1', from: 'n_start', to: 'n_dev', label: '分发需求' },
      { id: 'e2', from: 'n_dev', to: 'n_rev', label: '合并结果' },
      { id: 'e3', from: 'n_rev', to: 'n_dev', label: '不通过打回 · 最多三次' },
      { id: 'e4', from: 'n_rev', to: 'n_end', label: '通过合并' }
    ]
  };
}

class ScriptedDriver {
  constructor() {
    this.ownerTurns = [];
    this.seatCalls = [];
    this.ownerResponses = [];
    this.seatResolvers = new Map();
    this.sessionSeq = 0;
  }

  enqueueOwnerReply(actions) {
    this.ownerResponses.push({
      state: 'completed',
      output: '```flow-actions\n' + JSON.stringify(actions) + '\n```'
    });
  }

  async submitOwner({ run, role, operationId, prompt }) {
    this.ownerTurns.push({ runId: run.id, roleId: role.id, operationId, prompt });
    const resp = this.ownerResponses.shift() || { state: 'running' };
    return {
      handle: { id: operationId, resp },
      conversation: { kind: 'employee', sourceId: 'local', id: role.employee?.id || role.id, title: role.name }
    };
  }

  async inspectOwner({ handle }) {
    return handle.resp;
  }

  async submitSeat({ run, visit, seat, role, inputSnapshot }) {
    let sessionId = null;
    if (role.kind === 'session') {
      sessionId = run.sessions?.[role.id] || `sess-persistent-${++this.sessionSeq}`;
    } else if (role.kind === 'freshSession') {
      sessionId = `sess-fresh-${++this.sessionSeq}`;
    }
    const call = {
      runId: run.id,
      visitId: visit.id,
      nodeId: visit.nodeId,
      round: visit.round,
      seatId: seat.seatId,
      roleId: role.id,
      kind: role.kind,
      operationId: seat.operationId,
      inputSnapshot,
      sessionId
    };
    this.seatCalls.push(call);
    const key = `${visit.nodeId}:${visit.round}:${seat.roleId}`;
    const state = this.seatResolvers.get(key) || { state: 'running' };
    return {
      sessionId,
      handle: { key, state },
      conversation: sessionId
        ? { kind: 'session', id: sessionId, title: `${role.name} (${sessionId})` }
        : { kind: 'employee', sourceId: 'local', id: role.employee?.id || run.bindings?.[role.id]?.id, title: role.name }
    };
  }

  async inspectSeat({ seat }) {
    return this.seatResolvers.get(seat.handle.key) || seat.handle.state || { state: 'running' };
  }

  completeSeat(nodeId, round, roleId, output) {
    this.seatResolvers.set(`${nodeId}:${round}:${roleId}`, { state: 'completed', output });
  }
}

test('templates: empty draft save, optimistic conflict preservation, immutable publish, agent authoring', () => {
  const store = new SessionStore(':memory:');
  const events = [];
  const coord = new Coordinator({ db: store.db, driver: new ScriptedDriver(), changed: e => events.push(e), pollMs: 5000 });

  // 1. Empty draft can be saved without error
  const draft = coord.saveTemplate({
    operationId: randomUUID(),
    graph: { title: '', brief: '', owner: null, roles: [], nodes: [], edges: [], groups: [] }
  }, 'ui');
  assert.equal(draft.revision, 1);
  assert.equal(draft.publishedId, null);
  assert.equal(draft.hasUnpublishedChanges, true);

  // Publishing incomplete draft fails with flowInvalid
  assert.throws(() => coord.publishTemplate({ id: draft.id }), e => e.code === 'flowInvalid');

  // 2. Save full graph + optimistic concurrency check
  const graph = makeSampleGraph();
  const saved = coord.saveTemplate({ id: draft.id, expectedRevision: 1, graph }, 'ui');
  assert.equal(saved.revision, 2);

  // Stale expectedRevision raises flowConflict without overwriting DB
  assert.throws(
    () => coord.saveTemplate({ id: draft.id, expectedRevision: 1, graph: { ...graph, title: 'stale' } }, 'ui'),
    e => e.code === 'flowConflict'
  );
  assert.equal(coord.getTemplate({ id: draft.id }).title, '强 Review 开发流程');

  // 3. Publish produces immutable publication snapshot
  const pub = coord.publishTemplate({ id: draft.id, expectedRevision: 2 });
  assert.ok(pub.publishedId);
  assert.equal(pub.publishedRevision, 2);
  assert.equal(pub.hasUnpublishedChanges, false);

  // Subsequent draft edit does NOT mutate published snapshot
  const edited = coord.saveTemplate({ id: draft.id, expectedRevision: 2, graph: { ...graph, title: '改了草稿标题' } }, 'ui');
  assert.equal(edited.revision, 3);
  assert.equal(edited.hasUnpublishedChanges, true);
  assert.equal(edited.published.title, '强 Review 开发流程');

  // 4. Factory worker (agent) can also create & publish a template
  const agentTpl = coord.saveTemplate({ graph: { ...graph, title: '员工总结的经验流程' } }, 'agent');
  assert.equal(agentTpl.createdBy, 'agent');
  assert.equal(coord.listTemplates({}).items.length, 2);
  assert.ok(events.some(e => e.type === 'flows.changed'));

  coord.close();
  store.close();
});

test('execution: parallel seats get identical snapshot, freshSession resets per round, session reuses, reports stay coordinator-only', async () => {
  const store = new SessionStore(':memory:');
  const driver = new ScriptedDriver();
  const coord = new Coordinator({ db: store.db, driver, pollMs: 5000 });

  const tpl = coord.saveTemplate({ graph: makeSampleGraph() }, 'ui');
  coord.publishTemplate({ id: tpl.id });

  // Owner turn 1: report + dispatch n_dev (2 parallel seats)
  driver.enqueueOwnerReply([
    { action: 'flows.report', text: '已启动功能开发，两路并行实现。', nodeId: 'n_dev' },
    { action: 'flows.dispatch', nodeId: 'n_dev', viaEdgeId: 'e1', input: '实现协作流程画布 v2' }
  ]);

  const run = coord.start({
    templateId: tpl.id,
    operationId: randomUUID(),
    input: '请实现协作流程画布',
    bindings: { r_dev2: { sourceId: 'local', id: 'emp-baobai', name: '豹白' } }
  });
  await coord.tick(run.id);

  let detail = coord.run({ id: run.id });
  assert.equal(detail.state, 'running');
  assert.equal(detail.reports.length, 1);
  assert.equal(detail.reports[0].text, '已启动功能开发，两路并行实现。');
  assert.equal(detail.visits.length, 1);
  assert.equal(detail.visits[0].seats.length, 2);

  // Both parallel seats received the EXACT same inputSnapshot
  const devCalls = driver.seatCalls.filter(c => c.nodeId === 'n_dev');
  assert.equal(devCalls.length, 2);
  assert.equal(devCalls[0].inputSnapshot, '实现协作流程画布 v2');
  assert.equal(devCalls[1].inputSnapshot, '实现协作流程画布 v2');

  // Complete both dev seats -> coordinator dispatches freshSession review round 1
  driver.completeSeat('n_dev', 1, 'r_dev1', '开发 A 输出（内部细节不应进入负责人汇报）');
  driver.completeSeat('n_dev', 1, 'r_dev2', '开发 B 输出（内部细节不应进入负责人汇报）');
  driver.enqueueOwnerReply([
    { action: 'flows.dispatch', nodeId: 'n_rev', viaEdgeId: 'e2', input: '审查第一版合并代码' }
  ]);
  await coord.tick(run.id);

  // Review round 1 fails -> loops back to n_dev -> review round 2 (must open a DIFFERENT freshSession!)
  driver.completeSeat('n_rev', 1, 'r_rev', '发现边界 bug，请修复');
  driver.enqueueOwnerReply([
    { action: 'flows.report', text: '第一轮 Review 未通过，已打回修改。', nodeId: 'n_rev' },
    { action: 'flows.dispatch', nodeId: 'n_rev', viaEdgeId: 'e3', input: '第二轮重新审查' }
  ]);
  await coord.tick(run.id);

  const revCalls = driver.seatCalls.filter(c => c.nodeId === 'n_rev');
  assert.equal(revCalls.length, 2);
  assert.notEqual(revCalls[0].sessionId, revCalls[1].sessionId, 'freshSession must create a new session on every round');

  // User sends an intervention -> stored separately from coordinator reports, delivered to coordinator
  const intervened = coord.intervene({ runId: run.id, operationId: randomUUID(), text: '请重点检查暗色主题对比度' });
  assert.equal(intervened.interventions.length, 1);
  assert.equal(intervened.reports.length, 2, 'interventions must never pollute coordinator reports');

  // Finish review round 2 -> dispatch persistent session twice to prove reuse -> finish
  driver.completeSeat('n_rev', 2, 'r_rev', 'LGTM');
  driver.enqueueOwnerReply([
    { action: 'flows.dispatch', nodeId: 'n_end', viaEdgeId: 'e4', input: '生成交付说明第一稿' }
  ]);
  await coord.tick(run.id);
  assert.ok(driver.ownerTurns.at(-1).prompt.includes('请重点检查暗色主题对比度'), 'coordinator must receive user intervention');

  driver.completeSeat('n_end', 1, 'r_summary', '第一稿');
  driver.enqueueOwnerReply([
    { action: 'flows.dispatch', nodeId: 'n_end', input: '补充最终发布摘要' }
  ]);
  await coord.tick(run.id);

  const summaryCalls = driver.seatCalls.filter(c => c.roleId === 'r_summary');
  assert.equal(summaryCalls.length, 2);
  assert.equal(summaryCalls[0].sessionId, summaryCalls[1].sessionId, 'session role must reuse the same session across the run');

  driver.completeSeat('n_end', 2, 'r_summary', '最终交付完成');
  driver.enqueueOwnerReply([
    { action: 'flows.finish', result: '交付完成', report: '两轮 Review 已通过并完成交付。' }
  ]);
  await coord.tick(run.id);

  detail = coord.run({ id: run.id });
  assert.equal(detail.state, 'completed');
  assert.ok(detail.finishedAt);
  assert.equal(detail.reports.length, 3);
  assert.ok(!detail.reports.some(r => r.text.includes('内部细节')), 'seat outputs must never leak into coordinator reports');
  assert.equal(detail.interventions[0].delivered, true);

  // Intervening on a finished run fails honestly with flowEnded
  assert.throws(() => coord.intervene({ runId: run.id, text: '太晚了' }), e => e.code === 'flowEnded');

  coord.close();
  store.close();
});

test('fair queuing: exclusive owner queues second run until first stops or finishes', async () => {
  const store = new SessionStore(':memory:');
  const driver = new ScriptedDriver();
  const coord = new Coordinator({ db: store.db, driver, pollMs: 5000 });

  const tpl = coord.saveTemplate({ graph: makeSampleGraph() }, 'ui');
  coord.publishTemplate({ id: tpl.id });

  const r1 = coord.start({
    templateId: tpl.id,
    input: '任务 1',
    bindings: { r_dev2: { sourceId: 'local', id: 'emp-baobai', name: '豹白' } }
  });
  const r2 = coord.start({
    templateId: tpl.id,
    input: '任务 2',
    bindings: { r_dev2: { sourceId: 'local', id: 'emp-baobai', name: '豹白' } }
  });

  assert.equal(r1.state, 'running');
  assert.equal(r2.state, 'queued');
  assert.equal(r2.waitReason, '等待负责人空闲');

  // Stop r1 -> r2 automatically wakes up and transitions to running!
  coord.stop({ runId: r1.id });
  await new Promise(resolve => setTimeout(resolve, 20));
  await coord.tick(r2.id);

  const r1After = coord.run({ id: r1.id });
  const r2After = coord.run({ id: r2.id });
  assert.equal(r1After.state, 'stopped');
  assert.equal(r2After.state, 'running');
  assert.equal(r2After.waitReason, null);

  coord.close();
  store.close();
});

test('registry wiring: employees and UI share authoring, start, stop and run state without a window', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ox-flows-biz-'));
  const biz = openBusiness(dir, { isolated: true });
  try {
    const catalog = await biz.dispatch('tools.list', {});
    const names = catalog.tools.map(t => t.name);
    for (const req of ['flows.guide', 'flows.list', 'flows.get', 'flows.save', 'flows.publish', 'flows.start', 'flows.runs', 'flows.run', 'flows.intervene', 'flows.stop']) {
      assert.ok(names.includes(req), `missing tool ${req}`);
    }

    // Worker (agent) can read flows.guide and directly save & publish every built-in example graph!
    const guide = await biz.dispatch('agent.tools.call', { name: 'flows.guide', input: {} });
    assert.ok(guide.summary && guide.exampleGraph && guide.schema && guide.examples);
    assert.deepEqual(guide.exampleNames, ['reviewLoop', 'horseRace', 'releasePipeline']);
    for (const key of guide.exampleNames) {
      const subGuide = await biz.dispatch('agent.tools.call', { name: 'flows.guide', input: { example: key } });
      assert.equal(subGuide.exampleGraph.title, guide.examples[key].title);
      const saved = await biz.dispatch('agent.tools.call', {
        name: 'flows.save',
        input: { graph: subGuide.exampleGraph }
      });
      const pub = await biz.dispatch('agent.tools.call', {
        name: 'flows.publish',
        input: { id: saved.id }
      });
      assert.ok(pub.publishedId, `example ${key} from flows.guide must publish cleanly out of the box`);
    }

    // Worker (agent) can create and publish a collaboration flow template
    const created = await biz.dispatch('agent.tools.call', {
      name: 'flows.save',
      input: { graph: makeSampleGraph() }
    });
    assert.equal(created.createdBy, 'agent');
    const published = await biz.dispatch('agent.tools.call', {
      name: 'flows.publish',
      input: { id: created.id }
    });
    assert.ok(published.publishedId);

    // The mobile chat employee uses the agent RPC, not the UI or its approval channel.
    const startedByAgent = await biz.dispatch('agent.tools.call', {
      name: 'flows.start',
      input: { templateId: created.id, input: '由员工触发启动', bindings: { r_dev2: { sourceId: 'local', id: 'emp-1', name: '员工1' } } }
    });
    assert.ok(startedByAgent.id, 'agent must be allowed to call flows.start');
    const call = (actor,name,input) => biz.dispatch(actor==='employee'?'agent.tools.call':'tools.call',{name,input});
    const stopOp = randomUUID();
    const stopped = await call('employee','flows.stop',{runId:startedByAgent.id,operationId:stopOp});
    assert.equal(stopped.state,'stopped');
    assert.equal((await call('desktop','flows.run',{id:startedByAgent.id})).state,'stopped');
    assert.equal((await call('employee','flows.stop',{runId:startedByAgent.id,operationId:stopOp})).finishedAt,stopped.finishedAt);
    const startOp=randomUUID(), input={templateId:created.id,operationId:startOp,input:'测试',bindings:{r_dev2:{sourceId:'local',id:'emp-1',name:'员工1'}}};
    const fromDesktop=await call('desktop','flows.start',input);
    assert.equal((await call('employee','flows.start',input)).id,fromDesktop.id);
    assert.ok((await call('employee','flows.runs',{templateId:created.id})).items.some(x=>x.id===fromDesktop.id));
    assert.equal((await call('employee','flows.stop',{runId:fromDesktop.id})).state,'stopped');
    await assert.rejects(()=>call('employee','flows.stop',{runId:fromDesktop.id,operationId:stopOp}),e=>e.code==='conflict');
    assert.ok((await call('employee','flows.get',{id:created.id})).publishedId);
    await assert.rejects(
      () => biz.dispatch('agent.tools.call', {
        name: 'flows.intervene',
        input: { runId: startedByAgent.id, text: 'agent cannot intervene' }
      }),
      e => e.code === 'denied'
    );
    await biz.dispatch('tools.call', { name: 'flows.stop', input: { runId: startedByAgent.id } });

    // UI can list and read the worker-authored flows
    const list = await biz.dispatch('tools.call', { name: 'flows.list', input: {} });
    assert.equal(list.items.length, 4);
    assert.ok(list.items.some(x => x.id === created.id));
  } finally {
    biz.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LocalFlowDriver: reads real employee reply from jobs/<jobId>.json (never treats delivered or empty receipt as done)', async () => {
  const fs = require('node:fs');
  const root = mkdtempSync(path.join(os.tmpdir(), 'ox-flow-emp-'));
  fs.mkdirSync(path.join(root, 'jobs'), { recursive: true });
  const store = new SessionStore(':memory:');
  try {
    let receiptState = 'delivered';
    let receiptJobId = 'job-turn-1';
    const emp = { id: 'emp-bokimi', name: '博基米', title: '博基米', root };
    const lib = {
      root,
      employee: async id => { assert.equal(id, emp.id); return emp; }
    };
    const sentPrompts = [];
    const bridge = {
      talk: async (_r, _e, payload) => {
        sentPrompts.push(payload);
        return { operationId: payload.operationId, status: 'accepted', jobId: sentPrompts.length === 1 ? 'job-turn-1' : 'job-seat-1' };
      },
      receipt: async (_r, _e, { operationId }) => {
        if (sentPrompts[0] && operationId === sentPrompts[0].operationId) {
          return { operationId, status: receiptState, ...(receiptJobId ? { jobId: receiptJobId } : {}) };
        }
        return { operationId, status: 'processing', jobId: 'job-seat-1' };
      }
    };
    const driver = new LocalFlowDriver({ rt: null, lib, bridge });
    const coord = new Coordinator({ db: store.db, driver, pollMs: 5000 });

    const graph = {
      title: '正式员工流程回归测试',
      brief: '负责人派发节点给同一位正式员工（含无独立负责人的分组框内节点）。',
      owner: 'r_owner',
      roles: [
        { id: 'r_owner', name: '博基米', kind: 'employee', occupancy: 'exclusive', employee: { sourceId: 'local', id: emp.id, name: '博基米' } }
      ],
      groups: [
        { id: 'g_gate1', title: 'Gate 1', brief: '无独立分组负责人', x: 260, y: 60, width: 280, height: 140 }
      ],
      nodes: [
        { id: 'n_start', kind: 'start', title: '开始', x: 40, y: 100, executors: [] },
        { id: 'n_intake', kind: 'task', title: '预注册锁定', brief: '在无独立负责人的分组内由独占负责人执行', groupId: 'g_gate1', x: 300, y: 100, executors: ['r_owner'] },
        { id: 'n_end', kind: 'end', title: '结束', x: 560, y: 100, executors: [] }
      ],
      edges: [
        { id: 'e1', from: 'n_start', to: 'n_intake', label: '启动' },
        { id: 'e2', from: 'n_intake', to: 'n_end', label: '完成' }
      ]
    };
    const tpl = coord.saveTemplate({ graph }, 'ui');
    coord.publishTemplate({ id: tpl.id });

    const run = coord.start({ templateId: tpl.id, input: '启动 Track 08' });
    await coord.tick(run.id);

    // While receipt is 'delivered' and job file is still 'running', run must stay running (never stall into waiting!)
    fs.writeFileSync(path.join(root, 'jobs', 'job-turn-1.json'), JSON.stringify({
      id: 'job-turn-1', worker: '博基米', status: 'running', operationId: sentPrompts[0].operationId, fullOutput: ''
    }));
    await coord.tick(run.id);
    let detail = coord.run({ id: run.id });
    assert.equal(detail.state, 'running');
    assert.equal(detail.visits.length, 0);

    // Once job finishes with flow-actions (even if receipt omits inline reply & jobId), Coordinator reads job file & dispatches n_intake!
    receiptState = 'completed';
    receiptJobId = null;
    fs.writeFileSync(path.join(root, 'jobs', 'job-turn-1.json'), JSON.stringify({
      id: 'job-turn-1',
      worker: '博基米',
      status: 'done',
      operationId: sentPrompts[0].operationId,
      fullOutput: '收到！\n```flow-actions\n[{"action":"flows.report","nodeId":"n_intake","text":"已启动立项建档"},{"action":"flows.dispatch","nodeId":"n_intake","viaEdgeId":"e1","input":"开始执行立项建档"}]\n```'
    }));
    await coord.tick(run.id);

    detail = coord.run({ id: run.id });
    assert.equal(detail.state, 'running');
    assert.equal(detail.reports.length, 1);
    assert.equal(detail.reports[0].text, '已启动立项建档');
    assert.equal(detail.visits.length, 1);
    assert.equal(detail.visits[0].nodeId, 'n_intake');
    assert.equal(detail.visits[0].state, 'running');
    assert.equal(sentPrompts.length, 2, 'must dispatch n_intake seat to employee');

    coord.close();
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('re-entrant child seat does not deadlock behind queued external exclusive runs (including restart promotion)', async () => {
  const { FlowReservations } = require('../src/flows/reservations.cjs');
  const { parseCoordinatorActions } = require('../src/flows/controller-protocol.cjs');
  const store = new SessionStore(':memory:');
  try {
    const locks = new FlowReservations(store.db);
    const empKey = 'employee:src1:emp_carbon';

    // Run 3 acquires exclusive owner lock
    assert.equal(locks.acquire({ resourceKey: empKey, runId: 'run-3', scope: 'owner', holderId: 'run-owner', mode: 'exclusive' }).granted, true);
    // Runs 4 & 5 queue behind Run 3 as exclusive owner waiters
    assert.equal(locks.acquire({ resourceKey: empKey, runId: 'run-4', scope: 'owner', holderId: 'run-owner', mode: 'exclusive' }).granted, false);
    assert.equal(locks.acquire({ resourceKey: empKey, runId: 'run-5', scope: 'owner', holderId: 'run-owner', mode: 'exclusive' }).granted, false);

    // Run 3 dispatches node 6 whose seat is ALSO emp_carbon (re-entrant child seat!)
    // Must be granted IMMEDIATELY instead of ABBA deadlocking behind Run 4!
    const seatRes = locks.acquire({
      resourceKey: empKey, runId: 'run-3', scope: 'seat', holderId: 'seat:v6:s1', parentHolder: 'run-owner', mode: 'shared'
    });
    assert.equal(seatRes.granted, true, 're-entrant child seat must not deadlock behind queued external exclusive run');

    // Simulate pre-existing stuck reservation row from older build (Run 3 seat stuck waiting behind Run 4)
    store.db.prepare("UPDATE flow_reservations SET state='waiting' WHERE run_id='run-3' AND holder_id='seat:v6:s1'").run();
    const woke = locks.promoteWaiting([empKey]);
    assert.deepEqual(woke, ['run-3'], 'promoteWaiting on restart must immediately unblock stuck re-entrant child seat');
    assert.equal(locks.holderState('run-3', 'seat:v6:s1'), 'active');
    assert.equal(locks.holderState('run-4', 'run-owner'), 'waiting', 'external run-4 must remain queued until run-3 releases');

    // Unrelated Run 6 requesting shared must STILL wait behind Run 4's exclusive FIFO waiter
    assert.equal(locks.acquire({ resourceKey: empKey, runId: 'run-6', scope: 'seat', holderId: 'seat:v1:s1', mode: 'shared' }).granted, false);

    // When Run 3 finishes and releases, Run 4 wakes up in strict FIFO order
    const wokeAfter = locks.releaseRun('run-3');
    assert.deepEqual(wokeAfter, ['run-4']);
    assert.equal(locks.holderState('run-4', 'run-owner'), 'active');

    // Verify parseCoordinatorActions handles nested ```powershell``` fences inside JSON strings
    const nestedReply = [
      'IS 全部门禁通过，现派发节点 4。',
      '```flow-actions',
      JSON.stringify([
        { action: 'flows.report', nodeId: 'n_is_bt', text: 'IS PASS' },
        {
          action: 'flows.dispatch',
          nodeId: 'n_oos_mc',
          viaEdgeId: 'e5',
          input: '执行步骤：\n```powershell\n$env:ROLE = "runner"\nnode cli.mjs sealed-oos\n```\n完成后回报。'
        }
      ], null, 2),
      '```'
    ].join('\n');
    const parsed = parseCoordinatorActions(nestedReply);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].action, 'flows.report');
    assert.equal(parsed[1].action, 'flows.dispatch');
    assert.equal(parsed[1].nodeId, 'n_oos_mc');
    assert.match(parsed[1].input, /```powershell/);
  } finally {
    store.close();
  }
});

test('coordinator auto-repairs a malformed owner answer without an operator', async () => {
  const store = new SessionStore(':memory:');
  try {
    let ownerCalls = 0;
    const driver = {
      async submitOwner({ operationId, prompt }) {
        ownerCalls++;
        return { handle: { kind: 'mock-owner', call: ownerCalls, operationId, prompt } };
      },
      async inspectOwner({ handle }) {
        if (handle.call === 1) {
          return { state: 'completed', output: '我觉得可以继续往下走，但忘了写 JSON 动作块。' };
        }
        assert.match(handle.prompt, /系统格式提醒/, 'retry prompt must notify coordinator to emit valid flow-actions');
        return {
          state: 'completed',
          output: '```flow-actions\n[{"action":"flows.finish","result":"自动恢复完成"}]\n```'
        };
      },
      async submitSeat() { throw new Error('unused'); },
      async inspectSeat() { throw new Error('unused'); }
    };
    const coord = new Coordinator({ db: store.db, driver, pollMs: 60000 });
    const graph = {
      title: '自动重试测试流程',
      owner: 'r_owner',
      roles: [{ id: 'r_owner', name: '负责人', kind: 'session', occupancy: 'shared' }],
      nodes: [
        { id: 'n_start', kind: 'start', title: '开始', x: 0, y: 0, executors: [] },
        { id: 'n_t', kind: 'task', title: '任务', x: 200, y: 0, executors: ['r_owner'] },
        { id: 'n_end', kind: 'end', title: '结束', x: 400, y: 0, executors: [] }
      ],
      edges: [
        { id: 'e1', from: 'n_start', to: 'n_t' },
        { id: 'e2', from: 'n_t', to: 'n_end' }
      ]
    };
    const tpl = coord.saveTemplate({ graph });
    coord.publishTemplate({ id: tpl.id, expectedRevision: tpl.revision });
    const run = coord.start({ templateId: tpl.id, input: '测试' });

    // Wait for start()'s initial tick (turn 1 unparseable -> stays running, NOT waiting)
    await coord.tick(run.id);
    const final = coord.run({ id: run.id });
    assert.equal(final.state, 'completed');
    assert.equal(final.result, '自动恢复完成');
    assert.equal(ownerCalls, 2, 'must automatically retry once after unparseable reply');

    coord.close();
  } finally {
    store.close();
  }
});

function ownerFixture(t) {
  const store = new SessionStore(':memory:'), driver = new ScriptedDriver();
  let clock = Date.now();
  const open = () => new Coordinator({ db: store.db, driver, pollMs: 30000, now: () => clock });
  let coord = open();
  const tpl = coord.saveTemplate({ graph: makeSampleGraph() }, 'ui');
  coord.publishTemplate({ id: tpl.id });
  const start = () => coord.start({ templateId: tpl.id, input: '测试', bindings: { r_dev2: { sourceId: 'local', id: 'emp-2', name: '动态员工' } } });
  t.after(() => { coord.close(); store.close(); });
  return { driver, start, get c() { return coord; }, get now() { return clock; },
    move: ms => { clock += ms; }, reopen: () => { coord.close(); coord = open(); } };
}

test('external wait persists its due time, resumes once after restart, and references the original job', async t => {
  const f = ownerFixture(t);
  f.driver.enqueueOwnerReply([{action:'flows.wait', reason:'复查原作业 test-job-42，不要重新提交', retryAfterSeconds:90}]);
  const r = f.start(); await f.c.tick(r.id);
  assert.equal(f.c.run({id:r.id}).waitMode,'timer');
  assert.equal(f.c.run({id:r.id}).wakeAt,f.now+90000);
  assert.deepEqual(f.c.runsStore.activeRunIds(f.now),[]);
  assert.equal(f.c.runsStore.pollDelay(f.now,250),90000);
  f.move(89999); f.reopen(); await f.c.tick(r.id);
  assert.equal(f.driver.ownerTurns.length,1);
  f.move(1); f.driver.enqueueOwnerReply([{action:'flows.finish',result:'已核实原作业收据'}]);
  await Promise.all([f.c.tickAll(), f.c.tick(r.id)]);
  assert.equal(f.c.run({id:r.id}).state,'completed');
  assert.equal(f.driver.ownerTurns.length,2);
  assert.match(f.driver.ownerTurns[1].prompt,/本轮自动复查：复查原作业 test-job-42/);
  assert.equal(new Set(f.driver.ownerTurns.map(x=>x.operationId)).size,2);
});

test('genuine user decisions and legacy approval waits never run on a timer; only format stalls migrate', async t => {
  const f=ownerFixture(t);
  f.driver.enqueueOwnerReply([{action:'flows.ask', question:'是否批准额外 GPU 预算？'}]);
  const r=f.start(); await f.c.tick(r.id);
  assert.equal(f.c.run({id:r.id}).waitMode,'user');
  f.move(2*86400*1000); f.reopen(); await f.c.tickAll(); await f.c.tick(r.id);
  assert.equal(f.driver.ownerTurns.length,1);
  assert.equal(f.c.runsStore.pollDelay(f.now,250),null);
  const doc=f.c.runsStore.raw(r.id);
  delete doc.waitMode; delete doc.wakeAt; doc.parseRetryCount=2; f.c.runsStore.save(doc);
  f.reopen(); assert.equal(f.c.run({id:r.id}).wakeAt,null,'a pre-upgrade concrete human request remains parked');
  doc.waitReason='等待负责人或用户进一步指示'; f.c.runsStore.save(doc);
  f.reopen(); assert.equal(f.c.run({id:r.id}).waitMode,'protocol');
  f.driver.enqueueOwnerReply([{action:'flows.ask',question:'请确认额度'}]); await f.c.tickAll();
  assert.equal(f.driver.ownerTurns.length,2);
  f.driver.enqueueOwnerReply([{action:'flows.finish',result:'不额外分配'}]);
  f.c.intervene({runId:r.id,text:'不要增加预算'});await f.c.tick(r.id);
  assert.equal(f.c.run({id:r.id}).state,'completed');
  assert.match(f.driver.ownerTurns.at(-1).prompt,/不要增加预算/);
});

test('unknown actions and missing control do not hot loop or require human format repair', async t => {
  const f=ownerFixture(t);
  for(const output of ['仅输出文字','{"action":"flows.unknown"}','没有给出控制动作']) f.driver.ownerResponses.push({state:'completed',output});
  const r=f.start(); while(f.driver.ownerTurns.length<3) await f.c.tick(r.id);
  const d=f.c.run({id:r.id}); assert.equal(d.state,'waiting'); assert.equal(d.waitMode,'protocol');assert(d.wakeAt>f.now);
  f.reopen();await f.c.tickAll();assert.equal(f.driver.ownerTurns.length,3);
  f.move(d.wakeAt-f.now);f.driver.enqueueOwnerReply([{action:'flows.finish',result:'自动恢复'}]);await f.c.tickAll();
  assert.equal(f.c.run({id:r.id}).result,'自动恢复');
});

test('owner can reassign within the run and fan out; rejects foreign roles atomically; busy persistent session is not double-submitted', async t => {
  const f=ownerFixture(t);
  f.driver.enqueueOwnerReply([{action:'flows.dispatch',nodeId:'n_dev',roleIds:['r_owner']},{action:'flows.dispatch',nodeId:'n_rev',roleIds:['outside-employee']}]);
  f.driver.enqueueOwnerReply([{action:'flows.dispatch',nodeId:'n_dev',roleIds:['r_summary'],input:'A'},
    {action:'flows.dispatch',nodeId:'n_rev',roleIds:['r_rev'],input:'B'},
    {action:'flows.dispatch',nodeId:'n_end',roleIds:['r_summary'],input:'C'}]);
  const r=f.start();await f.c.tick(r.id);
  for(let i=0;i<3 && !f.driver.seatCalls.length;i++) await f.c.tick(r.id);
  assert.match(f.driver.ownerTurns[1].prompt,/只能改派/);
  assert.deepEqual(f.driver.seatCalls.map(x=>[x.nodeId,x.roleId,x.inputSnapshot]),[['n_dev','r_summary','A'],['n_rev','r_rev','B']]);
  assert.equal(f.c.run({id:r.id}).visits.length,3);
  f.driver.completeSeat('n_dev',1,'r_summary','A done');
  await f.c.tick(r.id);await f.c.tick(r.id);
  assert.equal(f.driver.seatCalls.length,3);assert.equal(f.driver.seatCalls[2].sessionId,f.driver.seatCalls[0].sessionId);
  f.driver.completeSeat('n_rev',1,'r_rev','B done');f.driver.completeSeat('n_end',1,'r_summary','C done');
  f.driver.enqueueOwnerReply([{action:'flows.finish',result:'都完成了'}]);await f.c.tick(r.id);
  assert.equal(f.c.run({id:r.id}).state,'completed');
});

test('owner sees only portable selected-factory connector discovery and public ready ids; seats do not receive the control prompt',async t=>{
  const fs=require('node:fs'), dir=mkdtempSync(path.join(os.tmpdir(),'ox-owner-tools-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root=path.join(dir,'.pi','workers'), ext=path.join(dir,'factory-extension');
  fs.mkdirSync(root,{recursive:true});fs.mkdirSync(ext);fs.writeFileSync(path.join(ext,'connector-cli.mjs'),'');
  let reads=0;const sent=[];
  const d=new LocalFlowDriver({rt:null,lib:{root,init:async()=>{},employee:async()=>({id:'e',name:'测试',root})},
    connectors:async()=>{reads++;return {connectors:[{id:'colab',state:'ready',setup:'SECRET_TEST_SENTINEL'},{id:'unconfigured',state:'disabled'}]};},
    bridge:{talk:async(_r,_e,p)=>{sent.push(p.text);return {requestId:'test'};}}});
  const role={id:'owner',name:'测试',kind:'employee',employee:{id:'e'}},run={id:randomUUID(),title:'夹具',graph:{nodes:[]}};
  for(let i=0;i<2;i++)await d.submitOwner({run,role,operationId:randomUUID(),prompt:'owner'});
  assert.equal(reads,1); assert(sent[0].includes(path.join(ext,'connector-cli.mjs'))&&sent[0].includes(root));
  assert.match(sent[0],/已启用的连接器.*colab/);assert.match(sent[0],/inspect --id ID/);assert.doesNotMatch(sent[0],/SECRET_TEST_SENTINEL|unconfigured/);
  await d.submitSeat({run,role,visit:{id:'visit',nodeTitle:'任务'},seat:{seatId:'s1',operationId:randomUUID()},inputSnapshot:'执行'});
  assert.doesNotMatch(sent[2],/flow-actions|已启用的连接器/);
});


test('a transient receipt read only re-inspects the original owner turn; no second model or task is launched',async t=>{
  const f=ownerFixture(t);let polls=0;
  f.driver.inspectOwner=async()=>{if(!polls++){throw Object.assign(new Error('temporary'),{code:'ECONNRESET'});}return {state:'completed',output:'{"action":"flows.finish","result":"原任务已完成"}'};};
  const r=f.start();await f.c.tick(r.id);
  const d=f.c.run({id:r.id});assert.equal(d.waitMode,'receipt');assert.equal(f.driver.ownerTurns.length,1);
  f.move(d.wakeAt-f.now);f.reopen();await f.c.tickAll();
  assert.equal(f.driver.ownerTurns.length,1);assert.equal(polls,2);assert.equal(f.c.run({id:r.id}).result,'原任务已完成');
});

test('existing turn still matches after 51 more turns; fresh session replay reattaches rather than sending',async t=>{
  const store=new SessionStore(':memory:');t.after(()=>store.close());
  const session=store.create({title:'测试',providerId:'codex'}), op=randomUUID();
  for(let i=0;i<53;i++){
    const id=i?randomUUID():op;store.reserve({sessionId:session.id,operationId:id,text:'test'});
    store.finish(session.id,id,'answer '+i,null);
  }
  const rt={store,get:i=>store.get(i),send:()=>assert.fail('already sent'),create:()=>assert.fail('already exists')};
  const d=new LocalFlowDriver({rt,lib:{},bridge:{}});
  const sub=await d._submitSession({run:{sessions:{}},role:{id:'temp',kind:'freshSession'},fresh:true,operationId:op,prompt:'test'});
  assert.equal(sub.sessionId,session.id);
  assert.deepEqual(d._inspectSession(sub.handle),{state:'completed',output:'answer 0'});
});

test('native capacity causes retry on the SAME seat operation, not a failed node/new duplicate',async t=>{
  const f=ownerFixture(t), submit=f.driver.submitSeat.bind(f.driver), ops=[];
  f.driver.submitSeat=async input=>{ops.push(input.seat.operationId);if(ops.length===1)throw Object.assign(new Error('capacity'),{code:'busy'});return submit(input);};
  f.driver.enqueueOwnerReply([{action:'flows.dispatch',nodeId:'n_rev'}]);
  const r=f.start();await f.c.tick(r.id);assert.equal(ops.length,1);
  assert.equal(f.c.run({id:r.id}).visits[0].seats[0].state,'queued');
  f.move(4999);await f.c.tick(r.id);assert.equal(ops.length,1);
  f.move(1);f.reopen();await f.c.tick(r.id);assert.deepEqual(ops,[ops[0],ops[0]]);
  f.driver.completeSeat('n_rev',1,'r_rev','done');f.driver.enqueueOwnerReply([{action:'flows.finish',result:'收齐'}]);
  await f.c.tick(r.id);assert.equal(f.c.run({id:r.id}).state,'completed');
});

test('startup timer alone wakes a persisted external check; never waits for an incoming UI event',async t=>{
  const store=new SessionStore(':memory:'),d=new ScriptedDriver();let c=new Coordinator({db:store.db,driver:d,pollMs:15});
  t.after(()=>{c.close();store.close();});
  const tpl=c.saveTemplate({graph:makeSampleGraph()},'ui');c.publishTemplate({id:tpl.id});
  d.enqueueOwnerReply([{action:'flows.wait',reason:'check job 42'}]);
  const r=c.start({templateId:tpl.id,bindings:{r_dev2:{sourceId:'local',id:'e'}}});await c.tick(r.id);
  c.close();const doc=c.runsStore.raw(r.id);doc.wakeAt=Date.now()+35;c.runsStore.save(doc);
  d.enqueueOwnerReply([{action:'flows.finish',result:'计时器自动续跑'}]);
  let timer;try {
    await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('no automatic wake')),3000);
      c=new Coordinator({db:store.db,driver:d,pollMs:15,changed:()=>{if(c.run({id:r.id}).state==='completed')resolve();}});
    });
  }finally{clearTimeout(timer);}
  assert.equal(c.run({id:r.id}).result,'计时器自动续跑');assert.equal(d.ownerTurns.length,2);
});
