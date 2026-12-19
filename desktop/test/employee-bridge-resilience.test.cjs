'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const { Library } = require('../src/core/library.cjs');
const { EmployeeBridge, parseListeningPids8787 } = require('../src/core/employee-bridge.cjs');
const { SessionStore } = require('../src/core/store.cjs');
const { DeskError } = require('../src/core/errors.cjs');
const { Coordinator } = require('../src/flows/coordinator.cjs');

function makeFixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxdesk-resilience-'));
  const dir = path.join(tmp, 'desktop');
  const rootA = path.join(tmp, 'a', '.pi', 'workers');
  const rootB = path.join(tmp, 'b', '.pi', 'workers');
  const cleanup = [];
  t.after(() => {
    for (const fn of cleanup) { try { fn(); } catch {} }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6 });
  });
  fs.mkdirSync(dir, { recursive: true });
  for (const w of [rootA, rootB]) {
    fs.mkdirSync(path.join(w, 'jobs'), { recursive: true });
    fs.mkdirSync(path.join(w, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(w, 'jobs', 'j1.json'),
      JSON.stringify({ id: 'j1', worker: '巴菲特', kind: 'talk', createdAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:01Z', status: 'done', task: 'hi', fullOutput: 'ok' })
    );
  }
  const lib = new Library(dir, { roots: [] });
  return { tmp, dir, rootA, rootB, lib, cleanup };
}

test('parseListeningPids8787 extracts unique loopback/wildcard listener PIDs cleanly', () => {
  const sample = [
    'Active Connections',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:8787           0.0.0.0:0              LISTENING       25080',
    '  TCP    [::]:8787              [::]:0                 LISTENING       25080',
    '  TCP    127.0.0.1:8787         127.0.0.1:53122        ESTABLISHED     25080',
    '  TCP    127.0.0.1:53122        127.0.0.1:8787         ESTABLISHED     9999',
    '  TCP    127.0.0.1:8788         0.0.0.0:0              LISTENING       1234',
    '  TCP    192.0.2.10:8787    0.0.0.0:0              LISTENING       7777',
  ].join('\r\n');
  assert.deepEqual(parseListeningPids8787(sample), [25080]);

  const conflict = [
    '  TCP    127.0.0.1:8787         0.0.0.0:0              LISTENING       25080',
    '  TCP    [::1]:8787             [::]:0                 LISTENING       30001',
  ].join('\r\n');
  assert.deepEqual(parseListeningPids8787(conflict), [25080, 30001]);
  assert.deepEqual(parseListeningPids8787(''), []);
});

test('EmployeeBridge.talk separates coreUnavailable (probe/health/workers failure) from denied (mismatch or missing worker)', async t => {
  const { dir, rootA, rootB, lib, cleanup } = makeFixture(t);
  await lib.choose(rootA);
  const emp = await lib.employee((await lib.list()).items[0].id);
  const store = new SessionStore(path.join(dir, 'db'));
  cleanup.push(() => store.close());

  let mode = 'timeout';
  let workers = [{ name: '巴菲特', backend: 'agy' }];
  let posts = 0;

  const bridge = new EmployeeBridge(store, {
    listener: async () => {
      if (mode === 'timeout') return null;
      if (mode === 'throw') throw new Error('ETIMEDOUT');
      if (mode === 'mismatch') return rootB;
      return rootA;
    },
    request: async (url) => {
      if (url === '/api/health') {
        if (mode === 'healthFail') throw new Error('ECONNREFUSED');
        return { code: 200, value: { service: 'ox-factory-web-dashboard', features: { workerTalkRequests: true } } };
      }
      if (url === '/api/workers') {
        if (mode === 'workersFail') throw new Error('timeout');
        return { code: 200, value: { workers } };
      }
      posts++;
      return { code: 202, value: { ok: true, request: { worker: emp.name, status: 'pending', id: 'wtalk_ok1' } } };
    }
  });

  // 1. Listener timeout (null) => coreUnavailable, NOT denied
  mode = 'timeout';
  await assert.rejects(bridge.talk(rootA, emp, { id: emp.id, operationId: randomUUID(), text: 'run' }), { code: 'coreUnavailable' });
  assert.equal(posts, 0);

  // 2. Listener throws => coreUnavailable
  mode = 'throw';
  await assert.rejects(bridge.talk(rootA, emp, { id: emp.id, operationId: randomUUID(), text: 'run' }), { code: 'coreUnavailable' });

  // 3. Health request fails => coreUnavailable
  mode = 'healthFail';
  await assert.rejects(bridge.talk(rootA, emp, { id: emp.id, operationId: randomUUID(), text: 'run' }), { code: 'coreUnavailable' });

  // 4. Workers request fails => coreUnavailable
  mode = 'workersFail';
  await assert.rejects(bridge.talk(rootA, emp, { id: emp.id, operationId: randomUUID(), text: 'run' }), { code: 'coreUnavailable' });

  // 5. Different factory owns 8787 => denied
  mode = 'mismatch';
  await assert.rejects(bridge.talk(rootA, emp, { id: emp.id, operationId: randomUUID(), text: 'run' }), { code: 'denied' });

  // 6. Verified factory roster genuinely does not include worker => denied
  mode = 'ok';
  workers = [{ name: '其他员工', backend: 'agy' }];
  await assert.rejects(bridge.talk(rootA, emp, { id: emp.id, operationId: randomUUID(), text: 'run' }), { code: 'denied' });

  // 7. Verified factory includes worker => succeeds
  workers = [{ name: '巴菲特', backend: 'agy' }];
  const res = await bridge.talk(rootA, emp, { id: emp.id, operationId: randomUUID(), text: 'run' });
  assert.equal(res.requestId, 'wtalk_ok1');
  assert.equal(posts, 1);
});

test('Coordinator retries transient coreUnavailable on submitOwner, submitSeat, and inspectSeat without killing the flow', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxdesk-flow-retry-'));
  const db = new DatabaseSync(path.join(tmp, 'flows.sqlite'));
  let fakeNow = 1700000000000;
  let ownerSubmits = 0;
  let ownerOps = [];
  let seatSubmits = 0;
  let seatOps = [];
  let seatInspects = 0;
  let ownerTurnNum = 0;

  const driver = {
    async submitOwner({ operationId }) {
      ownerSubmits++;
      ownerOps.push(operationId);
      if (ownerSubmits <= 2) throw new DeskError('coreUnavailable');
      ownerTurnNum++;
      return { handle: { kind: 'employee', turn: ownerTurnNum } };
    },
    async inspectOwner({ handle }) {
      if (handle.turn === 1) {
        return {
          state: 'completed',
          output: '```flow-actions\n{"actions":[{"action":"flows.dispatch","nodeId":"n1","input":"analyze #B016"}]}\n```'
        };
      }
      return {
        state: 'completed',
        output: '```flow-actions\n{"actions":[{"action":"flows.finish","result":"all done"}]}\n```'
      };
    },
    async submitSeat({ seat }) {
      seatSubmits++;
      seatOps.push(seat.operationId);
      if (seatSubmits <= 2) throw new DeskError('coreUnavailable');
      return { handle: { kind: 'employee', jobId: 'job-b016' } };
    },
    async inspectSeat() {
      seatInspects++;
      if (seatInspects === 1) throw new DeskError('coreUnavailable');
      return { state: 'completed', output: 'backtest passed' };
    }
  };

  const coord = new Coordinator({ db, driver, pollMs: 60000, now: () => fakeNow });
  t.after(() => {
    coord.close();
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6 });
  });

  const saved = coord.saveTemplate({
    graph: {
      title: 'Quant Flow',
      brief: 'Retry resilience test',
      owner: 'r_owner',
      roles: [
        { id: 'r_owner', name: '碳基米', kind: 'employee', occupancy: 'exclusive', employee: { sourceId: 'local', id: 'emp-c', name: '碳基米' } },
        { id: 'r_worker', name: '巴菲特', kind: 'employee', occupancy: 'shared', employee: { sourceId: 'local', id: 'emp-b', name: '巴菲特' } }
      ],
      groups: [],
      nodes: [
        { id: 'n_start', kind: 'start', title: '开始', x: 40, y: 120, executors: [] },
        { id: 'n1', kind: 'task', title: '回测验证', brief: '跑回测', x: 240, y: 120, executors: ['r_worker'] },
        { id: 'n_end', kind: 'end', title: '完成', x: 440, y: 120, executors: [] }
      ],
      edges: [
        { id: 'e1', from: 'n_start', to: 'n1', label: '开始' },
        { id: 'e2', from: 'n1', to: 'n_end', label: '完成' }
      ]
    }
  });
  coord.publishTemplate({ id: saved.id });

  const run = coord.start({ templateId: saved.id, operationId: randomUUID(), input: '#B016' });

  // First 2 owner submit attempts hit transient coreUnavailable -> waiting with same deterministic opId
  await coord.tick(run.id);
  let detail = coord.run({ id: run.id });
  assert.equal(detail.state, 'waiting');
  assert.equal(ownerSubmits, 1);

  fakeNow += 5000;
  await coord.tick(run.id);
  detail = coord.run({ id: run.id });
  assert.equal(detail.state, 'waiting');
  assert.equal(ownerSubmits, 2);
  assert.equal(ownerOps[0], ownerOps[1], 'owner retry must reuse deterministic operationId');

  // 3rd owner submit succeeds, dispatches n1, seat submit #1 fails transiently -> queued
  fakeNow += 10000;
  await coord.tick(run.id);
  detail = coord.run({ id: run.id });
  assert.equal(detail.state, 'running');
  assert.equal(ownerSubmits, 3);
  assert.equal(seatSubmits, 1);
  assert.equal(detail.visits[0].seats[0].state, 'queued');

  // Seat retry #2 fails transiently
  fakeNow += 5000;
  await coord.tick(run.id);
  detail = coord.run({ id: run.id });
  assert.equal(seatSubmits, 2);
  assert.equal(seatOps[0], seatOps[1], 'seat retry must reuse deterministic operationId');
  assert.equal(detail.visits[0].seats[0].state, 'queued');

  // Seat retry #3 succeeds -> inspect #1 throws coreUnavailable (survives!) -> inspect #2 completes -> owner finishes!
  fakeNow += 10000;
  await coord.tick(run.id);
  assert.equal(seatSubmits, 3);

  await coord.tick(run.id); // inspectSeat #1 throws coreUnavailable -> stays running
  detail = coord.run({ id: run.id });
  assert.equal(detail.state, 'running');
  assert.equal(detail.visits[0].seats[0].state, 'running');

  await coord.tick(run.id); // inspectSeat #2 completes -> owner turn #2 finishes run
  detail = coord.run({ id: run.id });
  assert.equal(detail.state, 'completed');
  assert.equal(detail.result, 'all done');
});
