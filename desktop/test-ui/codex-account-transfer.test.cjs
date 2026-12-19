'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const fmt = require('../renderer/format.js');
const { createDeskController, detectCapabilities } = require('../renderer/state.js');

const ok = value => ({ ok: true, value });

function makeTransferBridge({
  sessionBindings = {},
  employeeBindings = {},
  switchHandlers = {},
  quotas = {}
} = {}) {
  const calls = {
    binding: [],
    switch: [],
    setDefault: [],
    profileQuota: [],
    sessionSend: 0,
    libraryTalk: 0
  };
  let defaultId = 'personal';
  const profiles = [
    { id: 'personal', label: '个人主号' },
    { id: 'work', label: '工作副号' }
  ];

  const bridge = {
    version: 1,
    providers: {
      list: async () => ok([
        { id: 'codex', name: 'Codex', found: true, adapter: 'chat', ok: true },
        { id: 'claude', name: 'Claude Code', found: true, adapter: 'chat', ok: true }
      ]),
      check: async () => ok({ ok: true }),
      models: async ({ id }) => ok({
        items: id === 'codex'
          ? [{ id: 'gpt-5.4', label: 'gpt-5.4', effortLevels: ['low', 'medium', 'high'], defaultEffort: 'medium' }]
          : [{ id: 'claude-sonnet', label: 'Claude Sonnet' }],
        allowCustom: true,
        defaultModel: id === 'codex' ? 'gpt-5.4' : '',
        effortLevels: id === 'codex' ? ['low', 'medium', 'high'] : []
      })
    },
    sessions: {
      list: async () => ok({
        items: [
          { id: 's-codex', providerId: 'codex', title: '普通 Codex 会话', updatedAt: Date.now(), codexAccount: 'personal' }
        ]
      }),
      get: async ({ id }) => ok({
        session: { id, providerId: 'codex', title: '普通 Codex 会话', updatedAt: Date.now(), codexAccount: 'personal' },
        turns: [{ id: 't1', role: 'user', text: '历史消息' }]
      }),
      create: async () => ok({ id: 's-new', providerId: 'codex', title: '新会话', updatedAt: Date.now() }),
      send: async () => {
        calls.sessionSend++;
        return ok({});
      },
      onChange: () => () => {}
    },
    library: {
      list: async () => ok({
        items: [
          {
            id: 'emp-codex',
            title: '豹拉',
            providerId: 'codex',
            updatedAt: Date.now()
          }
        ]
      }),
      get: async ({ id }) => ok({
        session: {
          id,
          title: '豹拉',
          providerId: 'codex',
          updatedAt: Date.now()
        },
        messages: [{ id: 'lt1', role: 'user', text: '员工历史', createdAt: Date.now() }]
      }),
      talk: async () => {
        calls.libraryTalk++;
        return ok({});
      }
    },
    accounts: {
      profiles: async () => ok({ items: profiles.map(x => ({ ...x })), defaultId }),
      setDefault: async ({ id }) => {
        calls.setDefault.push(id);
        defaultId = id;
        return ok({ items: profiles.map(x => ({ ...x })), defaultId });
      },
      profileQuota: async ({ id }) => {
        calls.profileQuota.push(id);
        return ok(quotas[id] || {
          state: 'available',
          windows: [{ label: '5 小时', remaining: 75, resetAt: null }]
        });
      },
      binding: async payload => {
        calls.binding.push(payload);
        const map = payload.kind === 'employee' ? employeeBindings : sessionBindings;
        const entry = map[payload.id];
        if (typeof entry === 'function') return entry(payload);
        if (entry) return ok(entry);
        return { ok: false, error: { code: 'notFound', message: '未找到绑定信息' } };
      },
      switch: async payload => {
        calls.switch.push(payload);
        const key = `${payload.kind}:${payload.id}`;
        if (typeof switchHandlers[key] === 'function') {
          return switchHandlers[key](payload);
        }
        return ok({
          accountId: payload.accountId,
          expected: `${payload.expected}:next`,
          canSwitch: true,
          items: profiles.map(x => ({ ...x }))
        });
      }
    }
  };

  return { bridge, calls, getDefaultId: () => defaultId };
}

