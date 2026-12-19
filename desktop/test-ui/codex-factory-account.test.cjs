'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const fmt = require('../renderer/format.js');
const { createDeskController, detectCapabilities } = require('../renderer/state.js');

const ok = value => ({ ok: true, value });

function makeFactoryBridge({
  initialFactory = {
    accountId: 'personal',
    expected: 'fexp_1',
    items: [
      { id: 'personal', label: '个人主号' },
      { id: 'work', label: '工作副号' }
    ],
    running: false,
    applied: 2,
    waiting: 0,
    pinned: 1,
    failed: 0,
    errors: [],
    updatedAt: 1700000000000
  },
  factoryStatusHandler = null,
  switchFactoryHandler = null,
  sessionBinding = {
    accountId: 'personal',
    expected: 'sexp_1',
    canSwitch: true,
    follow: true,
    factoryAccountId: 'personal',
    items: [
      { id: 'personal', label: '个人主号' },
      { id: 'work', label: '工作副号' }
    ]
  },
  employeeBinding = {
    accountId: 'personal',
    expected: 'eexp_1',
    canSwitch: true,
    follow: false,
    factoryAccountId: null,
    items: [
      { id: 'personal', label: '个人主号' },
      { id: 'work', label: '工作副号' }
    ]
  },
  setFollowHandler = null
} = {}) {
  let defaultId = 'personal';
  let factoryState = { ...initialFactory, items: initialFactory.items.map(x => ({ ...x })), errors: initialFactory.errors.map(x => ({ ...x })) };
  let sBind = { ...sessionBinding, items: sessionBinding.items.map(x => ({ ...x })) };
  let eBind = { ...employeeBinding, items: employeeBinding.items.map(x => ({ ...x })) };

  const calls = {
    profiles: 0,
    setDefault: [],
    factoryStatus: 0,
    switchFactory: [],
    binding: [],
    switch: [],
    setFollow: []
  };

  const bridge = {
    version: 1,
    providers: {
      list: async () => ok([{ id: 'codex', name: 'Codex', found: true, adapter: 'chat', ok: true }]),
      check: async () => ok({ ok: true }),
      models: async () => ok({ items: [{ id: 'gpt-5.4', label: 'gpt-5.4' }], allowCustom: true, defaultModel: 'gpt-5.4', effortLevels: ['medium'] })
    },
    sessions: {
      list: async () => ok({
        items: [{ id: 's-codex', providerId: 'codex', title: '普通会话', updatedAt: Date.now(), codexAccount: sBind.accountId }]
      }),
      get: async ({ id }) => ok({
        session: { id, providerId: 'codex', title: '普通会话', updatedAt: Date.now(), codexAccount: sBind.accountId },
        turns: []
      }),
      create: async () => ok({ id: 's-new', providerId: 'codex', title: '新会话', updatedAt: Date.now() }),
      send: async () => ok({}),
      onChange: () => () => {}
    },
    library: {
      list: async () => ok({
        items: [{ id: 'emp-codex', title: '豹拉', providerId: 'codex', updatedAt: Date.now() }],
        source: { connected: true, id: 'local', label: '本机工厂' }
      }),
      get: async ({ id }) => ok({
        session: { id, title: '豹拉', providerId: 'codex', updatedAt: Date.now() },
        messages: []
      }),
      talk: async () => ok({})
    },
    accounts: {
      profiles: async () => {
        calls.profiles++;
        return ok({
          items: [
            { id: 'personal', label: '个人主号' },
            { id: 'work', label: '工作副号' }
          ],
          defaultId
        });
      },
      setDefault: async ({ id }) => {
        calls.setDefault.push(id);
        defaultId = id;
        return ok({
          items: [
            { id: 'personal', label: '个人主号' },
            { id: 'work', label: '工作副号' }
          ],
          defaultId
        });
      },
      profileQuota: async () => ok({ state: 'available', windows: [{ label: '5 小时', remaining: 80, resetAt: null }] }),
      factoryStatus: async () => {
        calls.factoryStatus++;
        if (typeof factoryStatusHandler === 'function') {
          return factoryStatusHandler({ calls, factoryState, setFactoryState: s => { factoryState = s; }, setDefaultId: d => { defaultId = d; } });
        }
        return ok({ ...factoryState, items: factoryState.items.map(x => ({ ...x })), errors: factoryState.errors.map(x => ({ ...x })) });
      },
      switchFactory: async payload => {
        calls.switchFactory.push(payload);
        if (typeof switchFactoryHandler === 'function') {
          return switchFactoryHandler(payload, { calls, factoryState, setFactoryState: s => { factoryState = s; }, setDefaultId: d => { defaultId = d; } });
        }
        defaultId = payload.accountId;
        factoryState = {
          ...factoryState,
          accountId: payload.accountId,
          expected: payload.expected + ':next',
          running: true,
          applied: 1,
          waiting: 1,
          pinned: 1,
          failed: 0,
          errors: [],
          updatedAt: Date.now()
        };
        return ok({ ...factoryState });
      },
      binding: async payload => {
        calls.binding.push(payload);
        const cur = payload.kind === 'employee' ? eBind : sBind;
        return ok({ ...cur, items: cur.items.map(x => ({ ...x })) });
      },
      switch: async payload => {
        calls.switch.push(payload);
        const target = payload.kind === 'employee' ? eBind : sBind;
        const next = {
          ...target,
          accountId: payload.accountId,
          expected: payload.expected + ':sw',
          follow: false
        };
        if (payload.kind === 'employee') eBind = next;
        else sBind = next;
        return ok({ ...next, items: next.items.map(x => ({ ...x })) });
      },
      setFollow: async payload => {
        calls.setFollow.push(payload);
        if (typeof setFollowHandler === 'function') {
          return setFollowHandler(payload, { sBind, eBind });
        }
        const target = payload.kind === 'employee' ? eBind : sBind;
        const next = {
          ...target,
          expected: payload.expected + ':fl',
          follow: payload.follow,
          accountId: (payload.follow && target.factoryAccountId) ? target.factoryAccountId : target.accountId
        };
        if (payload.kind === 'employee') eBind = next;
        else sBind = next;
        return ok({ ...next, items: next.items.map(x => ({ ...x })) });
      }
    }
  };

  return { bridge, calls, getDefaultId: () => defaultId };
}

