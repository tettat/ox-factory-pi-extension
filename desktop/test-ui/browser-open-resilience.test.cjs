'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createDeskController } = require('../renderer/state.js');
const { FrontBus } = require('../src/tools/front-bus.cjs');
const { publicError } = require('../src/core/errors.cjs');

const ok = value => ({ ok: true, value });

function makeBrowserTestHarness({ browserHandler } = {}) {
  const browserCalls = [];
  const replies = [];
  let toolsEventCb = null;
  let browserEventCb = null;

  const plugins = [
    {
      id: 'daily-news',
      name: '每日关注报',
      enabled: true,
      contributes: {
        pages: [{ id: 'focus', title: '每日关注报', url: 'http://127.0.0.1:18790/' }]
      }
    },
    {
      id: 'audio-lab',
      name: '音频实验室',
      enabled: true,
      contributes: {
        pages: [{ id: 'main', title: '音频实验室', entry: 'index.html' }]
      }
    },
    {
      id: 'research-lab',
      name: '科研实验室',
      enabled: true,
      contributes: {
        pages: [{ id: 'main', title: '科研实验室', url: 'http://127.0.0.1:18792/' }]
      }
    }
  ];

  const openedTabs = new Map();
  const bus = new FrontBus(ev => {
    if (toolsEventCb) setImmediate(() => toolsEventCb(ev));
  });

  const bridge = {
    version: 1,
    providers: {
      list: async () => ok([{ id: 'codex', name: 'Codex', found: true, adapter: 'chat', ok: true }]),
      check: async () => ok({ ok: true })
    },
    sessions: {
      list: async () => ok({ items: [] }),
      get: async () => ok({ session: null, turns: [] }),
      create: async () => ok({ id: 's-1', providerId: 'codex', title: '会话', updatedAt: Date.now() }),
      send: async () => ok({}),
      onChange: () => () => {}
    },
    tools: {
      list: async () => ok({
        tools: [
          { name: 'ui.tab.open' },
          { name: 'plugins.list' },
          { name: 'links.open' }
        ]
      }),
      call: async ({ name }) => {
        if (name === 'plugins.list') return ok({ plugins });
        return ok({});
      },
      onEvent: cb => {
        toolsEventCb = cb;
        return () => { toolsEventCb = null; };
      }
    },
    workspace: {
      browser: async req => {
        browserCalls.push(req);
        if (typeof browserHandler === 'function') {
          return browserHandler(req, openedTabs);
        }
        if (req.action === 'open') {
          openedTabs.set(req.id, { url: req.url });
          return ok({ id: req.id });
        }
        if (req.action === 'navigate') {
          if (!openedTabs.has(req.id)) return { ok: false, error: { code: 'notFound', message: '找不到该浏览器视图。' } };
          openedTabs.set(req.id, { url: req.url });
          return ok({ id: req.id });
        }
        if (req.action === 'close') {
          openedTabs.delete(req.id);
          return ok({ id: req.id });
        }
        return ok({ id: req.id });
      },
      onBrowser: cb => {
        browserEventCb = cb;
        return () => { browserEventCb = null; };
      },
      publish: async payload => ok(bus.publish(payload)),
      reply: async payload => {
        replies.push(payload);
        return ok({ applied: bus.reply(payload, 'renderer') });
      }
    }
  };

  return { bridge, bus, browserCalls, replies, openedTabs, emitBrowser: info => browserEventCb && browserEventCb(info) };
}

test('renderer opens more than 12 combined browser and plugin web tabs cleanly', async () => {
  const { bridge, openedTabs } = makeBrowserTestHarness();
  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    await ctrl.loadPlugins();

    // Open 12 HTTPS browser tabs + 3 plugin web tabs = 15 shared views (> 12)
    for (let i = 0; i < 12; i++) {
      const res = await ctrl.openBrowserTab({ url: `https://example.com/doc-${i}` });
      assert.equal(res.ok, true, `tab ${i} must succeed`);
    }
    assert.equal(ctrl.openPluginPageTab('daily-news', 'focus'), true);
    assert.equal(ctrl.openPluginPageTab('audio-lab', 'main'), true);
    assert.equal(ctrl.openPluginPageTab('research-lab', 'main'), true);
    await new Promise(r => setTimeout(r, 30));

    assert.equal(openedTabs.size, 15, 'host must hold all 15 combined browser + plugin views');
    const snap = ctrl.getSnapshot();
    const browserCount = snap.tabs.filter(t => t.kind === 'browser').length;
    const pluginCount = snap.tabs.filter(t => t.kind === 'plugin').length;
    assert.equal(browserCount, 12);
    assert.equal(pluginCount, 3);
  } finally {
    ctrl.destroy();
  }
});

