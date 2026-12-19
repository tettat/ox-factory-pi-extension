'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const fmt = require('../renderer/format.js');
const { createDeskController } = require('../renderer/state.js');

test('plugin web page helpers generate deterministic valid browser IDs and badges', () => {
  const id1 = fmt.pluginPageBrowserId('daily-news', 'focus');
  const id2 = fmt.pluginPageBrowserId('daily-news', 'focus');
  const id3 = fmt.pluginPageBrowserId('daily-news', 'archive');
  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
  assert.equal(fmt.isBrowserTabId(id1), true);

  assert.equal(fmt.pluginPageWebUrl('daily-news', { url: 'http://127.0.0.1:18790/' }), 'http://127.0.0.1:18790/');
  assert.equal(fmt.pluginPageWebUrl('daily-news', { entry: 'newspaper.html' }), 'oxplugin://daily-news/newspaper.html');
  assert.equal(fmt.pluginPageWebUrl('daily-news', { text: '# Markdown' }), '');

  assert.equal(fmt.pluginPageWebBadge({ url: 'http://127.0.0.1:18790/' }), '127.0.0.1:18790');
  assert.equal(fmt.pluginPageWebBadge({ entry: 'newspaper.html' }), '内置静态页');
});

test('plugin web page mounts isolated browser view, routes external https links to public browser tab, and cleans up on close/disable', async () => {
  const browserCalls = [];
  let onBrowserCb = null;
  let pluginEnabled = true;

  const makePlugin = () => ({
    id: 'daily-news',
    name: '每日关注报',
    capabilities: [],
    enabled: pluginEnabled,
    needsApproval: false,
    source: 'local',
    revision: 'rev-1',
    contributes: {
      sidebar: [{ id: 'nav-focus', title: '每日关注报', page: 'focus' }],
      pages: [
        {
          id: 'focus',
          title: '每日关注报',
          url: 'http://127.0.0.1:18790/'
        }
      ]
    }
  });

  const bridge = {
    version: 1,
    providers: {
      list: async () => ({ ok: true, value: { items: [] } }),
      check: async () => ({ ok: true, value: {} })
    },
    sessions: {
      list: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      get: async () => ({ ok: true, value: { session: null, items: [], nextBefore: null } }),
      create: async () => ({ ok: true, value: {} }),
      send: async () => ({ ok: true, value: {} }),
      onChange: () => () => {}
    },
    workspace: {
      browser: async (req) => {
        browserCalls.push(req);
        return { ok: true, value: { id: req.id } };
      },
      onBrowser: (fn) => {
        onBrowserCb = fn;
        return () => { onBrowserCb = null; };
      }
    },
    tools: {
      list: async () => ({ ok: true, value: { tools: [{ name: 'plugins.list' }, { name: 'plugins.enable' }, { name: 'plugins.disable' }] } }),
      call: async ({ name }) => {
        if (name === 'plugins.list') return { ok: true, value: { plugins: [makePlugin()] } };
        if (name === 'plugins.disable') {
          pluginEnabled = false;
          return { ok: true, value: makePlugin() };
        }
        return { ok: true, value: {} };
      },
      onEvent: () => () => {}
    }
  };

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    const opened = ctrl.openPluginPageTab('daily-news', 'focus');
    assert.equal(opened, true);
    await new Promise(r => setTimeout(r, 15));

    const expectedBrowserId = fmt.pluginPageBrowserId('daily-news', 'focus');
    const snap = ctrl.getSnapshot();
    assert.equal(snap.view, 'plugin');
    assert.equal(snap.activePluginView.webUrl, 'http://127.0.0.1:18790/');
    assert.equal(snap.activePluginView.webView.browserId, expectedBrowserId);
    assert.deepEqual(browserCalls[0], {
      id: expectedBrowserId,
      action: 'open',
      url: 'http://127.0.0.1:18790/'
    });

    // Bounds sync works cleanly via existing syncBrowserBounds
    await ctrl.syncBrowserBounds(expectedBrowserId, { x: 268, y: 88, width: 900, height: 680 });
    assert.deepEqual(browserCalls.at(-1), {
      id: expectedBrowserId,
      action: 'show',
      bounds: { x: 268, y: 88, width: 900, height: 680 }
    });

    // Control reload & nav updates from host
    onBrowserCb({ id: expectedBrowserId, url: 'http://127.0.0.1:18790/', title: '每日关注报', canBack: true, canForward: false });
    assert.equal(ctrl.getSnapshot().activePluginView.webView.canBack, true);
    await ctrl.controlPluginWeb('plugin:daily-news:focus', 'reload');
    assert.deepEqual(browserCalls.at(-1), { id: expectedBrowserId, action: 'reload' });

    // External https:// link clicked inside plugin webpage opens a new built-in public browser tab!
    onBrowserCb({ id: expectedBrowserId, openExternalTabUrl: 'https://anthropic.com/research/scaling' });
    await new Promise(r => setTimeout(r, 20));
    const afterExt = ctrl.getSnapshot();
    assert.equal(afterExt.view, 'browser', 'external https link must open in a built-in browser tab');
    assert.equal(afterExt.activeBrowser.url, 'https://anthropic.com/research/scaling');
    assert.notEqual(afterExt.activeBrowser.id, expectedBrowserId, 'external tab must be isolated from plugin web view');

    // Unsafe javascript: / file: openExternalTabUrl is silently ignored
    const tabCountBeforeUnsafe = ctrl.getSnapshot().tabs.length;
    onBrowserCb({ id: expectedBrowserId, openExternalTabUrl: 'file:///C:/Windows/win.ini' });
    await new Promise(r => setTimeout(r, 10));
    assert.equal(ctrl.getSnapshot().tabs.length, tabCountBeforeUnsafe);

    // Disabling plugin immediately closes its backing WebContentsView!
    await ctrl.togglePluginEnabled('daily-news', false);
    assert.ok(
      browserCalls.some(c => c.id === expectedBrowserId && c.action === 'close'),
      'disabling plugin must close its isolated WebContentsView'
    );
  } finally {
    ctrl.destroy();
  }
});