test('normalizeCodexAccountBinding preserves opaque expected string and deduplicates items', () => {
  const norm = fmt.normalizeCodexAccountBinding({
    accountId: ' personal ',
    expected: ' opaque-v1:abc/== ',
    canSwitch: false,
    reason: '当前有运行中的回合',
    items: [
      { id: 'personal', label: '个人主号' },
      { id: 'personal', label: '重复忽略' },
      { id: 'work', label: '' },
      { id: '', label: '无效项' }
    ]
  });
  assert.deepEqual(norm, {
    accountId: 'personal',
    expected: ' opaque-v1:abc/== ',
    canSwitch: false,
    reason: '当前有运行中的回合',
    items: [
      { id: 'personal', label: '个人主号' },
      { id: 'work', label: 'work' }
    ]
  });
});

test('detectCapabilities requires both accounts.binding and accounts.switch for codexAccountSwitch', () => {
  const base = {
    version: 1,
    providers: { list: () => {}, check: () => {} },
    sessions: { list: () => {}, get: () => {}, create: () => {}, send: () => {}, onChange: () => () => {} }
  };
  assert.equal(detectCapabilities({ ...base, accounts: { binding: () => {} } }).codexAccountSwitch, false);
  assert.equal(detectCapabilities({ ...base, accounts: { switch: () => {} } }).codexAccountSwitch, false);
  assert.equal(detectCapabilities({ ...base, accounts: { binding: () => {}, switch: () => {} } }).codexAccountSwitch, true);
});

test('loadCodexAccountBinding is strictly on-demand and switchCodexAccount preserves global default and never resends', async () => {
  const { bridge, calls, getDefaultId } = makeTransferBridge({
    sessionBindings: {
      's-codex': {
        accountId: 'personal',
        expected: 'tok-session-1',
        canSwitch: true,
        items: [
          { id: 'personal', label: '个人主号' },
          { id: 'work', label: '工作副号' }
        ]
      }
    },
    employeeBindings: {
      'emp-codex': {
        accountId: 'personal',
        expected: 'tok-emp-1',
        canSwitch: true,
        items: [
          { id: 'personal', label: '个人主号' },
          { id: 'work', label: '工作副号' }
        ]
      }
    }
  });

  const ctrl = createDeskController({ bridge });
  await ctrl.init();
  await ctrl.loadCodexProfiles();
  await ctrl.selectSession('s-codex');
  await ctrl.selectLibrarySession('emp-codex');

  // Strictly on-demand: neither init nor selectSession nor openLibraryEmployee queries binding
  assert.deepEqual(calls.binding, []);

  // Load session binding on demand
  const sb = await ctrl.loadCodexAccountBinding('session', 's-codex');
  assert.equal(sb.ok, true);
  assert.equal(sb.value.expected, 'tok-session-1');
  assert.deepEqual(calls.binding, [{ kind: 'session', id: 's-codex' }]);

  // Switch session account -> exact expected passed, session metadata synced, global default untouched, zero resend
  const swSession = await ctrl.switchCodexAccount({
    kind: 'session',
    id: 's-codex',
    accountId: 'work',
    expected: sb.value.expected
  });
  assert.equal(swSession.ok, true);
  assert.deepEqual(calls.switch[0], {
    kind: 'session',
    id: 's-codex',
    accountId: 'work',
    expected: 'tok-session-1'
  });
  let snap = ctrl.getSnapshot();
  assert.equal(snap.codexAccountBindings['session:s-codex'].data.accountId, 'work');
  assert.equal(snap.codexAccountBindings['session:s-codex'].data.expected, 'tok-session-1:next');
  assert.equal(snap.sessions.find(s => s.id === 's-codex').codexAccount, 'work');
  assert.equal(snap.codexProfiles.defaultId, 'personal');
  assert.equal(getDefaultId(), 'personal');
  assert.deepEqual(calls.setDefault, []);
  assert.equal(calls.sessionSend, 0);

  // Load & switch employee binding
  const eb = await ctrl.loadCodexAccountBinding('employee', 'emp-codex');
  assert.equal(eb.ok, true);
  const swEmp = await ctrl.switchCodexAccount({
    kind: 'employee',
    id: 'emp-codex',
    accountId: 'work',
    expected: eb.value.expected
  });
  assert.equal(swEmp.ok, true);
  assert.deepEqual(calls.switch[1], {
    kind: 'employee',
    id: 'emp-codex',
    accountId: 'work',
    expected: 'tok-emp-1'
  });
  snap = ctrl.getSnapshot();
  assert.equal(snap.codexAccountBindings['employee:emp-codex'].data.accountId, 'work');
  assert.equal(calls.libraryTalk, 0);
  assert.deepEqual(calls.setDefault, []);
});

