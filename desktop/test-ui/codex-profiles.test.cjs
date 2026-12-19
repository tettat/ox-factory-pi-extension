'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const fmt = require('../renderer/format.js');
const { createDeskController, detectCapabilities } = require('../renderer/state.js');

const ok = value => ({ ok: true, value });

function makeProfilesBridge({
  initialProfiles = {
    items: [
      { id: 'personal', label: '个人主号' },
      { id: 'work', label: '工作副号' }
    ],
    defaultId: 'personal'
  },
  quotas = {
    personal: {
      state: 'available',
      windows: [
        { label: '5 小时', remaining: 82, resetAt: Date.now() + 3600000 },
        { label: '每周', remaining: 64, resetAt: null }
      ]
    },
    work: { state: 'login', windows: [] }
  },
  failSetDefault = false,
  failQuotaIds = new Set()
} = {}) {
  let state = {
    items: initialProfiles.items.map(x => ({ ...x })),
    defaultId: initialProfiles.defaultId
  };
  const createdPayloads = [];
  const calls = { profiles: 0, setDefault: [], profileQuota: [] };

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
      list: async () => ok({ items: [] }),
      get: async ({ id }) => ok({
        session: { id, providerId: 'codex', title: '已有会话', updatedAt: Date.now(), codexAccount: 'personal' },
        turns: []
      }),
      create: async payload => {
        createdPayloads.push(payload);
        return ok({
          id: 's-' + createdPayloads.length,
          providerId: payload.providerId,
          title: payload.title || '新会话',
          updatedAt: Date.now(),
          ...(payload.codexAccount ? { codexAccount: payload.codexAccount } : {})
        });
      },
      send: async () => ok({}),
      onChange: () => () => {}
    },
    accounts: {
      profiles: async () => {
        calls.profiles++;
        return ok({ items: state.items.map(x => ({ ...x })), defaultId: state.defaultId });
      },
      setDefault: async ({ id }) => {
        calls.setDefault.push(id);
        if (failSetDefault) {
          return { ok: false, error: { code: 'internal', message: '默认账号写入失败' } };
        }
        if (!state.items.some(x => x.id === id)) {
          return { ok: false, error: { code: 'notFound', message: '账号不存在' } };
        }
        state.defaultId = id;
        return ok({ items: state.items.map(x => ({ ...x })), defaultId: state.defaultId });
      },
      profileQuota: async ({ id }) => {
        calls.profileQuota.push(id);
        if (failQuotaIds.has(id)) {
          return { ok: false, error: { code: 'internal', message: '上游额度暂不可读' } };
        }
        return ok(quotas[id] || { state: 'unavailable', windows: [] });
      }
    }
  };

  return { bridge, calls, createdPayloads };
}

test('format helpers normalize Codex profiles, quota states, and option labels safely', () => {
  const norm = fmt.normalizeCodexProfiles({
    items: [
      { id: ' a ', label: '主号' },
      { id: 'a', label: '重复应忽略' },
      { id: 'b', label: '' },
      { id: '', label: '无效' }
    ],
    defaultId: 'b'
  });
  assert.deepEqual(norm, {
    items: [
      { id: 'a', label: '主号' },
      { id: 'b', label: 'b' }
    ],
    defaultId: 'b'
  });
  assert.equal(fmt.formatCodexDefaultAccountOptionLabel(norm.items, 'a'), '跟随默认（主号）');
  assert.equal(fmt.formatCodexDefaultAccountOptionLabel(norm.items, 'missing'), '跟随默认');

  const qAvail = fmt.formatCodexProfileQuotaSummary({
    state: 'available',
    windows: [
      { label: '5 小时', remaining: 82.4, resetAt: 1796990400000 },
      { label: '每周', remaining: 12, resetAt: null }
    ]
  }, 1796986800000);
  assert.equal(qAvail.tone, 'warn');
  assert.equal(qAvail.lines.length, 2);
  assert.match(qAvail.lines[0], /5 小时 · 剩余 82%/);
  assert.equal(qAvail.lines[1], '每周 · 剩余 12%');

  const qLogin = fmt.formatCodexProfileQuotaSummary({ state: 'login', windows: [] });
  assert.equal(qLogin.tone, 'warn');
  assert.equal(qLogin.text, '需要本机 CLI 登录');

  const qUnavail = fmt.formatCodexProfileQuotaSummary({ state: 'unavailable', windows: [] });
  assert.equal(qUnavail.tone, 'muted');
  assert.equal(qUnavail.text, '暂不可用');
});

