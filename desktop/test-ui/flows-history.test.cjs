'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDeskController } = require('../renderer/state.js');

const ok = value => ({ ok: true, value });
const run = id => ({ id, state: 'completed' });
const page = (ids, nextCursor = null) => ok({ items: ids.map(run), nextCursor });
const tick = () => new Promise(resolve => setImmediate(resolve));

async function setup(t, list, detail = id => ok(run(id))) {
  const { makeMock } = await import('../ui-contract/mock.mjs');
  const bridge = {
    ...makeMock({ delay: 0, scenario: 'normal' }),
    tools: {
      list: async () => ok({ tools: [] }),
      onEvent: () => () => {},
      call: async ({ name, input }) => {
        if (name === 'flows.get') return ok({ id: input.id, graph: {} });
        if (name === 'flows.run') return detail(input.id);
        if (name === 'flows.runs') return list(input);
        return ok({});
      }
    }
  };
  const ctrl = createDeskController({ bridge });
  t.after(() => ctrl.destroy());
  await ctrl.init();
  await ctrl.selectFlowTemplate('A');
  await tick();
  return ctrl;
}

test('history keeps the oldest selection and tail cursor across concurrent live refreshes', async t => {
  let head = page(['6', '5'], 'p2');
  const pending = Promise.withResolvers();
  const calls = [];
  const ctrl = await setup(t, ({ templateId, cursor }) => {
    calls.push([templateId, cursor]);
    if (cursor === 'p2') return pending.promise;
    if (cursor === 'p3') return page(['2', '1']);
    return head;
  });
  const more = () => ctrl.loadFlowRuns({ more: true });
  const loading = more();
  await more();
  head = page(['7', '6'], 'new');
  await ctrl.loadFlowRuns({ silent: true });
  pending.resolve(page(['5', '4', '3'], 'p3'));
  await loading;
  await more();
  await ctrl.selectFlowRun('1');
  await ctrl.loadFlowRuns({ silent: true });
  await tick();
  await more();
  const snap = ctrl.getSnapshot();
  assert.deepEqual(snap.flowsRuns.map(r => r.id), ['7','6','5','4','3','2','1']);
  assert.equal(snap.flowsActiveRunId, '1');
  assert.equal(snap.flowsActiveRun.id, '1');
  assert.equal(snap.flowsRunsCursor, null);
  assert.deepEqual(calls, [undefined, 'p2', undefined, 'p3', undefined].map(c => ['A', c]));
});

test('a full page of new runs leaves no gap and refreshes the selected older status', async t => {
  let live = false;
  const ctrl = await setup(t, ({ cursor }) => {
    if (!live) return page(['3', '2'], 'tail');
    if (cursor === 'tail') return page(['1']);
    if (cursor === 'middle') return page(['4', '3'], 'overlap');
    return page(['6', '5'], 'middle');
  }, id => ok({ id, state: live ? 'completed' : 'running' }));
  await ctrl.selectFlowRun('2');
  live = true;
  await ctrl.loadFlowRuns({ silent: true });
  await tick();
  await ctrl.loadFlowRuns({ more: true });
  const snap = ctrl.getSnapshot();
  assert.deepEqual(snap.flowsRuns, ['6', '5', '4', '3', '2', '1'].map(run));
  assert.deepEqual(snap.flowsActiveRun, run('2'));
});

test('switching templates invalidates pending history, head and detail requests', async t => {
  const late = Promise.withResolvers();
  let defer = false;
  const ctrl = await setup(t, ({ templateId }) => templateId === 'B' ? page(['b']) :
    defer ? late.promise : page(['a', 'old'], 'next'), id => id === 'old' ? late.promise : ok(run(id)));
  defer = true;
  const pending = [ctrl.selectFlowRun('old'), ctrl.loadFlowRuns({ more: true }), ctrl.loadFlowRuns()];
  await ctrl.selectFlowTemplate('B');
  late.resolve(page(['stale'], 'stale'));
  await Promise.all(pending);
  await tick();
  const snap = ctrl.getSnapshot();
  assert.deepEqual(snap.flowsRuns, [run('b')]);
  assert.equal(snap.flowsActiveRun.id, 'b');
  assert.equal(snap.flowsMoreLoading, false);
  assert.equal(snap.flowsRunsCursor, null);
  ctrl.createBlankFlowTemplate();
  assert.deepEqual(ctrl.getSnapshot().flowsRuns, []);
});

test('legacy hosts keep all returned runs without a cursor', async t => {
  const items = Array.from({ length: 83 }, (_, i) => run(String(i)));
  const ctrl = await setup(t, () => ok({ items }));
  assert.deepEqual(ctrl.getSnapshot().flowsRuns, items);
  assert.equal(ctrl.getSnapshot().flowsRunsCursor, null);
});

test('first page and history failures can retry without losing the cursor or selection', async t => {
  let attempt = 0;
  const ctrl = await setup(t, ({ cursor }) => {
    if (++attempt === 1) return { ok: false, error: { message: 'offline' } };
    if (!cursor) return page(['a'], 'older');
    if (attempt === 3) throw new Error('offline');
    return page(['b']);
  });
  assert.ok(ctrl.getSnapshot().flowsRunsError);
  await ctrl.loadFlowRuns();
  await ctrl.loadFlowRuns({ more: true });
  assert.ok(ctrl.getSnapshot().flowsRunsError);
  assert.equal(ctrl.getSnapshot().flowsRunsCursor, 'older');
  assert.equal(ctrl.getSnapshot().flowsActiveRunId, 'a');
  await ctrl.loadFlowRuns({ more: true });
  assert.deepEqual(ctrl.getSnapshot().flowsRuns, [run('a'), run('b')]);
  assert.equal(ctrl.getSnapshot().flowsRunsError, null);
});