test('normalizeCodexFactoryStatus and normalizeCodexAccountBinding preserve opaque expected and follow fields', () => {
  const st = fmt.normalizeCodexFactoryStatus({
    accountId: ' work ',
    expected: ' f-tok/== ',
    items: [
      { id: 'personal', label: '个人主号' },
      { id: 'personal', label: '重复' },
      { id: 'work', label: '' }
    ],
    running: true,
    applied: 3,
    waiting: 2,
    pinned: 1,
    failed: 1,
    errors: [{ label: '豹冲', reason: '任务繁忙' }, { label: '', reason: '' }],
    updatedAt: 1700000001234
  });
  assert.deepEqual(st, {
    accountId: 'work',
    expected: ' f-tok/== ',
    items: [
      { id: 'personal', label: '个人主号' },
      { id: 'work', label: 'work' }
    ],
    running: true,
    applied: 3,
    waiting: 2,
    pinned: 1,
    failed: 1,
    errors: [{ label: '豹冲', reason: '任务繁忙' }],
    updatedAt: 1700000001234
  });

  const bind = fmt.normalizeCodexAccountBinding({
    accountId: 'personal',
    expected: 'b-tok',
    canSwitch: true,
    follow: true,
    factoryAccountId: ' work ',
    items: [{ id: 'personal', label: '个人主号' }, { id: 'work', label: '工作副号' }]
  });
  assert.equal(bind.follow, true);
  assert.equal(bind.factoryAccountId, 'work');

  const bindNullFactory = fmt.normalizeCodexAccountBinding({
    accountId: 'personal',
    expected: 'b-tok-2',
    canSwitch: true,
    follow: true,
    factoryAccountId: null,
    items: [{ id: 'personal', label: '个人主号' }]
  });
  assert.equal(bindNullFactory.follow, true);
  assert.equal(bindNullFactory.factoryAccountId, null);
});