test('controller manages Codex profiles, independent quotas, default switch, and Codex-only sessions.create codexAccount', async t => {
  const { bridge, calls, createdPayloads } = makeProfilesBridge();
  assert.equal(detectCapabilities(bridge).codexAccounts, true);

  const ctrl = createDeskController({ bridge });
  t.after(() => ctrl.destroy());
  await ctrl.init();

  // Opening Settings auto-loads profiles once (no polling)
  ctrl.openSettingsTab();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(calls.profiles, 1);
  assert.equal(ctrl.getSnapshot().codexProfiles.defaultId, 'personal');
  assert.equal(ctrl.getSnapshot().codexProfiles.items.length, 2);

  // Independent per-account quota reads do not cross-contaminate
  await ctrl.loadCodexProfileQuota('personal');
  await ctrl.loadCodexProfileQuota('work');
  assert.deepEqual(calls.profileQuota, ['personal', 'work']);
  assert.equal(ctrl.getSnapshot().codexProfileQuotas.personal.data.state, 'available');
  assert.equal(ctrl.getSnapshot().codexProfileQuotas.personal.data.windows[0].remaining, 82);
  assert.equal(ctrl.getSnapshot().codexProfileQuotas.work.data.state, 'login');

  // Switch default account
  const switched = await ctrl.setDefaultCodexProfile('work');
  assert.equal(switched.ok, true);
  assert.equal(ctrl.getSnapshot().codexProfiles.defaultId, 'work');

  // sessions.create: explicit Codex account sent ONLY for Codex; default omits codexAccount
  await ctrl.createSession({ providerId: 'codex', title: '显式副号', codexAccount: 'work' });
  await ctrl.createSession({ providerId: 'codex', title: '跟随默认' });
  await ctrl.createSession({ providerId: 'claude', title: '非Codex', codexAccount: 'work' });

  assert.equal(createdPayloads[0].codexAccount, 'work');
  assert.equal(Object.hasOwn(createdPayloads[1], 'codexAccount'), false);
  assert.equal(Object.hasOwn(createdPayloads[2], 'codexAccount'), false, 'non-Codex provider must never send codexAccount');
});

test('setDefault failure keeps existing defaultId and shows visible error; quota refresh failure preserves cached quota', async t => {
  const failIds = new Set();
  const { bridge } = makeProfilesBridge({ failSetDefault: true, failQuotaIds: failIds });
  const ctrl = createDeskController({ bridge });
  t.after(() => ctrl.destroy());
  await ctrl.init();
  await ctrl.loadCodexProfiles();

  const res = await ctrl.setDefaultCodexProfile('work');
  assert.equal(res.ok, false);
  assert.equal(ctrl.getSnapshot().codexProfiles.defaultId, 'personal');
  assert.equal(ctrl.getSnapshot().codexProfilesError.message, '默认账号写入失败');

  // First quota read succeeds, second fails -> cached data preserved + error visible
  await ctrl.loadCodexProfileQuota('personal');
  assert.equal(ctrl.getSnapshot().codexProfileQuotas.personal.data.state, 'available');
  failIds.add('personal');
  await ctrl.loadCodexProfileQuota('personal');
  assert.equal(ctrl.getSnapshot().codexProfileQuotas.personal.data.state, 'available');
  assert.equal(ctrl.getSnapshot().codexProfileQuotas.personal.error.message, '上游额度暂不可读');
});

test('canLoginCodexProfile blocks builtin default/factory, external, and available profiles; allows empty named profiles', () => {
  assert.equal(fmt.canLoginCodexProfile({ id: 'default', label: '默认', state: 'login' }, { data: { state: 'login' } }), false);
  assert.equal(fmt.canLoginCodexProfile({ id: 'factory', label: '工厂', state: 'login' }, { data: { state: 'login' } }), false);
  assert.equal(fmt.canLoginCodexProfile({ id: 'ext1', label: '外部', external: true, state: 'login' }), false);
  assert.equal(fmt.canLoginCodexProfile({ id: 'ext2', label: '外部2', source: 'external', state: 'login' }), false);
  assert.equal(fmt.canLoginCodexProfile({ id: 'personal', label: '主号', state: 'available' }), false);
  assert.equal(fmt.canLoginCodexProfile({ id: 'work', label: '副号' }, { data: { state: 'available' } }), false);
  assert.equal(fmt.canLoginCodexProfile({ id: 'work', label: '副号' }, { data: { state: 'login' } }), true);
  assert.equal(fmt.canLoginCodexProfile({ id: 'work2', label: '空号', state: 'login' }), true);
  assert.equal(fmt.canLoginCodexProfile({ id: 'work3', label: '空号3', empty: true }), true);
});

