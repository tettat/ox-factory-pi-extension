'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fmt = require('../renderer/format.js');
const { createDeskController } = require('../renderer/state.js');

function makeCodexBridge({
  codexModelsResponse,
  claudeModelsResponse,
  configureHandler,
  setEffortHandler,
  createHandler,
  sendHandler,
  withConfigure = true,
  withSetEffort = true
} = {}) {
  const createdPayloads = [];
  const sendPayloads = [];
  const configureCalls = [];
  const effortCalls = [];
  const modelsCalls = [];
  const sessions = new Map();
  let seqId = 1;

  const defaultCodexCatalog = codexModelsResponse || {
    ok: true,
    value: {
      defaultModel: 'gpt-5.4',
      effortLevels: ['low', 'medium', 'high', 'xhigh'],
      allowCustom: true,
      items: [
        { id: 'gpt-5.4', label: 'GPT-5.4', effortLevels: ['medium', 'high', 'xhigh'], defaultEffort: 'high' },
        { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', effortLevels: ['low', 'medium'], defaultEffort: 'medium' },
        { id: 'gpt-legacy', label: 'GPT Legacy', effortLevels: [] }
      ]
    }
  };

  const bridge = {
    version: 1,
    providers: {
      list: async () => ({
        ok: true,
        value: [
          { id: 'codex', name: 'Codex', found: true, adapter: 'chat' },
          { id: 'claude', name: 'Claude Code', found: true, adapter: 'chat' }
        ]
      }),
      check: async () => ({ ok: true, value: { items: [] } }),
      models: async ({ id }) => {
        modelsCalls.push(id);
        if (id === 'codex') return defaultCodexCatalog;
        return claudeModelsResponse || {
          ok: true,
          value: {
            items: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }],
            allowCustom: true
          }
        };
      }
    },
    sessions: {
      list: async () => ({ ok: true, value: { items: [...sessions.values()], next: null } }),
      get: async ({ id }) => {
        const s = sessions.get(id);
        if (!s) return { ok: false, error: { code: 'notFound', message: '会话不存在' } };
        return { ok: true, value: { session: { ...s }, turns: [], nextBeforeSeq: null } };
      },
      create: async payload => {
        createdPayloads.push({ ...payload });
        if (createHandler) return createHandler(payload);
        const id = 'sess_' + (seqId++);
        const created = {
          id,
          providerId: payload.providerId,
          title: payload.title,
          model: Object.prototype.hasOwnProperty.call(payload, 'model') ? payload.model : null,
          effort: Object.prototype.hasOwnProperty.call(payload, 'effort') ? payload.effort : null,
          updatedAt: Date.now()
        };
        sessions.set(id, created);
        return { ok: true, value: { ...created } };
      },
      send: async payload => {
        sendPayloads.push({ ...payload });
        if (sendHandler) return sendHandler(payload);
        return { ok: true, value: { accepted: true, operationId: payload.operationId } };
      },
      onChange: () => () => {}
    }
  };

  if (withConfigure) {
    bridge.sessions.configure = async payload => {
      configureCalls.push({ ...payload });
      if (configureHandler) return configureHandler({ payload, sessions });
      const prev = sessions.get(payload.id);
      if (!prev) return { ok: false, error: { code: 'notFound', message: '会话不存在' } };
      const next = {
        ...prev,
        ...(Object.prototype.hasOwnProperty.call(payload, 'model') ? { model: payload.model } : {}),
        ...(Object.prototype.hasOwnProperty.call(payload, 'effort') ? { effort: payload.effort } : {}),
        updatedAt: Date.now()
      };
      sessions.set(payload.id, next);
      return { ok: true, value: { ...next } };
    };
  }

  if (withSetEffort) {
    bridge.sessions.setEffort = async ({ id, effort }) => {
      effortCalls.push({ id, effort });
      if (setEffortHandler) return setEffortHandler({ id, effort, sessions });
      const prev = sessions.get(id);
      if (!prev) return { ok: false, error: { code: 'notFound', message: '会话不存在' } };
      const next = { ...prev, effort, updatedAt: Date.now() };
      sessions.set(id, next);
      return { ok: true, value: { ...next } };
    };
  }

  return { bridge, createdPayloads, sendPayloads, configureCalls, effortCalls, modelsCalls, sessions };
}