test('failed browser open via ui.tab.open preserves real error through FrontBus, leaves zero shell tab, and succeeds on retry', async () => {
  let failOnce = true;
  const { bridge, bus, replies, browserCalls } = makeBrowserTestHarness({
    browserHandler: async (req, openedTabs) => {
      if (req.action === 'open' && failOnce) {
        failOnce = false;
        return { ok: false, error: { code: 'internal', message: '网页视图初始化失败，请重试。' } };
      }
      if (req.action === 'open') {
        openedTabs.set(req.id, { url: req.url });
        return ok({ id: req.id });
      }
      return ok({ id: req.id });
    }
  });

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    assert.equal(ctrl.getSnapshot().activeTabId, 'workbench');
    assert.equal(ctrl.getSnapshot().tabs.length, 1);

    // 1. First ui.tab.open fails -> real error reaches FrontBus caller (NOT 'denied'), ZERO shell tab left behind
    await assert.rejects(
      () => bus.ask('ui.command', 'ui.tab.open', { kind: 'browser', url: 'https://example.com/fail-once' }),
      err => {
        const pub = publicError(err);
        assert.equal(pub.code, 'internal');
        assert.equal(pub.message, '网页视图初始化失败，请重试。');
        assert.notEqual(pub.code, 'denied');
        assert.equal(pub.message.includes('Windows'), false);
        return true;
      }
    );

    const afterFail = ctrl.getSnapshot();
    assert.equal(afterFail.tabs.filter(t => t.kind === 'browser').length, 0, 'failed open must NOT leave an empty shell browser tab');
    assert.equal(afterFail.activeTabId, 'workbench', 'activeTabId must remain on previous tab after failed open');
    assert.equal(Object.keys(afterFail.browserTabs || {}).length, 0);
    assert.equal(replies[0].ok, false);
    assert.equal(replies[0].errorCode, 'internal');
    assert.equal(replies[0].errorMessage, '网页视图初始化失败，请重试。');

    // 2. Retry succeeds cleanly and activates the new browser tab
    const retryRes = await bus.ask('ui.command', 'ui.tab.open', { kind: 'browser', url: 'https://example.com/fail-once' });
    assert.deepEqual(retryRes, { applied: true });
    const afterRetry = ctrl.getSnapshot();
    const browserTabs = afterRetry.tabs.filter(t => t.kind === 'browser');
    assert.equal(browserTabs.length, 1);
    assert.equal(afterRetry.activeTabId, browserTabs[0].id);
    assert.equal(browserCalls.filter(c => c.action === 'open').length, 2);
  } finally {
    ctrl.destroy();
  }
});

test('blank address-bar browser tab keeps opened=false on open failure so retry calls open instead of navigate', async () => {
  let failOnce = true;
  const { bridge, browserCalls } = makeBrowserTestHarness({
    browserHandler: async (req, openedTabs) => {
      if (req.action === 'open' && failOnce) {
        failOnce = false;
        return { ok: false, error: { code: 'internal', message: '临时打开失败' } };
      }
      if (req.action === 'open') {
        openedTabs.set(req.id, { url: req.url });
        return ok({ id: req.id });
      }
      if (req.action === 'navigate') {
        if (!openedTabs.has(req.id)) return { ok: false, error: { code: 'notFound', message: '未找到视图' } };
        openedTabs.set(req.id, { url: req.url });
        return ok({ id: req.id });
      }
      return ok({ id: req.id });
    }
  });

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    const blank = await ctrl.openBrowserTab();
    assert.equal(blank.ok, true);
    const id = blank.value.id;

    // First submit fails -> opened stays false and real error is shown
    const first = await ctrl.submitBrowserAddress(id, 'https://example.com/docs');
    assert.equal(first.ok, false);
    assert.equal(first.error.message, '临时打开失败');
    assert.equal(ctrl.getSnapshot().activeBrowser.opened, false);
    assert.equal(ctrl.getSnapshot().activeBrowser.error, '临时打开失败');

    // Retry submit must call action='open' (NOT 'navigate') and succeed
    const second = await ctrl.submitBrowserAddress(id, 'https://example.com/docs');
    assert.equal(second.ok, true);
    assert.equal(ctrl.getSnapshot().activeBrowser.opened, true);
    assert.equal(ctrl.getSnapshot().activeBrowser.error, '');
    assert.deepEqual(browserCalls.map(c => c.action), ['open', 'open']);
  } finally {
    ctrl.destroy();
  }
});

test('failed plugin web tab open via ui.tab.open rolls back empty shell tab, preserves real error, and succeeds on retry', async () => {
  let failOnce = true;
  const { bridge, bus } = makeBrowserTestHarness({
    browserHandler: async (req, openedTabs) => {
      if (req.action === 'open' && failOnce) {
        failOnce = false;
        return { ok: false, error: { code: 'internal', message: '插件网页视图创建失败' } };
      }
      if (req.action === 'open') {
        openedTabs.set(req.id, { url: req.url });
        return ok({ id: req.id });
      }
      return ok({ id: req.id });
    }
  });

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    await ctrl.loadPlugins();

    await assert.rejects(
      () => bus.ask('ui.command', 'ui.tab.open', { kind: 'plugin', pluginId: 'daily-news', page: 'focus' }),
      err => {
        const pub = publicError(err);
        assert.equal(pub.code, 'internal');
        assert.equal(pub.message, '插件网页视图创建失败');
        assert.notEqual(pub.code, 'denied');
        return true;
      }
    );
    assert.equal(ctrl.getSnapshot().tabs.filter(t => t.kind === 'plugin').length, 0, 'failed plugin web tab open must NOT leave an empty shell tab');
    assert.equal(ctrl.getSnapshot().activeTabId, 'workbench');

    // Retry succeeds cleanly
    const okRes = await bus.ask('ui.command', 'ui.tab.open', { kind: 'plugin', pluginId: 'daily-news', page: 'focus' });
    assert.deepEqual(okRes, { applied: true });
    assert.equal(ctrl.getSnapshot().tabs.filter(t => t.kind === 'plugin').length, 1);
  } finally {
    ctrl.destroy();
  }
});