test('loginCodexProfile supports non-blocking login({id}) and login({label}), refreshes profiles, blocks builtin, and handles retryable errors', async t => {
  const loginCalls = [];
  let releasePending = null;
  let shouldFail = false;
  const profilesState = {
    items: [
      { id: 'default', label: '内置默认' },
      { id: 'factory', label: '工厂账号' },
      { id: 'ext', label: '外部引用', external: true },
      { id: 'work', label: '工作副号', state: 'login' }
    ],
    defaultId: 'default'
  };

  const { bridge } = makeProfilesBridge({ initialProfiles: profilesState });
  assert.equal(detectCapabilities(bridge).codexAccountLogin, false, 'without accounts.login capability must be false');

  bridge.accounts.profiles = async () => ok({ items: profilesState.items.map(x => ({ ...x })), defaultId: profilesState.defaultId });
  bridge.accounts.login = async payload => {
    loginCalls.push(payload);
    if (shouldFail) return { ok: false, error: { code: 'cancelled', message: '已取消浏览器登录' } };
    if (payload.id === 'work') {
      await new Promise(resolve => { releasePending = resolve; });
      const hit = profilesState.items.find(x => x.id === 'work');
      hit.state = 'available';
      return ok({ id: 'work', label: '工作副号', state: 'available' });
    }
    const created = { id: 'p_new_1', label: payload.label, state: 'available' };
    profilesState.items.push(created);
    return ok(created);
  };
  assert.equal(detectCapabilities(bridge).codexAccountLogin, true);

  const ctrl = createDeskController({ bridge });
  t.after(() => ctrl.destroy());
  await ctrl.init();
  await ctrl.loadCodexProfiles();

  // Builtin and external rejected without calling bridge
  assert.equal((await ctrl.loginCodexProfile({ id: 'default' })).ok, false);
  assert.equal((await ctrl.loginCodexProfile({ id: 'factory' })).ok, false);
  assert.equal((await ctrl.loginCodexProfile({ id: 'ext' })).ok, false);
  assert.equal(loginCalls.length, 0);

  // Non-blocking login({ id: 'work' }): tab can switch while pending!
  const pLogin = ctrl.loginCodexProfile({ id: 'work' });
  assert.equal(ctrl.getSnapshot().codexLoginPending.id, 'work');
  ctrl.openProviders();
  assert.equal(ctrl.getSnapshot().activeTab.kind, 'providers', 'navigation stays non-blocking while login awaits');
  releasePending();
  const rExisting = await pLogin;
  assert.equal(rExisting.ok, true);
  assert.equal(ctrl.getSnapshot().codexLoginPending, null);
  assert.equal(ctrl.getSnapshot().codexProfileQuotas.work.data.state, 'available');
  assert.equal(ctrl.getSnapshot().codexProfiles.items.find(x => x.id === 'work').state, 'available');

  // Failure is short and retryable, then login({ label }) succeeds and refreshes profiles
  shouldFail = true;
  const rFail = await ctrl.loginCodexProfile({ label: '新团队号' });
  assert.equal(rFail.ok, false);
  assert.equal(ctrl.getSnapshot().codexLoginError.message, '已取消浏览器登录');

  shouldFail = false;
  const rCreate = await ctrl.loginCodexProfile({ label: '新团队号' });
  assert.equal(rCreate.ok, true);
  assert.equal(ctrl.getSnapshot().codexLoginError, null);
  assert.ok(ctrl.getSnapshot().codexProfiles.items.some(x => x.id === 'p_new_1' && x.label === '新团队号'));
  assert.deepEqual(loginCalls.at(-1), { label: '新团队号' });
});

test('loadCodexProfiles failure keeps codexProfilesLoaded false on initial error and preserves prior items on refresh error', async t => {
  let mode = 'fail';
  const { bridge } = makeProfilesBridge();
  bridge.accounts.profiles = async () => {
    if (mode === 'fail') {
      return { ok: false, error: { code: 'internal', message: '桌面服务暂时不可用' } };
    }
    if (mode === 'empty') {
      return ok({ items: [], defaultId: '' });
    }
    return ok({
      items: [
        { id: 'personal', label: '个人主号' },
        { id: 'work', label: '工作副号' }
      ],
      defaultId: 'personal'
    });
  };

  const ctrl = createDeskController({ bridge });
  t.after(() => ctrl.destroy());
  await ctrl.init();

  // 1. Initial load fails -> loaded stays false, error is set, items stay empty
  await ctrl.loadCodexProfiles({ silent: false });
  assert.equal(ctrl.getSnapshot().codexProfilesLoaded, false);
  assert.equal(ctrl.getSnapshot().codexProfilesError.message, '桌面服务暂时不可用');
  assert.deepEqual(ctrl.getSnapshot().codexProfiles.items, []);

  // 2. Retry succeeds with genuinely empty list -> loaded becomes true, error clears
  mode = 'empty';
  await ctrl.loadCodexProfiles({ silent: false });
  assert.equal(ctrl.getSnapshot().codexProfilesLoaded, true);
  assert.equal(ctrl.getSnapshot().codexProfilesError, null);
  assert.deepEqual(ctrl.getSnapshot().codexProfiles.items, []);

  // 3. Load real profiles, then subsequent refresh fails -> prior items preserved while error is shown
  mode = 'ok';
  await ctrl.loadCodexProfiles({ silent: false });
  assert.equal(ctrl.getSnapshot().codexProfiles.items.length, 2);

  mode = 'fail';
  await ctrl.loadCodexProfiles({ silent: false });
  assert.equal(ctrl.getSnapshot().codexProfilesLoaded, true);
  assert.equal(ctrl.getSnapshot().codexProfilesError.message, '桌面服务暂时不可用');
  assert.deepEqual(ctrl.getSnapshot().codexProfiles.items.map(x => x.id), ['personal', 'work']);
});
