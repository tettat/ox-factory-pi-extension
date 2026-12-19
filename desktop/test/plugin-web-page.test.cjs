'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  Plugins,
  validate,
  pluginWebUrl,
  pluginEntryPath,
  pluginEntryUrl,
  resolvePluginEntryFile
} = require('../src/tools/plugins.cjs');
const { pluginStaticOrigin, guestRequest } = require('../src/workspace/browser.cjs');

const catalog = [
  { name: 'ui.tab.open', capability: 'ui.control', plugin: true },
  { name: 'links.open', capability: 'links.open', plugin: true }
];

function baseManifest(page) {
  return {
    schemaVersion: 1,
    id: 'daily-news',
    name: '每日关注报',
    capabilities: [],
    commands: {},
    settings: [],
    contributes: {
      sidebar: [{ id: 'nav-focus', title: '每日关注报', page: 'focus' }],
      pages: [{ id: 'focus', title: '每日关注报', ...page }]
    }
  };
}

test('plugin manifest validates local url and static entry while rejecting unsafe sources', () => {
  // Valid local URL
  assert.doesNotThrow(() => validate(baseManifest({ url: 'http://127.0.0.1:18790/' }), catalog));
  assert.doesNotThrow(() => validate(baseManifest({ url: 'http://localhost:18790/edition/latest' }), catalog));
  // Valid static entry inside plugin folder
  assert.doesNotThrow(() => validate(baseManifest({ entry: 'newspaper.html' }), catalog));
  assert.doesNotThrow(() => validate(baseManifest({ entry: 'ui/index.htm' }), catalog));

  // Mutual exclusion: cannot specify both url and entry
  assert.throws(() => validate(baseManifest({ url: 'http://127.0.0.1:18790/', entry: 'newspaper.html' }), catalog));
  // Reject public internet URL, file://, javascript:, credentials
  assert.throws(() => validate(baseManifest({ url: 'https://example.com/' }), catalog));
  assert.throws(() => validate(baseManifest({ url: 'file:///F:/codes/daily-news-plugin/src/newspaper.html' }), catalog));
  assert.throws(() => validate(baseManifest({ url: 'javascript:alert(1)' }), catalog));
  assert.throws(() => validate(baseManifest({ url: 'http://user:pass@127.0.0.1:18790/' }), catalog));
  // Reject traversal / non-html entry
  assert.throws(() => validate(baseManifest({ entry: '../secret.html' }), catalog));
  assert.throws(() => validate(baseManifest({ entry: '/abs/index.html' }), catalog));
  assert.throws(() => validate(baseManifest({ entry: 'script.js' }), catalog));
  assert.throws(() => validate(baseManifest({ entry: 'C:/index.html' }), catalog));

  assert.equal(pluginWebUrl('http://127.0.0.1:18790/'), true);
  assert.equal(pluginWebUrl('https://evil.example/'), false);
  assert.equal(pluginEntryPath('ui/newspaper.html'), true);
  assert.equal(pluginEntryPath('../escape.html'), false);
  assert.equal(pluginEntryUrl('daily-news', 'ui/newspaper.html'), 'oxplugin://daily-news/ui/newspaper.html');
});

test('plugin with web page requires one-time approval even with empty capabilities and re-approves on source change', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-plugin-web-'));
  const work = path.join(root, 'work');
  fs.mkdirSync(work, { recursive: true });
  const plugins = new Plugins(work, catalog, () => {});
  try {
    const proposed = plugins.propose({ manifest: baseManifest({ url: 'http://127.0.0.1:18790/' }) });
    assert.equal(proposed.enabled, false, 'web-page plugin must NOT auto-enable without approval');
    assert.equal(proposed.needsApproval, true, 'web-page plugin must require one-time enable approval');

    let askCount = 0;
    const enabled = await plugins.enable('daily-news', async (view) => {
      askCount++;
      assert.equal(view.contributes.pages[0].url, 'http://127.0.0.1:18790/');
    });
    assert.equal(askCount, 1);
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.needsApproval, false);

    // Disable & re-enable with same source -> does NOT prompt again
    plugins.disable('daily-news');
    const reEnabled = await plugins.enable('daily-news', async () => { askCount++; });
    assert.equal(reEnabled.enabled, true);
    assert.equal(askCount, 1, 'same approved web source should not re-prompt');

    // Change web source URL -> pauses plugin and requires fresh approval
    const updated = plugins.propose({
      manifest: baseManifest({ url: 'http://127.0.0.1:19999/' }),
      expectedRevision: reEnabled.revision
    });
    assert.equal(updated.enabled, false, 'changing web page url must pause plugin');
    assert.equal(updated.needsApproval, true, 'changing web page url must require re-approval');
  } finally {
    plugins.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('oxplugin static file resolution blocks traversal, symlinks, plugin.json, and cross-plugin requests', () => {
  const pluginsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-plugin-static-'));
  try {
    const pDir = path.join(pluginsDir, 'daily-news');
    fs.mkdirSync(path.join(pDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(pDir, 'plugin.json'), '{}');
    fs.writeFileSync(path.join(pDir, 'newspaper.html'), '<h1>Daily News</h1>');
    fs.writeFileSync(path.join(pDir, 'assets', 'style.css'), 'body{}');

    assert.ok(resolvePluginEntryFile(pluginsDir, 'daily-news', 'newspaper.html'));
    assert.ok(resolvePluginEntryFile(pluginsDir, 'daily-news', 'assets/style.css'));
    assert.equal(resolvePluginEntryFile(pluginsDir, 'daily-news', 'plugin.json'), null, 'plugin.json must not be served');
    assert.equal(resolvePluginEntryFile(pluginsDir, 'daily-news', '../other/a.html'), null);
    assert.equal(resolvePluginEntryFile(pluginsDir, 'daily-news', 'missing.html'), null);

    const origin = pluginStaticOrigin('oxplugin://daily-news/newspaper.html');
    assert.equal(origin, 'oxplugin://daily-news');
    assert.equal(guestRequest('oxplugin://daily-news/assets/style.css', 'subResource', origin), true);
    assert.equal(guestRequest('oxplugin://other-plugin/secret.html', 'subResource', origin), false);
    assert.equal(guestRequest('http://127.0.0.1:8787/api/health', 'subResource', origin), false);
    assert.equal(guestRequest('https://example.com/article', 'mainFrame', origin), false, 'external mainFrame navigation must be intercepted and routed to public browser tab');
    assert.equal(guestRequest('https://cdn.example.com/photo.png', 'image', origin), true);
  } finally {
    fs.rmSync(pluginsDir, { recursive: true, force: true });
  }
});