test('detectCapabilities gates codexFactorySwitch and codexAccountFollow independently', () => {
  const base = {
    version: 1,
    providers: { list: () => {}, check: () => {} },
    sessions: { list: () => {}, get: () => {}, create: () => {}, send: () => {}, onChange: () => () => {} }
  };
  assert.equal(detectCapabilities({ ...base, accounts: { factoryStatus: () => {} } }).codexFactorySwitch, false);
  assert.equal(detectCapabilities({ ...base, accounts: { factoryStatus: () => {}, switchFactory: () => {} } }).codexFactorySwitch, true);
  assert.equal(detectCapabilities({ ...base, accounts: { binding: () => {}, switch: () => {} } }).codexAccountFollow, false);
  assert.equal(detectCapabilities({ ...base, accounts: { binding: () => {}, switch: () => {}, setFollow: () => {} } }).codexAccountFollow, true);
});

test('switchCodexFactory refreshes profiles, clears stale item bindings, allows same-target retry, and polls ONLY while visible on settings and running', async () => {
  let visible = true;
  let pollTicks = 0;
  const { bridge, calls } = makeFactoryBridge({
    factoryStatusHandler: ({ factoryState, setFactoryState }) => {
      if (factoryState.running) {
        pollTicks++;
        if (pollTicks >= 2) {
          const done = {
            ...factoryState,
            expected: 'fexp_done',
            running: false,
            applied: 2,
            waiting: 0,
            failed: 1,
            errors: [{ label: '豹冲', reason: '离线' }]
          };
          setFactoryState(done);
          return ok(done);
        }
      }
      return ok(factoryState);
    }
  });

  const ctrl = createDeskController({
    bridge,
    isVisible: () => visible,
    factoryAccountPoll: { firstMs: 25, delayMs: 25 }
  });
  try {
    await ctrl.init();
    // Seed single-item binding cache before factory switch
    await ctrl.loadCodexAccountBinding('session', 's-codex');
    assert.ok(ctrl.getSnapshot().codexAccountBindings['session:s-codex']);

    // Open Settings -> loads initial factoryStatus
    ctrl.openSettingsTab();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(calls.factoryStatus, 1);
    const profilesBefore = calls.profiles;

    // Trigger switchFactory -> immediately returns running:true, refreshes profiles, clears stale bindings
    const sw = await ctrl.switchCodexFactory({ accountId: 'work', expected: 'fexp_1' });
    assert.equal(sw.ok, true);
    assert.equal(sw.value.running, true);
    assert.equal(ctrl.getSnapshot().codexAccountBindings['session:s-codex'], undefined, 'stale binding cache must be cleared after switchFactory');
    assert.ok(calls.profiles > profilesBefore, 'profiles must refresh after switchFactory');

    // Wait for polling while visible on Settings tab -> finishes running:false and stops polling
    await new Promise(r => setTimeout(r, 120));
    const snapDone = ctrl.getSnapshot();
    assert.equal(snapDone.codexFactoryStatus.running, false);
    assert.equal(snapDone.codexFactoryStatus.failed, 1);
    const countAfterDone = calls.factoryStatus;
    await new Promise(r => setTimeout(r, 80));
    assert.equal(calls.factoryStatus, countAfterDone, 'must stop polling once running becomes false');

    // Allow resubmitting SAME accountId ('work') for retry!
    const retryRes = await ctrl.switchCodexFactory({ accountId: 'work', expected: snapDone.codexFactoryStatus.expected });
    assert.equal(retryRes.ok, true);
    assert.equal(calls.switchFactory.length, 2);
    assert.equal(calls.switchFactory[1].accountId, 'work');

    // Leave Settings tab -> must NOT poll while running on non-settings view
    ctrl.openWorkbench();
    const countOnLeave = calls.factoryStatus;
    await new Promise(r => setTimeout(r, 90));
    assert.equal(calls.factoryStatus, countOnLeave, 'must NOT poll factoryStatus when Settings tab is not active');

    // Return to Settings tab, then hide window -> must NOT poll when hidden
    visible = false;
    ctrl.openSettingsTab();
    await new Promise(r => setTimeout(r, 30));
    const countWhileHidden = calls.factoryStatus;
    await new Promise(r => setTimeout(r, 90));
    assert.equal(calls.factoryStatus, countWhileHidden, 'must NOT poll factoryStatus when window is hidden');
  } finally {
    ctrl.destroy();
  }
});