test('format effort helpers resolve known model, defaultModel row, custom/unknown model, and empty levels', () => {
  const catalog = {
    status: 'ready',
    defaultModel: 'gpt-5.4',
    effortLevels: ['low', 'medium', 'high', 'xhigh'],
    allowCustom: true,
    items: [
      { id: 'gpt-5.4', label: 'GPT-5.4', effortLevels: ['medium', 'high', 'xhigh'], defaultEffort: 'high' },
      { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', effortLevels: ['low', 'medium'], defaultEffort: 'medium' },
      { id: 'no-effort-model', label: 'No Effort', effortLevels: [] }
    ]
  };

  // Known model uses its own list + defaultEffort
  const known = fmt.resolveModelEffortConfig(catalog, 'gpt-5.4-mini');
  assert.deepEqual(known.levels, ['low', 'medium']);
  assert.equal(known.defaultEffort, 'medium');
  assert.equal(known.supported, true);
  assert.equal(fmt.formatDefaultEffortOptionLabel(known.defaultEffort), '跟随默认（中）');

  // Known model with explicit empty effortLevels disables effort control
  const unsupportedKnown = fmt.resolveModelEffortConfig(catalog, 'no-effort-model');
  assert.deepEqual(unsupportedKnown.levels, []);
  assert.equal(unsupportedKnown.supported, false);

  // Default model (empty string / null) prefers matching catalog row for defaultModel
  const defCfg = fmt.resolveModelEffortConfig(catalog, '');
  assert.deepEqual(defCfg.levels, ['medium', 'high', 'xhigh']);
  assert.equal(defCfg.defaultEffort, 'high');
  assert.equal(fmt.formatDefaultEffortOptionLabel(defCfg.defaultEffort), '跟随默认（高）');

  // Unknown / custom model falls back to top-level valid effortLevels
  const unknownCfg = fmt.resolveModelEffortConfig(catalog, 'gpt-custom-99');
  assert.deepEqual(unknownCfg.levels, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(unknownCfg.defaultEffort, '');
  assert.equal(unknownCfg.supported, true);

  // Custom mode with empty input still uses top-level list (not defaultModel row)
  const customEmptyCfg = fmt.resolveModelEffortConfig(catalog, '', { isCustom: true });
  assert.deepEqual(customEmptyCfg.levels, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(customEmptyCfg.defaultEffort, '');

  // Labels stay short and handle unknown future tokens gracefully
  assert.equal(fmt.formatEffortLabel('low'), '低');
  assert.equal(fmt.formatEffortLabel('xhigh'), '超高');
  assert.equal(fmt.formatEffortLabel('future-tier'), 'future-tier');
  assert.equal(fmt.formatSessionEffortMeta('high'), '深度 高');
});

test('state controller creates Codex session with default or explicit effort, sends message cleanly, and updates existing session effort', async () => {
  const env = makeCodexBridge();
  const ctrl = createDeskController({ bridge: env.bridge });
  await ctrl.init();

  assert.equal(ctrl.getSnapshot().capabilities.sessionEffort, true);

  // Load Codex models catalog and verify defaultModel + effortLevels are preserved
  const cat = await ctrl.loadProviderModels('codex');
  assert.equal(cat.defaultModel, 'gpt-5.4');
  assert.deepEqual(cat.effortLevels, ['low', 'medium', 'high', 'xhigh']);

  // 1. Create with follow-default (effort omitted) and immediately send message
  const c1 = await ctrl.createSession({ providerId: 'codex', title: '默认深度会话' });
  assert.equal(c1.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(env.createdPayloads[0], 'effort'), false);
  assert.equal(ctrl.getSnapshot().activeSession.effort, null);

  ctrl.setDraft(c1.value.id, '帮我检查构建');
  assert.equal(ctrl.getSnapshot().canSendActive, true);
  const s1 = await ctrl.sendMessage(c1.value.id);
  assert.equal(s1.ok, true);
  assert.equal(env.sendPayloads.length, 1);
  assert.equal(env.sendPayloads[0].sessionId, c1.value.id);
  assert.equal(env.sendPayloads[0].text, '帮我检查构建');

  // 2. Create with explicit effort
  const c2 = await ctrl.createSession({ providerId: 'codex', title: '高深度会话', model: 'gpt-5.4', effort: 'xhigh' });
  assert.equal(c2.ok, true);
  assert.equal(env.createdPayloads[1].model, 'gpt-5.4');
  assert.equal(env.createdPayloads[1].effort, 'xhigh');
  assert.equal(ctrl.getSnapshot().activeSession.effort, 'xhigh');

  // 3. Change effort on existing Codex session without creating a new session
  const u1 = await ctrl.setSessionEffort(c2.value.id, 'medium');
  assert.equal(u1.ok, true);
  assert.deepEqual(env.effortCalls[0], { id: c2.value.id, effort: 'medium' });
  assert.equal(ctrl.getSnapshot().activeSession.effort, 'medium');
  assert.equal(ctrl.getSnapshot().activeEffortError, null);

  // 4. Reset effort back to follow-default (null)
  const u2 = await ctrl.setSessionEffort(c2.value.id, null);
  assert.equal(u2.ok, true);
  assert.deepEqual(env.effortCalls[1], { id: c2.value.id, effort: null });
  assert.equal(ctrl.getSnapshot().activeSession.effort, null);

  ctrl.destroy();
});

test('setSessionEffort surfaces visible error and preserves prior effort on failure, and degrades cleanly without capability', async () => {
  const env = makeCodexBridge({
    setEffortHandler: async () => ({
      ok: false,
      error: { code: 'invalid', message: '该模型不支持超高思考深度' }
    })
  });
  const ctrl = createDeskController({ bridge: env.bridge });
  await ctrl.init();

  const created = await ctrl.createSession({ providerId: 'codex', title: '错误测试', model: 'gpt-5.4-mini', effort: 'medium' });
  assert.equal(created.ok, true);

  const failRes = await ctrl.setSessionEffort(created.value.id, 'xhigh');
  assert.equal(failRes.ok, false);
  assert.equal(ctrl.getSnapshot().activeSession.effort, 'medium', 'prior effort must remain intact');
  assert.equal(ctrl.getSnapshot().activeEffortError.message, '该模型不支持超高思考深度');
  assert.equal(ctrl.getSnapshot().notice.tone, 'error');
  assert.equal(ctrl.getSnapshot().notice.text, '该模型不支持超高思考深度');
  ctrl.destroy();

  // Legacy bridge without sessions.setEffort degrades cleanly
  const legacyEnv = makeCodexBridge({ withSetEffort: false });
  const legacyCtrl = createDeskController({ bridge: legacyEnv.bridge });
  await legacyCtrl.init();
  assert.equal(legacyCtrl.getSnapshot().capabilities.sessionEffort, false);
  const unsup = await legacyCtrl.setSessionEffort('sess_1', 'high');
  assert.equal(unsup.ok, false);
  assert.equal(unsup.error.code, 'unsupported');
  legacyCtrl.destroy();
});

test('selecting an existing Codex session auto-loads Codex model catalog for effort levels', async () => {
  const env = makeCodexBridge();
  env.sessions.set('existing_codex', {
    id: 'existing_codex',
    providerId: 'codex',
    title: '历史 Codex 会话',
    model: 'gpt-5.4-mini',
    effort: 'low',
    updatedAt: Date.now()
  });

  const ctrl = createDeskController({ bridge: env.bridge });
  await ctrl.init();
  assert.equal(env.modelsCalls.length, 0);

  await ctrl.selectSession('existing_codex');
  assert.deepEqual(env.modelsCalls, ['codex']);
  assert.equal(ctrl.getSnapshot().modelsByProvider.codex.defaultModel, 'gpt-5.4');
  ctrl.destroy();
});

test('configureSession updates model and effort in one bridge call without auto-resending or losing draft/history', async () => {
  const env = makeCodexBridge();
  env.sessions.set('failed_astra', {
    id: 'failed_astra',
    providerId: 'codex',
    title: 'Astra 失败会话',
    model: 'gpt-6.2-astra',
    effort: 'xhigh',
    updatedAt: Date.now()
  });

  const ctrl = createDeskController({ bridge: env.bridge });
  await ctrl.init();
  assert.equal(ctrl.getSnapshot().capabilities.sessionConfigure, true);
  assert.equal(fmt.errorLabel('codexModelUnavailable'), '模型不可用');
  assert.equal(fmt.errorLabel('codexEffortUnavailable'), '深度不支持');

  await ctrl.selectSession('failed_astra');
  ctrl.setDraft('failed_astra', '保留草稿内容');

  // Update model + effort in ONE configure call
  const r1 = await ctrl.configureSession('failed_astra', { model: 'gpt-5.4-mini', effort: 'medium', silentNotice: true });
  assert.equal(r1.ok, true);
  assert.equal(env.configureCalls.length, 1);
  assert.deepEqual(env.configureCalls[0], { id: 'failed_astra', model: 'gpt-5.4-mini', effort: 'medium' });
  assert.equal(env.sendPayloads.length, 0, 'configureSession must never auto-resend');
  assert.equal(ctrl.getSnapshot().activeSession.model, 'gpt-5.4-mini');
  assert.equal(ctrl.getSnapshot().activeSession.effort, 'medium');
  assert.equal(ctrl.getSnapshot().activeDraft, '保留草稿内容');

  // Switch to follow-default model + default effort
  const r2 = await ctrl.configureSession('failed_astra', { model: null, effort: null, silentNotice: true });
  assert.equal(r2.ok, true);
  assert.deepEqual(env.configureCalls[1], { id: 'failed_astra', model: null, effort: null });
  assert.equal(ctrl.getSnapshot().activeSession.model, null);
  assert.equal(ctrl.getSnapshot().activeSession.effort, null);

  ctrl.destroy();

  // Error preserves prior summary and exposes activeSessionConfigError
  const failEnv = makeCodexBridge({
    configureHandler: async () => ({ ok: false, error: { code: 'codexModelUnavailable', message: '该账号不支持此模型' } })
  });
  failEnv.sessions.set('failed_astra', {
    id: 'failed_astra',
    providerId: 'codex',
    title: 'Astra 失败会话',
    model: 'gpt-6.2-astra',
    effort: 'high',
    updatedAt: Date.now()
  });
  const failCtrl = createDeskController({ bridge: failEnv.bridge });
  await failCtrl.init();
  await failCtrl.selectSession('failed_astra');
  const fRes = await failCtrl.configureSession('failed_astra', { model: 'bad-model', effort: 'low', silentNotice: true });
  assert.equal(fRes.ok, false);
  assert.equal(failCtrl.getSnapshot().activeSession.model, 'gpt-6.2-astra');
  assert.equal(failCtrl.getSnapshot().activeSession.effort, 'high');
  assert.equal(failCtrl.getSnapshot().activeSessionConfigError.message, '该账号不支持此模型');
  failCtrl.destroy();

  // Legacy bridge without sessions.configure degrades cleanly
  const legEnv = makeCodexBridge({ withConfigure: false, withSetEffort: false });
  const legCtrl = createDeskController({ bridge: legEnv.bridge });
  await legCtrl.init();
  assert.equal(legCtrl.getSnapshot().capabilities.sessionConfigure, false);
  const unsup = await legCtrl.configureSession('s1', { model: 'gpt-5.4', effort: 'high' });
  assert.equal(unsup.ok, false);
  assert.equal(unsup.error.code, 'unsupported');
  legCtrl.destroy();
});
