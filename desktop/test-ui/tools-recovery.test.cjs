'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDeskController } = require('../renderer/state.js');
const { CoreManager } = require('../src/service/manager.cjs');

function makeBridge({ toolsListImpl, serviceStatusImpl, restoredLayout = null } = {}) {
  let toolsListener = null;
  const bridge = {
    version: 1,
    providers: {
      list: async () => ({ ok: true, value: { items: [] } }),
      check: async () => ({ ok: true, value: {} })
    },
    sessions: {
      list: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      get: async () => ({ ok: true, value: { items: [], nextBefore: null } }),
      create: async () => ({ ok: true, value: {} }),
      send: async () => ({ ok: true, value: {} }),
      onChange: () => () => {}
    },
    service: {
      status: serviceStatusImpl || (async () => ({ ok: true, value: { core: 'offline' } }))
    },
    workspace: {
      restoreLayout: async () => ({ ok: true, value: restoredLayout }),
      rememberLayout: async () => ({ ok: true, value: {} })
    },
    tools: {
      list: toolsListImpl,
      call: async ({ name }) => {
        if (name === 'plugins.list') return { ok: true, value: { items: [] } };
        if (name === 'flows.list') return { ok: true, value: { items: [] } };
        if (name === 'flows.runs') return { ok: true, value: { items: [] } };
        return { ok: true, value: {} };
      },
      onEvent: (fn) => {
        toolsListener = fn;
        return () => { toolsListener = null; };
      }
    }
  };
  return { bridge, emitToolsEvent: (ev) => toolsListener && toolsListener(ev) };
}

test('startup tools.list failure retries automatically and restores hasFlowsFeature + preserves flows tab', async () => {
  let calls = 0;
  const { bridge } = makeBridge({
    restoredLayout: {
      v: 1,
      activeTabId: 'flows',
      tabs: [{ id: 'workbench', kind: 'workbench' }, { id: 'flows', kind: 'flows' }]
    },
    toolsListImpl: async () => {
      calls++;
      if (calls === 1) return { ok: false, error: { code: 'coreUnavailable', message: 'starting' } };
      return {
        ok: true,
        value: {
          tools: [
            { name: 'flows.list' },
            { name: 'flows.save' },
            { name: 'plugins.list' }
          ]
        }
      };
    }
  });

  const ctrl = createDeskController({
    bridge,
    toolsRetryDelaysMs: [25, 50]
  });
  try {
    await ctrl.init();
    const snap1 = ctrl.getSnapshot();
    assert.equal(calls, 1);
    assert.equal(snap1.hasFlowsFeature, false, 'before retry succeeds, feature not yet confirmed');
    assert.ok(snap1.tabs.some(t => t.kind === 'flows'), 'transient startup failure must not drop restored flows tab');

    await new Promise(r => setTimeout(r, 90));
    const snap2 = ctrl.getSnapshot();
    assert.equal(calls, 2, 'loadTools should automatically retry after transient coreUnavailable');
    assert.equal(snap2.hasFlowsFeature, true, 'flows sidebar button should appear once core comes online');
    assert.equal(snap2.hasPluginsFeature, true, 'plugins sidebar button should appear once core comes online');
  } finally {
    ctrl.destroy();
  }
});

test('service.status online recovers tools.list immediately even without scheduled retries', async () => {
  let coreOnline = false;
  let calls = 0;
  const { bridge } = makeBridge({
    serviceStatusImpl: async () => ({
      ok: true,
      value: { core: coreOnline ? 'online' : 'offline' }
    }),
    toolsListImpl: async () => {
      calls++;
      if (!coreOnline) return { ok: false, error: { code: 'coreUnavailable' } };
      return {
        ok: true,
        value: { tools: [{ name: 'flows.list' }, { name: 'flows.save' }] }
      };
    }
  });

  const ctrl = createDeskController({
    bridge,
    toolsRetryDelaysMs: []
  });
  try {
    await ctrl.init();
    assert.equal(ctrl.getSnapshot().hasFlowsFeature, false);
    assert.equal(calls, 1);

    coreOnline = true;
    await ctrl.loadServiceStatus({ silent: true });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(calls, 2);
    assert.equal(ctrl.getSnapshot().hasFlowsFeature, true);
  } finally {
    ctrl.destroy();
  }
});

test('legacy host returning empty tools array does not retry and keeps flows hidden', async () => {
  let calls = 0;
  const { bridge } = makeBridge({
    restoredLayout: {
      v: 1,
      activeTabId: 'flows',
      tabs: [{ id: 'workbench', kind: 'workbench' }, { id: 'flows', kind: 'flows' }]
    },
    toolsListImpl: async () => {
      calls++;
      return { ok: true, value: { tools: [] } };
    }
  });

  const ctrl = createDeskController({
    bridge,
    toolsRetryDelaysMs: [20, 20]
  });
  try {
    await ctrl.init();
    await new Promise(r => setTimeout(r, 80));
    assert.equal(calls, 1, 'confirmed empty tools list must not spin retries');
    const snap = ctrl.getSnapshot();
    assert.equal(snap.hasFlowsFeature, false);
    assert.ok(!snap.tabs.some(t => t.kind === 'flows'), 'legacy host without flows drops flows tab');
  } finally {
    ctrl.destroy();
  }
});

test('CoreManager defaults launchTimeoutMs to 25000ms and respects override', () => {
  const mDefault = new CoreManager({ connect: async () => null, launch: async () => {} });
  assert.equal(mDefault.launchTimeoutMs, 25000);
  const mCustom = new CoreManager({ connect: async () => null, launch: async () => {}, launchTimeoutMs: 12000 });
  assert.equal(mCustom.launchTimeoutMs, 12000);
});