test('setCodexAccountFollow toggles follow/pin, syncs idle session immediately when factory target exists, and updates policy only when factory target is null', async () => {
  const { bridge, calls, getDefaultId } = makeFactoryBridge({
    sessionBinding: {
      accountId: 'personal',
      expected: 'sexp_1',
      canSwitch: true,
      follow: false,
      factoryAccountId: 'work',
      items: [
        { id: 'personal', label: '个人主号' },
        { id: 'work', label: '工作副号' }
      ]
    },
    employeeBinding: {
      accountId: 'personal',
      expected: 'eexp_1',
      canSwitch: true,
      follow: false,
      factoryAccountId: null,
      items: [
        { id: 'personal', label: '个人主号' },
        { id: 'work', label: '工作副号' }
      ]
    }
  });

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    await ctrl.selectSession('s-codex');
    await ctrl.loadCodexAccountBinding('session', 's-codex');

    // Re-enable follow on idle session with factory target 'work' -> switches immediately to 'work' & syncs session metadata
    const resSession = await ctrl.setCodexAccountFollow({
      kind: 'session',
      id: 's-codex',
      expected: 'sexp_1',
      follow: true
    });
    assert.equal(resSession.ok, true);
    assert.equal(resSession.value.follow, true);
    assert.equal(resSession.value.accountId, 'work');
    assert.equal(ctrl.getSnapshot().activeSession.codexAccount, 'work');
    assert.equal(calls.setDefault.length, 0);
    assert.equal(getDefaultId(), 'personal');

    // Manual switch automatically pins (follow=false)
    const swRes = await ctrl.switchCodexAccount({
      kind: 'session',
      id: 's-codex',
      accountId: 'personal',
      expected: resSession.value.expected
    });
    assert.equal(swRes.ok, true);
    assert.equal(swRes.value.follow, false);
    assert.equal(ctrl.getSnapshot().codexAccountBindings['session:s-codex'].data.follow, false);

    // Employee with factoryAccountId=null -> setFollow(true) updates policy only, keeps current account
    await ctrl.loadCodexAccountBinding('employee', 'emp-codex');
    const resEmp = await ctrl.setCodexAccountFollow({
      kind: 'employee',
      id: 'emp-codex',
      expected: 'eexp_1',
      follow: true
    });
    assert.equal(resEmp.ok, true);
    assert.equal(resEmp.value.follow, true);
    assert.equal(resEmp.value.accountId, 'personal');
    assert.ok(ctrl.getSnapshot().codexAccountBindings['employee:emp-codex'].notice.includes('全厂暂未指定'));
  } finally {
    ctrl.destroy();
  }
});

test('legacy host without factoryStatus/switchFactory/setFollow degrades cleanly', async () => {
  const { bridge } = makeFactoryBridge();
  delete bridge.accounts.factoryStatus;
  delete bridge.accounts.switchFactory;
  delete bridge.accounts.setFollow;

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    assert.equal(ctrl.getSnapshot().capabilities.codexFactorySwitch, false);
    assert.equal(ctrl.getSnapshot().capabilities.codexAccountFollow, false);

    assert.equal(await ctrl.loadCodexFactoryStatus(), null);
    const sw = await ctrl.switchCodexFactory({ accountId: 'work', expected: 'x' });
    assert.equal(sw.ok, false);
    assert.equal(sw.error.code, 'unsupported');

    const fl = await ctrl.setCodexAccountFollow({ kind: 'session', id: 's-codex', expected: 'x', follow: true });
    assert.equal(fl.ok, false);
    assert.equal(fl.error.code, 'unsupported');
  } finally {
    ctrl.destroy();
  }
});