test('switchCodexAccount surfaces busy/conflict error without auto-retry and keeps previous binding intact', async () => {
  const { bridge, calls } = makeTransferBridge({
    employeeBindings: {
      'emp-codex': {
        accountId: 'personal',
        expected: 'tok-emp-busy',
        canSwitch: true,
        items: [
          { id: 'personal', label: '个人主号' },
          { id: 'work', label: '工作副号' }
        ]
      }
    },
    switchHandlers: {
      'employee:emp-codex': async () => ({
        ok: false,
        error: { code: 'busy', message: '员工正在执行任务，无法切号' }
      })
    }
  });

  const ctrl = createDeskController({ bridge });
  await ctrl.init();
  await ctrl.loadCodexAccountBinding('employee', 'emp-codex');

  const res = await ctrl.switchCodexAccount({
    kind: 'employee',
    id: 'emp-codex',
    accountId: 'work',
    expected: 'tok-emp-busy'
  });
  assert.equal(res.ok, false);
  assert.equal(calls.switch.length, 1, 'must NEVER auto-retry switch on busy error');
  const entry = ctrl.getSnapshot().codexAccountBindings['employee:emp-codex'];
  assert.equal(entry.data.accountId, 'personal');
  assert.equal(entry.data.expected, 'tok-emp-busy');
  assert.ok(entry.error && entry.error.message.includes('员工正在执行任务'));
});

test('stale binding response is discarded and factory source switch clears only employee bindings', async () => {
  let resolveFirst;
  let callIndex = 0;
  const { bridge } = makeTransferBridge({
    sessionBindings: {
      's-codex': () => {
        callIndex++;
        if (callIndex === 1) {
          return new Promise(resolve => { resolveFirst = resolve; });
        }
        return Promise.resolve(ok({
          accountId: 'work',
          expected: 'fresh-tok',
          canSwitch: true,
          items: [{ id: 'personal', label: '个人主号' }, { id: 'work', label: '工作副号' }]
        }));
      }
    },
    employeeBindings: {
      'emp-codex': {
        accountId: 'personal',
        expected: 'emp-tok-1',
        canSwitch: true,
        items: [{ id: 'personal', label: '个人主号' }, { id: 'work', label: '工作副号' }]
      }
    }
  });

  let sourceId = 'src-1';
  bridge.library.list = async () => ok({
    items: [{ id: 'emp-codex', title: '豹拉', providerId: 'codex', updatedAt: Date.now() }],
    source: { connected: true, id: sourceId, label: sourceId }
  });
  bridge.library.chooseSource = async () => {
    sourceId = 'src-2';
    return ok({ changed: true, source: { connected: true, id: sourceId, label: sourceId } });
  };

  const ctrl = createDeskController({ bridge });
  await ctrl.init();

  const p1 = ctrl.loadCodexAccountBinding('session', 's-codex');
  const p2 = ctrl.loadCodexAccountBinding('session', 's-codex');
  await p2;
  resolveFirst(ok({
    accountId: 'personal',
    expected: 'stale-tok',
    canSwitch: true,
    items: [{ id: 'personal', label: '个人主号' }]
  }));
  await p1;

  assert.equal(ctrl.getSnapshot().codexAccountBindings['session:s-codex'].data.expected, 'fresh-tok');

  await ctrl.loadCodexAccountBinding('employee', 'emp-codex');
  assert.ok(ctrl.getSnapshot().codexAccountBindings['employee:emp-codex']);

  await ctrl.chooseLibrarySource();
  assert.equal(ctrl.getSnapshot().codexAccountBindings['employee:emp-codex'], undefined);
  assert.equal(ctrl.getSnapshot().codexAccountBindings['session:s-codex'].data.expected, 'fresh-tok');
});

test('legacy host without accounts.binding/switch degrades cleanly without throwing', async () => {
  const { bridge } = makeTransferBridge();
  delete bridge.accounts.binding;
  delete bridge.accounts.switch;

  const ctrl = createDeskController({ bridge });
  await ctrl.init();
  assert.equal(ctrl.getSnapshot().capabilities.codexAccountSwitch, false);

  const b = await ctrl.loadCodexAccountBinding('session', 's-codex');
  assert.equal(b, null);

  const s = await ctrl.switchCodexAccount({ kind: 'session', id: 's-codex', accountId: 'work', expected: 'x' });
  assert.equal(s.ok, false);
  assert.equal(s.error.code, 'unsupported');
});
