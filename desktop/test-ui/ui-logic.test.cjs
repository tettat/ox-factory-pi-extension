'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const desktopRoot = path.resolve(__dirname, '..');
const rendererDir = path.join(desktopRoot, 'renderer');
const mockUrl = pathToFileURL(path.join(desktopRoot, 'ui-contract', 'mock.mjs')).href;

const fmt = require('../renderer/format.js');
const { createDeskController, isValidBridge, detectCapabilities, mergeSpeech } = require('../renderer/state.js');
const { assetFor, ENTRY, CSP } = require('../src/host-policy.cjs');

test('renderer assets.json, CSP static audit, drag/no-drag policy, and untrusted-text safety', () => {
  const assets = JSON.parse(fs.readFileSync(path.join(rendererDir, 'assets.json'), 'utf8'));
  assert(assets.includes('index.html'));
  assert(assets.includes('shell.js'));
  assert(assets.includes('shell.css'));
  assert(assetFor(ENTRY, 'GET'));
  assert(assetFor('oxdesk://app/shell.js', 'GET'));

  const walkServedFiles = (dir, prefix = '') => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? prefix + '/' + ent.name : ent.name;
      if (ent.isDirectory()) {
        out.push(...walkServedFiles(path.join(dir, ent.name), rel));
      } else if (rel !== 'assets.json' && !/(?:^|\/)(?:LICENSE|VERSION)$/.test(rel)) {
        out.push(rel);
      }
    }
    return out;
  };
  const diskFiles = walkServedFiles(rendererDir);
  for (const file of assets) {
    assert(fs.existsSync(path.join(rendererDir, file)), `missing asset ${file}`);
    assert(assetFor('oxdesk://app/' + file, 'GET'), `host-policy rejected ${file}`);
  }
  for (const file of diskFiles) {
    assert(assets.includes(file), `unlisted file in renderer/: ${file}`);
  }
  assert(fs.existsSync(path.join(rendererDir, 'vendor/katex/LICENSE')), 'KaTeX LICENSE must be bundled');
  assert(fs.existsSync(path.join(rendererDir, 'vendor/katex/VERSION')), 'KaTeX VERSION must be bundled');

  const html = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
  assert(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'inline <script> forbidden by CSP');
  assert(!/<style\b/i.test(html), 'inline <style> forbidden by CSP');
  assert(!/\sstyle\s*=/i.test(html), 'inline style attribute forbidden by CSP');
  assert(!/\son[a-z]+\s*=/i.test(html), 'inline event handler forbidden by CSP');
  assert(!/https?:\/\//i.test(html), 'external URL forbidden in index.html');
  assert(!/<iframe\b|<webview\b/i.test(html), 'iframe/webview forbidden');
  assert.match(CSP, /default-src 'none'/);

  // Preserve workbench-driver.cjs DOM contract IDs
  for (const requiredId of ['new-session-btn', 'create-dialog', 'create-title-input', 'create-submit-btn', 'session-title', 'sessions-list', 'tab-strip', 'nav-tab-library', 'library-list', 'library-messages-list']) {
    assert(html.includes(`id="${requiredId}"`), `missing required compatibility id=${requiredId}`);
  }

  // Every icon button in index.html must carry Chinese aria-label and title tooltip
  const iconBtnMatches = html.match(/<button\b[^>]*class="[^"]*\b(?:icon-btn|titlebar-brand|tab-add-btn|tab-scroll-btn|tab-overview-btn|win-btn)\b[^"]*"[^>]*>/g) || [];
  assert(iconBtnMatches.length >= 12, `expected at least 12 icon buttons, found ${iconBtnMatches.length}`);
  for (const tag of iconBtnMatches) {
    assert(/aria-label="[^"]*[\u4e00-\u9fff][^"]*"/.test(tag), `icon button missing Chinese aria-label: ${tag}`);
    assert(/title="[^"]*[\u4e00-\u9fff][^"]*"/.test(tag), `icon button missing Chinese title tooltip: ${tag}`);
  }

  const css = fs.readFileSync(path.join(rendererDir, 'shell.css'), 'utf8');
  assert.match(css, /-webkit-app-region:\s*drag;/, 'frameless titlebar must define drag region');
  assert.match(css, /-webkit-app-region:\s*no-drag;/, 'interactive titlebar controls must define no-drag');
  assert(!html.includes('service-scope-note') && !html.includes('仅控制本机核心服务'), 'removed service scope note must stay absent from index.html');
  assert(!css.includes('.service-scope-note'), 'unused .service-scope-note style must stay absent from shell.css');

  for (const file of assets.filter(f => f.endsWith('.js') || f.endsWith('.css'))) {
    const content = fs.readFileSync(path.join(rendererDir, file), 'utf8');
    const isVendorKatex = file === 'vendor/katex/katex.min.js';
    assert(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/i.test(content), `unsafe HTML sink in ${file}`);
    assert(!/\beval\s*\(|new\s+Function\b/.test(content), `dynamic code eval in ${file}`);
    if (isVendorKatex) {
      // Audited KaTeX vendor JS may ONLY contain the two static W3C XML namespace URIs (never network URLs)
      const cleaned = content
        .replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')
        .replace(/http:\/\/www\.w3\.org\/1998\/Math\/MathML/g, '');
      assert(!/https?:\/\//i.test(cleaned), `unexpected external URL in ${file}`);
    } else {
      assert(!/https?:\/\//i.test(content), `external URL in ${file}`);
    }
    assert(!/mock\.mjs|makeMock/i.test(content), `mock fallback must never be in renderer/${file}`);
    assert(!/(?<![.\w])fetch\s*\((?!\))|new\s+WebSocket\b|\bXMLHttpRequest\b/.test(content), `network call forbidden in ${file}`);
  }
});

test('format helpers handle multi-provider chat capability, custom models, and all routes', () => {
  const emptyTitle = fmt.validateTitle('');
  assert.equal(emptyTitle.ok, true);
  assert.equal(emptyTitle.trimmed, '新会话');
  assert.equal(fmt.validateTitle('   ').trimmed, '新会话');
  assert.equal(fmt.validateTitle('中'.repeat(80)).ok, true);
  assert.equal(fmt.validateTitle('中'.repeat(81)).ok, false);
  assert.equal(fmt.formatSessionModelLabel(undefined), '客户端默认');
  assert.equal(fmt.formatSessionModelLabel(''), '客户端默认');
  assert.equal(fmt.formatSessionModelLabel('gpt-5.4'), 'gpt-5.4');
  assert.equal(fmt.formatUsageNumber(null), '—');
  assert.equal(fmt.formatUsageNumber(undefined), '—');
  assert.equal(fmt.formatUsageNumber(1234), '1,234');
  assert.equal(fmt.validateCustomModel('   ').ok, false);
  assert.equal(fmt.validateCustomModel('claude-sonnet-4-6').ok, true);

  // Any found + chat provider (native OR launcher) is chat-capable
  const claudeLauncher = { id: 'claude', name: 'Claude Code', found: true, kind: 'launcher', adapter: 'chat' };
  const piNative = { id: 'pi', name: 'Pi', found: true, kind: 'native', adapter: 'chat' };
  const agyDetectOnly = { id: 'agy', name: 'Antigravity (agy)', found: true, kind: 'native', adapter: 'detect-only' };
  const missingCodex = { id: 'codex', name: 'Codex', found: false, kind: null, adapter: 'chat' };

  assert.equal(fmt.isChatCapableProvider(claudeLauncher), true);
  assert.equal(fmt.isChatCapableProvider(piNative), true);
  assert.equal(fmt.isChatCapableProvider(agyDetectOnly), false);
  assert.equal(fmt.isChatCapableProvider(missingCodex), false);

  assert.equal(fmt.providerStatusMeta(claudeLauncher).canChat, true);
  assert.equal(fmt.providerStatusMeta(claudeLauncher).canCheck, true);
  assert.equal(fmt.providerStatusMeta(agyDetectOnly).canChat, false);
  assert.equal(fmt.providerStatusMeta(agyDetectOnly).canCheck, false);
  assert.equal(fmt.providerStatusMeta(missingCodex).canChat, false);

  assert.deepEqual(fmt.parseHashRoute('#providers'), { kind: 'providers', id: '' });
  assert.deepEqual(fmt.parseHashRoute('#settings'), { kind: 'settings', id: '' });
  assert.deepEqual(fmt.parseHashRoute('#usage'), { kind: 'usage', id: '' });
  assert.deepEqual(fmt.parseHashRoute('#session/s-1'), { kind: 'session', id: 's-1' });
  assert.deepEqual(fmt.parseHashRoute('#library/lib-9'), { kind: 'library', id: 'lib-9' });
  assert.equal(fmt.buildHashRoute({ kind: 'settings' }), '#settings');
  assert.equal(fmt.buildHashRoute({ kind: 'usage' }), '#usage');
  assert.equal(fmt.buildHashRoute({ kind: 'library', libraryId: 'lib-9' }), '#library/lib-9');
  assert.equal(fmt.buildHashRoute({ kind: 'workbench' }), '');
});

test('graceful degradation on legacy v1 mock (no window, models, or library APIs)', async () => {
  const { makeMock } = await import(mockUrl);
  const v1 = makeMock({ delay: 10, scenario: 'normal' });
  const caps = detectCapabilities(v1);
  assert.deepEqual(caps, {
    windowControls: false,
    providerModels: false,
    providerConfigure: false,
    library: false,
    libraryChooseSource: false,
    libraryBranch: false,
    libraryStatus: false,
    libraryTalk: false,
    libraryReceipt: false,
    libraryModelSwitch: false,
    libraryMarkRead: false,
    libraryRefreshUnread: false,
    libraryAssignedTasks: false,
    service: false,
    serviceStart: false,
    serviceRestart: false,
    servicePair: false,
    workspaceBrowser: false,
    workspaceBrowserEvents: false,
    workspacePdf: false,
    sessionArchive: false,
    sessionConfigure: false,
    sessionEffort: false,
    workspacePickFolder: false,
    workspaceFileAccess: false,
    workspacePublish: false,
    workspaceReply: false,
    workspaceRestoreLayout: false,
    workspaceRememberLayout: false,
    workspaceFlushLayout: false,
    tools: false,
    toolsEvents: false,
    chatImages: false,
    projectHomeAdd: false,
    approvals: false,
    codexAccounts: false,
    codexAccountLogin: false,
    codexAccountSwitch: false,
    codexAccountFollow: false,
    codexFactorySwitch: false
  });

  const ctrl = createDeskController({ bridge: v1 });
  await ctrl.init();
  assert.equal(ctrl.getSnapshot().bridgeReady, true);
  assert.equal(ctrl.getSnapshot().hasChatProvider, true);

  // Loading models degrades cleanly without throwing
  const models = await ctrl.loadProviderModels('codex');
  assert.equal(models.unsupported, true);
  assert.deepEqual(models.items, []);

  // Creating a session with default model omits `model` so strict v1 accepts it, and emits no noisy success toast
  const created = await ctrl.createSession({ providerId: 'codex', title: '兼容旧v1对话' });
  assert.equal(created.ok, true);
  assert.equal(ctrl.getSnapshot().activeTab.kind, 'session');
  assert.equal(ctrl.getSnapshot().notice, null, 'routine session creation should not trigger noisy success toast');

  // Optional window / branch actions return clean unsupported Results
  assert.equal((await ctrl.minimizeWindow()).error.code, 'unsupported');
  assert.equal((await ctrl.toggleMaximizeWindow()).error.code, 'unsupported');
  assert.equal((await ctrl.closeWindow()).error.code, 'unsupported');
  assert.equal((await ctrl.branchLibrarySession('any')).error.code, 'unsupported');
  ctrl.destroy();
});

test('frameless window controls sync state, real browser tabs switch/close safely without closing user window', async () => {
  const winSubs = new Set();
  let maximized = false;
  let closeCalls = 0;
  let minimizeCalls = 0;

  const { makeMock } = await import(mockUrl);
  const base = makeMock({ delay: 10, scenario: 'normal' });
  const bridge = {
    ...base,
    window: {
      async minimize() { minimizeCalls++; return { ok: true, value: undefined }; },
      async toggleMaximize() { maximized = !maximized; for (const fn of winSubs) fn({ maximized }); return { ok: true, value: { maximized } }; },
      async close() { closeCalls++; return { ok: true, value: undefined }; },
      async getState() { return { ok: true, value: { maximized } }; },
      onState(fn) { winSubs.add(fn); return () => winSubs.delete(fn); }
    }
  };

  const ctrl = createDeskController({ bridge });
  await ctrl.init();
  assert.equal(ctrl.getSnapshot().capabilities.windowControls, true);
  assert.equal(ctrl.getSnapshot().windowMaximized, false);

  await ctrl.toggleMaximizeWindow();
  assert.equal(ctrl.getSnapshot().windowMaximized, true);
  await ctrl.minimizeWindow();
  assert.equal(minimizeCalls, 1);

  // External OS maximize/restore event updates state reactively
  for (const fn of winSubs) fn({ maximized: false });
  assert.equal(ctrl.getSnapshot().windowMaximized, false);

  // Open real tabs: workbench (initial), providers, session A, session B
  ctrl.openProviders();
  const sA = await ctrl.createSession({ providerId: 'codex', title: '标签会话 A' });
  const sB = await ctrl.createSession({ providerId: 'codex', title: '标签会话 B' });
  assert.equal(ctrl.getSnapshot().tabs.length, 4);
  assert.equal(ctrl.getSnapshot().activeTab.title, '标签会话 B');

  // Ctrl+Tab cycling wraps cleanly
  await ctrl.cycleTab(1);
  assert.equal(ctrl.getSnapshot().activeTab.kind, 'workbench');
  await ctrl.cycleTab(-1);
  assert.equal(ctrl.getSnapshot().activeTab.sessionId, sB.value.id);

  // Ctrl+1..9 jumps accurately
  await ctrl.activateTabByIndex(2);
  assert.equal(ctrl.getSnapshot().activeTab.kind, 'providers');

  // Closing active tab selects neighbor; closing all non-workbench tabs leaves workbench open
  await ctrl.closeTab('providers');
  await ctrl.closeTab('session:' + sA.value.id);
  await ctrl.closeTab('session:' + sB.value.id);
  assert.equal(ctrl.getSnapshot().tabs.length, 1);
  assert.equal(ctrl.getSnapshot().activeTab.kind, 'workbench');

  // Closing the lone workbench tab via Ctrl+W must NEVER close the user's window
  await ctrl.closeTab('workbench');
  assert.equal(ctrl.getSnapshot().tabs.length, 1);
  assert.equal(closeCalls, 0);

  ctrl.destroy();
  assert.equal(winSubs.size, 0, 'destroy unsubscribes window.onState');
});

test('multi-provider chat creation, providers.models, default model omission, and per-provider readiness', async () => {
  const createPayloads = [];
  const checked = [];
  const subs = new Set();
  const db = new Map();

  let providers = [
    { id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' },
    { id: 'claude', name: 'Claude Code', found: true, kind: 'launcher', adapter: 'chat' },
    { id: 'pi', name: 'Pi', found: false, kind: null, adapter: 'chat' },
    { id: 'agy', name: 'Antigravity (agy)', found: true, kind: 'native', adapter: 'detect-only' }
  ];

  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: structuredClone(providers) }; },
      async check({ id }) { checked.push(id); return { ok: true, value: { id, version: '2.1.0', ready: true } }; },
      async models({ id }) {
        if (id === 'claude') {
          return { ok: true, value: { items: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }], allowCustom: true } };
        }
        return { ok: true, value: { items: [{ id: 'gpt-5.4', label: 'GPT-5.4' }], allowCustom: false } };
      }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [...db.values()], next: null } }; },
      async get({ id }) { return { ok: true, value: { session: db.get(id), turns: [], nextBeforeSeq: null } }; },
      async create(input) {
        createPayloads.push(structuredClone(input));
        const s = { id: '10000000-0000-4000-8000-00000000000' + createPayloads.length, ...input, updatedAt: Date.now() };
        db.set(s.id, s);
        return { ok: true, value: s };
      },
      async send() { return { ok: true, value: { operationId: '11111111-1111-4111-8111-111111111111', duplicate: false } }; },
      onChange(fn) { subs.add(fn); return () => subs.delete(fn); }
    }
  };

  const ctrl = createDeskController({ bridge });
  await ctrl.init();

  // Both codex (native) and claude (launcher) are chat-capable; pi (not found) and agy (detect-only) are not
  assert.deepEqual(ctrl.getSnapshot().chatProviders.map(p => p.id), ['codex', 'claude']);
  assert.equal(await ctrl.checkProvider('agy'), null);
  assert.equal(await ctrl.checkProvider('pi'), null);

  // Can check launcher-based chat provider (claude)
  const chk = await ctrl.checkProvider('claude');
  assert.equal(chk.ok, true);
  assert.deepEqual(checked, ['claude']);

  // Load models for claude
  const m = await ctrl.loadProviderModels('claude');
  assert.equal(m.allowCustom, true);
  assert.equal(m.items[0].id, 'claude-sonnet-4-6');

  // Create with default model -> `model` key MUST NOT be sent
  const sDefault = await ctrl.createSession({ providerId: 'claude', title: '默认模型会话', model: '' });
  assert.equal(sDefault.ok, true);
  assert.equal('model' in createPayloads[0], false);

  // Create with explicit model -> `model` is sent and stored on summary
  const sExplicit = await ctrl.createSession({ providerId: 'claude', title: '指定模型会话', model: 'claude-sonnet-4-6' });
  assert.equal(sExplicit.ok, true);
  assert.equal(createPayloads[1].model, 'claude-sonnet-4-6');
  assert.equal(ctrl.getSnapshot().activeSession.model, 'claude-sonnet-4-6');

  // If claude later becomes unavailable, claude session blocks sending while codex session stays ready
  const sCodex = await ctrl.createSession({ providerId: 'codex', title: 'Codex 对话' });
  providers = providers.map(p => p.id === 'claude' ? { ...p, found: false, kind: null } : p);
  await ctrl.loadProviders();

  await ctrl.selectSession(sExplicit.value.id);
  ctrl.setDraft(sExplicit.value.id, '测试文字');
  assert.equal(ctrl.getSnapshot().activeProviderReady, false);
  assert.equal(ctrl.getSnapshot().canSendActive, false);

  await ctrl.selectSession(sCodex.value.id);
  ctrl.setDraft(sCodex.value.id, '测试文字');
  assert.equal(ctrl.getSnapshot().activeProviderReady, true);
  assert.equal(ctrl.getSnapshot().canSendActive, true);
  ctrl.destroy();
});

test('read-only library listing, search, source picker, history pagination, and branching never auto-sends or leaks paths', async () => {
  const listCalls = [];
  const branchCalls = [];
  let sendCount = 0;
  let connected = true;
  let sourceLabel = '牛马工厂主目录（只读）';

  const libItem1 = {
    id: 'lib-1',
    title: '旧工厂真实历史：排查发版脚本',
    providerId: 'claude',
    updatedAt: Date.now() - 10000,
    sourceLabel: '豹冲 · 主工厂',
    model: 'claude-sonnet-4-6'
  };
  const libItem2 = {
    id: 'lib-2',
    title: '旧工厂真实历史：接口评审',
    providerId: 'codex',
    updatedAt: Date.now() - 20000,
    sourceLabel: '豹拉 · 主工厂'
  };

  const desktopDb = new Map();
  const bridge = {
    version: 1,
    providers: {
      async list() {
        return {
          ok: true,
          value: [
            { id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' },
            { id: 'claude', name: 'Claude Code', found: true, kind: 'native', adapter: 'chat' }
          ]
        };
      },
      async check({ id }) { return { ok: true, value: { id, version: '1.0.0', ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [...desktopDb.values()], next: null } }; },
      async get({ id }) { return { ok: true, value: { session: desktopDb.get(id), turns: [], nextBeforeSeq: null } }; },
      async create({ providerId, title, model }) {
        const s = { id: '33333333-3333-4333-8333-333333333333', providerId, title, ...(model ? { model } : {}), updatedAt: Date.now() };
        desktopDb.set(s.id, s);
        return { ok: true, value: s };
      },
      async send() { sendCount++; return { ok: true, value: { operationId: '44444444-4444-4444-8444-444444444444', duplicate: false } }; },
      onChange() { return () => {}; }
    },
    library: {
      async list(input = {}) {
        listCalls.push(structuredClone(input));
        const all = [libItem1, libItem2].filter(x => !input.query || x.title.includes(input.query));
        if (!input.cursor && all.length > 1) {
          return { ok: true, value: { source: { connected, label: sourceLabel }, items: [all[0]], next: 'cursor-2' } };
        }
        return { ok: true, value: { source: { connected, label: sourceLabel }, items: input.cursor ? [all[1]] : all, next: null } };
      },
      async get({ id, before }) {
        if (before === 'm-2') {
          return {
            ok: true,
            value: {
              session: libItem1,
              messages: [{ id: 'm-1', role: 'user', text: '更早的原始问题', time: Date.now() - 60000 }],
              nextBefore: null
            }
          };
        }
        return {
          ok: true,
          value: {
            session: libItem1,
            messages: [
              { id: 'm-2', role: 'user', text: '最新原始问题', time: Date.now() - 20000 },
              { id: 'm-3', role: 'assistant', text: '原始回复内容', time: Date.now() - 15000 }
            ],
            nextBefore: 'm-2'
          }
        };
      },
      async chooseSource() {
        sourceLabel = '自定义历史目录（只读）';
        return { ok: true, value: { connected: true, label: sourceLabel } };
      },
      async branch(input) {
        branchCalls.push(structuredClone(input));
        const branched = {
          id: '55555555-5555-4555-8555-555555555555',
          providerId: libItem1.providerId,
          title: libItem1.title + '（桌面副本）',
          model: libItem1.model,
          updatedAt: Date.now()
        };
        desktopDb.set(branched.id, branched);
        return { ok: true, value: branched };
      }
    }
  };

  const ctrl = createDeskController({ bridge });
  await ctrl.init();
  assert.equal(ctrl.getSnapshot().capabilities.library, true);
  assert.equal(ctrl.getSnapshot().libraryItems.length, 1);
  assert.equal(ctrl.getSnapshot().libraryNext, 'cursor-2');

  // Paginate library list
  await ctrl.loadLibrary({ append: true });
  assert.equal(ctrl.getSnapshot().libraryItems.length, 2);

  // Search library
  await ctrl.loadLibrary({ append: false, query: '发版' });
  assert.equal(ctrl.getSnapshot().libraryItems.length, 1);
  assert.equal(listCalls.at(-1).query, '发版');

  // Choose source
  await ctrl.chooseLibrarySource();
  assert.equal(ctrl.getSnapshot().librarySource.label, '自定义历史目录（只读）');

  // Open read-only library tab & load older messages
  await ctrl.selectLibrarySession('lib-1');
  assert.equal(ctrl.getSnapshot().activeTab.kind, 'library');
  assert.equal(ctrl.getSnapshot().libraryMessages.length, 2);
  await ctrl.loadLibraryDetail({ older: true });
  assert.equal(ctrl.getSnapshot().libraryMessages.length, 3);
  assert.equal(ctrl.getSnapshot().libraryMessages[0].id, 'm-1');

  // Branch to desktop -> passes ONLY { id }, creates desktop tab, NEVER auto-sends
  const branched = await ctrl.branchLibrarySession('lib-1');
  assert.equal(branched.ok, true);
  assert.deepEqual(branchCalls, [{ id: 'lib-1' }]);
  assert.equal(sendCount, 0, 'branching must never auto-send messages');
  assert.equal(ctrl.getSnapshot().activeTab.kind, 'session');
  assert.equal(ctrl.getSnapshot().activeSessionId, branched.value.id);
  assert.equal(ctrl.getSnapshot().sidebarSection, 'sessions');
  ctrl.destroy();
});

test('idempotent operationId retry after dropped IPC receipt still works cleanly', async () => {
  const { makeMock } = await import(mockUrl);
  const base = makeMock({ delay: 10, scenario: 'normal' });
  const sentOps = [];
  let dropNextReceipt = true;

  const bridge = {
    ...base,
    sessions: {
      ...base.sessions,
      async send(input) {
        sentOps.push({ ...input });
        if (dropNextReceipt) {
          dropNextReceipt = false;
          await base.sessions.send(input);
          throw new Error('IPC reply lost');
        }
        return base.sessions.send(input);
      }
    }
  };

  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  let idx = 0;
  const ctrl = createDeskController({ bridge, randomUUID: () => ids[idx++] });
  await ctrl.init();
  const s = await ctrl.createSession({ providerId: 'codex', title: '幂等重试测试' });
  ctrl.setDraft(s.value.id, '幂等正文');

  const r1 = await ctrl.sendMessage(s.value.id);
  assert.equal(r1.ok, false);
  assert.equal(ctrl.getSnapshot().activePending.retryable, true);

  const r2 = await ctrl.sendMessage(s.value.id);
  assert.equal(r2.ok, true);
  assert.equal(r2.value.duplicate, true);
  assert.equal(sentOps[0].operationId, sentOps[1].operationId);
  ctrl.destroy();
});

test('controller refuses missing bridge honestly without mock fallback', async () => {
  assert.equal(isValidBridge(undefined), false);
  const ctrl = createDeskController({ bridge: undefined });
  await ctrl.init();
  assert.equal(ctrl.getSnapshot().bridgeReady, false);
  assert.match(ctrl.getSnapshot().bridgeError, /window\.oxDesktop/);
  ctrl.destroy();
});

test('safeAvatarUrl accepts only safe local/same-origin raster URLs and rejects external/file/svg/script URLs', () => {
  const issued='oxdesk://app/avatars/'+'a'.repeat(64);
  assert.equal(fmt.safeAvatarUrl(issued), issued);
  assert.equal(fmt.safeAvatarUrl('oxdesk://app/avatars/abc123.png'), '');
  assert.equal(fmt.safeAvatarUrl('oxdesk://app/avatar/0123456789abcdef'), '');
  assert.equal(fmt.safeAvatarUrl('avatars/baola.webp','oxdesk://app'), '');
  assert.equal(fmt.safeAvatarUrl('avatars/baola.webp','http://127.0.0.1:4321'), 'avatars/baola.webp');
  assert.equal(fmt.safeAvatarUrl('http://127.0.0.1:4321/avatars/a.png', 'http://127.0.0.1:4321'), 'http://127.0.0.1:4321/avatars/a.png');

  // Unsafe schemes, traversal, external hosts, or active SVG/HTML must be rejected -> fallback to neutral placeholder
  for (const bad of [
    '', '   ', null, undefined,
    'https://cdn.example.com/a.png',
    'http://127.0.0.1:9999/avatars/a.png',
    'file:///C:/Users/Shift/avatar.png',
    'data:image/svg+xml,<svg/>',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    'oxdesk://app/avatars/a.svg',
    'oxdesk://app/../secret.png',
    'oxdesk://evil/avatar.png',
    'avatars/../../secret.png'
  ]) {
    assert.equal(fmt.safeAvatarUrl(bad, 'http://127.0.0.1:4321'), '', `expected rejection for ${String(bad)}`);
  }
});

test('employee tab metadata propagates avatarUrl and keeps ordinary vs employee tabs distinct across many tabs', async () => {
  const employees = Array.from({ length: 12 }, (_, i) => ({
    id: 'emp-' + (i + 1),
    title: i === 2 ? '资深跨端桌面客户端架构与性能负责人王小牛' : '员工' + (i + 1),
    providerId: i % 2 === 0 ? 'codex' : 'claude',
    updatedAt: Date.now() - i * 1000,
    sourceLabel: '本机工厂',
    ...(i % 2 === 0 ? { avatarUrl: 'oxdesk://app/avatars/emp-' + (i + 1) + '.png' } : {})
  }));
  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' }] }; },
      async check({ id }) { return { ok: true, value: { id, version: '0.153.4', ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [], next: null } }; },
      async get({ id }) { return { ok: true, value: { session: { id, title: '普通会话标题', providerId: 'codex', updatedAt: Date.now() }, turns: [], nextBeforeSeq: null } }; },
      async create({ providerId, title }) { return { ok: true, value: { id: '99999999-9999-4999-8999-999999999999', providerId, title, updatedAt: Date.now() } }; },
      async send() { return { ok: true, value: { operationId: '88888888-8888-4888-8888-888888888888', duplicate: false } }; },
      onChange() { return () => {}; }
    },
    library: {
      async list() { return { ok: true, value: { source: { connected: true, label: '本机工厂' }, items: employees, next: null } }; },
      async get({ id }) { return { ok: true, value: { session: employees.find(e => e.id === id), messages: [], nextBefore: null } }; },
      async status() { return { ok: true, value: { online: true, canSend: true } }; }
    }
  };

  const ctrl = createDeskController({ bridge });
  await ctrl.init();
  for (const e of employees) {
    await ctrl.selectLibrarySession(e.id);
  }
  await ctrl.createSession({ providerId: 'codex', title: '普通会话标题' });

  const snap = ctrl.getSnapshot();
  assert.equal(snap.tabs.length, 14); // workbench + 12 employees + 1 ordinary session
  const tabWithAvatar = snap.tabs.find(t => t.libraryId === 'emp-1');
  const tabNoAvatar = snap.tabs.find(t => t.libraryId === 'emp-2');
  const ordinaryTab = snap.tabs.find(t => t.kind === 'session');
  assert.equal(tabWithAvatar.avatarUrl, 'oxdesk://app/avatars/emp-1.png');
  assert.equal(tabNoAvatar.avatarUrl, '');
  assert.equal(ordinaryTab.title, '普通会话标题');
  ctrl.destroy();
});

test('6 official providers, kind=package, check auth=unverified wording, and zcode explicit configure', async () => {
  let zcodeConfigured = false;
  const configureCalls = [];

  const bridge = {
    version: 1,
    providers: {
      async list() {
        return {
          ok: true,
          value: [
            { id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' },
            { id: 'claude', name: 'Claude Code', found: true, kind: 'launcher', adapter: 'chat' },
            { id: 'pi', name: 'Pi', found: true, kind: 'package', adapter: 'chat' },
            { id: 'agy', name: 'Antigravity (agy)', found: true, kind: 'native', adapter: 'detect-only' },
            { id: 'kimi', name: 'Kimi', found: true, kind: 'package', adapter: 'chat' },
            { id: 'zcode', name: 'ZCode', found: zcodeConfigured, kind: zcodeConfigured ? 'package' : null, adapter: 'chat' }
          ]
        };
      },
      async check({ id }) {
        if (id === 'kimi') return { ok: true, value: { id, version: '1.2.0', ready: true, auth: 'unverified' } };
        return { ok: true, value: { id, version: '0.153.4', ready: true, auth: 'verified' } };
      },
      async configure({ id }) {
        configureCalls.push(id);
        if (configureCalls.length === 1) return { ok: true, value: { configured: false } };
        zcodeConfigured = true;
        return { ok: true, value: { configured: true } };
      }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [], next: null } }; },
      async get() { return { ok: false, error: { code: 'notFound', message: '无' } }; },
      async create({ providerId, title }) { return { ok: true, value: { id: '77777777-7777-4777-8777-777777777777', providerId, title, updatedAt: Date.now() } }; },
      async send() { return { ok: true, value: { operationId: '88888888-8888-4888-8888-888888888888', duplicate: false } }; },
      onChange() { return () => {}; }
    }
  };

  const ctrl = createDeskController({ bridge });
  await ctrl.init();
  assert.equal(ctrl.getSnapshot().capabilities.providerConfigure, true);
  assert.deepEqual(ctrl.getSnapshot().chatProviders.map(p => p.id), ['codex', 'claude', 'pi', 'kimi']);

  // package kind label & unverified check wording (never claims login verified)
  assert.equal(fmt.providerKindLabel('package'), '受信 Node CLI 包');
  await ctrl.checkProvider('kimi');
  const kimiRow = ctrl.getSnapshot().providers.find(p => p.id === 'kimi');
  const kimiMeta = fmt.providerStatusMeta(kimiRow, ctrl.getSnapshot().providerChecks.kimi);
  assert.match(kimiMeta.badge, /CLI 可调用/);
  assert(!/已验证登录/.test(kimiMeta.capabilityLabel));

  // zcode configure: first cancel (configured:false), then confirm (configured:true -> reloads providers)
  const cancelRes = await ctrl.configureProvider('zcode');
  assert.equal(cancelRes.value.configured, false);
  assert.equal(ctrl.getSnapshot().chatProviders.some(p => p.id === 'zcode'), false);

  const okRes = await ctrl.configureProvider('zcode');
  assert.equal(okRes.value.configured, true);
  assert.deepEqual(configureCalls, ['zcode', 'zcode']);
  assert.equal(ctrl.getSnapshot().chatProviders.some(p => p.id === 'zcode'), true);
  ctrl.destroy();
});

test('original factory worker direct talk (status/talk/receipt), offline readability, no auto-resend, and no fake reply', async () => {
  const talkCalls = [];
  const receiptCalls = [];
  let online = false;
  let canSend = false;
  let reason = '旧工厂服务未启动';
  let receiptState = 'pending';
  let messages = [
    { id: 'm-1', role: 'user', text: '旧记录提问', time: Date.now() - 60000 },
    { id: 'm-2', role: 'assistant', text: '旧记录回复', time: Date.now() - 50000 }
  ];
  const worker = {
    id: 'worker-baola',
    title: '豹拉',
    providerId: 'codex',
    updatedAt: Date.now() - 50000,
    sourceLabel: '原工厂正式员工'
  };

  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' }] }; },
      async check({ id }) { return { ok: true, value: { id, version: '0.153.4', ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [], next: null } }; },
      async get() { return { ok: false, error: { code: 'notFound', message: '无' } }; },
      async create() { return { ok: false, error: { code: 'invalid', message: '无' } }; },
      async send() { return { ok: false, error: { code: 'invalid', message: '无' } }; },
      onChange() { return () => {}; }
    },
    library: {
      async list() { return { ok: true, value: { source: { connected: true, label: '牛马工厂本机' }, items: [worker], next: null } }; },
      async get() { return { ok: true, value: { session: worker, messages: structuredClone(messages), nextBefore: null } }; },
      async status() { return { ok: true, value: { online, canSend, reason } }; },
      async talk(input) {
        talkCalls.push(structuredClone(input));
        return { ok: true, value: { operationId: input.operationId, requestId: 'req-100', status: receiptState } };
      },
      async receipt(input) {
        receiptCalls.push(structuredClone(input));
        return { ok: true, value: { operationId: input.operationId, requestId: 'req-100', status: receiptState } };
      }
    }
  };

  let uid = 0;
  const uuids = [
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'
  ];
  const ctrl = createDeskController({ bridge, randomUUID: () => uuids[uid++] });
  await ctrl.init();

  // 1. Offline: worker list & history are 100% readable, talk is cleanly disabled
  await ctrl.selectLibrarySession('worker-baola');
  assert.equal(ctrl.getSnapshot().libraryMessages.length, 2);
  assert.equal(ctrl.getSnapshot().activeLibraryStatus.online, false);
  ctrl.setLibraryDraft('worker-baola', '离线时草稿');
  assert.equal(ctrl.getSnapshot().canTalkActiveLibrary, false);
  const blocked = await ctrl.talkToLibraryWorker('worker-baola');
  assert.equal(blocked.ok, false);
  assert.equal(talkCalls.length, 0);

  // 2. Service comes online -> manual refresh enables talk
  online = true;
  canSend = true;
  reason = '';
  await ctrl.refreshActiveLibrary();
  assert.equal(ctrl.getSnapshot().activeLibraryStatus.online, true);
  assert.equal(ctrl.getSnapshot().canTalkActiveLibrary, true);

  // 3. Talk with explicit mode=queue -> 1 click = 1 UUID, acceptance does NOT fake a worker reply in messages!
  ctrl.setLibraryTalkMode('worker-baola', 'queue');
  const sent = await ctrl.talkToLibraryWorker('worker-baola');
  assert.equal(sent.ok, true);
  assert.deepEqual(talkCalls[0], {
    id: 'worker-baola',
    text: '离线时草稿',
    operationId: uuids[0],
    mode: 'queue'
  });
  assert.equal(ctrl.getSnapshot().libraryMessages.length, 2, 'acceptance must never fabricate a worker reply');
  assert.equal(ctrl.getSnapshot().activeLibraryReceipts.length, 1);
  assert.equal(ctrl.getSnapshot().activeLibraryReceipts[0].status, 'pending');

  // 4. Check receipt while processing -> updates status without duplicating talk
  receiptState = 'processing';
  await ctrl.checkLibraryReceipt('worker-baola', uuids[0]);
  assert.equal(ctrl.getSnapshot().activeLibraryReceipts[0].status, 'processing');
  assert.equal(talkCalls.length, 1, 'receipt check must never auto-resend');

  // 5. Worker completes & real history updates -> receipt check sees completed and refreshes real messages
  receiptState = 'completed';
  messages.push(
    { id: 'm-3', role: 'user', text: '离线时草稿', time: Date.now() - 2000 },
    { id: 'm-4', role: 'assistant', text: '豹拉本人的真实回复', time: Date.now() - 1000 }
  );
  await ctrl.checkLibraryReceipt('worker-baola', uuids[0]);
  assert.equal(ctrl.getSnapshot().activeLibraryReceipts[0].status, 'completed');
  assert.equal(ctrl.getSnapshot().libraryMessages.length, 4);
  assert.equal(ctrl.getSnapshot().libraryMessages[3].text, '豹拉本人的真实回复');
  assert.equal(receiptCalls.length, 2);

  // 6. Attempted legacy mode='auto' is rejected; explicit mode='steer' is carried with a fresh UUID
  ctrl.setLibraryTalkMode('worker-baola', 'auto');
  assert.equal(ctrl.getSnapshot().activeLibraryMode, 'queue');
  ctrl.setLibraryTalkMode('worker-baola', 'steer');
  assert.equal(ctrl.getSnapshot().activeLibraryMode, 'steer');
  ctrl.setLibraryDraft('worker-baola', '第二条给本人的消息');
  await ctrl.talkToLibraryWorker('worker-baola');
  assert.equal(talkCalls[1].operationId, uuids[1]);
  assert.equal(talkCalls[1].mode, 'steer');
  ctrl.destroy();
});

test('service status, restart guard (nativeRunning > 0 / unknown), native-confirm start/restart, QR matrix validation, and panel-only visibility polling', async () => {
  // Pure QR matrix & quiet-zone layout checks (21..177 supported, >=4 quiet zone)
  const mkMatrix = n => Array.from({ length: n }, (_, r) =>
    Array.from({ length: n }, (_, c) => ((r + c) % 2 === 0 ? '1' : '0')).join('')
  );
  for (const size of [21, 32, 37, 177]) {
    const v = fmt.validateQrMatrix(mkMatrix(size));
    assert.equal(v.ok, true, `size ${size} should be valid`);
    const layout = fmt.computeQrCanvasLayout(v.rows, v.cols, 196, 4);
    assert(layout.quiet >= 4, 'quiet zone must be at least 4 modules');
    assert(layout.scale >= 1, 'pixel scale must be positive integer');
    assert.equal(layout.width, (size + layout.quiet * 2) * layout.scale);
    assert.equal(layout.height, (size + layout.quiet * 2) * layout.scale);
  }
  for (const bad of [null, [], mkMatrix(20), mkMatrix(178), ['1'.repeat(21), '1'.repeat(20)], Array(21).fill('0'.repeat(20) + '2')]) {
    assert.equal(fmt.validateQrMatrix(bad).ok, false, 'invalid QR matrix must be rejected');
  }

  let visible = true;
  let statusCalls = 0;
  let startCalls = 0;
  let restartCalls = 0;
  let pairCalls = 0;
  let currentStatus = {
    core: 'online',
    nativeRunning: 2,
    employeesRunning: 1,
    employeesQueued: 3,
    employeeService: 'online',
    lanOrigin: 'http://192.168.1.24:3100'
  };
  let restartResult = { ok: true, value: { started: false } };
  let pairResult = { ok: true, value: { origin: 'http://192.168.1.24:3100', modules: mkMatrix(25) } };

  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' }] }; },
      async check({ id }) { return { ok: true, value: { id, version: '0.153.4', ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [], next: null } }; },
      async get() { return { ok: false, error: { code: 'notFound', message: '无' } }; },
      async create() { return { ok: false, error: { code: 'invalid', message: '无' } }; },
      async send() { return { ok: false, error: { code: 'invalid', message: '无' } }; },
      onChange() { return () => {}; }
    },
    service: {
      async status() { statusCalls++; return { ok: true, value: structuredClone(currentStatus) }; },
      async start() {
        startCalls++;
        currentStatus = { ...currentStatus, core: 'online', nativeRunning: 0 };
        return { ok: true, value: { started: true } };
      },
      async restart() {
        restartCalls++;
        if (restartResult.ok && restartResult.value.started) {
          currentStatus = { ...currentStatus, core: 'starting', nativeRunning: 0 };
        }
        return structuredClone(restartResult);
      },
      async pair() { pairCalls++; return structuredClone(pairResult); }
    }
  };

  const ctrl = createDeskController({ bridge, isVisible: () => visible });
  await ctrl.init();
  assert.equal(ctrl.getSnapshot().capabilities.service, true);
  assert.equal(statusCalls, 1, 'init fetches service status once');
  assert.equal(ctrl.getSnapshot().servicePanelOpen, false);

  // Guard: nativeRunning > 0 must block restart without invoking bridge.service.restart()
  assert.equal(fmt.serviceStatusMeta(ctrl.getSnapshot().serviceStatus).canRestart, false);
  const blockedBusy = await ctrl.restartService();
  assert.equal(blockedBusy.ok, false);
  assert.equal(restartCalls, 0);

  // Guard: nativeRunning === null (unknown) must also block restart
  currentStatus = { ...currentStatus, nativeRunning: null };
  await ctrl.loadServiceStatus();
  assert.equal(fmt.serviceStatusMeta(ctrl.getSnapshot().serviceStatus).canRestart, false);
  const blockedUnknown = await ctrl.restartService();
  assert.equal(blockedUnknown.ok, false);
  assert.equal(restartCalls, 0);

  // Safe restart: nativeRunning === 0 && core === 'online' calls bridge.service.restart directly (no renderer double-confirm)
  currentStatus = { ...currentStatus, nativeRunning: 0 };
  await ctrl.loadServiceStatus();
  assert.equal(fmt.serviceStatusMeta(ctrl.getSnapshot().serviceStatus).canRestart, true);

  // User cancels native confirm dialog -> started:false produces no error
  restartResult = { ok: true, value: { started: false } };
  const cancelled = await ctrl.restartService();
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.value.started, false);
  assert.equal(restartCalls, 1);
  assert.equal(ctrl.getSnapshot().serviceError, null);

  // User confirms native dialog -> started:true refreshes status
  restartResult = { ok: true, value: { started: true } };
  const restarted = await ctrl.restartService();
  assert.equal(restarted.ok, true);
  assert.equal(restarted.value.started, true);
  assert.equal(ctrl.getSnapshot().serviceStatus.core, 'starting');

  // Offline -> startService transitions to online
  currentStatus = { ...currentStatus, core: 'offline', nativeRunning: 0 };
  await ctrl.loadServiceStatus();
  assert.equal(fmt.serviceStatusMeta(ctrl.getSnapshot().serviceStatus).canStart, true);
  const started = await ctrl.startService();
  assert.equal(started.ok, true);
  assert.equal(startCalls, 1);
  assert.equal(ctrl.getSnapshot().serviceStatus.core, 'online');

  // On-demand QR pair loading & invalid matrix rejection
  ctrl.setServicePanelOpen(true);
  await ctrl.toggleServicePair(true);
  assert.equal(pairCalls, 1);
  assert.equal(ctrl.getSnapshot().servicePair.origin, 'http://192.168.1.24:3100');
  assert.equal(ctrl.getSnapshot().servicePair.modules.length, 25);

  pairResult = { ok: true, value: { origin: 'http://192.168.1.24:3100', modules: ['bad'] } };
  const badPair = await ctrl.loadServicePair({ force: true });
  assert.equal(badPair.ok, false);
  assert.equal(ctrl.getSnapshot().servicePair, null);
  assert(ctrl.getSnapshot().servicePairError);

  // Closing panel collapses pair view and stops background polling cleanly
  ctrl.setServicePanelOpen(false);
  assert.equal(ctrl.getSnapshot().servicePanelOpen, false);
  assert.equal(ctrl.getSnapshot().servicePairOpen, false);
  visible = false;
  ctrl.syncVisibleReceipts();
  ctrl.destroy();
});

test('workspace browser, read-only files, controlled plugins (enabled-only), deduplicated publish, and ui.command reply', async () => {
  assert.equal(fmt.isBrowserTabId('browser:11111111-1111-4111-8111-111111111111'), true);
  assert.equal(fmt.isBrowserTabId('11111111-1111-4111-8111-111111111111'), false);
  assert.equal(fmt.normalizeBrowserUrl('example.com/docs').url, 'https://example.com/docs');
  assert.equal(fmt.normalizeBrowserUrl('javascript:alert(1)').ok, false);
  assert.equal(fmt.normalizeBrowserUrl('file:///C:/secret').ok, false);
  assert.equal(fmt.matchesShortcutChord({ ctrlKey: true, shiftKey: true, altKey: false, key: 'P' }, 'Ctrl+Shift+P'), true);

  const browserCalls = [];
  const browserSubs = new Set();
  const toolEventSubs = new Set();
  const publishCalls = [];
  const replyCalls = [];
  const toolCalls = [];

  let pluginsState = [
    {
      id: 'plug-notes',
      name: '工作备忘',
      enabled: true,
      capabilities: ['ui.page', 'message.decorate'],
      source: 'builtin',
      needsApproval: false,
      contributes: {
        sidebar: [{ id: 'sb-notes', title: '每日备忘', page: 'overview' }],
        pages: [{ id: 'overview', title: '备忘概览', text: '纯文本插件页内容', actions: [{ id: 'ping', title: '运行检查' }] }],
        message: { prefix: '[已启用前缀]', suffix: '[已启用后缀]' },
        shortcuts: [{ key: 'Alt+K', action: 'ping' }]
      }
    },
    {
      id: 'plug-disabled',
      name: '未启用扩展',
      enabled: false,
      capabilities: ['files.read'],
      source: 'local',
      needsApproval: true,
      contributes: {
        sidebar: [{ id: 'sb-off', title: '不该显示', page: 'off' }],
        pages: [{ id: 'off', title: '禁用页', text: '不应可见', actions: [{ id: 'boom', title: '执行' }] }],
        message: { prefix: '[禁用前缀]' },
        shortcuts: [{ key: 'Alt+D', action: 'boom' }]
      }
    }
  ];

  let pickCancelOnce = true;
  const sessionItem = { id: 'sess-1', providerId: 'codex', title: '已有普通会话', updatedAt: Date.now() };
  const empItem = { id: 'emp-1', title: '豹拉', providerId: 'codex', updatedAt: Date.now(), sourceLabel: '本机工厂' };

  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' }] }; },
      async check({ id }) { return { ok: true, value: { id, version: '0.153.4', ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [sessionItem], next: null } }; },
      async get() { return { ok: true, value: { session: sessionItem, turns: [], nextBeforeSeq: null } }; },
      async create() { return { ok: true, value: sessionItem }; },
      async send() { return { ok: true, value: { operationId: 'op-1', duplicate: false } }; },
      onChange() { return () => {}; }
    },
    library: {
      async list() { return { ok: true, value: { source: { connected: true, label: '本机工厂' }, items: [empItem], next: null } }; },
      async get() { return { ok: true, value: { session: empItem, messages: [], nextBefore: null } }; },
      async status() { return { ok: true, value: { online: true, canSend: true } }; }
    },
    workspace: {
      async browser(input) {
        browserCalls.push(structuredClone(input));
        return { ok: true, value: { id: input.id } };
      },
      onBrowser(fn) { browserSubs.add(fn); return () => browserSubs.delete(fn); },
      async pickFolder() {
        if (pickCancelOnce) { pickCancelOnce = false; return { ok: true, value: null }; }
        return { ok: true, value: { rootId: 'root-1', label: '项目文档' } };
      },
      async publish(payload) { publishCalls.push(structuredClone(payload)); return { ok: true, value: undefined }; },
      async reply(payload) { replyCalls.push(structuredClone(payload)); return { ok: true, value: undefined }; }
    },
    tools: {
      async list() {
        return {
          ok: true,
          value: {
            tools: [
              { name: 'files.list', description: '列出目录', capability: 'files' },
              { name: 'files.read', description: '只读文件', capability: 'files' },
              { name: 'plugins.list', description: '列出插件', capability: 'plugins' },
              { name: 'plugins.enable', description: '启用插件', capability: 'plugins' },
              { name: 'plugins.disable', description: '停用插件', capability: 'plugins' },
              { name: 'plugins.run', description: '执行插件', capability: 'plugins' }
            ]
          }
        };
      },
      async call(req) {
        toolCalls.push(structuredClone(req));
        if (req.name === 'files.list') {
          if (req.input.path === 'docs') {
            return { ok: true, value: { entries: [{ name: 'guide.md', type: 'file', size: 128 }], truncated: false } };
          }
          return {
            ok: true,
            value: {
              entries: [
                { name: 'README.md', type: 'file', size: 2048 },
                { name: 'docs', type: 'folder', size: 0 }
              ],
              truncated: true
            }
          };
        }
        if (req.name === 'files.read') {
          return { ok: true, value: { text: '# 只读预览内容\nHello', truncated: false } };
        }
        if (req.name === 'plugins.list') {
          return { ok: true, value: { plugins: structuredClone(pluginsState) } };
        }
        if (req.name === 'plugins.enable') {
          pluginsState = pluginsState.map(p => p.id === req.input.id ? { ...p, enabled: true } : p);
          return { ok: true, value: { enabled: true } };
        }
        if (req.name === 'plugins.disable') {
          pluginsState = pluginsState.map(p => p.id === req.input.id ? { ...p, enabled: false } : p);
          return { ok: true, value: { enabled: false } };
        }
        if (req.name === 'plugins.run') {
          return { ok: true, value: { result: { ok: true, echo: req.input.action } } };
        }
        return { ok: false, error: { code: 'unsupported', message: 'unknown tool' } };
      },
      onEvent(fn) { toolEventSubs.add(fn); return () => toolEventSubs.delete(fn); }
    }
  };

  let uid = 0;
  const ctrl = createDeskController({ bridge, randomUUID: () => '11111111-1111-4111-8111-11111111111' + (++uid) });
  await ctrl.init();

  // 1. Enabled-only plugin contributions
  let snap = ctrl.getSnapshot();
  assert.equal(snap.hasFilesFeature, true);
  assert.equal(snap.hasPluginsFeature, true);
  assert.deepEqual(snap.pluginSidebarItems.map(x => x.pluginId), ['plug-notes']);
  assert.deepEqual(snap.pluginMessageDecorators.map(x => x.prefix), ['[已启用前缀]']);
  assert.deepEqual(snap.pluginShortcuts.map(x => x.key), ['Alt+K']);
  assert.equal((await ctrl.runPluginAction('plug-disabled', 'boom')).ok, false, 'disabled plugin must never run');
  assert.equal((await ctrl.runPluginAction('plug-notes', 'ping')).ok, true);
  assert.match(ctrl.getSnapshot().pluginActionResults['plug-notes'].text, /"echo": "ping"/);

  // Enable local plugin & notify via plugins.changed event
  await ctrl.togglePluginEnabled('plug-disabled', true);
  assert.equal(ctrl.getSnapshot().enabledPlugins.length, 2);
  pluginsState = pluginsState.map(p => p.id === 'plug-disabled' ? { ...p, enabled: false } : p);
  for (const fn of toolEventSubs) fn({ type: 'plugins.changed' });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(ctrl.getSnapshot().enabledPlugins.length, 1);

  // 2. Browser lifecycle: open -> navigate -> onBrowser update -> show bounds -> hide -> close
  const bOpen = await ctrl.openBrowserTab({ url: 'https://example.com' });
  assert.equal(bOpen.ok, true);
  const bId = bOpen.value.id;
  assert.match(bId, /^browser:/);
  assert.equal(browserCalls[0].action, 'open');
  await ctrl.navigateBrowser(bId, 'https://example.com/next');
  assert.equal(browserCalls[1].action, 'navigate');
  for (const fn of browserSubs) fn({ id: bId, url: 'https://example.com/next', title: '示例网页', canBack: true, canForward: false });
  assert.equal(ctrl.getSnapshot().activeTab.title, '示例网页');
  assert.equal(ctrl.getSnapshot().activeBrowser.canBack, true);
  const login = await ctrl.controlBrowser(bId, 'loginOptions');
  assert.equal(login.ok, true);
  assert.deepEqual(browserCalls.at(-1), { id: bId, action: 'loginOptions', expectedOrigin: 'https://example.com' });
  await ctrl.syncBrowserBounds(bId, { x: 268.4, y: 84.2, width: 730.6, height: 640.1 });
  assert.deepEqual(browserCalls.at(-1), { id: bId, action: 'show', bounds: { x: 268, y: 84, width: 731, height: 640 } });
  await ctrl.controlBrowser(bId, 'hide');
  assert.equal(browserCalls.at(-1).action, 'hide');
  await ctrl.closeTab(bId);
  assert.equal(browserCalls.at(-1).action, 'close');

  // 3. Files explorer: cancel pick -> pick -> list (folders first) -> enter folder -> up -> read preview
  ctrl.openFilesTab();
  await ctrl.pickFilesFolder(); // cancelled -> null
  assert.equal(ctrl.getSnapshot().filesRoot, null);
  await ctrl.pickFilesFolder();
  assert.equal(ctrl.getSnapshot().filesRoot.label, '项目文档');
  assert.equal(ctrl.getSnapshot().filesEntries[0].type, 'folder');
  assert.equal(ctrl.getSnapshot().filesTruncated, true);
  await ctrl.loadFilesList('docs');
  assert.equal(ctrl.getSnapshot().filesPath, 'docs');
  await ctrl.readFilePreview('docs/guide.md');
  assert.match(ctrl.getSnapshot().filesPreviewText, /只读预览内容/);
  await ctrl.navigateFilesUp();
  assert.equal(ctrl.getSnapshot().filesPath, '');

  // 4. workspace.publish deduplicates and NEVER leaks drafts/messages
  await ctrl.selectSession('sess-1');
  const pubBeforeDraft = publishCalls.length;
  ctrl.setDraft('sess-1', '机密草稿绝对不能上报给publish');
  assert.equal(publishCalls.length, pubBeforeDraft, 'draft edit must not trigger workspace.publish');
  assert(!JSON.stringify(publishCalls).includes('机密草稿'), 'publish payload must never include draft text');
  for (const p of publishCalls) {
    assert.deepEqual(Object.keys(p).sort(), ['activeTabId', 'tabs']);
    for (const t of p.tabs) assert.deepEqual(Object.keys(t).sort(), ['id', 'kind', 'title']);
  }

  // 5. tools.onEvent ui.command + workspace.reply
  for (const fn of toolEventSubs) fn({ type: 'ui.command', requestId: 'req-1', name: 'ui.tab.open', input: { kind: 'library', id: 'emp-1' } });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(ctrl.getSnapshot().activeTabId, 'library:emp-1');
  assert.deepEqual(replyCalls.at(-1), { requestId: 'req-1', ok: true });

  for (const fn of toolEventSubs) fn({ type: 'ui.command', requestId: 'req-2', name: 'ui.tab.open', input: { kind: 'plugin', pluginId: 'plug-notes', page: 'overview' } });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(ctrl.getSnapshot().activeTabId, 'plugin:plug-notes:overview');
  assert.deepEqual(replyCalls.at(-1), { requestId: 'req-2', ok: true });

  for (const fn of toolEventSubs) fn({ type: 'ui.command', requestId: 'req-3', name: 'ui.tab.activate', input: { id: 'files' } });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(ctrl.getSnapshot().activeTabId, 'files');
  assert.deepEqual(replyCalls.at(-1), { requestId: 'req-3', ok: true });

  for (const fn of toolEventSubs) fn({ type: 'ui.command', requestId: 'req-4', name: 'ui.tab.close', input: { id: 'files' } });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(ctrl.getSnapshot().tabs.some(t => t.id === 'files'), false);
  assert.deepEqual(replyCalls.at(-1), { requestId: 'req-4', ok: true });

  ctrl.destroy();
  assert.equal(browserSubs.size, 0);
  assert.equal(toolEventSubs.size, 0);
});

test('employee talk mode removes auto, defaults to queue, persists explicit choice across reopen, migrates legacy auto, sends explicit mode, and preserves historical receipts', async () => {
  // 1. Metadata & DOM options strictly expose only queue (排队) and steer (插话)
  assert.deepEqual(fmt.TALK_MODES, [
    { id: 'queue', label: '排队' },
    { id: 'steer', label: '插话' }
  ]);
  assert.equal(fmt.normalizeTalkMode(null), 'queue');
  assert.equal(fmt.normalizeTalkMode('auto'), 'queue');
  assert.equal(fmt.normalizeTalkMode('queue'), 'queue');
  assert.equal(fmt.normalizeTalkMode('steer'), 'steer');

  const html = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
  assert(!html.includes('library-mode-select'), 'native select for employee talk mode must be removed');
  const dockMatch = html.match(/<footer\s+id="library-composer-dock"[\s\S]*?<\/footer>/);
  assert(dockMatch, 'index.html must contain #library-composer-dock');
  assert(!/<select\b/i.test(dockMatch[0]), 'employee composer must NOT contain any native <select>');
  const groupMatch = dockMatch[0].match(/<div\s+id="library-mode-group"[^>]*role="radiogroup"[^>]*>([\s\S]*?)<\/div>/);
  assert(groupMatch, 'employee composer must contain #library-mode-group radiogroup');
  const modeBtns = [...groupMatch[1].matchAll(/<button\b[^>]*type="button"[^>]*role="radio"[^>]*data-talk-mode="([^"]+)"[^>]*>([^<]+)<\/button>/g)].map(m => ({
    value: m[1],
    label: m[2].trim()
  }));
  assert.deepEqual(modeBtns, [
    { value: 'queue', label: '排队' },
    { value: 'steer', label: '插话' }
  ]);
  const sessionViewMatch = html.match(/<section\s+id="view-session"[\s\S]*?<\/section>/);
  assert(sessionViewMatch && !sessionViewMatch[0].includes('data-talk-mode'), 'ordinary CLI session must NOT expose steer/queue toggle');

  const makeMemoryStorage = (initial = {}) => {
    const map = new Map(Object.entries(initial));
    return {
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: k => { map.delete(k); },
      dump: () => Object.fromEntries(map.entries())
    };
  };

  const makeWorkerBridge = (talkCalls, historicalReceipts = []) => ({
    version: 1,
    providers: {
      list: async () => ({ ok: true, value: [{ id: 'codex', name: 'Codex', found: true, adapter: 'chat', kind: 'native', source: 'bin' }] }),
      check: async () => ({ ok: true, value: { installed: true, compatible: true, auth: 'ready' } })
    },
    sessions: {
      list: async () => ({ ok: true, value: { items: [], next: null } }),
      create: async () => ({ ok: false, error: { code: 'unsupported', message: 'unused' } }),
      get: async () => ({ ok: false, error: { code: 'notFound', message: 'unused' } }),
      send: async () => ({ ok: false, error: { code: 'unsupported', message: 'unused' } }),
      rename: async () => ({ ok: false, error: { code: 'unsupported', message: 'unused' } }),
      delete: async () => ({ ok: false, error: { code: 'unsupported', message: 'unused' } }),
      onChange: () => () => {}
    },
    library: {
      list: async () => ({
        ok: true,
        value: {
          source: { connected: true, label: '本机工厂' },
          items: [{ id: 'emp-1', title: '豹拉', providerId: 'codex', sourceLabel: '本机工厂', updatedAt: Date.now() }],
          next: null
        }
      }),
      get: async ({ id }) => ({ ok: true, value: { session: { id, title: '豹拉', providerId: 'codex' }, messages: [], nextBefore: null } }),
      status: async () => ({ ok: true, value: { online: true, canSend: true, reason: '', receipts: historicalReceipts } }),
      talk: async payload => {
        talkCalls.push(payload);
        return { ok: true, value: { operationId: payload.operationId, requestId: 'req-' + talkCalls.length, status: 'pending' } };
      },
      receipt: async ({ operationId }) => ({ ok: true, value: { operationId, status: 'pending' } })
    }
  });

  // 2. First-time default is 'queue' and always sends explicit mode='queue'
  const store1 = makeMemoryStorage();
  const talkCalls1 = [];
  const legacyReceipt = { operationId: 'hist-op-1', requestId: 'hist-req-1', status: 'processing', mode: 'auto', text: '历史队列消息', createdAt: 1700000000000 };
  const plainReceipt = { operationId: 'hist-op-2', requestId: 'hist-req-2', status: 'pending', text: '无mode历史回执', createdAt: 1700000001000 };
  const ctrl1 = createDeskController({
    bridge: makeWorkerBridge(talkCalls1, [legacyReceipt, plainReceipt]),
    randomUUID: () => 'op-default-queue',
    storage: store1
  });
  await ctrl1.init();
  await ctrl1.selectLibrarySession('emp-1');
  assert.equal(ctrl1.getSnapshot().activeLibraryMode, 'queue');

  // Historical receipts must be preserved intact without injecting or rewriting their fields
  const restored = ctrl1.getSnapshot().activeLibraryReceipts;
  assert.equal(restored.length, 2);
  assert.equal(restored[0].operationId, 'hist-op-1');
  assert.equal(restored[0].mode, 'auto', 'existing historical receipt mode must not be rewritten');
  assert.equal(restored[1].operationId, 'hist-op-2');
  assert.equal('mode' in restored[1], false, 'historical receipt without mode must not be mutated to auto');

  ctrl1.setLibraryDraft('emp-1', '首条默认排队消息');
  await ctrl1.talkToLibraryWorker('emp-1');
  assert.deepEqual(talkCalls1[0], {
    id: 'emp-1',
    text: '首条默认排队消息',
    operationId: 'op-default-queue',
    mode: 'queue'
  });

  // 3. Explicit selection 'steer' persists and survives window reopen; invalid 'auto' is ignored
  ctrl1.setLibraryTalkMode('emp-1', 'steer');
  assert.equal(store1.getItem(fmt.TALK_MODE_STORAGE_KEY), 'steer');
  ctrl1.setLibraryTalkMode('emp-1', 'auto');
  assert.equal(ctrl1.getSnapshot().activeLibraryMode, 'steer', 'rejected auto must not clobber explicit steer');
  assert.equal(store1.getItem(fmt.TALK_MODE_STORAGE_KEY), 'steer');
  ctrl1.destroy();

  const talkCalls2 = [];
  const ctrl2 = createDeskController({
    bridge: makeWorkerBridge(talkCalls2),
    randomUUID: () => 'op-reopened-steer',
    storage: store1
  });
  await ctrl2.init();
  await ctrl2.selectLibrarySession('emp-1');
  assert.equal(ctrl2.getSnapshot().activeLibraryMode, 'steer', 'reopened window must restore last explicit choice');
  ctrl2.setLibraryDraft('emp-1', '重开窗口后应继续插话');
  await ctrl2.talkToLibraryWorker('emp-1');
  assert.deepEqual(talkCalls2[0], {
    id: 'emp-1',
    text: '重开窗口后应继续插话',
    operationId: 'op-reopened-steer',
    mode: 'steer'
  });
  ctrl2.destroy();

  // 4. Legacy stored 'auto' migrates cleanly to 'queue' (state + storage + payload)
  const legacyStore = makeMemoryStorage({ [fmt.TALK_MODE_STORAGE_KEY]: 'auto' });
  const talkCalls3 = [];
  const ctrl3 = createDeskController({
    bridge: makeWorkerBridge(talkCalls3),
    randomUUID: () => 'op-migrated-queue',
    storage: legacyStore
  });
  assert.equal(ctrl3.getSnapshot().activeLibraryMode, 'queue');
  assert.equal(legacyStore.getItem(fmt.TALK_MODE_STORAGE_KEY), 'queue', 'legacy stored auto must migrate to queue in storage');
  await ctrl3.init();
  await ctrl3.selectLibrarySession('emp-1');
  ctrl3.setLibraryDraft('emp-1', '旧auto迁移后的消息');
  await ctrl3.talkToLibraryWorker('emp-1');
  assert.deepEqual(talkCalls3[0], {
    id: 'emp-1',
    text: '旧auto迁移后的消息',
    operationId: 'op-migrated-queue',
    mode: 'queue'
  });
  ctrl3.destroy();
});

test('optional session title, client-default model:null override, settings models, usage pull-on-demand, and session promote workflow', async () => {
  const createPayloads = [];
  const toolCalls = [];
  const publishCalls = [];
  const replyCalls = [];
  const toolEventSubs = new Set();
  const db = new Map();

  let modelSettings = {
    session: { providerId: 'claude', model: 'claude-sonnet-4-6' },
    title: null,
    image: null,
    imageAdapter: false
  };
  let promoteState = { state: 'none' };
  let failPromoteInternal = false;
  let usageOffline = false;
  let uuidSeq = 0;

  const bridge = {
    version: 1,
    providers: {
      async list() {
        return {
          ok: true,
          value: [
            { id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' },
            { id: 'claude', name: 'Claude Code', found: true, kind: 'launcher', adapter: 'chat' }
          ]
        };
      },
      async check({ id }) { return { ok: true, value: { id, version: '1.0.0', ready: true } }; },
      async models({ id }) {
        return {
          ok: true,
          value: id === 'claude'
            ? { items: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }], allowCustom: true }
            : { items: [{ id: 'gpt-5.4', label: 'GPT-5.4' }], allowCustom: false }
        };
      }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [...db.values()], next: null } }; },
      async get({ id }) { return { ok: true, value: { session: db.get(id), turns: [], nextBeforeSeq: null } }; },
      async create(input) {
        createPayloads.push(structuredClone(input));
        const s = {
          id: 'sess-' + createPayloads.length,
          providerId: input.providerId,
          title: input.title,
          ...(typeof input.model === 'string' && input.model ? { model: input.model } : {}),
          updatedAt: Date.now()
        };
        db.set(s.id, s);
        return { ok: true, value: s };
      },
      async send() { return { ok: true, value: { operationId: 'op-1', duplicate: false } }; },
      onChange() { return () => {}; }
    },
    workspace: {
      async publish(payload) { publishCalls.push(structuredClone(payload)); return { ok: true, value: undefined }; },
      async reply(payload) { replyCalls.push(structuredClone(payload)); return { ok: true, value: undefined }; }
    },
    tools: {
      async list() {
        return {
          ok: true,
          value: {
            tools: [
              { name: 'settings.models.get', description: '读取默认模型', capability: 'settings' },
              { name: 'settings.models.set', description: '保存默认模型', capability: 'settings' },
              { name: 'usage.read', description: '读取用量', capability: 'usage' },
              { name: 'sessions.promote', description: '申请转员工', capability: 'sessions' },
              { name: 'sessions.promotion', description: '查询转员工状态', capability: 'sessions' }
            ]
          }
        };
      },
      async call(req) {
        toolCalls.push(structuredClone(req));
        if (req.name === 'settings.models.get') {
          return { ok: true, value: structuredClone(modelSettings) };
        }
        if (req.name === 'settings.models.set') {
          const { purpose, providerId, model } = req.input;
          modelSettings = {
            ...modelSettings,
            [purpose]: providerId ? { providerId, model: model || null } : null,
            imageAdapter: false
          };
          return { ok: true, value: structuredClone(modelSettings) };
        }
        if (req.name === 'usage.read') {
          if (usageOffline) {
            return {
              ok: true,
              value: {
                date: req.input.date,
                factory: { available: false, totals: { input: null, output: null, cached: null, total: null }, workers: [], trend: [] },
                desktop: { available: false, totals: { input: null, output: null, cached: null, total: null }, measuredTurns: null, totalTurns: null }
              }
            };
          }
          return {
            ok: true,
            value: {
              date: req.input.date,
              factory: {
                available: true,
                totals: { input: 12000, output: 3400, cached: null, total: 15400 },
                workers: [{ name: '豹拉', input: 12000, output: 3400, cached: null, total: 15400 }],
                trend: [{ date: req.input.date, input: 12000, output: 3400, cached: null, total: 15400 }]
              },
              desktop: {
                available: true,
                totals: { input: 500, output: 200, cached: 100, total: 700 },
                measuredTurns: 2,
                totalTurns: 3
              }
            }
          };
        }
        if (req.name === 'sessions.promotion') {
          return { ok: true, value: structuredClone(promoteState) };
        }
        if (req.name === 'sessions.promote') {
          if (failPromoteInternal) {
            return { ok: false, error: { code: 'internal', message: 'IPC 超时' } };
          }
          promoteState = { state: 'requested', requestId: 'req-emp-42' };
          return { ok: true, value: structuredClone(promoteState) };
        }
        return { ok: false, error: { code: 'unsupported', message: 'unknown' } };
      },
      onEvent(fn) { toolEventSubs.add(fn); return () => toolEventSubs.delete(fn); }
    }
  };

  const ctrl = createDeskController({
    bridge,
    randomUUID: () => `33333333-3333-4333-8333-00000000000${++uuidSeq}`
  });
  await ctrl.init();

  // 1. Settings prefetched on init; imageAdapter stays false; set/clear for all 3 purposes work
  assert.deepEqual(ctrl.getSnapshot().settingsModels.session, { providerId: 'claude', model: 'claude-sonnet-4-6' });
  assert.equal(ctrl.getSnapshot().settingsModels.imageAdapter, false);

  await ctrl.setSettingsModel({ purpose: 'title', providerId: 'codex', model: 'gpt-5.4' });
  await ctrl.setSettingsModel({ purpose: 'image', providerId: 'claude', model: 'custom-img-pref' });
  assert.deepEqual(ctrl.getSnapshot().settingsModels.title, { providerId: 'codex', model: 'gpt-5.4' });
  assert.deepEqual(ctrl.getSnapshot().settingsModels.image, { providerId: 'claude', model: 'custom-img-pref' });
  assert.equal(ctrl.getSnapshot().settingsModels.imageAdapter, false);

  await ctrl.setSettingsModel({ purpose: 'title', providerId: null, model: null });
  assert.equal(ctrl.getSnapshot().settingsModels.title, null);

  // 2. Optional blank session title defaults to '新会话', explicit model:null overrides saved config
  const s1 = await ctrl.createSession({ providerId: 'claude', title: '', model: null });
  assert.equal(s1.ok, true);
  assert.deepEqual(createPayloads[0], { providerId: 'claude', title: '新会话', model: null });
  assert.equal(fmt.formatSessionModelLabel(s1.value.model), '客户端默认');

  // 3. Usage tab: pull ONLY on enter / refresh / date change (zero idle polling before opening)
  assert.equal(toolCalls.filter(c => c.name === 'usage.read').length, 0, 'usage must not poll before entering usage tab');
  ctrl.openUsageTab();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(toolCalls.filter(c => c.name === 'usage.read').length, 1);
  assert.equal(ctrl.getSnapshot().usageData.factory.totals.cached, null);
  assert.equal(fmt.formatUsageNumber(ctrl.getSnapshot().usageData.factory.totals.cached), '—');

  usageOffline = true;
  await ctrl.loadUsage({ date: '2026-11-20', days: 7 });
  assert.equal(toolCalls.filter(c => c.name === 'usage.read').length, 2);
  assert.equal(ctrl.getSnapshot().usageData.factory.available, false);
  assert.equal(ctrl.getSnapshot().usageDate, '2026-11-20');

  // 4. ui.tab.open supports 'settings' and 'usage', workspace.publish carries both kinds
  for (const fn of toolEventSubs) fn({ type: 'ui.command', requestId: 'cmd-set', name: 'ui.tab.open', input: { kind: 'settings' } });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(ctrl.getSnapshot().activeTab.kind, 'settings');
  assert.deepEqual(replyCalls.at(-1), { requestId: 'cmd-set', ok: true });

  for (const fn of toolEventSubs) fn({ type: 'ui.command', requestId: 'cmd-use', name: 'ui.tab.open', input: { kind: 'usage' } });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(ctrl.getSnapshot().activeTab.kind, 'usage');
  assert.deepEqual(replyCalls.at(-1), { requestId: 'cmd-use', ok: true });
  const publishedKinds = new Set(publishCalls.at(-1).tabs.map(t => t.kind));
  assert(publishedKinds.has('settings') && publishedKinds.has('usage'), 'publish must support settings and usage tab kinds');

  // 5. Ordinary session promote: invalid role rejected; uncertain internal error marks unknown & blocks blind resend; requested blocks duplicate submit
  await ctrl.selectSession(s1.value.id);
  const badRole = await ctrl.promoteSession({ sessionId: s1.value.id, name: '豹新', role: 'ceo' });
  assert.equal(badRole.ok, false);

  failPromoteInternal = true;
  const uncertain = await ctrl.promoteSession({ sessionId: s1.value.id, name: '豹新', role: 'researcher' });
  assert.equal(uncertain.ok, false);
  assert.equal(ctrl.getSnapshot().activeSessionPromotion.state, 'unknown');
  const blockedResend = await ctrl.promoteSession({ sessionId: s1.value.id, name: '豹新', role: 'researcher' });
  assert.equal(blockedResend.ok, false);
  assert.equal(toolCalls.filter(c => c.name === 'sessions.promote').length, 1, 'unknown state must block blind resend');

  // Checking status via sessions.promotion reveals state='none' -> user can now submit cleanly
  failPromoteInternal = false;
  await ctrl.loadSessionPromotion(s1.value.id);
  assert.equal(ctrl.getSnapshot().activeSessionPromotion.state, 'none');

  const okPromote = await ctrl.promoteSession({ sessionId: s1.value.id, name: '豹新', role: 'designer' });
  assert.equal(okPromote.ok, true);
  assert.equal(ctrl.getSnapshot().activeSessionPromotion.state, 'requested');
  assert.equal(ctrl.getSnapshot().activeSessionPromotion.requestId, 'req-emp-42');
  const promoteReq = toolCalls.filter(c => c.name === 'sessions.promote').at(-1);
  assert.equal(promoteReq.input.sessionId, s1.value.id);
  assert.equal(promoteReq.input.name, '豹新');
  assert.equal(promoteReq.input.role, 'designer');
  assert.match(promoteReq.input.operationId, /^33333333-/);
  assert.equal(fmt.promotionStateMeta('requested').label.includes('已入职'), false, 'must never claim 已入职');

  // Already requested -> blocks duplicate submit
  const dupPromote = await ctrl.promoteSession({ sessionId: s1.value.id, name: '豹新', role: 'designer' });
  assert.equal(dupPromote.ok, false);
  assert.equal(toolCalls.filter(c => c.name === 'sessions.promote').length, 2);

  ctrl.destroy();
});

test('send reliability: per-worker status isolation on A/B switch, bounded offline->online recovery, draft preservation, duplicate-click guard, and background ordinary session completion', async () => {
  const statusCalls = [];
  const talkCalls = [];
  const deferredStatusA = [];
  const deferredSend = [];
  const db = new Map();
  let visible = true;
  let workerBOnline = false;
  let workerBCalls = 0;
  let workerCPermanent = { online: true, canSend: false, reason: '该员工未在册，无法发送' };
  let s1Turns = [];
  let uuidSeq = 0;

  db.set('s1', { id: 's1', providerId: 'codex', title: '普通会话一', updatedAt: Date.now() - 1000 });
  db.set('s2', { id: 's2', providerId: 'codex', title: '普通会话二', updatedAt: Date.now() - 2000 });

  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' }] }; },
      async check({ id }) { return { ok: true, value: { id, version: '1.0.0', ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [...db.values()], next: null } }; },
      async get({ id }) {
        return { ok: true, value: { session: db.get(id), turns: id === 's1' ? structuredClone(s1Turns) : [], nextBeforeSeq: null } };
      },
      async create(input) { return { ok: true, value: { id: 's-new', ...input, updatedAt: Date.now() } }; },
      async send({ sessionId, operationId, text }) {
        return new Promise(resolve => {
          deferredSend.push({ sessionId, operationId, text, resolve });
        });
      },
      onChange() { return () => {}; }
    },
    library: {
      async list() {
        return {
          ok: true,
          value: {
            source: { connected: true, label: '本机工厂' },
            items: [
              { id: 'emp-a', title: '员工A', providerId: 'codex', sourceLabel: '本机工厂', updatedAt: Date.now() },
              { id: 'emp-b', title: '员工B', providerId: 'codex', sourceLabel: '本机工厂', updatedAt: Date.now() - 1000 },
              { id: 'emp-c', title: '员工C', providerId: 'codex', sourceLabel: '本机工厂', updatedAt: Date.now() - 2000 },
              { id: 'emp-dead', title: '离线员工D', providerId: 'codex', sourceLabel: '本机工厂', updatedAt: Date.now() - 3000 }
            ],
            next: null
          }
        };
      },
      async get({ id }) {
        return { ok: true, value: { session: { id, title: id, providerId: 'codex' }, messages: [], nextBefore: null } };
      },
      async status({ id }) {
        statusCalls.push(id);
        if (id === 'emp-a') {
          return new Promise((resolve, reject) => {
            deferredStatusA.push({ resolve, reject });
          });
        }
        if (id === 'emp-b') {
          workerBCalls++;
          if (workerBCalls >= 3) workerBOnline = true;
          return {
            ok: true,
            value: workerBOnline
              ? { online: true, canSend: true, reason: '' }
              : { online: false, canSend: false, reason: '工厂服务短暂不可达' }
          };
        }
        if (id === 'emp-c') {
          return { ok: true, value: workerCPermanent };
        }
        return { ok: true, value: { online: false, canSend: false, reason: '服务持续离线' } };
      },
      async talk(payload) {
        talkCalls.push(payload);
        await new Promise(r => setTimeout(r, 15));
        return { ok: true, value: { operationId: payload.operationId, requestId: 'req-1', status: 'pending' } };
      },
      async receipt({ operationId }) {
        return { ok: true, value: { operationId, status: 'pending' } };
      }
    }
  };

  const ctrl = createDeskController({
    bridge,
    randomUUID: () => `44444444-4444-4444-8444-00000000000${++uuidSeq}`,
    isVisible: () => visible,
    statusRecovery: { firstMs: 10, maxChecks: 3, delay: () => 10 }
  });
  await ctrl.init();

  // 1. A/B rapid switch + stale/throwing response for A in background MUST NOT overwrite A's authoritative online status
  const selA1 = ctrl.selectLibrarySession('emp-a');
  // Draft can be entered immediately while status is still pending
  ctrl.setLibraryDraft('emp-a', '给员工A的草稿');
  assert.equal(ctrl.getSnapshot().activeLibraryDraft, '给员工A的草稿');
  assert.equal(ctrl.getSnapshot().canTalkActiveLibrary, false, 'cannot send before status confirmed');

  // Switch to B, then back to A (triggers status(A) #2)
  await ctrl.selectLibrarySession('emp-b');
  const selA2 = ctrl.selectLibrarySession('emp-a');
  assert.equal(deferredStatusA.length, 2);

  // Newer status(A) #2 resolves online FIRST
  deferredStatusA[1].resolve({ ok: true, value: { online: true, canSend: true, reason: '' } });
  await selA2;
  assert.equal(ctrl.getSnapshot().activeLibraryStatus.online, true);
  assert.equal(ctrl.getSnapshot().canTalkActiveLibrary, true);

  // Switch away to B so A is in background, THEN stale status(A) #1 rejects!
  await ctrl.selectLibrarySession('emp-b');
  deferredStatusA[0].reject(new Error('stale timeout'));
  await selA1;
  await new Promise(r => setTimeout(r, 5));

  // Switch back to A -> authoritative online status MUST still hold (on old global-gen/unguarded-catch code this became offline!)
  const selA3 = ctrl.selectLibrarySession('emp-a');
  assert.equal(ctrl.getSnapshot().activeLibraryStatus.online, true, 'stale rejection in background must not clobber authoritative online status');
  assert.equal(ctrl.getSnapshot().canTalkActiveLibrary, true);
  deferredStatusA[2].resolve({ ok: true, value: { online: true, canSend: true, reason: '' } });
  await selA3;

  // 2. Duplicate rapid clicks on talkToLibraryWorker -> strictly ONE bridge.library.talk call
  ctrl.setLibraryTalkMode('emp-a', 'steer');
  const [t1, t2] = await Promise.all([
    ctrl.talkToLibraryWorker('emp-a'),
    ctrl.talkToLibraryWorker('emp-a')
  ]);
  assert.equal(t1.ok, true);
  assert.equal(t2.ok, false);
  assert.equal(talkCalls.length, 1, 'duplicate clicks must never double-deliver');
  assert.equal(talkCalls[0].mode, 'steer', 'must never silently switch explicit talk mode');

  // 3. Offline -> Online auto-recovery preserves draft & explicit mode, enables send automatically
  workerBCalls = 0;
  workerBOnline = false;
  await ctrl.selectLibrarySession('emp-b');
  ctrl.setLibraryDraft('emp-b', '短暂不可达时保留的草稿');
  assert.equal(ctrl.getSnapshot().activeLibraryStatus.online, false);
  assert.equal(ctrl.getSnapshot().canTalkActiveLibrary, false);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(ctrl.getSnapshot().activeLibraryStatus.online, true, 'bounded recovery should auto-enable send when service returns');
  assert.equal(ctrl.getSnapshot().canTalkActiveLibrary, true);
  assert.equal(ctrl.getSnapshot().activeLibraryDraft, '短暂不可达时保留的草稿', 'draft must survive transient offline->online');
  assert.equal(ctrl.getSnapshot().activeLibraryMode, 'steer', 'mode must not silently reset on recovery');

  // 4. Bounded backoff stops cleanly after maxChecks (no infinite polling loop on permanently offline worker)
  await ctrl.selectLibrarySession('emp-dead');
  await new Promise(r => setTimeout(r, 120));
  const deadProbes = statusCalls.filter(x => x === 'emp-dead').length;
  assert.equal(deadProbes, 4, `expected 1 initial + 3 bounded retries = 4, got ${deadProbes}`);

  // 5. Permanent host denial (online:true, canSend:false e.g. unregistered) is never bypassed and does not spin
  await ctrl.selectLibrarySession('emp-c');
  ctrl.setLibraryDraft('emp-c', '尝试绕过未在册限制');
  assert.equal(ctrl.getSnapshot().canTalkActiveLibrary, false);
  const denied = await ctrl.talkToLibraryWorker('emp-c');
  assert.equal(denied.ok, false);
  assert.equal(talkCalls.length, 1);
  await new Promise(r => setTimeout(r, 60));
  assert.equal(statusCalls.filter(x => x === 'emp-c').length, 1, 'permanent host denial must not spin');

  // 6. Ordinary session: send -> switch away while send in-flight -> turn completes in background -> return to S1 -> Send immediately enabled
  await ctrl.selectSession('s1');
  ctrl.setDraft('s1', '第一轮消息');
  const sendP = ctrl.sendMessage('s1');
  await ctrl.selectSession('s2'); // switch away BEFORE send resolves
  s1Turns = [{ seq: 1, operationId: deferredSend[0].operationId, state: 'completed', prompt: '第一轮消息', answer: '已完成', createdAt: Date.now() - 10, finishedAt: Date.now() }];
  deferredSend[0].resolve({ ok: true, value: { operationId: deferredSend[0].operationId, duplicate: false } });
  await sendP;
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctrl.getSnapshot().runningSessionIds.has('s1'), false, 'completed background turn must clear runningSessionIds even if switched away before send resolved');

  await ctrl.selectSession('s1');
  ctrl.setDraft('s1', '第二轮消息');
  assert.equal(ctrl.getSnapshot().activeRunning, false);
  assert.equal(ctrl.getSnapshot().canSendActive, true, 'returning to completed ordinary session must enable Send');

  ctrl.destroy();
});

test('safe Markdown parser: blocks, tables, links, streaming fragments, plain-text line breaks, and strict XSS/scheme/remote-image blocking', () => {
  // 1. Safe href validation: public external HTTPS + explicit http/https loopback & private LAN (and bare loopback), zero credentials/dangerous schemes
  for (const [input, expected] of [
    ['https://example.com/docs?a=1', 'https://example.com/docs?a=1'],
    ['https://1.1.1.1/dns', 'https://1.1.1.1/dns'],
    ['http://127.0.0.1:3000/status', 'http://127.0.0.1:3000/status'],
    ['https://127.0.0.1:8443/status', 'https://127.0.0.1:8443/status'],
    ['127.0.0.1:8787/health', 'http://127.0.0.1:8787/health'],
    ['localhost:3000/api', 'http://localhost:3000/api'],
    ['http://localhost:5173/', 'http://localhost:5173/'],
    ['https://localhost/api', 'https://localhost/api'],
    ['https://app.localhost/api', 'https://app.localhost/api'],
    ['http://[::1]:3000/', 'http://[::1]:3000/'],
    ['https://[::1]/', 'https://[::1]/'],
    ['[::1]:8787/api', 'http://[::1]:8787/api'],
    ['http://10.0.0.5:8080/admin', 'http://10.0.0.5:8080/admin'],
    ['https://10.0.0.5/admin', 'https://10.0.0.5/admin'],
    ['http://172.16.0.1:3000/ui', 'http://172.16.0.1:3000/ui'],
    ['https://172.16.0.1/admin', 'https://172.16.0.1/admin'],
    ['http://192.168.1.24:3100/', 'http://192.168.1.24:3100/'],
    ['https://192.168.1.24:3100/', 'https://192.168.1.24:3100/'],
    ['http://[fd00::1]:8080/', 'http://[fd00::1]:8080/'],
    ['https://[fd00::1]/', 'https://[fd00::1]/'],
    ['http://hub.local:3000/api', 'http://hub.local:3000/api'],
    ['https://hub.local/api', 'https://hub.local/api'],
    ['https://svc.internal/api', 'https://svc.internal/api']
  ]) {
    assert.equal(fmt.safeMarkdownHref(input), expected, `expected allowed href for: ${input}`);
  }
  for (const bad of [
    'http://example.com/docs',
    'https://intranet/docs',
    'http://0.0.0.0:3000/',
    'https://169.254.169.254/latest/meta-data',
    'http://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/status',
    'https://[::]/',
    'https://[fe80::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://user:pass@example.com/secret',
    'https://token@example.com/secret',
    'http://user:pass@localhost:3000/',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///C:/Windows/win.ini',
    'oxdesk://app/index.html',
    'customapp://open',
    'blob:https://example.com/id',
    '//evil.example/x',
    '\\\\server\\share\\a.txt',
    ''
  ]) {
    assert.equal(fmt.safeMarkdownHref(bad), '', `must reject unsafe/metadata/public-http/auth/custom href: ${bad}`);
  }

  // 2. Full rich Markdown fixture
  const sample = [
    '## 发布检查清单',
    '',
    '第一行说明，含 **加粗**、`inline_code` 与 [文档](https://example.com/docs)。',
    '第二行直接换行，snake_case_id 保持原样。',
    '',
    '- 无序项一',
    '- 无序项二含 **重点**',
    '',
    '1. 有序步骤一',
    '2. 有序步骤二',
    '',
    '```js',
    'const ok = true;',
    'console.log("<b>literal</b>");',
    '```',
    '',
    '| 模块 | 状态 | 耗时 |',
    '| :--- | :---: | ---: |',
    '| 桌面UI | **通过** | 12ms |',
    '| 表格 | 就绪 | 4ms |'
  ].join('\n');

  const ast = fmt.parseMarkdown(sample);
  assert.deepEqual(ast.map(b => b.type), ['heading', 'paragraph', 'list', 'list', 'code', 'table']);
  assert.equal(ast[0].level, 2);
  assert.equal(ast[1].inlines.some(t => t.type === 'br'), true, 'single newline inside paragraph must produce br');
  assert.equal(ast[1].inlines.some(t => t.type === 'strong'), true);
  assert.equal(ast[1].inlines.some(t => t.type === 'code' && t.text === 'inline_code'), true);
  assert.equal(ast[1].inlines.some(t => t.type === 'link' && t.href === 'https://example.com/docs'), true);
  assert.equal(ast[2].ordered, false);
  assert.equal(ast[2].items.length, 2);
  assert.equal(ast[3].ordered, true);
  assert.equal(ast[3].items.length, 2);
  assert.equal(ast[4].lang, 'js');
  assert.equal(ast[4].closed, true);
  assert.match(ast[4].text, /console\.log\("<b>literal<\/b>"\);/);
  assert.deepEqual(ast[5].alignments, ['left', 'center', 'right']);
  assert.equal(ast[5].headers.length, 3);
  assert.equal(ast[5].rows.length, 2);

  // 3. Live streaming unclosed fenced code block, compact GFM tables, backtick-pipe cells, bold-italic, nested & task lists, autolinks
  const streaming = '正在生成代码：\n```ts\nconst status = "live";';
  const streamAst = fmt.parseMarkdown(streaming);
  assert.deepEqual(streamAst.map(b => b.type), ['paragraph', 'code']);
  assert.equal(streamAst[1].lang, 'ts');
  assert.equal(streamAst[1].closed, false);
  assert.equal(streamAst[1].text, 'const status = "live";');

  const edgeSample = [
    '***重点斜粗*** 与 **`a**b`** 与 <https://example.com/auto>',
    '',
    '- [x] 已完成任务',
    '- [ ] 待办任务',
    '  - 嵌套子项',
    '',
    '| 字段 | 取值 |',
    '|--|--|',
    '| mode | `queue | steer` |'
  ].join('\n');
  const edgeAst = fmt.parseMarkdown(edgeSample);
  assert.deepEqual(edgeAst.map(b => b.type), ['paragraph', 'list', 'table']);
  assert.equal(edgeAst[0].inlines[0].type, 'strong');
  assert.equal(edgeAst[0].inlines[0].children[0].type, 'em');
  assert.equal(edgeAst[0].inlines.some(t => t.type === 'strong' && t.children[0]?.type === 'code' && t.children[0].text === 'a**b'), true);
  assert.equal(edgeAst[0].inlines.some(t => t.type === 'link' && t.href === 'https://example.com/auto'), true);
  assert.equal(edgeAst[1].items[0].task, 'done');
  assert.equal(edgeAst[1].items[1].task, 'todo');
  assert.equal(edgeAst[1].items[1].children[0].type, 'list');
  assert.equal(edgeAst[2].headers.length, 2, 'compact |--|--| GFM table must parse cleanly');
  assert.equal(edgeAst[2].rows[0][1][0].text, 'queue | steer', 'pipe inside inline code in table cell must not split cell');

  // 4. Strict XSS / raw HTML / dangerous link schemes / remote image blocking (while allowing safe local file links WITHOUT href)
  const hostile = [
    '<script>alert(1)</script><img src="https://evil.example/p.png" onerror="alert(2)">',
    '![远程图](https://evil.example/tracker.png)',
    '[点我](javascript:alert(3)) [数据](data:text/html,hi) [远端SMB](file://evil/share/a.txt) [内网](oxdesk://app/secret) <javascript:alert(4)>'
  ].join('\n');
  const hostileAst = fmt.parseMarkdown(hostile);
  const flatTokens = [];
  const walk = nodes => {
    for (const n of nodes) {
      flatTokens.push(n);
      if (n.inlines) walk(n.inlines);
      if (n.children) walk(n.children);
      if (n.blocks) walk(n.blocks);
      if (n.items) walk(n.items);
    }
  };
  walk(hostileAst);
  assert.equal(flatTokens.some(t => t.type === 'link'), false, 'dangerous/SMB/oxdesk link schemes must NEVER produce link tokens');
  assert.equal(flatTokens.some(t => t.type === 'image'), false, 'remote markdown images must NEVER produce image tokens');
  const allText = flatTokens.filter(t => t.type === 'text').map(t => t.text).join('');
  assert(allText.includes('<script>alert(1)</script>'), 'raw HTML must stay literal text');
  assert(allText.includes('[图片: 远程图]'), 'remote image must degrade to safe text placeholder');
  assert(!allText.includes('javascript:alert(3)'), 'neutralized dangerous markdown link href must not remain executable');

  // 5. Supported local file links produce kind='file' with ZERO href property (including file://localhost/, spaces, #L line, CJK, %20, POSIX absolute)
  const localFileMd = [
    '[本地URI](file:///C:/repo/README.md)',
    '[本地Host](file://localhost/C:/My%20Docs/中文%20说明.md#L18)',
    '[空格Win](C:/My Docs/中文 说明.md#L12)',
    '[反斜杠Win](C:\\My Docs\\中文.md#L5)',
    '[斜杠Win](/C:/repo/notes.md)',
    '[POSIX绝对](/Users/dev/My Docs/说明.md#L22)',
    '[相对路径](./docs/guide.md#L12)',
    '[相对空格](./My Docs/中文 说明.md#L7)',
    '[非路径短语](hello world)',
    '[UNC拦截](\\\\server\\share\\secret.txt)',
    '[远端LocalhostUNC](file://localhost//server/share/a.txt)'
  ].join(' ');
  const localAst = fmt.parseMarkdown(localFileMd);
  const fileLinks = localAst[0].inlines.filter(t => t.type === 'link');
  assert.deepEqual(
    fileLinks.map(t => ({ kind: t.kind, target: t.target, hasHref: 'href' in t })),
    [
      { kind: 'file', target: 'file:///C:/repo/README.md', hasHref: false },
      { kind: 'file', target: 'file:///C:/My%20Docs/中文%20说明.md#L18', hasHref: false },
      { kind: 'file', target: 'C:/My Docs/中文 说明.md#L12', hasHref: false },
      { kind: 'file', target: 'C:\\My Docs\\中文.md#L5', hasHref: false },
      { kind: 'file', target: '/C:/repo/notes.md', hasHref: false },
      { kind: 'file', target: '/Users/dev/My Docs/说明.md#L22', hasHref: false },
      { kind: 'file', target: './docs/guide.md#L12', hasHref: false },
      { kind: 'file', target: './My Docs/中文 说明.md#L7', hasHref: false }
    ],
    'local file markdown links must emit kind=file without any native href and reject UNC/prose'
  );
});

test('links.open, opening preferences, + Local Files cancel/open, files.preview, files.reveal (zero recursion), and legacy fallback', async () => {
  // Format helpers validation
  assert.deepEqual(fmt.normalizeOpeningPrefs(null), { web: 'tab', files: 'tab' });
  assert.deepEqual(fmt.normalizeOpeningPrefs({ web: 'system', files: 'bogus' }), { web: 'system', files: 'tab' });
  assert.equal(fmt.safeFilePreviewUrl('oxdesk://app/file-preview/12345678-1234-4123-8123-123456789abc'), 'oxdesk://app/file-preview/12345678-1234-4123-8123-123456789abc');
  assert.equal(fmt.safeFilePreviewUrl('https://evil.example/img.png'), '');
  assert.equal(fmt.safeFilePreviewUrl('javascript:alert(1)'), '');
  assert.equal(fmt.safeFilePreviewUrl('file:///C:/img.png'), '');
  assert.equal(fmt.fileEntryKind('docs', 'folder'), 'folder');
  assert.equal(fmt.fileEntryKind('README.md', 'file'), 'markdown');
  assert.equal(fmt.fileEntryKind('photo.webp', 'file'), 'image');
  assert.equal(fmt.fileEntryKind('index.ts', 'file'), 'code');
  assert.equal(fmt.fileEntryKind('notes.txt', 'file'), 'text');
  assert.equal(fmt.fileEntryKind('archive.zip', 'file'), 'file');

  const toolCalls = [];
  const replies = [];
  const toolSubs = new Set();
  let pickFolderResult = null; // first call cancels
  let openingPrefs = { web: 'tab', files: 'tab' };
  let linksOpenMode = 'reveal'; // 'reveal' | 'system' | 'cancelled'

  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  bridge.workspace = {
    async browser(input) { return { ok: true, value: { id: input.id } }; },
    onBrowser() { return () => {}; },
    async pickFolder() { return { ok: true, value: pickFolderResult }; },
    async publish() { return { ok: true, value: undefined }; },
    async reply(p) { replies.push(p); return { ok: true, value: undefined }; }
  };
  bridge.tools = {
    async list() {
      return {
        ok: true,
        value: {
          tools: [
            { name: 'files.list' },
            { name: 'files.preview' },
            { name: 'files.read' },
            { name: 'links.open' },
            { name: 'settings.opening.get' },
            { name: 'settings.opening.set' }
          ]
        }
      };
    },
    async call(req) {
      toolCalls.push(req);
      if (req.name === 'settings.opening.get') return { ok: true, value: { ...openingPrefs } };
      if (req.name === 'settings.opening.set') {
        openingPrefs = { ...openingPrefs, ...req.input };
        return { ok: true, value: { ...openingPrefs } };
      }
      if (req.name === 'files.list') {
        return {
          ok: true,
          value: {
            entries: [
              { name: 'docs', type: 'folder', size: 0 },
              { name: 'README.md', type: 'file', size: 320 },
              { name: 'shot.png', type: 'file', size: 2048 },
              { name: 'data.bin', type: 'file', size: 9999 }
            ],
            truncated: false
          }
        };
      }
      if (req.name === 'files.preview') {
        if (req.input.path.endsWith('.md')) {
          return { ok: true, value: { kind: 'markdown', name: 'README.md', size: 320, text: '# 标题\n[子文档](./guide.md)', truncated: false, canOpenSystem: true } };
        }
        if (req.input.path.endsWith('.png')) {
          return { ok: true, value: { kind: 'image', name: 'shot.png', size: 2048, url: 'oxdesk://app/file-preview/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', truncated: false, canOpenSystem: true } };
        }
        return { ok: true, value: { kind: 'unsupported', name: 'data.bin', size: 9999, truncated: false, canOpenSystem: true } };
      }
      if (req.name === 'links.open') {
        if (linksOpenMode === 'cancelled') return { ok: false, error: { code: 'cancelled', message: '已取消' } };
        if (req.input.destination === 'system' || linksOpenMode === 'system') {
          return { ok: true, value: { opened: 'system' } };
        }
        if (req.input.target.startsWith('https://')) {
          return { ok: true, value: { opened: 'browser' } };
        }
        // Host replies by dispatching files.reveal ui.command
        for (const fn of toolSubs) {
          fn({
            type: 'ui.command',
            requestId: 'rev-1',
            name: 'files.reveal',
            input: { rootId: req.input.rootId || 'root-picked', label: '项目库', path: req.input.basePath ? req.input.basePath + '/' + req.input.target : req.input.target, entry: 'file', singleFile: false, line: 18 }
          });
        }
        return { ok: true, value: { opened: 'files' } };
      }
      return { ok: false, error: { code: 'unsupported', message: 'unsupported' } };
    },
    onEvent(fn) { toolSubs.add(fn); return () => toolSubs.delete(fn); }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();

  // 1. '+ 本地文件' when no root and user cancels -> stays on workbench, ZERO empty shell Files tab!
  await ctrl.openFilesFromLauncher();
  assert.equal(snap.activeTabId, 'workbench', 'cancelling pickFolder from + Local Files must stay on current tab');
  assert.equal(snap.tabs.some(t => t.kind === 'files'), false, 'cancelling pickFolder must NOT create an empty shell Files tab');

  // 2. '+ 本地文件' when user picks a folder -> immediately opens Files tab & lists entries
  pickFolderResult = { rootId: 'root-1', label: '项目库' };
  await ctrl.openFilesFromLauncher();
  assert.equal(snap.activeTabId, 'files');
  assert.equal(snap.filesRoot.rootId, 'root-1');
  assert.equal(snap.filesEntries.length, 4);

  // 3. Clicking a file entry routes through links.open -> files.reveal -> files.preview, with ZERO recursive links.open!
  const beforeLinksCalls = toolCalls.filter(c => c.name === 'links.open').length;
  await ctrl.openFilesEntry({ name: 'README.md', type: 'file', size: 320 });
  await new Promise(r => setTimeout(r, 20));
  const afterLinksCalls = toolCalls.filter(c => c.name === 'links.open');
  assert.equal(afterLinksCalls.length, beforeLinksCalls + 1, 'files.reveal must NEVER recursively re-enter links.open');
  assert.deepEqual(afterLinksCalls.at(-1).input, { target: 'README.md', rootId: 'root-1', basePath: '', destination: 'tab' });
  assert.equal(snap.filesPreviewKind, 'markdown');
  assert.equal(snap.filesRevealLine, 18);
  assert.equal(snap.filesPreviewCanOpenSystem, true);
  assert(replies.some(r => r.requestId === 'rev-1' && r.ok === true), 'files.reveal must reply ok via workspace.reply');

  // 4. Image & unsupported preview + system open
  await ctrl.readFilePreview('shot.png');
  assert.equal(snap.filesPreviewKind, 'image');
  assert.match(snap.filesPreviewUrl, /^oxdesk:\/\/app\/file-preview\//);
  await ctrl.readFilePreview('data.bin');
  assert.equal(snap.filesPreviewKind, 'unsupported');
  await ctrl.openSelectedFileInSystem();
  assert.deepEqual(toolCalls.filter(c => c.name === 'links.open').at(-1).input, {
    target: 'data.bin', rootId: 'root-1', basePath: '', destination: 'system'
  });

  // 5. Opening preference changes propagate to links.open destination
  await ctrl.setOpeningPref({ web: 'system' });
  assert.deepEqual(snap.openingPrefs, { web: 'system', files: 'tab' });
  await ctrl.openLink({ target: 'https://example.com/docs', kind: 'web' });
  assert.deepEqual(toolCalls.filter(c => c.name === 'links.open').at(-1).input, {
    target: 'https://example.com/docs', destination: 'system'
  });

  // 6. Single-file files.reveal without calling links.open
  const linksBeforeSingle = toolCalls.filter(c => c.name === 'links.open').length;
  for (const fn of toolSubs) {
    fn({
      type: 'ui.command',
      requestId: 'rev-single',
      name: 'files.reveal',
      input: { rootId: 'single-1', label: 'README.md', path: 'README.md', entry: 'file', singleFile: true, line: 5 }
    });
  }
  await new Promise(r => setTimeout(r, 20));
  assert.equal(toolCalls.filter(c => c.name === 'links.open').length, linksBeforeSingle, 'singleFile reveal must never call links.open');
  assert.equal(snap.filesSingleFile, true);
  assert.equal(snap.filesRevealLine, 5);
  assert(replies.some(r => r.requestId === 'rev-single' && r.ok === true));

  // 7. Picker cancellation in links.open must NOT raise error notice
  ctrl.clearNotice();
  linksOpenMode = 'cancelled';
  await ctrl.openLink({ target: './missing.md', kind: 'file' });
  assert.equal(snap.notice, null, 'cancelled folder picker from links.open must fail silently without toast alert');

  ctrl.destroy();

  // 8. Legacy host without tools falls back cleanly for public HTTPS links
  const legacyBrowserCalls = [];
  const legacyBridge = makeMock({ delay: 1, scenario: 'normal' });
  legacyBridge.workspace = {
    async browser(input) { legacyBrowserCalls.push(input); return { ok: true, value: { id: input.id } }; },
    onBrowser() { return () => {}; }
  };
  let legacySnap = null;
  const legacyCtrl = createDeskController({ bridge: legacyBridge, onStateChange: s => { legacySnap = s; } });
  await legacyCtrl.init();
  assert.equal(legacySnap.hasLinksOpenFeature, false);
  await legacyCtrl.openLink({ target: 'https://example.com/legacy', kind: 'web' });
  assert.equal(legacyBrowserCalls.length, 1);
  assert.equal(legacyBrowserCalls[0].url, 'https://example.com/legacy');
  legacyCtrl.destroy();
});

test('usage progressive states (reportState/trendState/updating), date isolation, and coalesced usage.changed without loops', async () => {
  const toolSubs = new Set();
  const usageCalls = [];
  let visible = true;
  let releasePending = null;
  let phase = 0;

  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  bridge.tools = {
    async list() { return { ok: true, value: { tools: [{ name: 'usage.read' }] } }; },
    async call(req) {
      if (req.name !== 'usage.read') return { ok: false, error: { code: 'unsupported', message: 'x' } };
      usageCalls.push({ date: req.input.date, days: req.input.days, phase });
      if (req.input.date === '2026-11-20') {
        await new Promise(resolve => { releasePending = resolve; });
      }
      return {
        ok: true,
        value: {
          date: req.input.date,
          factory: {
            available: true,
            reportState: 'ready',
            trendState: phase === 0 ? 'loading' : 'ready',
            updating: phase === 0,
            totals: { input: 1000, output: 200, cached: null, total: 1200 },
            workers: [{ name: '豹拉', input: 1000, output: 200, cached: null, total: 1200 }],
            trend: phase === 0 ? [] : [{ date: req.input.date, input: 1000, output: 200, cached: null, total: 1200 }]
          },
          desktop: {
            available: true,
            totals: { input: null, output: null, cached: null, total: null },
            measuredTurns: 0,
            totalTurns: 0
          }
        }
      };
    },
    onEvent(fn) { toolSubs.add(fn); return () => toolSubs.delete(fn); }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; }, isVisible: () => visible });
  await ctrl.init();

  // 1. usage.changed while NOT on usage tab must be ignored (zero background polling)
  for (const fn of toolSubs) fn({ type: 'usage.changed' });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(usageCalls.length, 0, 'usage.changed must be ignored when not on Usage tab');

  // 2. Open usage tab -> pulls initial progressive snapshot (report ready + trend loading)
  ctrl.openUsageTab();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(usageCalls.length, 1);
  assert.equal(snap.usageData.factory.reportState, 'ready');
  assert.equal(snap.usageData.factory.trendState, 'loading');
  assert.equal(snap.usageData.desktop.totalTurns, 0);

  // 3. Mismatched date or hidden window -> ignored
  for (const fn of toolSubs) fn({ type: 'usage.changed', date: '2025-01-01' });
  visible = false;
  for (const fn of toolSubs) fn({ type: 'usage.changed', date: snap.usageDate });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(usageCalls.length, 1, 'mismatched date or hidden window must NOT re-read usage');
  visible = true;

  // 4. Switch to held date '2026-11-20' -> clears old data immediately; burst of 5 usage.changed coalesces to AT MOST 1 follow-up!
  phase = 1;
  const slowLoad = ctrl.loadUsage({ date: '2026-11-20', days: 7 });
  assert.equal(snap.usageData, null, 'switching dates must clear previous date data immediately so dates never mix');
  for (let i = 0; i < 5; i++) {
    for (const fn of toolSubs) fn({ type: 'usage.changed', date: '2026-11-20', days: 7 });
  }
  assert.equal(usageCalls.length, 2, 'concurrent usage.changed during in-flight request must coalesce, not stack');
  releasePending();
  await slowLoad;
  // Let coalesced follow-up enter & resolve
  await new Promise(r => setTimeout(r, 10));
  if (releasePending) releasePending();
  await new Promise(r => setTimeout(r, 25));
  assert.equal(usageCalls.length, 3, 'burst of 5 usage.changed events must produce at most 1 coalesced follow-up');
  assert.equal(snap.usageData.date, '2026-11-20');
  assert.equal(snap.usageData.factory.trendState, 'ready');

  ctrl.destroy();
});

test('files.scope validates existing root before + Local Files and ui.tab.open{kind:files}, never on render, and usage.workers paginates with date isolation', async () => {
  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  const toolSubs = new Set();
  const replies = [];
  const toolCalls = [];
  let pickCalls = 0;
  let nextPickResult = null;
  let validRoots = new Set(['root-v1']);

  bridge.workspace = {
    async browser(input) { return { ok: true, value: { id: input.id } }; },
    onBrowser() { return () => {}; },
    async pickFolder() {
      pickCalls++;
      return { ok: true, value: nextPickResult };
    },
    async publish() { return { ok: true, value: undefined }; },
    async reply(p) { replies.push(p); return { ok: true, value: undefined }; }
  };
  bridge.tools = {
    async list() {
      return {
        ok: true,
        value: {
          tools: [
            { name: 'files.list' },
            { name: 'files.preview' },
            { name: 'files.scope' },
            { name: 'usage.read' },
            { name: 'usage.workers' }
          ]
        }
      };
    },
    async call(req) {
      toolCalls.push(req);
      if (req.name === 'files.scope') {
        return { ok: true, value: { valid: validRoots.has(req.input.rootId) } };
      }
      if (req.name === 'files.list') {
        return { ok: true, value: { entries: [{ name: 'README.md', type: 'file', size: 120 }], truncated: false } };
      }
      if (req.name === 'usage.read') {
        return {
          ok: true,
          value: {
            date: req.input.date,
            factory: {
              available: true,
              reportState: 'ready',
              trendState: 'ready',
              updating: false,
              totals: { input: 5000, output: 1200, cached: 300, total: 6500 },
              workers: [],
              trend: [{ date: req.input.date, input: 5000, output: 1200, cached: 300, total: 6500 }]
            },
            desktop: { available: true, totals: { input: null, output: null, cached: null, total: null }, measuredTurns: 0, totalTurns: 0 }
          }
        };
      }
      if (req.name === 'usage.workers') {
        if (!req.input.cursor) {
          return {
            ok: true,
            value: {
              date: req.input.date,
              unit: 'tokens',
              state: 'ready',
              items: [
                { name: '豹拉', input: 3000, output: 700, cached: 200, total: 3900 },
                { name: '豹冲', input: 1500, output: 400, cached: 100, total: 2000 }
              ],
              next: 'cur-p2',
              count: 3
            }
          };
        }
        return {
          ok: true,
          value: {
            date: req.input.date,
            unit: 'tokens',
            state: 'ready',
            items: [{ name: '小马', input: 500, output: 100, cached: 0, total: 600 }],
            next: null,
            count: 3
          }
        };
      }
      return { ok: false, error: { code: 'unsupported', message: 'x' } };
    },
    onEvent(fn) { toolSubs.add(fn); return () => toolSubs.delete(fn); }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();

  // 0. Init/render must NEVER call files.scope or pickFolder automatically
  assert.equal(pickCalls, 0, 'init/render must never call pickFolder');
  assert.equal(toolCalls.filter(c => c.name === 'files.scope').length, 0, 'init/render must never call files.scope');

  // 1. ui.tab.open{kind:'files'} with no authorized root and cancelled pick -> replies ok:false, NO empty shell tab!
  nextPickResult = null;
  for (const fn of toolSubs) fn({ type: 'ui.command', requestId: 'f-cancel', name: 'ui.tab.open', input: { kind: 'files' } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(pickCalls, 1);
  assert.equal(snap.activeTabId, 'workbench', 'cancelled ui.tab.open{kind:files} must stay on current tab');
  assert.equal(snap.tabs.some(t => t.kind === 'files'), false, 'cancelled ui.tab.open{kind:files} must NOT create empty shell tab');
  assert.deepEqual(
    replies.at(-1),
    { requestId: 'f-cancel', ok: false, errorCode: 'cancelled', errorMessage: '未选择本地目录。' },
    'unauthorized/cancelled ui.tab.open{kind:files} must reply ok:false with real cancelled error'
  );

  // 2. ui.tab.open{kind:'files'} when user approves pickFolder -> opens Files tab, lists entries, replies ok:true
  nextPickResult = { rootId: 'root-v1', label: '主仓库' };
  for (const fn of toolSubs) fn({ type: 'ui.command', requestId: 'f-ok', name: 'ui.tab.open', input: { kind: 'files' } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(pickCalls, 2);
  assert.equal(snap.activeTabId, 'files');
  assert.equal(snap.filesRoot.rootId, 'root-v1');
  assert.equal(snap.filesEntries.length, 1);
  assert.deepEqual(replies.at(-1), { requestId: 'f-ok', ok: true });

  // 3. Close Files tab, reopen via + Local Files while root-v1 is still valid -> calls files.scope, does NOT re-call pickFolder!
  await ctrl.closeTab('files');
  assert.equal(snap.activeTabId, 'workbench');
  const openValidRes = await ctrl.openFilesFromLauncher();
  assert.equal(openValidRes.ok, true);
  assert.equal(pickCalls, 2, 'valid existing root must NOT re-prompt pickFolder');
  assert.equal(toolCalls.filter(c => c.name === 'files.scope').length, 1);
  assert.equal(snap.activeTabId, 'files');

  // 4. Expire root-v1 -> close Files tab -> + Local Files validates scope (invalid), runs pickFolder; cancel stays on workbench with NO empty tab!
  validRoots.delete('root-v1');
  await ctrl.closeTab('files');
  nextPickResult = null;
  const expiredCancelRes = await ctrl.openFilesFromLauncher();
  assert.equal(expiredCancelRes.ok, false);
  assert.equal(pickCalls, 3, 'expired root must trigger pickFolder in-place');
  assert.equal(snap.filesRoot, null, 'expired root must be cleared');
  assert.equal(snap.activeTabId, 'workbench', 'cancelling re-pick after root expiry must stay on current tab');
  assert.equal(snap.tabs.some(t => t.kind === 'files'), false, 'must NOT create empty shell tab when re-pick is cancelled');

  // 5. Re-pick succeeds with root-v2 -> opens Files tab cleanly
  validRoots.add('root-v2');
  nextPickResult = { rootId: 'root-v2', label: '新仓库' };
  const repickOk = await ctrl.openFilesFromLauncher();
  assert.equal(repickOk.ok, true);
  assert.equal(snap.activeTabId, 'files');
  assert.equal(snap.filesRoot.rootId, 'root-v2');

  // 6. usage.workers cached snapshot pagination + date isolation
  ctrl.openUsageTab();
  await new Promise(r => setTimeout(r, 25));
  assert.equal(snap.usageWorkersItems.length, 2, 'first page of usage.workers must load when factory.workers is delegated');
  assert.equal(snap.usageWorkersNext, 'cur-p2');
  assert.equal(snap.usageWorkersCount, 3);
  assert.equal(snap.usageWorkersUnit, 'tokens');
  await ctrl.loadUsageWorkers({ append: true });
  assert.deepEqual(snap.usageWorkersItems.map(w => w.name), ['豹拉', '豹冲', '小马']);
  assert.equal(snap.usageWorkersNext, null);

  // Switching date clears previous date paginated workers and loads new date cleanly
  await ctrl.loadUsage({ date: '2026-11-25', days: 7 });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(snap.usageDate, '2026-11-25');
  assert.equal(snap.usageWorkersItems.length, 2, 'switching date must reset pagination and not mix old date items');

  ctrl.destroy();
});

test('usage page improvements (Gemini handoff): token unit formatting, split reportState/trendState, SWR cache, usage.changed push refresh, and workers/trend pagination', async () => {
  // 1. Token unit formatting helpers (null is unmeasured '—', never 0)
  assert.equal(fmt.formatUsageCompact(null), '—');
  assert.equal(fmt.formatUsageCompact(undefined), '—');
  assert.equal(fmt.formatUsageCompact(-5), '—');
  assert.equal(fmt.formatUsageCompact(0, { withUnit: true }), '0 Tokens');
  assert.equal(fmt.formatUsageCompact(950, { withUnit: true }), '950 Tokens');
  assert.equal(fmt.formatUsageCompact(84200, { withUnit: false }), '84.2K');
  assert.equal(fmt.formatUsageCompact(84200, { withUnit: true }), '84.2K Tokens');
  assert.equal(fmt.formatUsageCompact(1250000, { withUnit: true }), '1.25M Tokens');
  assert.equal(fmt.formatUsageExact(null), '—');
  assert.equal(fmt.formatUsageExact(84200, { withUnit: true }), '84,200 Tokens');
  assert.equal(fmt.formatUsageTokens(84200, { mode: 'compact', withUnit: true }), '84.2K Tokens');
  assert.equal(fmt.formatUsageTokens(84200, { mode: 'raw', withUnit: true }), '84.2K Tokens');
  assert.equal(fmt.formatUsageShare(51200, 102400), '50%');
  assert.equal(fmt.formatUsageShare(null, 102400), '—');
  assert.equal(fmt.formatUsageShare(100, null), '—');

  // 2. Section state normalization (ready / loading / stale / unavailable)
  assert.equal(fmt.normalizeUsageSectionState('stale', false), 'stale');
  assert.equal(fmt.normalizeUsageSectionState('loading', true), 'loading');
  assert.equal(fmt.normalizeUsageSectionState(undefined, true, false), 'ready');
  assert.equal(fmt.normalizeUsageSectionState(undefined, false, false), 'unavailable');
  assert.equal(fmt.usageSectionStateMeta('ready', false).showBadge, false, 'normal ready state must omit redundant 已采集 badge');
  assert.equal(fmt.usageSectionStateMeta('ready', false).label, '');
  assert.equal(fmt.usageSectionStateMeta('ready', true).showBadge, true);
  assert.equal(fmt.usageSectionStateMeta('stale', true).tone, 'warn');
  assert.equal(fmt.usageSectionStateMeta('stale', true).showBadge, true);
  assert.equal(fmt.usageSectionStateMeta('stale', true).isAvailable, true);
  assert.equal(fmt.usageSectionStateMeta('loading', true).isUpdating, true);
  assert.equal(fmt.usageSectionStateMeta('loading', true).showBadge, true);
  assert.equal(fmt.usageSectionStateMeta('unavailable', false).showBadge, true);

  // 3. Controller SWR cache, split reportState/trendState, usage.changed event refresh, and pagination
  const usageReadCalls = [];
  const toolEventSubs = new Set();
  let phase = 'initial-stale';

  const makeWorkers = count => Array.from({ length: count }, (_, idx) => ({
    name: '员工-' + (idx + 1),
    input: (count - idx) * 10000,
    output: (count - idx) * 2500,
    cached: idx % 2 === 0 ? null : 1200,
    total: (count - idx) * 12500
  }));

  const makeTrend = (baseDate, count) => Array.from({ length: count }, (_, idx) => {
    const dayNum = String(Math.max(1, 27 - idx)).padStart(2, '0');
    return {
      date: '2026-11-' + dayNum,
      input: 40000 + idx * 3000,
      output: 10000 + idx * 1000,
      cached: idx % 3 === 0 ? null : 2000,
      total: 50000 + idx * 4000
    };
  });

  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' }] }; },
      async check({ id }) { return { ok: true, value: { id, version: '1.0.0', ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [], next: null } }; },
      async get() { return { ok: false, error: { code: 'notFound', message: '无' } }; },
      async create(input) { return { ok: true, value: { id: 's-1', ...input, updatedAt: Date.now() } }; },
      async send() { return { ok: true, value: { operationId: 'op-1', duplicate: false } }; },
      onChange() { return () => {}; }
    },
    tools: {
      async list() {
        return {
          ok: true,
          value: { tools: [{ name: 'usage.read', description: '读取用量', capability: 'usage' }] }
        };
      },
      async call(req) {
        if (req.name === 'usage.read') {
          usageReadCalls.push(structuredClone(req.input));
          const d = req.input.date;
          const days = req.input.days || 7;
          if (phase === 'initial-stale') {
            return {
              ok: true,
              value: {
                date: d,
                factory: {
                  available: true,
                  reportState: 'stale',
                  trendState: 'loading',
                  updating: true,
                  totals: { input: 180000, output: 45000, cached: null, total: 225000 },
                  workers: makeWorkers(12),
                  trend: []
                },
                desktop: {
                  available: true,
                  totals: { input: 6400, output: 1800, cached: null, total: 8200 },
                  measuredTurns: 5,
                  totalTurns: 5
                }
              }
            };
          }
          return {
            ok: true,
            value: {
              date: d,
              factory: {
                available: true,
                reportState: 'ready',
                trendState: 'ready',
                updating: false,
                totals: { input: 210000, output: 52000, cached: 18000, total: 262000 },
                workers: makeWorkers(12),
                trend: makeTrend(d, days)
              },
              desktop: {
                available: true,
                totals: { input: 6400, output: 1800, cached: null, total: 8200 },
                measuredTurns: 5,
                totalTurns: 5
              }
            }
          };
        }
        return { ok: false, error: { code: 'unsupported', message: 'unknown' } };
      },
      onEvent(fn) {
        toolEventSubs.add(fn);
        return () => toolEventSubs.delete(fn);
      }
    }
  };

  const ctrl = createDeskController({ bridge, isVisible: () => true });
  await ctrl.init();

  // Open usage tab -> fast initial response with reportState='stale', trendState='loading', updating=true
  ctrl.openUsageTab();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(usageReadCalls.length, 1);

  let snap = ctrl.getSnapshot();
  assert.equal(snap.usageReportMeta.state, 'stale');
  assert.equal(snap.usageTrendMeta.state, 'loading');
  assert.equal(snap.usageFactoryUpdating, true);

  // Workers list pagination: 12 total, 5 visible initially, 7 remaining
  assert.equal(snap.usageWorkersTotal, 12);
  assert.equal(snap.usageWorkersVisible.length, 5);
  assert.equal(snap.usageWorkersHasMore, true);
  assert.equal(snap.usageWorkersRemaining, 7);

  // Expand workers page 2 (+5 -> 10 visible)
  ctrl.loadMoreUsageWorkers();
  snap = ctrl.getSnapshot();
  assert.equal(snap.usageWorkersVisible.length, 10);
  assert.equal(snap.usageWorkersRemaining, 2);

  // Event-driven zero-polling update: usage.changed(date, days) arrives when background calculation finishes
  phase = 'fresh-ready';
  for (const fn of toolEventSubs) {
    fn({ type: 'usage.changed', date: snap.usageDate, days: snap.usageDays });
  }
  await new Promise(r => setTimeout(r, 15));
  assert.equal(usageReadCalls.length, 2, 'matching usage.changed event must trigger silent re-read');

  snap = ctrl.getSnapshot();
  assert.equal(snap.usageReportMeta.state, 'ready');
  assert.equal(snap.usageTrendMeta.state, 'ready');
  assert.equal(snap.usageFactoryUpdating, false);
  assert.equal(snap.usageData.factory.totals.total, 262000);
  assert.equal(snap.usageWorkersVisible.length, 10, 'silent usage.changed refresh must preserve user expanded pagination');

  // Switch to 14-day trend window -> resets pagination and loads 14 trend rows (paginated 7 per page)
  ctrl.setUsageDays(14);
  await new Promise(r => setTimeout(r, 15));
  snap = ctrl.getSnapshot();
  assert.equal(snap.usageDays, 14);
  assert.equal(snap.usageTrendTotal, 14);
  assert.equal(snap.usageTrendVisible.length, 7);
  assert.equal(snap.usageTrendHasMore, true);
  assert.equal(snap.usageTrendRemaining, 7);

  ctrl.loadMoreUsageTrend();
  snap = ctrl.getSnapshot();
  assert.equal(snap.usageTrendVisible.length, 14);
  assert.equal(snap.usageTrendHasMore, false);

  ctrl.resetUsageTrendPagination();
  assert.equal(ctrl.getSnapshot().usageTrendVisible.length, 7);

  // Usage display stays strictly in K/M compact mode (no raw token toggle)
  assert.equal(ctrl.getSnapshot().usageUnitMode, 'compact');
  ctrl.setUsageUnitMode('raw');
  assert.equal(ctrl.getSnapshot().usageUnitMode, 'compact');
  assert.equal(fmt.formatUsageTokens(84200, { mode: 'raw' }), '84.2K');

  ctrl.destroy();
});

test('usage token accounting treats cached as already included in input (100/80/20 => total 120, never 200)', () => {
  // Canonical example: input=100, cached=80, output=20, total=120
  const canonical = fmt.decomposeUsageTokens({ input: 100, cached: 80, output: 20, total: 120 });
  assert.deepEqual({
    uncachedInput: canonical.uncachedInput,
    cachedSeg: canonical.cachedSeg,
    outputSeg: canonical.outputSeg,
    segmentSum: canonical.segmentSum,
    effectiveTotal: canonical.effectiveTotal
  }, {
    uncachedInput: 20,
    cachedSeg: 80,
    outputSeg: 20,
    segmentSum: 120,
    effectiveTotal: 120
  });

  // Missing total derives 120 (input + output), never 200 (input + cached + output)
  const noTotal = fmt.decomposeUsageTokens({ input: 100, cached: 80, output: 20, total: null });
  assert.equal(noTotal.segmentSum, 120);
  assert.equal(noTotal.effectiveTotal, 120);

  // Unmeasured cached keeps full input as uncached segment
  const nullCached = fmt.decomposeUsageTokens({ input: 100, cached: null, output: 20, total: 120 });
  assert.equal(nullCached.uncachedInput, 100);
  assert.equal(nullCached.cachedSeg, 0);
  assert.equal(nullCached.outputSeg, 20);
  assert.equal(nullCached.effectiveTotal, 120);

  // 100% cache hit -> uncachedInput=0, cachedSeg=100, outputSeg=20, effectiveTotal=120
  const allCached = fmt.decomposeUsageTokens({ input: 100, cached: 100, output: 20, total: 120 });
  assert.equal(allCached.uncachedInput, 0);
  assert.equal(allCached.cachedSeg, 100);
  assert.equal(allCached.effectiveTotal, 120);

  // Defensive clamp when noisy telemetry reports cached > input
  const clamped = fmt.decomposeUsageTokens({ input: 100, cached: 140, output: 20, total: 120 });
  assert.equal(clamped.uncachedInput, 0);
  assert.equal(clamped.cachedSeg, 100);
  assert.equal(clamped.effectiveTotal, 120);

  // Only total measured
  const totalOnly = fmt.decomposeUsageTokens({ input: null, cached: null, output: null, total: 500 });
  assert.equal(totalOnly.segmentSum, 0);
  assert.equal(totalOnly.effectiveTotal, 500);
});

test('usage.read sends workerLimit=firstPage when usage.workers exists, uses workersNext/workersCount directly, preserves loaded pages on same-snapshot refresh, and resets on new snapshot', async () => {
  const { makeMock } = await import(mockUrl);
  const allWorkersSnapA = Array.from({ length: 12 }, (_, idx) => ({
    name: '员工A-' + (idx + 1),
    input: (12 - idx) * 1000,
    cached: (12 - idx) * 600,
    output: (12 - idx) * 200,
    total: (12 - idx) * 1200
  }));
  const allWorkersSnapB = Array.from({ length: 13 }, (_, idx) => ({
    name: '员工B-' + (idx + 1),
    input: (13 - idx) * 1000,
    cached: (13 - idx) * 500,
    output: (13 - idx) * 200,
    total: (13 - idx) * 1200
  }));

  // 1. New host with usage.workers tool
  let activeSnap = 'snapA'; // 'snapA' | 'snapB'
  let reportAt = 1764244900000;
  let trendReady = false;
  const readCalls = [];
  const workerCalls = [];
  const toolSubs = new Set();

  const makeBridge = ({ withWorkersTool }) => {
    const b = makeMock({ delay: 1, scenario: 'normal' });
    b.tools = {
      async list() {
        return {
          ok: true,
          value: {
            tools: withWorkersTool
              ? [{ name: 'usage.read' }, { name: 'usage.workers' }]
              : [{ name: 'usage.read' }]
          }
        };
      },
      async call(req) {
        if (req.name === 'usage.read') {
          readCalls.push(structuredClone(req.input));
          const list = activeSnap === 'snapA' ? allWorkersSnapA : allWorkersSnapB;
          const snapId = activeSnap === 'snapA' ? 'aaaaaaaaaaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbbbbbbbbbb';
          const limit = req.input.workerLimit;
          const items = limit !== undefined ? list.slice(0, limit) : list;
          const next = limit !== undefined && items.length < list.length ? (snapId + '.' + items.length) : null;
          return {
            ok: true,
            value: {
              date: req.input.date,
              unit: 'tokens',
              factory: {
                available: true,
                reportState: 'ready',
                trendState: trendReady ? 'ready' : 'loading',
                updating: !trendReady,
                reportAt,
                totals: { input: 100000, cached: 60000, output: 20000, total: 120000 },
                workers: items,
                ...(limit !== undefined ? { workersCount: list.length, workersNext: next } : {}),
                trend: trendReady ? [{ date: req.input.date, input: 100000, cached: 60000, output: 20000, total: 120000 }] : []
              },
              desktop: { available: true, totals: { input: null, output: null, cached: null, total: null }, measuredTurns: 0, totalTurns: 0 }
            }
          };
        }
        if (req.name === 'usage.workers') {
          workerCalls.push(structuredClone(req.input));
          const list = activeSnap === 'snapA' ? allWorkersSnapA : allWorkersSnapB;
          const snapId = activeSnap === 'snapA' ? 'aaaaaaaaaaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbbbbbbbbbb';
          const lim = req.input.limit || 20;
          let offset = 0;
          if (req.input.cursor) {
            const [prefix, offStr] = String(req.input.cursor).split('.');
            if (prefix !== snapId) {
              return { ok: false, error: { code: 'conflict', message: 'snapshot changed' } };
            }
            offset = Number(offStr) || 0;
          }
          const items = list.slice(offset, offset + lim);
          const n = offset + items.length;
          return {
            ok: true,
            value: {
              date: req.input.date,
              unit: 'tokens',
              state: 'ready',
              items,
              next: n < list.length ? (snapId + '.' + n) : null,
              count: list.length
            }
          };
        }
        return { ok: false, error: { code: 'unsupported', message: 'unknown' } };
      },
      onEvent(fn) { toolSubs.add(fn); return () => toolSubs.delete(fn); }
    };
    return b;
  };

  let snap = null;
  const ctrl = createDeskController({
    bridge: makeBridge({ withWorkersTool: true }),
    isVisible: () => true,
    onStateChange: s => { snap = s; }
  });
  await ctrl.init();

  // First open: sends workerLimit=5, uses workers/workersNext/workersCount directly with ZERO extra usage.workers call!
  ctrl.openUsageTab();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(readCalls.length, 1);
  assert.equal(readCalls[0].workerLimit, fmt.USAGE_WORKERS_PAGE_SIZE, 'usage.read must send workerLimit=first-page size when usage.workers tool exists');
  assert.equal(workerCalls.length, 0, 'first page from usage.read must NOT trigger redundant usage.workers call');
  assert.equal(snap.usageWorkersVisible.length, 5);
  assert.equal(snap.usageWorkersTotal, 12);
  assert.equal(snap.usageWorkersRemaining, 7);
  assert.equal(snap.usageWorkersNext, 'aaaaaaaaaaaaaaaaaaaaaaaa.5');

  // Load page 2 via loadMoreUsageWorkers -> calls usage.workers(limit:5, cursor:'...5') -> 10 visible
  ctrl.loadMoreUsageWorkers();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(workerCalls.length, 1);
  assert.deepEqual({ limit: workerCalls[0].limit, cursor: workerCalls[0].cursor }, { limit: 5, cursor: 'aaaaaaaaaaaaaaaaaaaaaaaa.5' });
  assert.equal(snap.usageWorkersVisible.length, 10);
  assert.equal(snap.usageWorkersRemaining, 2);
  assert.equal(snap.usageWorkersNext, 'aaaaaaaaaaaaaaaaaaaaaaaa.10');

  // Same-snapshot refresh (e.g. usage.changed when trend finishes): MUST preserve already-loaded 10 workers & cursor '...10'!
  trendReady = true;
  for (const fn of toolSubs) fn({ type: 'usage.changed', date: snap.usageDate, days: snap.usageDays });
  await new Promise(r => setTimeout(r, 25));
  assert.equal(readCalls.length, 2);
  assert.equal(snap.usageTrendMeta.state, 'ready');
  assert.equal(snap.usageWorkersVisible.length, 10, 'same-snapshot usage.changed refresh must preserve already-loaded worker pages');
  assert.equal(snap.usageWorkersNext, 'aaaaaaaaaaaaaaaaaaaaaaaa.10', 'same-snapshot refresh must keep advanced cursor');
  assert.equal(snap.usageWorkersVisible[9].name, '员工A-10');

  // Manual refresh on same snapshot ALSO preserves loaded 10 workers
  await ctrl.loadUsage({ date: snap.usageDate, days: snap.usageDays });
  assert.equal(snap.usageWorkersVisible.length, 10, 'manual refresh on same snapshot must keep loaded pages');
  assert.equal(snap.usageWorkersNext, 'aaaaaaaaaaaaaaaaaaaaaaaa.10');

  // Switch trend days (7 -> 14) on same date & same report snapshot ALSO preserves loaded worker pages
  ctrl.setUsageDays(14);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(snap.usageDays, 14);
  assert.equal(snap.usageWorkersVisible.length, 10, 'switching trend window on same date & snapshot must keep loaded worker pages');

  // Finish loading page 3 (last 2 items -> 12 total, next: null) then refresh same snapshot -> STILL keeps all 12!
  ctrl.loadMoreUsageWorkers();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(snap.usageWorkersVisible.length, 12);
  assert.equal(snap.usageWorkersNext, null);
  assert.equal(snap.usageWorkersHasMore, false);
  await ctrl.loadUsage({ date: snap.usageDate, days: snap.usageDays });
  assert.equal(snap.usageWorkersVisible.length, 12, 'same-snapshot refresh after loading final page must still preserve all 12 rows');
  assert.equal(snap.usageWorkersNext, null);

  // New report snapshot arrives on same date -> resets cleanly to fresh page 1 of snapB (never mixes snapA & snapB!)
  activeSnap = 'snapB';
  reportAt = 1764244999999;
  for (const fn of toolSubs) fn({ type: 'usage.changed', date: snap.usageDate, days: snap.usageDays });
  await new Promise(r => setTimeout(r, 25));
  assert.equal(snap.usageWorkersTotal, 13);
  assert.equal(snap.usageWorkersVisible.length, 5, 'new snapshot must reset to fresh first page instead of mixing snapshots');
  assert.equal(snap.usageWorkersVisible[0].name, '员工B-1');
  assert.equal(snap.usageWorkersNext, 'bbbbbbbbbbbbbbbbbbbbbbbb.5');

  ctrl.destroy();

  // 2. Legacy host WITHOUT usage.workers tool MUST NOT send workerLimit on usage.read
  readCalls.length = 0;
  const legacyCtrl = createDeskController({
    bridge: makeBridge({ withWorkersTool: false }),
    isVisible: () => true
  });
  await legacyCtrl.init();
  legacyCtrl.openUsageTab();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(readCalls.length, 1);
  assert.equal('workerLimit' in readCalls[0], false, 'legacy host without usage.workers must NOT receive workerLimit');
  legacyCtrl.destroy();
});

test('chooseLibrarySource clears usageCache, pagination, and in-flight report/worker tickets/events only on new source; failure or cancel preserves active usage data', async () => {
  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });

  const sources = {
    A: {
      info: { connected: true, label: '本机工厂 · 合成源A' },
      reportAt: 1764244100000,
      snapId: '111111111111111111111111',
      totals: { input: 50000, cached: 30000, output: 10000, total: 60000 },
      workers: Array.from({ length: 12 }, (_, i) => ({
        name: '源A员工-' + (i + 1),
        input: 4000 - i * 100,
        cached: 2000,
        output: 800,
        total: 4800 - i * 100
      }))
    },
    B: {
      info: { connected: true, label: '本机工厂 · 合成源B' },
      reportAt: 1764244900000,
      snapId: '222222222222222222222222',
      totals: { input: 9000, cached: 4000, output: 1500, total: 10500 },
      workers: Array.from({ length: 3 }, (_, i) => ({
        name: '源B员工-' + (i + 1),
        input: 3000 - i * 200,
        cached: 1200,
        output: 500,
        total: 3500 - i * 200
      }))
    }
  };

  let currentSourceKey = 'A';
  let nextChooseBehavior = 'fail'; // 'fail' | 'cancel-same' | 'cancel-null' | 'switch-B'
  let holdRead = false;
  let releaseRead = null;
  let holdWorkers = false;
  let releaseWorkers = null;
  const readLog = [];
  const workerLog = [];
  const toolSubs = new Set();

  bridge.library = {
    async list() {
      const s = sources[currentSourceKey];
      return {
        ok: true,
        value: {
          source: structuredClone(s.info),
          items: [{ id: 'w-' + currentSourceKey, title: s.workers[0].name, providerId: 'codex', updatedAt: Date.now(), sourceLabel: s.info.label }],
          next: null
        }
      };
    },
    async chooseSource() {
      if (nextChooseBehavior === 'fail') {
        return { ok: false, error: { code: 'invalid', message: '无效工厂目录' } };
      }
      if (nextChooseBehavior === 'cancel-same') {
        // Real host library.choose(null) returns the unchanged current sourceInfo
        return { ok: true, value: structuredClone(sources[currentSourceKey].info) };
      }
      if (nextChooseBehavior === 'cancel-null') {
        return { ok: true, value: null };
      }
      currentSourceKey = 'B';
      return { ok: true, value: structuredClone(sources.B.info) };
    },
    async get() { return { ok: false, error: { code: 'notFound', message: '无' } }; }
  };

  bridge.tools = {
    async list() {
      return { ok: true, value: { tools: [{ name: 'usage.read' }, { name: 'usage.workers' }] } };
    },
    async call(req) {
      const srcAtCall = currentSourceKey;
      const s = sources[srcAtCall];
      if (req.name === 'usage.read') {
        readLog.push({ src: srcAtCall, input: structuredClone(req.input) });
        if (holdRead) {
          await new Promise(resolve => { releaseRead = resolve; });
          holdRead = false;
        }
        const limit = req.input.workerLimit || s.workers.length;
        const page = s.workers.slice(0, limit);
        return {
          ok: true,
          value: {
            date: req.input.date,
            unit: 'tokens',
            factory: {
              available: true,
              reportState: 'ready',
              trendState: 'ready',
              updating: false,
              reportAt: s.reportAt,
              totals: structuredClone(s.totals),
              workers: structuredClone(page),
              workersCount: s.workers.length,
              workersNext: page.length < s.workers.length ? (s.snapId + '.' + page.length) : null,
              trend: [{ date: req.input.date, ...s.totals }]
            },
            desktop: { available: true, totals: { input: null, output: null, cached: null, total: null }, measuredTurns: 0, totalTurns: 0 }
          }
        };
      }
      if (req.name === 'usage.workers') {
        workerLog.push({ src: srcAtCall, input: structuredClone(req.input) });
        if (holdWorkers) {
          await new Promise(resolve => { releaseWorkers = resolve; });
          holdWorkers = false;
        }
        const lim = req.input.limit || 5;
        const offset = req.input.cursor ? (Number(String(req.input.cursor).split('.')[1]) || 0) : 0;
        const items = s.workers.slice(offset, offset + lim);
        const n = offset + items.length;
        return {
          ok: true,
          value: {
            date: req.input.date,
            unit: 'tokens',
            state: 'ready',
            items: structuredClone(items),
            next: n < s.workers.length ? (s.snapId + '.' + n) : null,
            count: s.workers.length
          }
        };
      }
      return { ok: false, error: { code: 'unsupported', message: 'unknown' } };
    },
    onEvent(fn) { toolSubs.add(fn); return () => toolSubs.delete(fn); }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, isVisible: () => true, onStateChange: s => { snap = s; } });
  await ctrl.init();

  // 1. Load Source A usage on 2026-11-27 (populate usageCache + expand workers to 10 rows)
  ctrl.openUsageTab();
  await ctrl.loadUsage({ date: '2026-11-27', days: 7 });
  ctrl.loadMoreUsageWorkers();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(snap.usageData.factory.totals.total, 60000);
  assert.equal(snap.usageWorkersVisible.length, 10);
  assert.equal(snap.usageWorkersVisible[0].name, '源A员工-1');

  // 2. Failed chooseLibrarySource -> MUST NOT clear Source A data, cache, or pagination
  nextChooseBehavior = 'fail';
  const failRes = await ctrl.chooseLibrarySource();
  assert.equal(failRes.ok, false);
  assert.equal(snap.usageData.factory.totals.total, 60000, 'failed chooseLibrarySource must preserve active usageData');
  assert.equal(snap.usageWorkersVisible.length, 10, 'failed chooseLibrarySource must preserve loaded worker pages');

  // 3. Cancelled chooseLibrarySource (returns same Source A info OR null) -> MUST NOT clear Source A data/pagination
  nextChooseBehavior = 'cancel-same';
  await ctrl.chooseLibrarySource();
  assert.equal(snap.usageData.factory.totals.total, 60000, 'cancelling source picker (unchanged source) must preserve active usageData');
  assert.equal(snap.usageWorkersVisible.length, 10, 'cancelling source picker must preserve loaded worker pages');

  nextChooseBehavior = 'cancel-null';
  await ctrl.chooseLibrarySource();
  assert.equal(snap.usageData.factory.totals.total, 60000, 'null chooseSource result must preserve active usageData');
  assert.equal(snap.usageWorkersVisible.length, 10, 'null chooseSource result must preserve loaded worker pages');

  // 4. Start in-flight Source A report refresh + worker next-page fetch + queued usage.changed event, then switch to Source B!
  // Switch off Usage tab first so we verify no old Source A usage pops up and no queued Source A follow-up fires
  holdRead = true;
  const staleReadPromise = ctrl.loadUsage({ date: '2026-11-27', days: 7, silent: true, preservePagination: true });
  // Queue a usage.changed event while Source A read is in flight
  for (const fn of toolSubs) fn({ type: 'usage.changed', date: '2026-11-27', days: 7 });
  holdWorkers = true;
  ctrl.loadMoreUsageWorkers(); // kicks off in-flight Source A usage.workers (page 3)
  await new Promise(r => setTimeout(r, 10));
  assert.equal(typeof releaseRead, 'function', 'Source A read must be in-flight');
  assert.equal(typeof releaseWorkers, 'function', 'Source A workers page must be in-flight');

  ctrl.openWorkbench();
  const readCountBeforeSwitch = readLog.length;

  // Switch to Source B!
  nextChooseBehavior = 'switch-B';
  await ctrl.chooseLibrarySource();
  assert.equal(snap.librarySource.label, '本机工厂 · 合成源B');
  assert.equal(snap.usageData, null, 'switching to new source must clear old usageData immediately');
  assert.equal(snap.usageWorkersVisible.length, 0, 'switching to new source must clear old worker rows');
  assert.equal(snap.usageWorkersNext, null, 'switching to new source must clear old worker cursor');
  assert.equal(snap.usageWorkersCount, null, 'switching to new source must clear old worker count');
  assert.equal(snap.usageWorkersLimit, fmt.USAGE_WORKERS_PAGE_SIZE, 'switching to new source must reset worker pagination limit');

  // Resolve stale in-flight Source A report & worker promises late -> MUST be discarded cleanly, no queued follow-up!
  releaseRead();
  releaseWorkers();
  await staleReadPromise;
  await new Promise(r => setTimeout(r, 25));
  assert.equal(snap.usageData, null, 'late Source A usage.read response must NOT resurrect old source usage');
  assert.equal(snap.usageWorkersVisible.length, 0, 'late Source A usage.workers response must NOT populate old workers');
  assert.equal(readLog.length, readCountBeforeSwitch, 'invalidated Source A queued usage.changed must NOT trigger extra read');

  // 5. Open Usage tab -> must fetch ONLY Source B (no flash of cached Source A 60,000!)
  const seenTotals = [];
  const prevOnChange = snap;
  ctrl.openUsageTab();
  // Immediately after openUsageTab (before Source B resolves), usageData must STILL be null (usageCache was cleared!)
  assert.equal(ctrl.getSnapshot().usageData, null, 'opening Usage tab after source switch must NOT flash old cached Source A data');
  await new Promise(r => setTimeout(r, 25));
  assert.equal(snap.usageData.factory.totals.total, 10500, 'Usage tab must load fresh Source B totals');
  assert.equal(snap.usageWorkersTotal, 3);
  assert.deepEqual(snap.usageWorkersVisible.map(w => w.name), ['源B员工-1', '源B员工-2', '源B员工-3']);
  assert.equal(snap.usageWorkersNext, null);
  assert.ok(seenTotals.length === 0 && prevOnChange !== null);

  ctrl.destroy();
});

test('workspace layout persistence: sanitization, startup restore-before-write, lazy inactive tabs, safe browser URLs, no auto root/plugin/send, degradation, debounced remember, and close/unload flush', async () => {
  // 1. Pure format.normalizePersistedLayout sanitization
  assert.equal(fmt.normalizePersistedLayout(null), null);
  assert.equal(fmt.normalizePersistedLayout({ v: 2, tabs: [{ id: 'workbench', kind: 'workbench' }], activeTabId: 'workbench' }), null);
  assert.deepEqual(fmt.parsePluginTabId('plugin:plug-summary:summary'), { pluginId: 'plug-summary', pageId: 'summary' });
  assert.equal(fmt.parsePluginTabId('plugin:bad'), null);

  const B_SAFE = 'browser:11111111-1111-4111-8111-111111111111';
  const B_EVIL = 'browser:22222222-2222-4222-8222-222222222222';
  const B_FILE = 'browser:33333333-3333-4333-8333-333333333333';

  const cleaned = fmt.normalizePersistedLayout({
    v: 1,
    tabs: [
      { id: 'workbench', kind: 'workbench', title: '工作台' },
      { id: 'session:s-1', kind: 'session', title: '会话一' },
      { id: 'session:s-1', kind: 'session', title: '重复忽略' },
      { id: 'library:emp-1', kind: 'library', title: '豹拉' },
      { id: B_SAFE, kind: 'browser', title: '文档', url: 'https://example.com/guide' },
      { id: B_EVIL, kind: 'browser', title: '危险', url: 'javascript:alert(1)' },
      { id: B_FILE, kind: 'browser', title: '本地', url: 'file:///C:/secret.txt' },
      { id: 'browser:not-hex', kind: 'browser', title: '非法ID', url: 'https://example.com' },
      { id: 'files', kind: 'files', title: '文件', rootId: 'old-root', path: 'docs/sub' },
      { id: 'plugin:plug-summary:summary', kind: 'plugin', title: '每日摘要' },
      { id: 'unknown:x', kind: 'evil' }
    ],
    activeTabId: 'library:emp-1',
    sidebarSection: 'library',
    drafts: {
      'session:s-1': '会话草稿',
      'library:emp-1': '员工草稿',
      'session:orphan': '孤儿草稿应忽略',
      'workbench': '非聊天草稿应忽略',
      'library:empty': ''
    }
  });
  assert.deepEqual(cleaned.tabs.map(t => t.id), [
    'workbench',
    'session:s-1',
    'library:emp-1',
    B_SAFE,
    B_EVIL,
    B_FILE,
    'files',
    'plugin:plug-summary:summary'
  ]);
  assert.equal(cleaned.tabs.find(t => t.id === B_SAFE).url, 'https://example.com/guide');
  assert.equal('url' in cleaned.tabs.find(t => t.id === B_EVIL), false, 'dangerous javascript: URL must be stripped');
  assert.equal('url' in cleaned.tabs.find(t => t.id === B_FILE), false, 'file: URL must be stripped from browser tab');
  assert.deepEqual(cleaned.tabs.find(t => t.id === 'plugin:plug-summary:summary'), {
    id: 'plugin:plug-summary:summary',
    kind: 'plugin',
    pluginId: 'plug-summary',
    pageId: 'summary',
    title: '每日摘要'
  });
  assert.deepEqual(cleaned.drafts, { 'session:s-1': '会话草稿', 'library:emp-1': '员工草稿' });

  // 2. End-to-end controller restore with slow restoreLayout (proves default workbench NEVER overwrites saved layout!)
  const remembered = [];
  const flushed = [];
  const browserCalls = [];
  const sessionGets = [];
  const sessionSends = [];
  const libraryGets = [];
  const libraryTalks = [];
  const toolCalls = [];
  let pickFolderCalls = 0;
  let winCloseCalls = 0;

  let storedLayout = {
    v: 1,
    tabs: [
      { id: 'workbench', kind: 'workbench', title: '工作台' },
      { id: 'session:s-live', kind: 'session', title: '旧标题' },
      { id: 'session:s-gone', kind: 'session', title: '已删会话' },
      { id: 'library:emp-baola', kind: 'library', title: '旧名' },
      { id: 'library:emp-gone', kind: 'library', title: '已离职员工' },
      { id: B_SAFE, kind: 'browser', title: '参考文档', url: 'https://example.com/docs' },
      { id: B_EVIL, kind: 'browser', title: '不安全地址', url: 'javascript:alert(1)' },
      { id: 'files', kind: 'files', title: '文件', rootId: 'stale-root-token', path: 'docs' },
      { id: 'plugin:plug-summary:summary', kind: 'plugin', title: '每日摘要' },
      { id: 'plugin:plug-removed:gone', kind: 'plugin', title: '已卸载插件' },
      { id: 'usage', kind: 'usage', title: '用量' }
    ],
    activeTabId: 'library:emp-baola',
    sidebarSection: 'library',
    drafts: {
      'session:s-live': '还没发出的普通会话草稿',
      'session:s-gone': '死会话草稿不应保留',
      'library:emp-baola': '还没发给豹拉的草稿'
    }
  };

  let restoreDelayMs = 35;
  let restoreShouldFail = false;

  const makeLayoutBridge = () => ({
    version: 1,
    window: {
      async getState() { return { ok: true, value: { maximized: false } }; },
      async minimize() { return { ok: true, value: { maximized: false } }; },
      async toggleMaximize() { return { ok: true, value: { maximized: true } }; },
      async close() { winCloseCalls++; return { ok: true, value: true }; },
      onState() { return () => {}; }
    },
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' }] }; },
      async check({ id }) { return { ok: true, value: { id, version: '1.0.0', ready: true } }; }
    },
    sessions: {
      async list() {
        return {
          ok: true,
          value: {
            items: [{ id: 's-live', title: '真实普通会话', providerId: 'codex', model: 'gpt-5', updatedAt: 1000 }],
            next: null
          }
        };
      },
      async get({ id }) {
        sessionGets.push(id);
        if (id !== 's-live') return { ok: false, error: { code: 'notFound', message: '无此会话' } };
        return {
          ok: true,
          value: {
            session: { id: 's-live', title: '真实普通会话', providerId: 'codex', model: 'gpt-5', updatedAt: 1000 },
            turns: [],
            nextBeforeSeq: null
          }
        };
      },
      async create(input) { return { ok: true, value: { id: 's-new', ...input, updatedAt: 2000 } }; },
      async send(input) { sessionSends.push(input); return { ok: true, value: { operationId: input.operationId, duplicate: false } }; },
      onChange() { return () => {}; }
    },
    library: {
      async list() {
        return {
          ok: true,
          value: {
            source: { connected: true, label: '本机工厂 · 主仓' },
            items: [{
              id: 'emp-baola',
              title: '豹拉',
              providerId: 'codex',
              updatedAt: 2000,
              sourceLabel: '原工厂正式员工',
              avatarUrl: 'oxdesk://app/avatar/baola.png'
            }],
            next: null
          }
        };
      },
      async get({ id }) {
        libraryGets.push(id);
        if (id !== 'emp-baola') return { ok: false, error: { code: 'notFound', message: '无此员工' } };
        return {
          ok: true,
          value: {
            session: {
              id: 'emp-baola',
              title: '豹拉',
              providerId: 'codex',
              updatedAt: 2000,
              sourceLabel: '原工厂正式员工',
              avatarUrl: 'oxdesk://app/avatar/baola.png'
            },
            messages: [],
            nextBefore: null
          }
        };
      },
      async status() { return { ok: true, value: { online: true, canSend: true, reason: '' } }; },
      async talk(input) { libraryTalks.push(input); return { ok: true, value: { operationId: input.operationId, status: 'accepted' } }; },
      async receipt() { return { ok: true, value: { status: 'delivered' } }; }
    },
    workspace: {
      async browser(input) { browserCalls.push(structuredClone(input)); return { ok: true, value: { id: input.id } }; },
      onBrowser() { return () => {}; },
      async pickFolder() { pickFolderCalls++; return { ok: true, value: null }; },
      async publish() { return { ok: true, value: undefined }; },
      async reply() { return { ok: true, value: undefined }; },
      async restoreLayout() {
        if (restoreDelayMs > 0) await new Promise(r => setTimeout(r, restoreDelayMs));
        if (restoreShouldFail) return { ok: false, error: { code: 'internal', message: '读取失败' } };
        return { ok: true, value: storedLayout ? structuredClone(storedLayout) : null };
      },
      rememberLayout(layout) {
        remembered.push(structuredClone(layout));
        storedLayout = structuredClone(layout);
      },
      flushLayout(layout) {
        flushed.push(structuredClone(layout));
        storedLayout = structuredClone(layout);
      }
    },
    tools: {
      async list() {
        return {
          ok: true,
          value: {
            tools: [
              { name: 'files.list' },
              { name: 'files.scope' },
              { name: 'plugins.list' },
              { name: 'plugins.run' },
              { name: 'usage.read' }
            ]
          }
        };
      },
      async call(req) {
        toolCalls.push(structuredClone(req));
        if (req.name === 'plugins.list') {
          return {
            ok: true,
            value: {
              plugins: [{
                id: 'plug-summary',
                name: '日报助手',
                enabled: true,
                capabilities: ['ui.page'],
                source: 'builtin',
                contributes: { pages: [{ id: 'summary', title: '每日摘要', text: '摘要正文', actions: [{ id: 'run', title: '执行' }] }] }
              }]
            }
          };
        }
        if (req.name === 'usage.read') {
          return {
            ok: true,
            value: {
              date: req.input.date,
              factory: { available: true, reportState: 'ready', trendState: 'ready', updating: false, totals: { input: 100, cached: 50, output: 20, total: 120 }, workers: [], trend: [] },
              desktop: { available: true, totals: { input: null, output: null, cached: null, total: null }, measuredTurns: 0, totalTurns: 0 }
            }
          };
        }
        return { ok: false, error: { code: 'unsupported', message: 'x' } };
      },
      onEvent() { return () => {}; }
    }
  });

  // Start init with slow restoreLayout -> flushLayout/rememberLayout BEFORE init completes must be blocked!
  let snap = null;
  const ctrl1 = createDeskController({
    bridge: makeLayoutBridge(),
    layoutDebounceMs: 25,
    onStateChange: s => { snap = s; }
  });
  const initPromise = ctrl1.init();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(remembered.length, 0, 'startup must NOT write default workbench before restoreLayout resolves');
  assert.equal(ctrl1.flushLayout(), false, 'flushLayout before restoreLayout completes must NOT overwrite saved layout');
  assert.equal(flushed.length, 0);
  await initPromise;

  // Verify exact order, degraded dead tabs removed, real titles & avatar restored, active tab & sidebarSection restored!
  assert.deepEqual(snap.tabs.map(t => t.id), [
    'workbench',
    'session:s-live',
    'library:emp-baola',
    B_SAFE,
    B_EVIL,
    'files',
    'plugin:plug-summary:summary',
    'usage'
  ], 'tabs must restore in exact original order with dead session/employee/plugin degraded');
  assert.equal(snap.activeTabId, 'library:emp-baola');
  assert.equal(snap.sidebarSection, 'library');
  assert.equal(snap.tabs.find(t => t.id === 'session:s-live').title, '真实普通会话');
  assert.equal(snap.tabs.find(t => t.id === 'library:emp-baola').avatarUrl, 'oxdesk://app/avatar/baola.png', 'restored employee tab must retain real avatar');
  assert.equal(snap.activeLibraryDraft, '还没发给豹拉的草稿', 'active employee draft must restore without sending');

  // Verify lazy loading & safety invariants on startup!
  assert.deepEqual(libraryGets, ['emp-baola'], 'only active employee tab loads on startup');
  assert.deepEqual(sessionGets, [], 'inactive restored session tab must stay lazy on startup');
  assert.deepEqual(browserCalls, [], 'inactive restored browser tabs must NOT eagerly open on startup');
  assert.equal(pickFolderCalls, 0, 'restored files tab must NEVER auto-trigger pickFolder');
  assert.equal(snap.filesRoot, null, 'restored files tab must NEVER restore old rootId authorization');
  assert.equal(toolCalls.some(c => c.name === 'files.scope' || c.name === 'files.list'), false, 'restored files tab must NOT call files.scope/list');
  assert.equal(toolCalls.some(c => c.name === 'plugins.run'), false, 'restored plugin tab must NEVER auto-execute plugin');
  assert.equal(toolCalls.some(c => c.name === 'usage.read'), false, 'inactive restored usage tab must stay lazy on startup');
  assert.equal(sessionSends.length, 0, 'restored session draft must NEVER auto-send');
  assert.equal(libraryTalks.length, 0, 'restored employee draft must NEVER auto-send');
  assert.equal(remembered.length, 1, 'degraded dead tabs cleaned up in a single rememberLayout write');

  // Activating inactive restored tabs triggers lazy load cleanly
  await ctrl1.activateTab('session:s-live');
  assert.deepEqual(sessionGets, ['s-live']);
  assert.equal(snap.activeDraft, '还没发出的普通会话草稿', 'switching to restored session tab must expose its restored draft');

  await ctrl1.activateTab(B_SAFE);
  assert.deepEqual(browserCalls, [{ id: B_SAFE, action: 'open', url: 'https://example.com/docs' }], 'activating restored browser tab lazily opens its safe URL');

  await ctrl1.activateTab(B_EVIL);
  assert.equal(browserCalls.length, 1, 'restored browser tab with stripped unsafe URL must NOT call workspace.browser');

  await ctrl1.activateTab('files');
  assert.equal(pickFolderCalls, 0, 'switching to restored files tab must NOT auto-prompt folder picker');
  assert.equal(snap.filesRoot, null);

  // Rapid draft typing is debounced (no IPC spam), and closeWindow flushes synchronously once
  await ctrl1.activateTab('session:s-live');
  const remBeforeTyping = remembered.length;
  ctrl1.setDraft('s-live', '草');
  ctrl1.setDraft('s-live', '草稿');
  ctrl1.setDraft('s-live', '草稿更新');
  assert.equal(remembered.length, remBeforeTyping, 'rapid draft keystrokes must be debounced, not spam IPC');
  await new Promise(r => setTimeout(r, 40));
  assert.equal(remembered.length, remBeforeTyping + 1, 'debounced draft edit emits exactly 1 rememberLayout IPC');
  assert.equal(remembered.at(-1).drafts['session:s-live'], '草稿更新');

  // Edit draft again and immediately closeWindow() -> cancels debounce and calls flushLayout synchronously once!
  ctrl1.setDraft('s-live', '关闭前最后一句');
  await ctrl1.closeWindow();
  assert.equal(winCloseCalls, 1);
  assert.equal(flushed.length, 1, 'normal close must call flushLayout synchronously');
  assert.equal(flushed[0].drafts['session:s-live'], '关闭前最后一句');
  assert.equal(ctrl1.flushLayout(), false, 'duplicate flushLayout with unchanged payload must be deduplicated');
  ctrl1.destroy();

  // 3. Second boot (reopen): restores exact state with ZERO redundant rememberLayout writes!
  restoreDelayMs = 0;
  const remBeforeBoot2 = remembered.length;
  const ctrl2 = createDeskController({
    bridge: makeLayoutBridge(),
    layoutDebounceMs: 25,
    onStateChange: s => { snap = s; }
  });
  await ctrl2.init();
  assert.equal(snap.activeTabId, 'session:s-live');
  assert.equal(snap.activeDraft, '关闭前最后一句');
  assert.equal(remembered.length, remBeforeBoot2, 'clean restore with no degradation must emit 0 redundant startup writes');
  ctrl2.destroy();

  // 4. Active restored session missing on paginated host -> loadTurns notFound degrades cleanly (never opens empty fake session!)
  storedLayout = {
    v: 1,
    tabs: [
      { id: 'workbench', kind: 'workbench', title: '工作台' },
      { id: 'session:s-missing-paged', kind: 'session', title: '已失联历史' }
    ],
    activeTabId: 'session:s-missing-paged',
    drafts: { 'session:s-missing-paged': '不应留下死草稿' }
  };
  const pagedBridge = makeLayoutBridge();
  pagedBridge.sessions.list = async () => ({ ok: true, value: { items: [], next: { id: 'cur', updatedAt: 1 } } });
  const ctrl3 = createDeskController({ bridge: pagedBridge, onStateChange: s => { snap = s; } });
  await ctrl3.init();
  assert.equal(snap.activeTabId, 'workbench', 'missing restored session returning notFound must degrade back to workbench');
  assert.equal(snap.tabs.some(t => t.id === 'session:s-missing-paged'), false, 'missing session tab must be removed, never opened empty');
  ctrl3.destroy();

  // 5. restoreLayout failure must NOT clobber host storage on startup
  restoreShouldFail = true;
  const remBeforeFailBoot = remembered.length;
  const ctrl4 = createDeskController({ bridge: makeLayoutBridge() });
  await ctrl4.init();
  assert.equal(remembered.length, remBeforeFailBoot, 'failed restoreLayout must NEVER overwrite stored layout with default workbench');
  ctrl4.destroy();
});

test('settings local file access (workspace.fileAccess / configureFileAccess): allow, cancel, revoke, re-enter sync, and legacy degradation', async () => {
  // 1. Format helpers
  assert.deepEqual(fmt.fileAccessMeta('ask'), { mode: 'ask', label: '待授权', tone: 'muted', allowed: false });
  assert.deepEqual(fmt.fileAccessMeta('allowed'), { mode: 'allowed', label: '已允许', tone: 'ok', allowed: true });
  assert.deepEqual(fmt.fileAccessMeta('declined'), { mode: 'declined', label: '未允许', tone: 'muted', allowed: false });
  assert.equal(fmt.normalizeFileAccessMode('garbage'), 'ask');

  // 2. Controller lifecycle: ask -> cancel(declined) -> allow(allowed) -> re-enter sync -> revoke(declined) -> re-enter sync
  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  let hostMode = 'ask';
  let nextRequestAccepts = false;
  let fileAccessReads = 0;
  const configureCalls = [];
  let rootStillValid = true;
  let scopeCalls = 0;

  bridge.workspace = {
    async browser(i) { return { ok: true, value: { id: i.id } }; },
    onBrowser() { return () => {}; },
    async pickFolder() { return { ok: true, value: { rootId: 'root-drive-c', label: 'C:' } }; },
    async fileAccess() {
      fileAccessReads++;
      return { ok: true, value: { mode: hostMode } };
    },
    async configureFileAccess({ action }) {
      configureCalls.push(action);
      if (action === 'request') {
        hostMode = nextRequestAccepts ? 'allowed' : 'declined';
        return { ok: true, value: { mode: hostMode } };
      }
      if (action === 'revoke') {
        hostMode = 'declined';
        rootStillValid = false;
        return { ok: true, value: { mode: hostMode } };
      }
      return { ok: false, error: { code: 'invalid', message: 'invalid action' } };
    },
    async publish() { return { ok: true, value: undefined }; },
    async reply() { return { ok: true, value: undefined }; }
  };
  bridge.tools = {
    async list() {
      return { ok: true, value: { tools: [{ name: 'files.list' }, { name: 'files.scope' }, { name: 'settings.models.get' }] } };
    },
    async call(req) {
      if (req.name === 'files.scope') {
        scopeCalls++;
        return { ok: true, value: { valid: rootStillValid } };
      }
      if (req.name === 'files.list') return { ok: true, value: { entries: [], truncated: false } };
      if (req.name === 'settings.models.get') return { ok: true, value: { session: null, title: null, image: null, imageAdapter: false } };
      return { ok: false, error: { code: 'unsupported', message: 'x' } };
    },
    onEvent() { return () => {}; }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();

  // Never auto-prompts configureFileAccess on startup
  assert.equal(configureCalls.length, 0, 'startup must NEVER call configureFileAccess automatically');
  assert.equal(snap.hasFileAccessFeature, true);

  // Enter Settings -> reads host 'ask' state
  ctrl.openSettingsTab();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(fileAccessReads, 1);
  assert.equal(snap.fileAccessMode, 'ask');
  assert.equal(snap.fileAccessMeta.allowed, false);

  // Click Allow -> user cancels/declines native dialog -> host returns 'declined', UI stays NOT allowed
  nextRequestAccepts = false;
  const cancelRes = await ctrl.configureFileAccess('request');
  assert.equal(cancelRes.ok, true);
  assert.equal(snap.fileAccessMode, 'declined');
  assert.equal(snap.fileAccessMeta.label, '未允许');
  assert.equal(snap.fileAccessMeta.allowed, false);

  // Click Allow -> user approves native dialog -> host returns 'allowed'
  nextRequestAccepts = true;
  const allowRes = await ctrl.configureFileAccess('request');
  assert.equal(allowRes.ok, true);
  assert.equal(snap.fileAccessMode, 'allowed');
  assert.equal(snap.fileAccessMeta.label, '已允许');
  assert.equal(snap.fileAccessMeta.allowed, true);

  // Simulate user opening a drive root, leaving Settings, then re-entering Settings (re-reads host state!)
  await ctrl.openFilesFromLauncher();
  assert.equal(snap.filesRoot.rootId, 'root-drive-c');
  await ctrl.activateTab('settings');
  await new Promise(r => setTimeout(r, 15));
  assert.equal(fileAccessReads, 2, 're-entering Settings must re-sync workspace.fileAccess from host');
  assert.equal(snap.fileAccessMode, 'allowed');

  // Revoke -> host returns 'declined' AND checks open filesRoot scope, invalidating revoked drive root cleanly
  const revokeRes = await ctrl.configureFileAccess('revoke');
  assert.equal(revokeRes.ok, true);
  assert.equal(snap.fileAccessMode, 'declined');
  assert.equal(snap.fileAccessMeta.allowed, false);
  assert.equal(scopeCalls, 1, 'revoking file access should re-validate active filesRoot scope');
  assert.equal(snap.filesRoot, null, 'revoked broad root must be cleared from Files view');

  // Leave and re-enter Settings after host-side startup/external change -> picks up authoritative host state
  ctrl.openWorkbench();
  hostMode = 'allowed';
  await ctrl.activateTab('settings');
  await new Promise(r => setTimeout(r, 15));
  assert.equal(fileAccessReads, 3);
  assert.equal(snap.fileAccessMode, 'allowed');
  assert.deepEqual(configureCalls, ['request', 'request', 'revoke']);
  ctrl.destroy();

  // 3. Legacy host without workspace.fileAccess -> feature hidden, calls rejected cleanly
  const legacyBridge = makeMock({ delay: 1, scenario: 'normal' });
  const legacyCtrl = createDeskController({ bridge: legacyBridge });
  await legacyCtrl.init();
  assert.equal(legacyCtrl.getSnapshot().hasFileAccessFeature, false);
  const legacyRes = await legacyCtrl.configureFileAccess('request');
  assert.equal(legacyRes.ok, false);
  assert.equal(legacyRes.error.code, 'unsupported');
  legacyCtrl.destroy();
});

test('files.openLocation, enhanced image preview (BMP/GIF/fit-actual/error), generic plugin model settings, and floating file assistant (no-plugin, disabled, cross-doc, denied, retry, truncated success, open session)', async () => {
  // 1. safeFilePreviewUrl supports BMP/GIF/PNG/WEBP/JPG (local same-origin) & opaque oxdesk:// preview token; rejects SVG/HTML/external/traversal
  assert.equal(fmt.safeFilePreviewUrl('http://127.0.0.1:4123/file-preview/photo.bmp', 'http://127.0.0.1:4123'), 'http://127.0.0.1:4123/file-preview/photo.bmp');
  assert.equal(fmt.safeFilePreviewUrl('http://127.0.0.1:4123/file-preview/anim.gif', 'http://127.0.0.1:4123'), 'http://127.0.0.1:4123/file-preview/anim.gif');
  assert.equal(fmt.safeFilePreviewUrl('oxdesk://app/file-preview/11111111-2222-4333-8444-555566667777'), 'oxdesk://app/file-preview/11111111-2222-4333-8444-555566667777');
  assert.equal(fmt.safeFilePreviewUrl('http://127.0.0.1:4123/file-preview/vector.svg', 'http://127.0.0.1:4123'), '');
  assert.equal(fmt.safeFilePreviewUrl('oxdesk://app/file-preview/../secret.png'), '');
  assert.equal(fmt.safeFilePreviewUrl('https://evil.example/a.png', 'http://127.0.0.1:4123'), '');

  // 2. Controller integration across all 4 features with non-hardcoded plugin IDs
  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  const sessionSubs = new Set();
  const origSessionsOnChange = bridge.sessions.onChange;
  bridge.sessions.onChange = fn => {
    sessionSubs.add(fn);
    const unsub = origSessionsOnChange(fn);
    return () => { sessionSubs.delete(fn); unsub(); };
  };
  const emitSessionChange = id => { for (const fn of sessionSubs) fn({ type: 'updated', sessionId: id }); };

  const locationCalls = [];
  const settingGetCalls = [];
  const settingSetCalls = [];
  const runFileActionCalls = [];
  const fileResultCalls = [];

  let locationNextError = null;
  let mockPlugins = [];
  const pluginSettingsStore = new Map(); // pluginId -> { [key]: null | { providerId, model } }
  const fileActionRuns = new Map(); // opId -> { sessionId, state, answer, error }
  let nextRunBehavior = 'ok-async'; // 'ok-async' | 'denied' | 'internal' | 'hold-A'
  let holdAResolve = null;
  const mockSessions = new Map();

  const origSessionsGet = bridge.sessions.get;
  bridge.sessions.get = async input => {
    if (mockSessions.has(input.id)) {
      const s = mockSessions.get(input.id);
      return { ok: true, value: { session: s.session, turns: s.turns, nextBeforeSeq: null } };
    }
    return origSessionsGet(input);
  };

  bridge.providers.list = async () => ({
    ok: true,
    value: [
      { id: 'claude', name: 'Claude Code', found: true, kind: 'native', adapter: 'chat' },
      { id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' },
      { id: 'agy', name: 'Antigravity', found: true, kind: 'native', adapter: 'detect' },
      { id: 'gemini', name: 'Gemini CLI', found: false, kind: 'native', adapter: 'chat' }
    ]
  });
  bridge.providers.models = async ({ id }) => ({
    ok: true,
    value: {
      providerId: id,
      source: 'static',
      models: id === 'claude'
        ? [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }]
        : [{ id: 'gpt-5', label: 'GPT-5' }]
    }
  });

  bridge.workspace = {
    async pickFolder() { return { ok: true, value: { rootId: 'root-work', label: '工作资料' } }; },
    async publish() { return { ok: true, value: undefined }; },
    async reply() { return { ok: true, value: undefined }; }
  };

  bridge.tools = {
    async list() {
      return {
        ok: true,
        value: {
          tools: [
            { name: 'files.list' },
            { name: 'files.preview' },
            { name: 'files.scope' },
            { name: 'files.openLocation' },
            { name: 'plugins.list' },
            { name: 'plugins.enable' },
            { name: 'plugins.disable' },
            { name: 'plugins.settings.get' },
            { name: 'plugins.settings.set' },
            { name: 'plugins.runFileAction' },
            { name: 'plugins.fileResult' }
          ]
        }
      };
    },
    async call(req) {
      if (req.name === 'files.scope') return { ok: true, value: { valid: true } };
      if (req.name === 'files.list') {
        if (req.input.path === 'docs') {
          return {
            ok: true,
            value: {
              entries: [
                { name: 'a.md', type: 'file', size: 15000 },
                { name: 'b.txt', type: 'file', size: 420 }
              ],
              truncated: false
            }
          };
        }
        return {
          ok: true,
          value: {
            entries: [
              { name: 'docs', type: 'folder', size: 0 },
              { name: 'no-ctx.txt', type: 'file', size: 120 },
              { name: 'pic.bmp', type: 'file', size: 8192 },
              { name: 'raw.bin', type: 'file', size: 2048 }
            ],
            truncated: false
          }
        };
      }
      if (req.name === 'files.preview') {
        const p = String(req.input.path || '');
        if (p === 'docs/a.md') {
          return { ok: true, value: { kind: 'markdown', name: 'a.md', size: 15000, text: '# 文档 A', contextId: 'ctx-doc-A', truncated: false } };
        }
        if (p === 'docs/b.txt') {
          return { ok: true, value: { kind: 'text', name: 'b.txt', size: 420, text: '文档 B 正文', contextId: 'ctx-doc-B', truncated: false } };
        }
        if (p === 'no-ctx.txt') {
          return { ok: true, value: { kind: 'text', name: 'no-ctx.txt', size: 120, text: '没有 contextId 的文本', truncated: false } };
        }
        if (p === 'pic.bmp') {
          return { ok: true, value: { kind: 'image', name: 'pic.bmp', size: 8192, url: 'oxdesk://app/file-preview/11111111-2222-4333-8444-555566667777' } };
        }
        return { ok: true, value: { kind: 'unsupported', name: 'raw.bin', size: 2048 } };
      }
      if (req.name === 'files.openLocation') {
        locationCalls.push(structuredClone(req.input));
        if (locationNextError) {
          const e = locationNextError;
          locationNextError = null;
          return { ok: false, error: e };
        }
        return { ok: true, value: { opened: true } };
      }
      if (req.name === 'plugins.list') {
        return { ok: true, value: { plugins: structuredClone(mockPlugins) } };
      }
      if (req.name === 'plugins.enable') {
        mockPlugins = mockPlugins.map(p => p.id === req.input.id ? { ...p, enabled: true } : p);
        return { ok: true, value: { enabled: true } };
      }
      if (req.name === 'plugins.disable') {
        mockPlugins = mockPlugins.map(p => p.id === req.input.id ? { ...p, enabled: false } : p);
        return { ok: true, value: { enabled: false } };
      }
      if (req.name === 'plugins.settings.get') {
        settingGetCalls.push(structuredClone(req.input));
        return { ok: true, value: { values: structuredClone(pluginSettingsStore.get(req.input.id) || { summaryModel: null }) } };
      }
      if (req.name === 'plugins.settings.set') {
        settingSetCalls.push(structuredClone(req.input));
        const cur = { ...(pluginSettingsStore.get(req.input.id) || {}) };
        cur[req.input.key] = req.input.value ? structuredClone(req.input.value) : null;
        pluginSettingsStore.set(req.input.id, cur);
        return { ok: true, value: { values: structuredClone(cur) } };
      }
      if (req.name === 'plugins.runFileAction') {
        runFileActionCalls.push(structuredClone(req.input));
        if (nextRunBehavior === 'denied') {
          nextRunBehavior = 'ok-async';
          return { ok: false, error: { code: 'denied', message: '未授予该插件访问当前文档权限。' } };
        }
        if (nextRunBehavior === 'internal') {
          nextRunBehavior = 'ok-async';
          return { ok: false, error: { code: 'internal', message: '临时通信失败' } };
        }
        if (nextRunBehavior === 'hold-A') {
          nextRunBehavior = 'ok-async';
          await new Promise(resolve => { holdAResolve = resolve; });
        }
        const opId = req.input.operationId;
        const sid = 'sess-' + opId.slice(0, 8);
        const saved = (pluginSettingsStore.get(req.input.id) || {}).summaryModel || null;
        const providerId = saved ? saved.providerId : 'codex';
        const model = saved ? saved.model : 'gpt-5';
        mockSessions.set(sid, {
          session: { id: sid, title: '文件总结 · ' + req.input.contextId, providerId, model, updatedAt: Date.now() },
          turns: [{ seq: 1, state: 'completed', userText: '请总结这个文件', assistantText: '## 总结\n\n- 要点 1' }]
        });
        fileActionRuns.set(opId, {
          sessionId: sid,
          operationId: opId,
          state: 'running',
          answer: '',
          error: null
        });
        return {
          ok: true,
          value: {
            result: { sessionId: sid, operationId: opId },
            truncated: req.input.contextId === 'ctx-doc-A',
            providerId,
            model
          }
        };
      }
      if (req.name === 'plugins.fileResult') {
        fileResultCalls.push(structuredClone(req.input));
        const rec = fileActionRuns.get(req.input.operationId);
        if (!rec) return { ok: false, error: { code: 'notFound', message: '无此记录' } };
        return { ok: true, value: structuredClone(rec) };
      }
      return { ok: false, error: { code: 'unsupported', message: 'unknown' } };
    },
    onEvent() { return () => {}; }
  };

  let snap = null;
  const ctrl = createDeskController({
    bridge,
    isVisible: () => true,
    fileActionPoll: { firstMs: 12, maxChecks: 8, delay: () => 15 },
    onStateChange: s => { snap = s; }
  });
  await ctrl.init();

  // --- Scenario A & B: files.openLocation (directory vs selected file -> parent directory, folder + terminal, no commands, denied error) & No plugins hides floating assistant ---
  await ctrl.openFilesFromLauncher();
  await ctrl.loadFilesList('docs');
  assert.equal(snap.filesSelectedPath, '');
  let locRes = await ctrl.openFilesLocation('folder');
  assert.equal(locRes.ok, true);
  assert.deepEqual(locationCalls.at(-1), { rootId: 'root-work', path: 'docs', where: 'folder' });
  locRes = await ctrl.openFilesLocation('terminal');
  assert.equal(locRes.ok, true);
  assert.deepEqual(locationCalls.at(-1), { rootId: 'root-work', path: 'docs', where: 'terminal' });
  assert.equal('command' in locationCalls.at(-1), false, 'terminal open must never accept or pass shell commands');

  // Select file inside docs/ -> no plugins hides floating assistant, AND openLocation sends the actual selected file path
  // so host highlights the file in Explorer ('folder') and takes dirname for terminal ('terminal')
  await ctrl.readFilePreview('docs/a.md');
  assert.equal(snap.filesPreviewContextId, 'ctx-doc-A');
  assert.equal(snap.activeFilesAssistantActions.length, 0, 'no plugins must hide floating file assistant');
  await ctrl.openFilesLocation('folder');
  assert.deepEqual(locationCalls.at(-1), { rootId: 'root-work', path: 'docs/a.md', where: 'folder' });
  await ctrl.openFilesLocation('terminal');
  assert.deepEqual(locationCalls.at(-1), { rootId: 'root-work', path: 'docs/a.md', where: 'terminal' });

  // Single-file scope (via files.reveal singleFile:true) MUST also send actual file path for both folder & terminal
  await ctrl.openFilesLocation('folder', 'README.md');
  assert.deepEqual(locationCalls.at(-1), { rootId: 'root-work', path: 'README.md', where: 'folder' });

  // Denied openLocation reports honest warning
  locationNextError = { code: 'denied', message: '目录授权已失效' };
  const deniedLoc = await ctrl.openFilesLocation('terminal');
  assert.equal(deniedLoc.ok, false);
  assert.equal(snap.notice.tone, 'warn');

  // --- Scenario C: Image viewer (BMP + zoom fit/actual + honest error on broken image) ---
  await ctrl.loadFilesList('');
  await ctrl.readFilePreview('pic.bmp');
  assert.equal(snap.filesPreviewKind, 'image');
  assert.equal(snap.filesPreviewImgZoom, 'fit');
  assert.equal(snap.filesPreviewImgError, false);
  ctrl.setFilesPreviewImgZoom('actual');
  assert.equal(snap.filesPreviewImgZoom, 'actual');
  ctrl.setFilesPreviewImgError(true);
  assert.equal(snap.filesPreviewImgError, true);

  // --- Scenario D: Disabled plugin -> floating assistant STILL hidden ---
  mockPlugins = [
    {
      id: 'plug-custom-reader',
      name: '自定义文档插件',
      enabled: false,
      capabilities: ['ai.ask'],
      settings: [{ id: 'summaryModel', title: '总结模型', type: 'model' }],
      contributes: {
        fileActions: [{ id: 'summarize', title: '请总结这个文件', for: 'text' }]
      }
    }
  ];
  await ctrl.loadPlugins();
  await ctrl.loadFilesList('docs');
  await ctrl.readFilePreview('docs/a.md');
  assert.equal(snap.activeFilesAssistantActions.length, 0, 'disabled plugin must NEVER appear in floating file assistant');

  // --- Scenario E: Generic plugin model settings (default null, reject unavailable provider without substituting, save ready provider+model, reset null) ---
  assert.equal(snap.pluginSettingsByPlugin['plug-custom-reader'].values.summaryModel, null);
  // Unavailable/detect-only provider ('agy' or unfound 'gemini') MUST be rejected and NEVER substituted!
  const badAgy = await ctrl.setPluginSetting({ pluginId: 'plug-custom-reader', key: 'summaryModel', value: { providerId: 'agy', model: null } });
  assert.equal(badAgy.ok, false);
  assert.equal(badAgy.error.code, 'unsupported');
  const badGemini = await ctrl.setPluginSetting({ pluginId: 'plug-custom-reader', key: 'summaryModel', value: { providerId: 'gemini', model: null } });
  assert.equal(badGemini.ok, false);
  assert.equal(badGemini.error.code, 'unsupported');
  assert.equal(settingSetCalls.length, 0, 'unavailable provider must never be saved or silently substituted');

  // Valid ready provider + model succeeds
  const setOk = await ctrl.setPluginSetting({ pluginId: 'plug-custom-reader', key: 'summaryModel', value: { providerId: 'claude', model: 'claude-sonnet-4-6' } });
  assert.equal(setOk.ok, true);
  assert.deepEqual(settingSetCalls.at(-1), {
    id: 'plug-custom-reader',
    key: 'summaryModel',
    value: { providerId: 'claude', model: 'claude-sonnet-4-6' }
  });
  assert.deepEqual(snap.pluginSettingsByPlugin['plug-custom-reader'].values.summaryModel, {
    providerId: 'claude',
    model: 'claude-sonnet-4-6'
  });

  // Enable plugin -> now floating assistant appears on text/markdown WITH contextId ONLY
  await ctrl.togglePluginEnabled('plug-custom-reader', true);
  assert.equal(snap.activeFilesAssistantActions.length, 1);
  assert.equal(snap.activeFilesAssistantActions[0].pluginId, 'plug-custom-reader');
  assert.equal(snap.activeFilesAssistantActions[0].id, 'summarize');
  assert.equal(runFileActionCalls.length, 0, 'opening a file or enabling plugin must NEVER auto-run file action');

  // Non-text (image/unsupported) AND text without contextId MUST hide floating assistant
  await ctrl.loadFilesList('');
  await ctrl.readFilePreview('pic.bmp');
  assert.equal(snap.activeFilesAssistantActions.length, 0, 'image preview must NOT show text file assistant');
  await ctrl.readFilePreview('raw.bin');
  assert.equal(snap.activeFilesAssistantActions.length, 0, 'unsupported preview must NOT show text file assistant');
  await ctrl.readFilePreview('no-ctx.txt');
  assert.equal(snap.activeFilesAssistantActions.length, 0, 'text preview without contextId must NOT show file assistant');

  // --- Scenario F: Denied error + transient internal retry reusing SAME operationId + duplicate-click protection + async result + truncated notice + open session ---
  await ctrl.loadFilesList('docs');
  await ctrl.readFilePreview('docs/a.md');

  // F1: Denied
  nextRunBehavior = 'denied';
  const deniedRun = await ctrl.runPluginFileAction({ pluginId: 'plug-custom-reader', actionId: 'summarize' });
  assert.equal(deniedRun.ok, false);
  assert.equal(snap.fileActionRun.state, 'failed');
  assert.equal(snap.fileActionRun.error.code, 'denied');

  // Verify strict payload keys: ONLY { id, action, contextId, operationId } (zero text/path/rootId!)
  assert.deepEqual(Object.keys(runFileActionCalls.at(-1)).sort(), ['action', 'contextId', 'id', 'operationId']);
  assert.equal(runFileActionCalls.at(-1).contextId, 'ctx-doc-A');

  // F2: Transient internal failure -> retryable with SAME operationId
  nextRunBehavior = 'internal';
  const internalRun = await ctrl.runPluginFileAction({ pluginId: 'plug-custom-reader', actionId: 'summarize' });
  assert.equal(internalRun.ok, false);
  assert.equal(snap.fileActionRun.error.code, 'internal');
  const firstOpId = runFileActionCalls.at(-1).operationId;

  // Retry reuses exact same operationId and starts running
  const retryRun = await ctrl.runPluginFileAction({ pluginId: 'plug-custom-reader', actionId: 'summarize' });
  assert.equal(retryRun.ok, true);
  assert.equal(runFileActionCalls.at(-1).operationId, firstOpId, 'retry after internal failure must reuse same operationId');
  assert.equal(snap.fileActionRun.state, 'running');
  assert.equal(snap.fileActionRun.truncated, true, 'truncated flag from host must be surfaced');
  assert.equal(snap.fileActionRun.providerId, 'claude');
  assert.equal(snap.fileActionRun.model, 'claude-sonnet-4-6');

  // Duplicate click while running must NOT re-invoke plugins.runFileAction
  const callCountBeforeDup = runFileActionCalls.length;
  const dupRes = await ctrl.runPluginFileAction({ pluginId: 'plug-custom-reader', actionId: 'summarize' });
  assert.equal(dupRes.duplicate, true);
  assert.equal(runFileActionCalls.length, callCountBeforeDup, 'duplicate click while running must not issue another runFileAction');

  // Transition mock result to completed & trigger sessions.onChange fast wakeup
  const runRec = fileActionRuns.get(firstOpId);
  runRec.state = 'completed';
  runRec.answer = '## 文件要点\n\n- 仅总结开头 12,000 字符\n- 源文件未修改';
  emitSessionChange(runRec.sessionId);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(snap.fileActionRun.state, 'completed');
  assert.match(snap.fileActionRun.answer, /文件要点/);
  assert.equal(snap.fileActionRun.sessionId, runRec.sessionId);

  // Opening result session navigates cleanly to that session
  await ctrl.selectSession(snap.fileActionRun.sessionId);
  assert.equal(snap.activeSessionId, runRec.sessionId);
  assert.equal(snap.view, 'session');

  // --- Scenario G: Cross-document isolation (switch A -> B while A is in-flight -> late A response dropped, zero bleed into B) ---
  ctrl.activateTab('files');
  await ctrl.readFilePreview('docs/a.md');
  nextRunBehavior = 'hold-A';
  const inflightA = ctrl.runPluginFileAction({ pluginId: 'plug-custom-reader', actionId: 'summarize' });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(typeof holdAResolve, 'function', 'Doc A runFileAction must be in-flight');

  // User switches to Doc B before Doc A responds!
  await ctrl.readFilePreview('docs/b.txt');
  assert.equal(snap.filesPreviewContextId, 'ctx-doc-B');
  assert.equal(snap.fileActionRun, null, 'switching document must clear previous document run state');

  // Now Doc A resolves late -> MUST be discarded completely and never bleed into Doc B!
  holdAResolve();
  await inflightA;
  await new Promise(r => setTimeout(r, 25));
  assert.equal(snap.filesPreviewContextId, 'ctx-doc-B');
  assert.equal(snap.fileActionRun, null, 'late response from Document A must NEVER bleed into Document B');

  // --- Scenario H: Cancel stops polling & discards late result ---
  const bRun = await ctrl.runPluginFileAction({ pluginId: 'plug-custom-reader', actionId: 'summarize' });
  assert.equal(bRun.ok, true);
  assert.equal(snap.fileActionRun.state, 'running');
  const bOpId = snap.fileActionRun.operationId;
  ctrl.cancelPluginFileAction();
  assert.equal(snap.fileActionRun, null, 'cancel must clear active file action state');
  const bRec = fileActionRuns.get(bOpId);
  bRec.state = 'completed';
  bRec.answer = '已取消后的迟到结果';
  const pollsAfterCancel = fileResultCalls.length;
  emitSessionChange(bRec.sessionId);
  await new Promise(r => setTimeout(r, 35));
  assert.equal(snap.fileActionRun, null, 'late result after cancel must stay discarded');
  assert.equal(fileResultCalls.length, pollsAfterCancel, 'cancelled run must stop polling fileResult');

  // Reset plugin model setting back to null ('跟随默认')
  const resetOk = await ctrl.setPluginSetting({ pluginId: 'plug-custom-reader', key: 'summaryModel', value: null });
  assert.equal(resetOk.ok, true);
  assert.equal(snap.pluginSettingsByPlugin['plug-custom-reader'].values.summaryModel, null);

  ctrl.destroy();
});

test('files default This PC (files.computer / files.openDrive): opens This PC without pickFolder, in-page authorize -> openDrive, breadcrumb/up back, expired scope falls back to This PC, Markdown reveal direct jump, and legacy fallback', async () => {
  const { makeMock } = await import(mockUrl);

  // 1. Modern host with files.computer + files.openDrive
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  let accessMode = 'ask'; // 'ask' | 'declined' | 'allowed'
  let approveNext = false;
  let scopeValid = true;
  let pickFolderCalls = 0;
  const computerCalls = [];
  const openDriveCalls = [];
  const toolSubs = new Set();

  bridge.workspace = {
    async pickFolder() {
      pickFolderCalls++;
      return { ok: true, value: { rootId: 'root-manual', label: '手动文件夹' } };
    },
    async fileAccess() { return { ok: true, value: { mode: accessMode } }; },
    async configureFileAccess({ action }) {
      if (action === 'request') {
        accessMode = approveNext ? 'allowed' : 'declined';
        return { ok: true, value: { mode: accessMode } };
      }
      if (action === 'revoke') {
        accessMode = 'declined';
        scopeValid = false;
        return { ok: true, value: { mode: accessMode } };
      }
      return { ok: false, error: { code: 'invalid', message: 'bad action' } };
    },
    async publish() { return { ok: true, value: undefined }; },
    async reply() { return { ok: true, value: undefined }; }
  };

  bridge.tools = {
    async list() {
      return {
        ok: true,
        value: {
          tools: [
            { name: 'files.computer' },
            { name: 'files.openDrive' },
            { name: 'files.list' },
            { name: 'files.preview' },
            { name: 'files.scope' }
          ]
        }
      };
    },
    async call(req) {
      if (req.name === 'files.computer') {
        computerCalls.push(structuredClone(req.input));
        return {
          ok: true,
          value: {
            mode: accessMode,
            drives: accessMode === 'allowed'
              ? [{ id: 'C:', label: 'C:' }, { id: 'D:', label: 'D:' }]
              : []
          }
        };
      }
      if (req.name === 'files.openDrive') {
        openDriveCalls.push(structuredClone(req.input));
        if (accessMode !== 'allowed') {
          return { ok: false, error: { code: 'denied', message: '尚未允许访问本机磁盘。' } };
        }
        scopeValid = true;
        return { ok: true, value: { rootId: 'root-drive-' + req.input.id, label: req.input.id } };
      }
      if (req.name === 'files.scope') {
        return { ok: true, value: { valid: scopeValid } };
      }
      if (req.name === 'files.list') {
        if (req.input.path === 'docs') {
          return { ok: true, value: { entries: [{ name: 'guide.md', type: 'file', size: 256 }], truncated: false } };
        }
        return {
          ok: true,
          value: {
            entries: [
              { name: 'docs', type: 'folder', size: 0 },
              { name: 'README.md', type: 'file', size: 512 }
            ],
            truncated: false
          }
        };
      }
      if (req.name === 'files.preview') {
        return { ok: true, value: { kind: 'markdown', name: 'guide.md', size: 256, text: '# 指南' } };
      }
      return { ok: false, error: { code: 'unsupported', message: 'unknown' } };
    },
    onEvent(fn) { toolSubs.add(fn); return () => toolSubs.delete(fn); }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();
  assert.equal(snap.hasFilesComputerFeature, true);

  // + -> 本地文件 opens This PC directly without popping pickFolder
  const launchRes = await ctrl.openFilesFromLauncher();
  assert.equal(launchRes.ok, true);
  assert.equal(pickFolderCalls, 0, 'opening Files with files.computer must NEVER auto-pop pickFolder');
  assert.equal(snap.view, 'files');
  assert.equal(snap.filesInComputerView, true);
  assert.equal(snap.filesComputerMode, 'ask');
  assert.equal(snap.filesComputerDrives.length, 0);

  // Declining in-page authorization stays unauthorized without bypass
  approveNext = false;
  await ctrl.authorizeFilesComputer();
  assert.equal(snap.filesComputerMode, 'declined');
  assert.equal(snap.filesComputerDrives.length, 0);
  const deniedDrive = await ctrl.openFilesDrive('C:');
  assert.equal(deniedDrive.ok, false);
  assert.equal(deniedDrive.error.code, 'denied');

  // Approving in-page authorization refreshes This PC and exposes drives immediately
  approveNext = true;
  await ctrl.authorizeFilesComputer();
  assert.equal(snap.filesComputerMode, 'allowed');
  assert.deepEqual(snap.filesComputerDrives, [{ id: 'C:', label: 'C:' }, { id: 'D:', label: 'D:' }]);

  // Selecting C: calls files.openDrive({ id: 'C:' }) and opens C: root with zero pickFolder
  const openC = await ctrl.openFilesDrive('C:');
  assert.equal(openC.ok, true);
  assert.deepEqual(openDriveCalls.at(-1), { id: 'C:' });
  assert.equal(snap.filesInComputerView, false);
  assert.deepEqual(snap.filesRoot, { rootId: 'root-drive-C:', label: 'C:' });
  assert.equal(pickFolderCalls, 0);

  // Enter docs/ -> switch away -> re-open via launcher preserves C:/docs while scope is valid!
  await ctrl.loadFilesList('docs');
  ctrl.openWorkbench();
  await ctrl.openFilesFromLauncher();
  assert.equal(snap.view, 'files');
  assert.equal(snap.filesRoot.rootId, 'root-drive-C:');
  assert.equal(snap.filesPath, 'docs', 're-opening valid Files tab must preserve existing location');

  // Navigate up from docs -> '' -> navigate up from C: root returns to This PC!
  await ctrl.navigateFilesUp();
  assert.equal(snap.filesPath, '');
  assert.equal(snap.filesInComputerView, false);
  await ctrl.navigateFilesUp();
  assert.equal(snap.filesInComputerView, true, 'navigating up from drive root must return to This PC');
  assert.equal(snap.filesRoot, null);

  // Open D:, expire scope, re-open via launcher -> falls back cleanly to This PC (never auto-pops pickFolder!)
  await ctrl.openFilesDrive('D:');
  assert.equal(snap.filesRoot.rootId, 'root-drive-D:');
  scopeValid = false;
  ctrl.openWorkbench();
  await ctrl.openFilesFromLauncher();
  assert.equal(snap.filesInComputerView, true, 'expired root must fall back to This PC');
  assert.equal(snap.filesRoot, null);
  assert.equal(pickFolderCalls, 0);

  // Markdown file link (files.reveal) jumps directly into file preview even from This PC
  for (const fn of toolSubs) {
    fn({
      type: 'ui.command',
      requestId: 'reveal-from-pc',
      name: 'files.reveal',
      input: { rootId: 'root-link', label: '项目文档', path: 'docs/guide.md', entry: 'file', singleFile: false }
    });
  }
  await new Promise(r => setTimeout(r, 25));
  assert.equal(snap.filesInComputerView, false);
  assert.equal(snap.filesRoot.rootId, 'root-link');
  assert.equal(snap.filesSelectedPath, 'docs/guide.md');

  // Manual pickFilesFolder still works explicitly
  await ctrl.openFilesComputer();
  assert.equal(snap.filesInComputerView, true);
  await ctrl.pickFilesFolder({ openTabOnSuccess: true });
  assert.equal(pickFolderCalls, 1);
  assert.equal(snap.filesRoot.rootId, 'root-manual');
  ctrl.destroy();

  // 2. Legacy host WITHOUT files.computer keeps original pickFolder flow
  let legacyPicks = 0;
  const legacyBridge = makeMock({ delay: 1, scenario: 'normal' });
  legacyBridge.workspace = {
    async pickFolder() { legacyPicks++; return { ok: true, value: null }; },
    async publish() { return { ok: true, value: undefined }; },
    async reply() { return { ok: true, value: undefined }; }
  };
  legacyBridge.tools = {
    async list() { return { ok: true, value: { tools: [{ name: 'files.list' }, { name: 'files.preview' }] } }; },
    async call() { return { ok: false, error: { code: 'unsupported', message: 'x' } }; },
    onEvent() { return () => {}; }
  };
  const legacyCtrl = createDeskController({ bridge: legacyBridge });
  await legacyCtrl.init();
  assert.equal(legacyCtrl.getSnapshot().hasFilesComputerFeature, false);
  const legacyRes = await legacyCtrl.openFilesFromLauncher();
  assert.equal(legacyRes.ok, false);
  assert.equal(legacyPicks, 1, 'legacy host without files.computer must continue using pickFolder');
  legacyCtrl.destroy();
});

test('local-tiles URL safety (UUID fit + same-ID coords), 70000px visible tile range math, tiled 1:1 preview, and files.textPage prev/next/read-all/expired', async () => {
  const VALID_ID = '11111111-2222-4333-8444-555566667777';
  const OTHER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const FIT_URL = 'oxdesk://app/local-tiles/' + VALID_ID + '/fit';
  const TILE_BASE = 'oxdesk://app/local-tiles/' + VALID_ID + '/';

  // 1. Strict URL & tile coordinate validation
  assert.equal(fmt.safeFilePreviewUrl(FIT_URL), FIT_URL, 'oxdesk://app/local-tiles/<uuid>/fit must be accepted');
  assert.equal(fmt.safeFilePreviewUrl('oxdesk://app/local-tiles/not-a-uuid/fit'), '', 'non-UUID tile ID must be rejected');
  assert.equal(fmt.safeFilePreviewUrl('oxdesk://app/local-tiles/' + VALID_ID + '/0/0'), '', 'tile coord URL must NOT pass as preview fit URL');
  assert.equal(fmt.safeFilePreviewUrl('oxdesk://app/local-tiles/' + VALID_ID + '/fit?x=1'), '', 'query string must be rejected');
  assert.equal(fmt.safeFilePreviewUrl('oxdesk://app/local-tiles/' + VALID_ID + '/../fit'), '', 'path traversal must be rejected');
  assert.equal(fmt.parseLocalTileFitId(FIT_URL), VALID_ID);
  assert.equal(fmt.buildLocalTileUrl(TILE_BASE, 0, 0, { expectedId: VALID_ID }), TILE_BASE + '0/0');
  assert.equal(fmt.buildLocalTileUrl(TILE_BASE, 91, 5, { expectedId: VALID_ID }), TILE_BASE + '91/5');
  assert.equal(fmt.buildLocalTileUrl(TILE_BASE, 0, 0, { expectedId: OTHER_ID }), '', 'mismatched tile ID must be rejected');
  assert.equal(fmt.buildLocalTileUrl(TILE_BASE, -1, 0, { expectedId: VALID_ID }), '', 'negative tile col must be rejected');
  assert.equal(fmt.buildLocalTileUrl(TILE_BASE, 1.5, 0, { expectedId: VALID_ID }), '', 'non-integer tile col must be rejected');

  // 2. Visible tile range math on 70,000 x 4,000 image (tileSize 768)
  const topLeft = fmt.computeVisibleTileRange({
    scrollLeft: 0, scrollTop: 0, viewportWidth: 800, viewportHeight: 500,
    imageWidth: 70000, imageHeight: 4000, tileSize: 768
  });
  assert.equal(topLeft.cols, 92);
  assert.equal(topLeft.rows, 6);
  assert.deepEqual(topLeft.tiles.map(t => t.key), ['0:0', '1:0'], 'only strictly visible tiles at (0,0) may be requested');

  const farEdge = fmt.computeVisibleTileRange({
    scrollLeft: 69000, scrollTop: 3400, viewportWidth: 1000, viewportHeight: 600,
    imageWidth: 70000, imageHeight: 4000, tileSize: 768
  });
  assert.deepEqual(farEdge.tiles.map(t => t.key), ['89:4', '90:4', '91:4', '89:5', '90:5', '91:5']);
  const cornerTile = farEdge.tiles.find(t => t.key === '91:5');
  assert.equal(cornerTile.width, 70000 - 91 * 768);
  assert.equal(cornerTile.height, 4000 - 5 * 768);

  // 3. Controller tiled image preview & files.textPage pagination (prev / next / readAll / fileContextExpired)
  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  const VER = '0123456789abcdef0123456789abcdef';
  const PAGES = [
    { offset: 0, nextOffset: 65536, text: '=== PAGE 1 START ===\nAlpha content\n' },
    { offset: 65536, nextOffset: 131072, text: '=== PAGE 2 MIDDLE ===\nBeta content\n' },
    { offset: 131072, nextOffset: null, text: '=== PAGE 3 END ===\nGamma content\n' }
  ];
  const TOTAL_BYTES = 196608;
  let expireNextPage = false;
  const pageCalls = [];

  bridge.workspace = {
    async pickFolder() { return { ok: true, value: { rootId: 'root-big', label: '大文件测试目录' } }; },
    async publish() { return { ok: true, value: undefined }; },
    async reply() { return { ok: true, value: undefined }; }
  };
  bridge.tools = {
    async list() {
      return {
        ok: true,
        value: {
          tools: [
            { name: 'files.list' },
            { name: 'files.preview' },
            { name: 'files.textPage' },
            { name: 'files.scope' }
          ]
        }
      };
    },
    async call(req) {
      if (req.name === 'files.scope') return { ok: true, value: { valid: true } };
      if (req.name === 'files.list') {
        return {
          ok: true,
          value: {
            entries: [
              { name: 'panorama.bmp', type: 'file', size: 29360128 },
              { name: 'huge.log', type: 'file', size: TOTAL_BYTES }
            ],
            truncated: false
          }
        };
      }
      if (req.name === 'files.preview') {
        if (req.input.path === 'panorama.bmp') {
          return {
            ok: true,
            value: {
              kind: 'image',
              name: 'panorama.bmp',
              size: 29360128,
              canOpenSystem: true,
              imageMode: 'tiled',
              imageWidth: 70000,
              imageHeight: 4000,
              tileSize: 768,
              url: FIT_URL,
              tileBase: TILE_BASE
            }
          };
        }
        return {
          ok: true,
          value: {
            kind: 'text',
            name: 'huge.log',
            size: TOTAL_BYTES,
            canOpenSystem: true,
            text: PAGES[0].text,
            truncated: true,
            page: { offset: 0, nextOffset: 65536, size: TOTAL_BYTES, version: VER }
          }
        };
      }
      if (req.name === 'files.textPage') {
        pageCalls.push(structuredClone(req.input));
        if (expireNextPage) {
          expireNextPage = false;
          return { ok: false, error: { code: 'fileContextExpired', message: '文件已变更，请重新预览。' } };
        }
        const hit = PAGES.find(p => p.offset === req.input.offset);
        if (!hit) return { ok: false, error: { code: 'invalid', message: '无效字节偏移' } };
        return {
          ok: true,
          value: {
            text: hit.text,
            offset: hit.offset,
            nextOffset: hit.nextOffset,
            size: TOTAL_BYTES,
            version: VER
          }
        };
      }
      return { ok: false, error: { code: 'unsupported', message: 'unknown' } };
    },
    onEvent() { return () => {}; }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();
  await ctrl.openFilesFromLauncher();

  // Tiled 28 MiB 70000px BMP
  await ctrl.readFilePreview('panorama.bmp');
  assert.equal(snap.filesPreviewKind, 'image');
  assert.equal(snap.filesPreviewImageMode, 'tiled');
  assert.equal(snap.filesPreviewImageWidth, 70000);
  assert.equal(snap.filesPreviewImageHeight, 4000);
  assert.equal(snap.filesPreviewTileSize, 768);
  assert.equal(snap.filesPreviewUrl, FIT_URL);
  assert.equal(snap.filesPreviewTileBase, TILE_BASE);
  assert.equal(snap.filesPreviewImgZoom, 'fit');
  ctrl.setFilesPreviewImgZoom('actual');
  assert.equal(snap.filesPreviewImgZoom, 'actual');

  // Multi-page text: Page 1 -> Next -> Page 2 -> Next -> Page 3 -> Prev -> Page 2 -> Read All -> Full 3 pages!
  await ctrl.readFilePreview('huge.log');
  assert.equal(snap.filesTextHasPagination, true);
  assert.equal(snap.filesTextPageIndex, 0);
  assert.equal(snap.filesTextCanPrev, false);
  assert.equal(snap.filesTextCanNext, true);
  assert.equal(snap.filesTextCanReadAll, true);
  assert.equal(snap.filesPreviewText, PAGES[0].text);

  await ctrl.loadFileTextPage('next');
  assert.equal(snap.filesTextPageIndex, 1);
  assert.equal(snap.filesTextPageOffset, 65536);
  assert.equal(snap.filesTextCanPrev, true);
  assert.equal(snap.filesTextCanNext, true);
  assert.equal(snap.filesPreviewText, PAGES[1].text);
  assert.deepEqual(pageCalls.at(-1), { rootId: 'root-big', path: 'huge.log', offset: 65536, version: VER });

  await ctrl.loadFileTextPage('next');
  assert.equal(snap.filesTextPageIndex, 2);
  assert.equal(snap.filesTextPageNextOffset, null);
  assert.equal(snap.filesTextCanNext, false);
  assert.equal(snap.filesTextCanPrev, true);
  assert.equal(snap.filesPreviewText, PAGES[2].text);

  await ctrl.loadFileTextPage('prev');
  assert.equal(snap.filesTextPageIndex, 1);
  assert.equal(snap.filesPreviewText, PAGES[1].text);

  // fileContextExpired error surfaces honestly without corrupting current page
  expireNextPage = true;
  const expiredRes = await ctrl.loadFileTextPage('next');
  assert.equal(expiredRes.ok, false);
  assert.equal(snap.filesTextPageError.code, 'fileContextExpired');
  assert.equal(snap.filesPreviewText, PAGES[1].text);

  // Read full text from Page 2 starts cleanly from offset 0 and concatenates all 3 pages!
  const allRes = await ctrl.readAllFileTextPages();
  assert.equal(allRes.ok, true);
  assert.equal(snap.filesTextPageAllLoaded, true);
  assert.equal(snap.filesPreviewTruncated, false);
  assert.equal(snap.filesPreviewText, PAGES.map(p => p.text).join(''));

  // Back to page 1 cleanly restores paged mode
  await ctrl.loadFileTextPage('first');
  assert.equal(snap.filesTextPageAllLoaded, false);
  assert.equal(snap.filesTextPageIndex, 0);
  assert.equal(snap.filesTextCanNext, true);
  assert.equal(snap.filesPreviewText, PAGES[0].text);

  ctrl.destroy();
});

test('Markdown TeX parser supports $...$, $$...$$, \\(...\\), \\[...\\] with CJK mix and guards code/prices/incomplete formulas', () => {
  const collectMath = blocks => {
    const found = [];
    const walkInlines = arr => {
      for (const t of (arr || [])) {
        if (!t) continue;
        if (t.type === 'math') found.push({ display: Boolean(t.display), tex: t.tex });
        if (t.children) walkInlines(t.children);
      }
    };
    const walkBlocks = arr => {
      for (const b of (arr || [])) {
        if (!b) continue;
        if (b.type === 'math') found.push({ display: Boolean(b.display), tex: b.tex });
        if (b.inlines) walkInlines(b.inlines);
        if (b.blocks) walkBlocks(b.blocks);
        if (b.items) for (const it of b.items) { walkInlines(it.inlines); walkBlocks(it.children); }
      }
    };
    walkBlocks(blocks);
    return found;
  };

  // 1. All 4 delimiters + Chinese mixed text + underscores inside TeX never become <em>
  const md = [
    '设$x_1 + x_2 > 0$，则有 \\(\\alpha_i * \\beta_j = \\frac{1}{n}\\)。',
    '',
    '$$',
    '\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}',
    '$$',
    '',
    '\\[\\sum_{k=1}^{n} k^2 = \\frac{n(n+1)(2n+1)}{6}\\]'
  ].join('\n');
  const parsed = fmt.parseMarkdown(md);
  assert.deepEqual(collectMath(parsed), [
    { display: false, tex: 'x_1 + x_2 > 0' },
    { display: false, tex: '\\alpha_i * \\beta_j = \\frac{1}{n}' },
    { display: true, tex: '\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}' },
    { display: true, tex: '\\sum_{k=1}^{n} k^2 = \\frac{n(n+1)(2n+1)}{6}' }
  ]);
  // Ensure underscores in $x_1 + x_2$ were NOT split into <em>
  assert.equal(parsed[0].inlines.some(t => t.type === 'em'), false);

  // 2. Code fences & inline code stay literal (zero math parsed)
  const codeMd = [
    '行内代码 `$E=mc^2$` 与 `\\(x^2\\)` 以及 `$$a+b$$` 不应渲染。',
    '',
    '```tex',
    '$$\\frac{a}{b}$$',
    '\\[x^2 + y^2 = r^2\\]',
    '```'
  ].join('\n');
  assert.deepEqual(collectMath(fmt.parseMarkdown(codeMd)), [], 'code fences and inline code must never parse TeX');

  // 3. Prices / currency ranges & escaped dollars stay literal (zero false positives)
  const priceMd = [
    '价格从 $10 涨到 $20，折扣后省 $5.50。',
    '原价 $99.9，现价 $79.9；预算 $100-$200/月。',
    '转义 \\$100 与 $50 USD and 60 也不应误吞。',
    '纯中文假公式 $100元买个东西$ 也保持原文。'
  ].join('\n');
  assert.deepEqual(collectMath(fmt.parseMarkdown(priceMd)), [], 'prices and currency ranges must never be misparsed as TeX');

  // 4. Incomplete / unclosed formulas stay readable without swallowing subsequent lines
  const incompleteMd = [
    '流式未闭合行内 $a + b 和 \\(x + 1',
    '',
    '$$',
    '\\frac{1}{2} + \\text{还没输完',
    '',
    '下一段正常中文必须保留。'
  ].join('\n');
  const incBlocks = fmt.parseMarkdown(incompleteMd);
  assert.deepEqual(collectMath(incBlocks), [], 'unclosed formulas must not parse or swallow text');
  const fullText = JSON.stringify(incBlocks);
  assert.match(fullText, /下一段正常中文必须保留/);

  // 5. Unclosed $a+b before a later valid formula must stay literal and NOT swallow the later formula
  const mixedInc = fmt.parseMarkdown('未闭合 $a+b 与正常公式 $x^2 + y^2 = 1$ 以及原价 $99.9。');
  assert.deepEqual(collectMath(mixedInc), [{ display: false, tex: 'x^2 + y^2 = 1' }]);
  assert.match(JSON.stringify(mixedInc), /未闭合 \$a\+b/);
  assert.match(JSON.stringify(mixedInc), /原价 \$99\.9/);
});

test('address bar & Markdown local/LAN URLs and local file paths: localhost/127/[::1]/LAN, file:/// & file://localhost/ with spaces/#L/CJK/%20, no auto-fetch on restore, and strict blocking of javascript/UNC/custom schemes', async () => {
  // 1. Address bar web URL normalization (loopback auto-http + explicit http/https loopback & private LAN + ports)
  for (const [raw, expectedUrl] of [
    ['localhost', 'http://localhost/'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['localhost:5173/app?tab=1#top', 'http://localhost:5173/app?tab=1#top'],
    ['127.0.0.1', 'http://127.0.0.1/'],
    ['127.0.0.1:8787/health', 'http://127.0.0.1:8787/health'],
    ['[::1]', 'http://[::1]/'],
    ['[::1]:8787/api', 'http://[::1]:8787/api'],
    ['http://localhost:3000/api', 'http://localhost:3000/api'],
    ['https://localhost:8443/api', 'https://localhost:8443/api'],
    ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080/'],
    ['https://127.0.0.1:8443/', 'https://127.0.0.1:8443/'],
    ['http://[::1]:3000/', 'http://[::1]:3000/'],
    ['https://[::1]:8443/', 'https://[::1]:8443/'],
    ['http://192.168.1.24:3100/', 'http://192.168.1.24:3100/'],
    ['https://192.168.1.24:3100/panel', 'https://192.168.1.24:3100/panel'],
    ['http://10.0.0.5:8080/ui', 'http://10.0.0.5:8080/ui'],
    ['https://172.16.0.10:9443/', 'https://172.16.0.10:9443/'],
    ['http://[fd00::1]:8080/', 'http://[fd00::1]:8080/'],
    ['http://devbox.local:3000/', 'http://devbox.local:3000/'],
    ['example.com/docs', 'https://example.com/docs']
  ]) {
    const res = fmt.classifyBrowserAddressInput(raw);
    assert.equal(res.ok, true, `address bar must accept web URL: ${raw}`);
    assert.equal(res.kind, 'web');
    assert.equal(res.url, expectedUrl);
  }

  // 2. Address bar local file targets -> kind='file' (spaces, #L line, CJK, %20, file:///, file://localhost/, quoted Windows path, POSIX absolute)
  for (const [raw, expectedTarget] of [
    ['C:\\Users\\Shift\\My Docs\\中文 说明.md#L18', 'C:\\Users\\Shift\\My Docs\\中文 说明.md#L18'],
    ['C:\\Users\\Shift\\My Docs\\100%完成.md#L6', 'C:\\Users\\Shift\\My Docs\\100%完成.md#L6'],
    ['"C:\\Users\\Shift\\My Docs\\中文.md#L12"', 'C:\\Users\\Shift\\My Docs\\中文.md#L12'],
    ['C:/Users/Shift/My%20Docs/%E4%B8%AD%E6%96%87.md#L10-L20', 'C:/Users/Shift/My%20Docs/%E4%B8%AD%E6%96%87.md#L10-L20'],
    ['file:///C:/My%20Docs/中文%20说明.md#L24', 'file:///C:/My%20Docs/中文%20说明.md#L24'],
    ['file://localhost/C:/My%20Docs/中文%20说明.md#L9', 'file:///C:/My%20Docs/中文%20说明.md#L9'],
    ['file://LOCALHOST/C:/My Docs/中文.md#L5', 'file:///C:/My Docs/中文.md#L5'],
    ['/Users/dev/My Docs/中文 说明.md#L33', '/Users/dev/My Docs/中文 说明.md#L33']
  ]) {
    const res = fmt.classifyBrowserAddressInput(raw);
    assert.equal(res.ok, true, `address bar must accept local file target: ${raw}`);
    assert.equal(res.kind, 'file');
    assert.equal(res.target, expectedTarget);
    // normalizeBrowserUrl (used by programmatic/plugin browser open) MUST STILL REJECT file paths
    assert.equal(fmt.normalizeBrowserUrl(raw).ok, false, `programmatic normalizeBrowserUrl must reject file target: ${raw}`);
  }

  // 3. Strict blocking of javascript:, UNC, remote SMB file://, custom schemes, metadata IP, credentials, public plain HTTP
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'oxdesk://app/index.html',
    'ms-msdt:/id',
    'customproto://open/local',
    '\\\\server\\share\\secret.txt',
    '//server/share/secret.txt',
    'file://server/share/secret.txt',
    'file://127.0.0.1/C:/secret.txt',
    'file://localhost//server/share/secret.txt',
    'file:///C:/a%2fb.txt',
    'file:///C:/a%00b.txt',
    'http://user:pass@localhost:3000/',
    'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0:3000/',
    'http://example.com/plain',
    'localhost:notaport'
  ]) {
    assert.equal(fmt.classifyBrowserAddressInput(bad).ok, false, `address bar must reject: ${bad}`);
  }

  // 4. Controller E2E: submitBrowserAddress routes web to workspace.browser, local files to links.open -> files.reveal, blocks plugins from file access, and NEVER auto-requests private URLs on layout restore
  const browserCalls = [];
  const toolCalls = [];
  const toolSubs = new Set();
  const replies = [];
  const B_LOCAL = 'browser:11111111-1111-4111-8111-111111111111';
  const B_LAN = 'browser:22222222-2222-4222-8222-222222222222';
  const restoredPayload = {
    v: 1,
    activeTabId: B_LOCAL,
    tabs: [
      { id: B_LOCAL, kind: 'browser', title: '本机', url: 'http://localhost:3000/' },
      { id: B_LAN, kind: 'browser', title: '局域网', url: 'http://192.168.1.24:3100/' }
    ]
  };

  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  bridge.workspace = {
    async browser(input) { browserCalls.push(structuredClone(input)); return { ok: true, value: { id: input.id } }; },
    onBrowser() { return () => {}; },
    async pickFolder() { return { ok: true, value: null }; },
    async publish() { return { ok: true, value: undefined }; },
    async reply(p) { replies.push(p); return { ok: true, value: undefined }; },
    async restoreLayout() { return { ok: true, value: structuredClone(restoredPayload) }; },
    async rememberLayout() { return { ok: true, value: undefined }; },
    flushLayout() { return true; }
  };
  bridge.tools = {
    async list() {
      return { ok: true, value: { tools: [{ name: 'links.open' }, { name: 'files.list' }, { name: 'files.preview' }] } };
    },
    async call(req) {
      toolCalls.push(structuredClone(req));
      if (req.name === 'links.open') {
        const t = String(req.input.target || '');
        if (/^https?:\/\//i.test(t)) return { ok: true, value: { opened: 'browser' } };
        const lm = /#L([1-9]\d{0,6})/i.exec(t);
        const line = lm ? Number(lm[1]) : undefined;
        for (const fn of toolSubs) {
          fn({
            type: 'ui.command',
            requestId: 'rev-' + toolCalls.length,
            name: 'files.reveal',
            input: { rootId: 'r-local', label: '本地文件', path: '中文 说明.md', entry: 'file', singleFile: true, ...(line ? { line } : {}) }
          });
        }
        return { ok: true, value: { opened: 'files' } };
      }
      if (req.name === 'files.preview') {
        return { ok: true, value: { kind: 'markdown', name: '中文 说明.md', size: 64, text: '# 中文预览', truncated: false, canOpenSystem: true } };
      }
      return { ok: true, value: { entries: [], truncated: false } };
    },
    onEvent(fn) { toolSubs.add(fn); return () => toolSubs.delete(fn); }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; }, layoutDebounceMs: 10 });
  await ctrl.init();

  // Startup restore with active private URL tab + switching to second private LAN tab MUST make ZERO automatic browser requests!
  assert.equal(browserCalls.length, 0, 'restoring active localhost browser tab must NEVER auto-request private URL');
  assert.equal(snap.activeBrowser.url, 'http://localhost:3000/');
  assert.equal(snap.activeBrowser.opened, false);
  await ctrl.activateTab(B_LAN);
  assert.equal(browserCalls.length, 0, 'switching to unopened restored private LAN tab must NEVER auto-request private URL');
  assert.equal(snap.activeBrowser.url, 'http://192.168.1.24:3100/');

  // User explicitly submits localhost:3000, 127.0.0.1, [::1]:8787, and explicit private LAN URL -> opens cleanly
  await ctrl.submitBrowserAddress(B_LAN, 'localhost:3000');
  assert.deepEqual(browserCalls.at(-1), { id: B_LAN, action: 'open', url: 'http://localhost:3000/' });
  await ctrl.submitBrowserAddress(B_LAN, '127.0.0.1');
  assert.deepEqual(browserCalls.at(-1), { id: B_LAN, action: 'navigate', url: 'http://127.0.0.1/' });
  await ctrl.submitBrowserAddress(B_LAN, '[::1]:8787/api');
  assert.deepEqual(browserCalls.at(-1), { id: B_LAN, action: 'navigate', url: 'http://[::1]:8787/api' });
  await ctrl.submitBrowserAddress(B_LAN, 'https://192.168.1.24:3100/ui');
  assert.deepEqual(browserCalls.at(-1), { id: B_LAN, action: 'navigate', url: 'https://192.168.1.24:3100/ui' });

  // User submits local absolute path & file://localhost/ with spaces, CJK, %20, #L -> routes via links.open to read-only Files viewer with ZERO browser calls
  const bCountBeforeFile = browserCalls.length;
  await ctrl.submitBrowserAddress(B_LAN, 'file://localhost/C:/My%20Docs/中文%20说明.md#L18');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(browserCalls.length, bCountBeforeFile, 'local file address bar submit must NEVER call workspace.browser');
  assert.deepEqual(toolCalls.filter(c => c.name === 'links.open').at(-1).input, {
    target: 'file:///C:/My%20Docs/中文%20说明.md#L18',
    destination: 'tab'
  });
  assert.equal(snap.view, 'files');
  assert.equal(snap.filesRevealLine, 18);

  await ctrl.submitBrowserAddress(B_LAN, 'C:\\Users\\Shift\\My Docs\\中文 说明.md#L27');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(browserCalls.length, bCountBeforeFile);
  assert.deepEqual(toolCalls.filter(c => c.name === 'links.open').at(-1).input, {
    target: 'C:\\Users\\Shift\\My Docs\\中文 说明.md#L27',
    destination: 'tab'
  });
  assert.equal(snap.filesRevealLine, 27);

  // Blocked schemes/UNC in address bar -> zero browser calls, zero links.open calls
  const linksBeforeBad = toolCalls.filter(c => c.name === 'links.open').length;
  const badRes = await ctrl.submitBrowserAddress(B_LAN, '\\\\server\\share\\secret.txt');
  assert.equal(badRes.ok, false);
  const badJs = await ctrl.submitBrowserAddress(B_LAN, 'javascript:alert(1)');
  assert.equal(badJs.ok, false);
  assert.equal(browserCalls.length, bCountBeforeFile);
  assert.equal(toolCalls.filter(c => c.name === 'links.open').length, linksBeforeBad);

  // Plugin/command ui.tab.open MUST NOT be able to sneak local file paths into browser or files!
  for (const fn of toolSubs) {
    fn({ type: 'ui.command', requestId: 'plug-file-1', name: 'ui.tab.open', input: { kind: 'browser', url: 'file:///C:/secret.txt' } });
    fn({ type: 'ui.command', requestId: 'plug-file-2', name: 'ui.tab.open', input: { kind: 'browser', url: 'C:/secret.txt' } });
  }
  await new Promise(r => setTimeout(r, 20));
  assert.equal(replies.find(r => r.requestId === 'plug-file-1')?.ok, false);
  assert.equal(replies.find(r => r.requestId === 'plug-file-2')?.ok, false);
  assert.equal(toolCalls.filter(c => c.name === 'links.open').length, linksBeforeBad, 'plugin ui.tab.open must never trigger links.open for local files');

  // Markdown click on local/LAN web URL routes through links.open
  await ctrl.openLink({ target: 'http://192.168.1.24:3100/panel', kind: 'web' });
  assert.deepEqual(toolCalls.filter(c => c.name === 'links.open').at(-1).input, {
    target: 'http://192.168.1.24:3100/panel',
    destination: 'tab'
  });

  ctrl.destroy();
});

test('employee work state lives in topbar (online/working/queued/steer) while per-message exceptions stay isolated from work state', async () => {
  const onlineSt = { checked: true, loading: false, online: true, canSend: true, reason: '' };

  // 1. summarizeEmployeeWorkState covers all states honestly without misreporting exceptions as working
  assert.deepEqual(fmt.summarizeEmployeeWorkState({ canTalk: false, status: onlineSt }), {
    key: 'readonly', label: '只读', tone: 'neutral', variant: 'badge', busy: false
  });
  assert.deepEqual(fmt.summarizeEmployeeWorkState({ canTalk: true, status: { checked: false, loading: true, online: false, canSend: false } }), {
    key: 'checking', label: '检查中', tone: 'info', variant: 'inline', busy: false
  });
  assert.deepEqual(fmt.summarizeEmployeeWorkState({ canTalk: true, status: { checked: true, loading: false, online: false, canSend: false } }), {
    key: 'offline', label: '离线 · 历史可读', tone: 'muted', variant: 'badge', busy: false
  });
  assert.deepEqual(fmt.summarizeEmployeeWorkState({ canTalk: true, status: { checked: true, loading: false, online: true, canSend: false } }), {
    key: 'blocked', label: '暂不可发', tone: 'warn', variant: 'badge', busy: false
  });
  assert.deepEqual(fmt.summarizeEmployeeWorkState({
    canTalk: true,
    status: onlineSt,
    receipts: [
      { status: 'completed', mode: 'queue' },
      { status: 'delivered', mode: 'steer' },
      { status: 'failed', mode: 'queue' },
      { status: 'unknown', mode: 'queue' },
      { status: 'cancelled', mode: 'queue' }
    ]
  }), {
    key: 'online', label: '在线', tone: 'ok', variant: 'inline', busy: false
  }, 'terminal & exception receipts must NEVER falsely show employee as 工作中');

  assert.deepEqual(fmt.summarizeEmployeeWorkState({ canTalk: true, status: onlineSt, hasLiveWatch: true }), {
    key: 'working', label: '工作中', tone: 'info', variant: 'inline', busy: true
  });
  assert.deepEqual(fmt.summarizeEmployeeWorkState({
    canTalk: true,
    status: onlineSt,
    receipts: [{ status: 'processing', mode: 'queue' }, { status: 'accepted', mode: 'queue' }]
  }), {
    key: 'working', label: '工作中 · 1 排队', tone: 'info', variant: 'inline', busy: true
  });
  assert.deepEqual(fmt.summarizeEmployeeWorkState({
    canTalk: true,
    status: onlineSt,
    hasLiveWatch: true,
    receipts: [{ status: 'pending', mode: 'steer' }]
  }), {
    key: 'working', label: '工作中 · 插话投递中', tone: 'info', variant: 'inline', busy: true
  });
  assert.deepEqual(fmt.summarizeEmployeeWorkState({
    canTalk: true,
    status: onlineSt,
    receipts: [{ status: 'pending', mode: 'queue' }]
  }), {
    key: 'queued', label: '排队中', tone: 'info', variant: 'inline', busy: true
  });
  assert.deepEqual(fmt.summarizeEmployeeWorkState({
    canTalk: true,
    status: onlineSt,
    receipts: [{ status: 'pending', mode: 'queue' }, { status: 'accepted', mode: 'queue' }]
  }), {
    key: 'queued', label: '排队中 (2)', tone: 'info', variant: 'inline', busy: true
  });
  assert.deepEqual(fmt.summarizeEmployeeWorkState({
    canTalk: true,
    status: onlineSt,
    receipts: [{ status: 'accepted', mode: 'steer' }]
  }), {
    key: 'working', label: '插话投递中', tone: 'info', variant: 'inline', busy: true
  });

  // 2. isReceiptException isolates ONLY user-actionable anomalies
  for (const exc of ['failed', 'unknown', 'cancelled']) {
    assert.equal(fmt.isReceiptException(exc), true, `expected exception for ${exc}`);
  }
  for (const norm of ['pending', 'accepted', 'processing', 'completed', 'delivered']) {
    assert.equal(fmt.isReceiptException(norm), false, `normal status ${norm} must not be treated as exception`);
  }

  // 3. Controller activeLibraryWatching tracks watchJobs and preserves failed receipt error text
  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  let watchJobs = ['job-live-1'];
  bridge.library = {
    async list() {
      return { ok: true, value: { source: { connected: true, label: '本机' }, items: [{ id: 'emp-1', title: '豹拉', providerId: 'codex', updatedAt: Date.now() }], next: null } };
    },
    async get({ id }) {
      return { ok: true, value: { session: { id, title: '豹拉', providerId: 'codex', updatedAt: Date.now() }, messages: [], nextBefore: null, watchJobs } };
    },
    async status() { return { ok: true, value: { online: true, canSend: true } }; },
    async talk({ operationId }) { return { ok: true, value: { operationId, requestId: 'r1', status: 'accepted' } }; },
    async receipt({ operationId }) { return { ok: true, value: { operationId, requestId: 'r1', status: 'failed', error: '员工执行超时，未自动重发。' } }; },
    async live() { return { ok: true, value: { groups: [{ id: 'job-live-1', active: false, final: true, messages: [] }] } }; }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();
  await ctrl.selectLibrarySession('emp-1');
  assert.equal(snap.activeLibraryWatching, true, 'active watchJobs must set activeLibraryWatching=true for topbar work state');

  ctrl.setLibraryDraft('emp-1', '测试失败回执');
  const talked = await ctrl.talkToLibraryWorker('emp-1');
  assert.equal(talked.ok, true);
  await ctrl.checkLibraryReceipt('emp-1', talked.value.operationId);
  assert.equal(snap.activeLibraryReceipts[0].status, 'failed');
  assert.equal(snap.activeLibraryReceipts[0].error, '员工执行超时，未自动重发。');

  watchJobs = [];
  await ctrl.loadLibraryDetail({ older: false, silent: true });
  assert.equal(snap.activeLibraryWatching, false, 'clearing watchJobs must return activeLibraryWatching=false');
  ctrl.destroy();
});

test('chat images: safeChatImageUrl, MIME/size/count limits, per-tab async paste isolation, pure-image & multi-image send/talk, no discard after accept, preserve draft on failure/unsupported, and live/history attachments', async () => {
  const UUID_1 = '11111111-1111-4111-8111-111111111111';
  const UUID_2 = '22222222-2222-4222-8222-222222222222';
  const UUID_3 = '33333333-3333-4333-8333-333333333333';

  // 1. Strict URL & MIME/size/message validation
  assert.equal(fmt.safeChatImageUrl('oxdesk://app/chat-image/' + UUID_1), 'oxdesk://app/chat-image/' + UUID_1);
  assert.equal(fmt.safeChatImageUrl('http://127.0.0.1:4321/chat-image/' + UUID_1, 'http://127.0.0.1:4321'), 'http://127.0.0.1:4321/chat-image/' + UUID_1);
  assert.equal(fmt.safeChatImageUrl('http://127.0.0.1:4321/chat-image/' + UUID_1), '', 'must reject loopback URL when not in loopback test origin');
  for (const bad of [
    'https://evil.example/a.png',
    'http://127.0.0.1:9999/chat-image/' + UUID_1,
    'file:///C:/Users/Shift/pic.png',
    'data:image/png;base64,AAAA',
    'blob:https://example.com/' + UUID_1,
    'oxdesk://app/file-preview/' + UUID_1,
    'oxdesk://app/chat-image/not-a-uuid',
    'oxdesk://app/chat-image/' + UUID_1 + '?x=1',
    'oxdesk://app/chat-image/' + UUID_1 + '/../x',
    'javascript:alert(1)',
    ''
  ]) {
    assert.equal(fmt.safeChatImageUrl(bad, 'http://127.0.0.1:4321'), '', `must reject unsafe chat image URL: ${bad}`);
  }

  for (const mime of ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']) {
    assert.equal(fmt.validateChatImageCandidate({ mimeType: mime, size: 1024 }).ok, true);
  }
  assert.equal(fmt.validateChatImageCandidate({ mimeType: 'image/svg+xml', size: 128 }).ok, false);
  assert.equal(fmt.validateChatImageCandidate({ mimeType: 'image/bmp', size: 128 }).ok, false);
  assert.equal(fmt.validateChatImageCandidate({ mimeType: 'image/png', size: 0 }).ok, false);
  assert.equal(fmt.validateChatImageCandidate({ mimeType: 'image/png', size: 10 * 1024 * 1024 + 1 }).ok, false);
  assert.equal(fmt.validateChatImageCandidate({ mimeType: 'image/png', size: 10 * 1024 * 1024 }).ok, true);

  assert.equal(fmt.validateMessage('', { attachmentCount: 0 }).ok, false);
  assert.equal(fmt.validateMessage('', { attachmentCount: 1 }).ok, true, 'pure-image message must be allowed');

  // normalizeChatAttachments strips paths from names and drops hostile URLs
  const normList = fmt.normalizeChatAttachments([
    { id: UUID_1, name: 'C:\\secret\\shot.png', mimeType: 'image/png', size: 500, url: 'oxdesk://app/chat-image/' + UUID_1 },
    { id: UUID_2, name: 'evil.png', mimeType: 'image/png', size: 500, url: 'https://evil.example/track.png' }
  ]);
  assert.deepEqual(normList, [{
    id: UUID_1,
    name: 'shot.png',
    mimeType: 'image/png',
    size: 500,
    url: 'oxdesk://app/chat-image/' + UUID_1
  }]);

  // 2. mergeSpeech detects live attachment additions even when text is unchanged
  const merged = mergeSpeech(
    [{ id: 'j1:a', role: 'assistant', text: '请看图', time: 100 }],
    [{ id: 'j1', active: false, final: true, messages: [{ id: 'j1:a', role: 'assistant', text: '请看图', time: 100, attachments: [{ id: UUID_3, name: 'reply.png', url: 'oxdesk://app/chat-image/' + UUID_3 }] }] }]
  );
  assert.equal(merged[0].attachments.length, 1);

  // 3. Controller E2E: async per-tab isolation, 6-image cap, remove->discard, pure-image send (NO discard after accept!), failure/unsupported preserves draft, employee talk with images
  const stageCalls = [];
  const discardCalls = [];
  const sendCalls = [];
  const talkCalls = [];
  let stageSeq = 0;
  let holdStage = null;
  let failSendNext = null;
  let failTalkNext = null;
  const makeUuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  const baseSend = bridge.sessions.send.bind(bridge.sessions);
  bridge.sessions.send = async payload => {
    sendCalls.push(structuredClone(payload));
    if (failSendNext) {
      const e = failSendNext;
      failSendNext = null;
      return { ok: false, error: e };
    }
    return baseSend({ sessionId: payload.sessionId, operationId: payload.operationId, text: payload.text || '[image]' });
  };
  bridge.library = {
    async list() {
      return {
        ok: true,
        value: {
          source: { connected: true, label: '本机' },
          items: [
            { id: 'emp-1', title: '豹拉', providerId: 'codex', updatedAt: Date.now() },
            { id: 'emp-2', title: '豹冲', providerId: 'agy', updatedAt: Date.now() - 1000 }
          ],
          next: null
        }
      };
    },
    async get({ id }) {
      return { ok: true, value: { session: { id, title: id === 'emp-1' ? '豹拉' : '豹冲', providerId: 'codex', updatedAt: Date.now() }, messages: [], nextBefore: null } };
    },
    async status() { return { ok: true, value: { online: true, canSend: true } }; },
    async talk(payload) {
      talkCalls.push(structuredClone(payload));
      if (failTalkNext) {
        const e = failTalkNext;
        failTalkNext = null;
        return { ok: false, error: e };
      }
      return { ok: true, value: { operationId: payload.operationId, requestId: 'req-img', status: 'processing' } };
    },
    async receipt({ operationId }) { return { ok: true, value: { operationId, requestId: 'req-img', status: 'processing' } }; }
  };
  bridge.chatImages = {
    async stage(req) {
      stageCalls.push({ scope: req.scope, name: req.name, mimeType: req.mimeType, byteLen: req.bytes.byteLength });
      if (holdStage) {
        await holdStage;
      }
      const id = makeUuid(++stageSeq);
      return {
        ok: true,
        value: {
          id,
          name: req.name,
          mimeType: req.mimeType,
          size: req.bytes.byteLength,
          url: 'oxdesk://app/chat-image/' + id
        }
      };
    },
    async discard(req) {
      discardCalls.push(structuredClone(req));
      return { ok: true, value: { discarded: true } };
    }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();
  assert.equal(snap.capabilities.chatImages, true);

  const sA = (await ctrl.createSession({ providerId: 'codex', title: '会话A' })).value.id;
  const sB = (await ctrl.createSession({ providerId: 'codex', title: '会话B' })).value.id;
  await ctrl.selectSession(sA);

  // Async paste on Session A, immediately switch to Session B BEFORE stage resolves -> zero cross-tab leakage!
  let releaseStage;
  holdStage = new Promise(r => { releaseStage = r; });
  const pendingStage = ctrl.stageSessionImages(sA, [{ name: 'a.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3, 4]) }]);
  await ctrl.selectSession(sB);
  assert.equal(snap.activeSessionId, sB);
  releaseStage();
  holdStage = null;
  await pendingStage;
  assert.equal(snap.activeAttachments.length, 0, 'switching tabs during async paste must NEVER leak image into Session B');
  assert.equal(snap.draftSessionIds.has(sA), true, 'Session A must show draft indicator for pure-image draft');

  await ctrl.selectSession(sA);
  assert.equal(snap.activeAttachments.length, 1);
  assert.equal(stageCalls[0].scope, 'session:' + sA);
  assert.equal(snap.canSendActive, true, 'pure-image session draft must enable Send');

  // Remove thumbnail -> calls chatImages.discard with exact scope + id
  const removedId = snap.activeAttachments[0].id;
  await ctrl.removeSessionImage(sA, removedId);
  assert.equal(snap.activeAttachments.length, 0);
  assert.deepEqual(discardCalls.at(-1), { scope: 'session:' + sA, id: removedId });

  // Multi-image cap at 6 (pasting 7 stages 6 and warns on 7th)
  const sevenImgs = Array.from({ length: 7 }, (_, i) => ({
    name: `p${i}.png`,
    mimeType: 'image/png',
    bytes: new Uint8Array([10, i])
  }));
  await ctrl.stageSessionImages(sA, sevenImgs);
  assert.equal(snap.activeAttachments.length, 6, 'max 6 images per draft');
  assert.match(snap.notice?.text || '', /6/);

  // Unsupported / failed send preserves BOTH text and staged images (ZERO discard!)
  ctrl.setDraft(sA, '请看这几张图');
  const discardsBeforeFail = discardCalls.length;
  failSendNext = { code: 'unsupported', message: '当前 AI 不支持发送图片。' };
  const failRes = await ctrl.sendMessage(sA);
  assert.equal(failRes.ok, false);
  assert.equal(snap.activeDraft, '请看这几张图', 'failed send must preserve text draft');
  assert.equal(snap.activeAttachments.length, 6, 'failed send must preserve all staged images without dropping');
  assert.equal(discardCalls.length, discardsBeforeFail, 'failed send must NOT discard staged images');
  assert.match(snap.notice?.text || '', /不支持发送图片/);

  // Pure-image send succeeds -> clears draft, sends attachmentIds with empty text, NEVER calls discard after accept!
  ctrl.setDraft(sA, '');
  const expectedIds = snap.activeAttachments.map(a => a.id);
  const okSend = await ctrl.sendMessage(sA);
  assert.equal(okSend.ok, true);
  assert.equal(sendCalls.at(-1).text, '');
  assert.deepEqual(sendCalls.at(-1).attachmentIds, expectedIds);
  assert.equal(snap.activeAttachments.length, 0);
  assert.equal(discardCalls.length, discardsBeforeFail, 'accepted send must NEVER call chatImages.discard');

  // Employee chat: paste -> unsupported error keeps draft -> pure-image talk succeeds without discard and keeps attachments on pending receipt
  await ctrl.selectLibrarySession('emp-1');
  await ctrl.stageLibraryImages('emp-1', [{ name: 'emp.webp', mimeType: 'image/webp', bytes: new Uint8Array([9, 8, 7]) }]);
  assert.equal(stageCalls.at(-1).scope, 'library:emp-1');
  assert.equal(snap.activeLibraryAttachments.length, 1);
  assert.equal(snap.canTalkActiveLibrary, true, 'pure-image employee draft must enable Send');

  const empImgId = snap.activeLibraryAttachments[0].id;
  failTalkNext = { code: 'unsupported', message: '该员工暂不支持接收图片。' };
  const failTalk = await ctrl.talkToLibraryWorker('emp-1');
  assert.equal(failTalk.ok, false);
  assert.equal(snap.activeLibraryAttachments.length, 1, 'failed employee talk must preserve staged image');
  assert.equal(discardCalls.length, discardsBeforeFail);

  const okTalk = await ctrl.talkToLibraryWorker('emp-1');
  assert.equal(okTalk.ok, true);
  assert.equal(talkCalls.at(-1).text, '');
  assert.deepEqual(talkCalls.at(-1).attachmentIds, [empImgId]);
  assert.equal(snap.activeLibraryAttachments.length, 0);
  assert.equal(snap.activeLibraryReceipts.at(-1).attachments[0].id, empImgId);
  assert.equal(discardCalls.length, discardsBeforeFail, 'accepted employee talk must NEVER call chatImages.discard');

  ctrl.destroy();
});

test('employee search fast-path: instant local directory match, partial-page honesty, continuous Chinese input, instant clear, late response ignored, source isolation, and no chat full-text search', async () => {
  // 1. Directory-only matching (never scans message bodies)
  const dirSample = [
    { id: 'e1', title: '豹拉', providerId: 'codex', model: 'gpt-5.4', sourceLabel: '本机工厂', snippet: '秘密聊天正文关键词' },
    { id: 'e2', title: '豹冲', providerId: 'agy', model: '', sourceLabel: '本机工厂' },
    { id: 'e3', title: '小马同学', providerId: 'claude', model: 'claude-sonnet-4-6', sourceLabel: '本机工厂' }
  ];
  assert.deepEqual(fmt.filterEmployeeDirectory(dirSample, '豹').map(x => x.id), ['e1', 'e2']);
  assert.deepEqual(fmt.filterEmployeeDirectory(dirSample, '豹拉').map(x => x.id), ['e1']);
  assert.deepEqual(fmt.filterEmployeeDirectory(dirSample, 'claude').map(x => x.id), ['e3']);
  assert.deepEqual(fmt.filterEmployeeDirectory(dirSample, '秘密聊天正文关键词'), [], 'local employee search must NEVER match chat body text');

  // 2. Controller E2E with controllable deferred library.list responses
  const pendingReqs = [];
  let currentSource = { id: 'src-a', connected: true, label: '工厂 A' };
  const page1A = [
    { id: 'e-baola', title: '豹拉', providerId: 'codex', updatedAt: 300 },
    { id: 'e-baochong', title: '豹冲', providerId: 'agy', updatedAt: 200 }
  ];
  const fullDirA = [
    ...page1A,
    { id: 'e-baosan', title: '豹三', providerId: 'pi', updatedAt: 150 },
    { id: 'e-xiaoma', title: '小马同学', providerId: 'claude', updatedAt: 100 }
  ];
  const fullDirB = [
    { id: 'b-niu', title: '牛总', providerId: 'codex', updatedAt: 400 }
  ];

  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });
  let deferMode = false;
  bridge.library = {
    async list(input = {}) {
      if (!deferMode) {
        const q = (input.query || '').trim();
        const dir = currentSource.id === 'src-a' ? fullDirA : fullDirB;
        if (!q && currentSource.id === 'src-a') {
          return { ok: true, value: { source: currentSource, items: page1A, next: 'p2' } };
        }
        return { ok: true, value: { source: currentSource, items: fmt.filterEmployeeDirectory(dir, q), next: null } };
      }
      return new Promise(resolve => {
        pendingReqs.push({ input: structuredClone(input), sourceSnap: structuredClone(currentSource), resolve });
      });
    },
    async get({ id }) {
      return { ok: true, value: { session: { id, title: id, providerId: 'codex', updatedAt: 100 }, messages: [], nextBefore: null } };
    },
    async chooseSource() {
      currentSource = { id: 'src-b', connected: true, label: '工厂 B', changed: true };
      return { ok: true, value: structuredClone(currentSource) };
    }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['e-baola', 'e-baochong']);
  assert.equal(snap.libraryNext, 'p2', 'initial list is partial page 1');

  // Enable deferred responses to test instant local fast-path, continuous Chinese input, out-of-order late responses, partial-page honesty, and instant clear
  deferMode = true;

  // Step A: Continuous Chinese typing: '豹' -> immediately shows local [豹拉, 豹冲] with librarySearchPending=true (does NOT pretend partial page is complete!)
  const pBao = ctrl.loadLibrary({ append: false, query: '豹' });
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['e-baola', 'e-baochong'], 'instant local fast-path must show known matches synchronously');
  assert.equal(snap.librarySearchPending, true, 'must indicate background full-directory search is in progress');
  assert.equal(pendingReqs.length, 1);

  // Step B: User continues typing '豹拉' BEFORE '豹' returns -> immediately narrows to [豹拉]
  const pBaoLa = ctrl.loadLibrary({ append: false, query: '豹拉' });
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['e-baola'], 'continuing Chinese input must immediately narrow local list');
  assert.equal(pendingReqs.length, 2);

  // Step C: Newer request ('豹拉') resolves FIRST
  pendingReqs[1].resolve({ ok: true, value: { source: currentSource, items: [page1A[0]], next: null } });
  await pBaoLa;
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['e-baola']);
  assert.equal(snap.librarySearchPending, false);

  // Step D: Stale older request ('豹') resolves LATE with 3 items -> MUST BE COMPLETELY IGNORED!
  pendingReqs[0].resolve({ ok: true, value: { source: currentSource, items: fullDirA.slice(0, 3), next: null } });
  await pBao;
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['e-baola'], 'late stale search result must NEVER overwrite newer query');

  // Step E: Partial-page honesty — search '小马' (exists on page 2, NOT in local cache)
  const pXiaoMa = ctrl.loadLibrary({ append: false, query: '小马' });
  assert.deepEqual(snap.libraryItems, []);
  assert.equal(snap.librarySearchPending, true, 'must stay pending (not false empty) while searching uncached page 2');
  pendingReqs[2].resolve({ ok: true, value: { source: currentSource, items: [fullDirA[3]], next: null } });
  await pXiaoMa;
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['e-xiaoma'], 'background full-directory match from page 2 must merge in');
  assert.equal(snap.librarySearchPending, false);

  // Step F: Instant clear ('') restores cached base list synchronously with ZERO loading flash, and ignores any late query response!
  const pBaoAgain = ctrl.loadLibrary({ append: false, query: '豹' });
  const pClear = ctrl.loadLibrary({ append: false, query: '' });
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['e-baola', 'e-baochong'], 'clearing search must synchronously restore cached base list');
  assert.equal(snap.libraryLoading, false, 'clearing search with cached base list must NOT flash loading spinner');
  // Resolve clear first, then stale '豹' late
  pendingReqs[4].resolve({ ok: true, value: { source: currentSource, items: page1A, next: 'p2' } });
  await pClear;
  pendingReqs[3].resolve({ ok: true, value: { source: currentSource, items: fullDirA.slice(0, 3), next: null } });
  await pBaoAgain;
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['e-baola', 'e-baochong'], 'late query arriving after clear must be ignored');

  // Step G: Cross-source isolation — start search on Source A, switch to Source B, resolve stale Source A late -> ZERO leakage!
  const pStaleSrcA = ctrl.loadLibrary({ append: false, query: '豹' });
  const pSwitch = ctrl.chooseLibrarySource();
  // chooseLibrarySource synchronously switches to src-b and queues a src-b library.list
  await new Promise(r => setTimeout(r, 10));
  const reqB = pendingReqs.at(-1);
  assert.equal(reqB.sourceSnap.id, 'src-b');
  reqB.resolve({ ok: true, value: { source: currentSource, items: fullDirB, next: null } });
  await pSwitch;
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['b-niu']);

  // Now resolve the stale Source A request late -> MUST BE IGNORED!
  pendingReqs[5].resolve({ ok: true, value: { source: { id: 'src-a', connected: true, label: '工厂 A' }, items: page1A, next: null } });
  await pStaleSrcA;
  assert.deepEqual(snap.libraryItems.map(x => x.id), ['b-niu'], 'stale response from Source A must NEVER leak into Source B');

  ctrl.destroy();
});

test('in-app sandboxed PDF preview lifecycle (show/hide/close, stale response cleanup, legacy fallback) and ordinary session archive/restore preserving running state, history, and drafts', async () => {
  const { makeMock } = await import(mockUrl);
  const bridge = makeMock({ delay: 1, scenario: 'normal' });

  const PDF_A = 'aaaaaaaa-1111-4222-8333-444444444444';
  const PDF_B = 'bbbbbbbb-1111-4222-8333-444444444444';
  const PDF_STALE = 'cccccccc-1111-4222-8333-444444444444';
  const pdfCalls = [];
  const archiveCalls = [];
  const listInputs = [];
  const archivedIds = new Set();
  const stagedImgs = new Map();
  let resolveSlowPdf = null;

  // Wrap mock sessions with archive + filtered list({ archived }) while keeping running turns & history untouched
  const origList = bridge.sessions.list.bind(bridge.sessions);
  const origGet = bridge.sessions.get.bind(bridge.sessions);
  bridge.sessions.list = async (input = {}) => {
    listInputs.push(structuredClone(input));
    const res = await origList(input);
    if (!res.ok) return res;
    const wantArchived = Boolean(input && input.archived);
    const items = res.value.items
      .filter(s => archivedIds.has(s.id) === wantArchived)
      .map(s => ({ ...s, archived: archivedIds.has(s.id) }));
    return { ok: true, value: { items, next: null } };
  };
  bridge.sessions.get = async input => {
    const res = await origGet(input);
    if (!res.ok) return res;
    return {
      ok: true,
      value: {
        ...res.value,
        session: { ...res.value.session, archived: archivedIds.has(res.value.session.id) }
      }
    };
  };
  bridge.sessions.archive = async ({ id, archived }) => {
    archiveCalls.push({ id, archived });
    if (archived) archivedIds.add(id);
    else archivedIds.delete(id);
    const got = await origGet({ id });
    if (!got.ok) return got;
    return { ok: true, value: { ...got.value.session, archived: Boolean(archived) } };
  };

  bridge.chatImages = {
    async stage({ scope, name, mimeType, bytes }) {
      const id = 'dddddddd-1111-4222-8333-444444444444';
      const rec = { id, name, mimeType, size: bytes.byteLength, url: 'oxdesk://app/chat-image/' + id };
      stagedImgs.set(id, rec);
      return { ok: true, value: rec };
    },
    async discard({ id }) {
      stagedImgs.delete(id);
      return { ok: true, value: true };
    }
  };

  bridge.workspace = {
    async pickFolder() { return { ok: true, value: { rootId: 'r-pdf', label: '工作资料' } }; },
    async pdf(input) {
      pdfCalls.push(structuredClone(input));
      return { ok: true, value: { id: input.id } };
    },
    async publish() { return { ok: true, value: undefined }; },
    async reply() { return { ok: true, value: undefined }; }
  };

  bridge.tools = {
    async list() {
      return {
        ok: true,
        value: {
          tools: [
            { name: 'files.list' },
            { name: 'files.preview' },
            { name: 'links.open' }
          ]
        }
      };
    },
    async call({ name, input }) {
      if (name === 'files.list') {
        return {
          ok: true,
          value: {
            entries: [
              { name: 'a.pdf', type: 'file', size: 120000 },
              { name: 'b.pdf', type: 'file', size: 95000 },
              { name: 'slow.pdf', type: 'file', size: 80000 },
              { name: 'notes.txt', type: 'file', size: 42 }
            ],
            truncated: false
          }
        };
      }
      if (name === 'files.preview') {
        if (input.path === 'a.pdf') {
          return { ok: true, value: { kind: 'pdf', pdfId: PDF_A, name: 'a.pdf', size: 120000, canOpenSystem: true } };
        }
        if (input.path === 'b.pdf') {
          return { ok: true, value: { kind: 'pdf', pdfId: PDF_B, name: 'b.pdf', size: 95000, canOpenSystem: true } };
        }
        if (input.path === 'slow.pdf') {
          return new Promise(resolve => {
            resolveSlowPdf = () => resolve({ ok: true, value: { kind: 'pdf', pdfId: PDF_STALE, name: 'slow.pdf', size: 80000 } });
          });
        }
        return { ok: true, value: { kind: 'text', name: 'notes.txt', size: 42, text: 'hello text', truncated: false } };
      }
      return { ok: false, error: { code: 'unsupported', message: 'unsupported' } };
    }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();
  assert.equal(snap.capabilities.workspacePdf, true);
  assert.equal(snap.capabilities.sessionArchive, true);

  // --- Part 1: PDF preview lifecycle ---
  ctrl.openFilesTab();
  await ctrl.pickFilesFolder();
  await ctrl.readFilePreview('a.pdf');
  assert.equal(snap.filesPreviewKind, 'pdf');
  assert.equal(snap.filesPreviewPdfId, PDF_A);
  assert.equal(snap.filesPreviewCanOpenSystem, false, 'PDF in-app reader must not substitute with system-open');

  await ctrl.syncPdfBounds(PDF_A, { x: 260.4, y: 84.6, width: 720.2, height: 540.7 });
  assert.deepEqual(pdfCalls.at(-1), {
    action: 'show',
    id: PDF_A,
    bounds: { x: 260, y: 85, width: 720, height: 541 }
  });

  await ctrl.controlPdf(PDF_A, 'hide');
  assert.deepEqual(pdfCalls.at(-1), { action: 'hide', id: PDF_A });

  // Switching to another PDF closes PDF_A cleanly
  await ctrl.readFilePreview('b.pdf');
  assert.equal(snap.filesPreviewPdfId, PDF_B);
  assert.equal(pdfCalls.some(c => c.action === 'close' && c.id === PDF_A), true, 'switching PDF must close old pdfId');

  // Switching to text file closes PDF_B
  await ctrl.readFilePreview('notes.txt');
  assert.equal(snap.filesPreviewKind, 'text');
  assert.equal(snap.filesPreviewPdfId, '');
  assert.equal(pdfCalls.some(c => c.action === 'close' && c.id === PDF_B), true, 'switching to text must close active pdfId');

  // Stale slow PDF response arriving after user switched away MUST be immediately closed (no host handle leak)
  const slowP = ctrl.readFilePreview('slow.pdf');
  await ctrl.readFilePreview('notes.txt');
  resolveSlowPdf();
  await slowP;
  assert.equal(snap.filesPreviewKind, 'text');
  assert.equal(pdfCalls.some(c => c.action === 'close' && c.id === PDF_STALE), true, 'stale late PDF response must be closed immediately');

  // Closing Files tab closes active PDF
  await ctrl.readFilePreview('a.pdf');
  const closeCountBeforeTabClose = pdfCalls.filter(c => c.action === 'close' && c.id === PDF_A).length;
  await ctrl.closeTab('files');
  assert.equal(
    pdfCalls.filter(c => c.action === 'close' && c.id === PDF_A).length,
    closeCountBeforeTabClose + 1,
    'closing Files tab must close active PDF handle'
  );

  // --- Part 2: Ordinary session archive & restore ---
  const created = await ctrl.createSession({ providerId: 'codex', title: '待归档会话' });
  assert.equal(created.ok, true);
  const sid = created.value.id;

  // Send a message so session has history AND is running (mock delay >= 1ms -> running briefly, then settled)
  ctrl.setDraft(sid, '第一条正式消息');
  const sendRes = await ctrl.sendMessage(sid);
  assert.equal(sendRes.ok, true);
  // While running (or right after send), write a new draft AND attach a staged image!
  ctrl.setDraft(sid, '归档前未发送的草稿');
  const stageRes = await ctrl.stageSessionImages(sid, [{ name: 'shot.png', mimeType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) }]);
  assert.equal(stageRes.ok, true);
  const wasRunning = snap.runningSessionIds.has(sid);

  // Archive session -> removes from default list, closes session tab, does NOT stop running or drop draft/image!
  const archRes = await ctrl.archiveSession(sid, true);
  assert.equal(archRes.ok, true);
  assert.deepEqual(archiveCalls.at(-1), { id: sid, archived: true });
  assert.equal(snap.sessions.some(s => s.id === sid), false, 'archived session must leave default sessions list');
  assert.equal(snap.tabs.some(t => t.id === 'session:' + sid), false, 'archiving closes open session tab');
  assert.equal(snap.runningSessionIds.has(sid), wasRunning, 'archiving must NOT stop running generation state');
  assert.equal(snap.draftSessionIds.has(sid), true, 'archiving must NOT lose text draft or staged image');

  // Open low-distraction archived section -> fetches sessions.list({ archived: true })
  ctrl.setArchivedOpen(true);
  await new Promise(r => setTimeout(r, 25));
  assert.equal(listInputs.some(i => i && i.archived === true), true, 'expanding archived section must call sessions.list({ archived: true })');
  assert.equal(snap.archivedSessions.some(s => s.id === sid), true);

  // Open archived session -> same id, full undeleted history, intact text draft + staged image, NOT leaked back into active list
  await ctrl.selectSession(sid);
  assert.equal(snap.activeSessionId, sid);
  assert.equal(snap.activeSession.archived, true);
  assert.equal(snap.turns.length >= 1, true, 'archived session must retain full history');
  assert.equal(snap.activeDraft, '归档前未发送的草稿', 'reopening archived session must preserve text draft');
  assert.equal(snap.activeAttachments.length, 1, 'reopening archived session must preserve staged image draft');
  assert.equal(snap.sessions.some(s => s.id === sid), false, 'opening archived session must NOT re-insert it into default active list');

  // Restore session -> returns same id to default list, leaves archived list, keeps history & draft
  const unarchRes = await ctrl.archiveSession(sid, false);
  assert.equal(unarchRes.ok, true);
  assert.deepEqual(archiveCalls.at(-1), { id: sid, archived: false });
  assert.equal(snap.sessions.some(s => s.id === sid), true, 'restored session must return to default sessions list');
  assert.equal(snap.archivedSessions.some(s => s.id === sid), false, 'restored session must leave archived list');
  assert.equal(snap.activeSession.archived, false);
  assert.equal(snap.activeDraft, '归档前未发送的草稿');
  assert.equal(snap.activeAttachments.length, 1);

  ctrl.destroy();

  // --- Part 3: Legacy host graceful degradation (no workspace.pdf, no sessions.archive) ---
  const legacyBridge = makeMock({ delay: 1, scenario: 'normal' });
  legacyBridge.workspace = {
    async pickFolder() { return { ok: true, value: { rootId: 'r-old', label: '旧目录' } }; }
  };
  legacyBridge.tools = {
    async list() { return { ok: true, value: { tools: [{ name: 'files.list' }, { name: 'files.preview' }] } }; },
    async call({ name }) {
      if (name === 'files.list') return { ok: true, value: { entries: [{ name: 'a.pdf', type: 'file', size: 100 }], truncated: false } };
      if (name === 'files.preview') return { ok: true, value: { kind: 'pdf', pdfId: PDF_A, name: 'a.pdf', size: 100 } };
      return { ok: false, error: { code: 'unsupported', message: 'no' } };
    }
  };
  const legacyCtrl = createDeskController({ bridge: legacyBridge });
  await legacyCtrl.init();
  assert.equal(legacyCtrl.getSnapshot().capabilities.workspacePdf, false);
  assert.equal(legacyCtrl.getSnapshot().capabilities.sessionArchive, false);
  assert.equal((await legacyCtrl.archiveSession('any', true)).error.code, 'unsupported');
  await legacyCtrl.pickFilesFolder();
  await legacyCtrl.readFilePreview('a.pdf');
  assert.equal(legacyCtrl.getSnapshot().filesPreviewKind, 'unsupported', 'legacy host without workspace.pdf must degrade PDF cleanly');
  legacyCtrl.destroy();
});

test('Pi provider states (uninstalled / launcher-only / discovered / ready) & model dropdown refresh, plus honest employee source switch & undeliverable status', async () => {
  // 1. All Pi UI states map honestly without faking availability or mislabeling uninstalled Pi as unsupported
  const piMissing = { id: 'pi', name: 'Pi', found: false, kind: null, adapter: 'detect-only' };
  const piMissingMeta = fmt.providerStatusMeta(piMissing);
  assert.equal(piMissingMeta.badge, '未安装');
  assert.equal(piMissingMeta.canChat, false);
  assert.equal(piMissingMeta.canCheck, false);
  assert.equal(piMissingMeta.summary.includes('暂不支持对话'), false, 'uninstalled Pi must not falsely claim chat is unsupported');

  const piLauncherOnly = { id: 'pi', name: 'Pi', found: true, kind: 'launcher', adapter: 'detect-only' };
  const piLauncherMeta = fmt.providerStatusMeta(piLauncherOnly);
  assert.equal(piLauncherMeta.badge, '已发现 · 未接通');
  assert.equal(piLauncherMeta.canChat, false, 'launcher-only detect-only Pi must never fake chat availability');
  assert.equal(piLauncherMeta.canCheck, false);

  const piFound = { id: 'pi', name: 'Pi', found: true, kind: 'package', adapter: 'chat' };
  const piFoundMeta = fmt.providerStatusMeta(piFound);
  assert.equal(piFoundMeta.badge, '已发现');
  assert.equal(piFoundMeta.canChat, true);
  assert.equal(piFoundMeta.canCheck, true);

  const piReadyMeta = fmt.providerStatusMeta(piFound, { status: 'ready', version: '0.85.1', auth: 'unverified' });
  assert.equal(piReadyMeta.badge, 'CLI 可调用 · v0.85.1');
  assert.equal(piReadyMeta.capabilityLabel, '未验证账号登录');

  const piErrMeta = fmt.providerStatusMeta(piFound, { status: 'error', error: { code: 'incompatible', message: '版本不兼容' } });
  assert.equal(piErrMeta.badge, '版本不兼容');

  // 2. Controller: Pi models dropdown + refresh invalidates stale model cache + honest source switch failure/cancel
  let piState = piMissing;
  let modelsFetchCount = 0;
  let chooseOutcome = 'error';
  let empOnline = false;
  let empCanSend = false;
  let empReason = '员工所在的工厂未连接或来源不匹配，仍可查看本地历史。';

  const bridge = {
    version: 1,
    providers: {
      async list() {
        return {
          ok: true,
          value: [
            { id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' },
            structuredClone(piState)
          ]
        };
      },
      async check({ id }) {
        if (id === 'pi') return { ok: true, value: { id: 'pi', version: '0.85.1', ready: true, auth: 'unverified' } };
        return { ok: true, value: { id, version: '0.153.4', ready: true } };
      },
      async models({ id }) {
        if (id === 'pi') {
          modelsFetchCount++;
          if (modelsFetchCount === 1) return { ok: true, value: { items: [], allowCustom: true } };
          return {
            ok: true,
            value: {
              items: [
                { id: 'openai-codex/gpt-5.4', label: 'gpt-5.4 · openai-codex' },
                { id: 'openai-codex/gpt-5.4-mini', label: 'gpt-5.4-mini · openai-codex' }
              ],
              allowCustom: true
            }
          };
        }
        return { ok: true, value: { items: [{ id: 'gpt-5.4', label: 'GPT-5.4' }], allowCustom: true } };
      }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [], next: null } }; },
      async get() { return { ok: false, error: { code: 'notFound', message: '无' } }; },
      async create(input) {
        return { ok: true, value: { id: '55555555-5555-4555-8555-555555555555', ...input, updatedAt: Date.now() } };
      },
      async send() { return { ok: true, value: { operationId: '66666666-6666-4666-8666-666666666666', duplicate: false } }; },
      onChange() { return () => {}; }
    },
    library: {
      async list() {
        return {
          ok: true,
          value: {
            source: { id: 'src-1', connected: true, label: '本机工厂 · ox-factory' },
            items: [{ id: 'a'.repeat(64), title: '豹冲', providerId: 'pi', updatedAt: Date.now(), sourceLabel: '本机工厂 · ox-factory' }],
            next: null
          }
        };
      },
      async get({ id }) {
        return {
          ok: true,
          value: {
            session: { id, title: '豹冲', providerId: 'pi', updatedAt: Date.now(), sourceLabel: '本机工厂 · ox-factory' },
            messages: [],
            nextBefore: null
          }
        };
      },
      async status() {
        return { ok: true, value: { online: empOnline, canSend: empCanSend, reason: empReason } };
      },
      async chooseSource() {
        if (chooseOutcome === 'error') return { ok: false, error: { code: 'invalid', message: '目录无效，未切换来源。' } };
        if (chooseOutcome === 'cancel') return { ok: true, value: { cancelled: true } };
        return { ok: true, value: { id: 'src-1', connected: true, label: '本机工厂 · ox-factory', changed: false } };
      },
      async talk() { return { ok: false, error: { code: 'denied', message: '不可投递' } }; }
    }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  await ctrl.init();

  // Uninstalled Pi is NOT in chatProviders
  assert.equal(snap.chatProviders.some(p => p.id === 'pi'), false);

  // Launcher-only Pi is STILL NOT in chatProviders (never fakes availability)
  piState = piLauncherOnly;
  await ctrl.loadProviders();
  assert.equal(snap.chatProviders.some(p => p.id === 'pi'), false);

  // Discovered package Pi enters chatProviders, loads models, and re-detect clears stale empty model cache
  piState = piFound;
  await ctrl.loadProviders();
  assert.equal(snap.chatProviders.some(p => p.id === 'pi'), true);
  const firstModels = await ctrl.loadProviderModels('pi');
  assert.deepEqual(firstModels.items, []);
  await ctrl.loadProviders(); // user clicks 重新检测 -> clears stale modelCache
  const refreshedModels = await ctrl.loadProviderModels('pi');
  assert.equal(refreshedModels.items.length, 2);
  assert.equal(refreshedModels.items[0].id, 'openai-codex/gpt-5.4');
  assert.equal(refreshedModels.allowCustom, true);

  // Check Pi -> ready with auth: 'unverified'
  const chk = await ctrl.checkProvider('pi');
  assert.equal(chk.ok, true);
  assert.equal(snap.providerChecks.pi.status, 'ready');
  assert.equal(snap.providerChecks.pi.version, '0.85.1');
  assert.equal(snap.providerChecks.pi.auth, 'unverified');

  // Create ordinary session with Pi + chosen model
  const created = await ctrl.createSession({ providerId: 'pi', model: 'openai-codex/gpt-5.4', title: 'Pi 普通会话' });
  assert.equal(created.ok, true);
  assert.equal(created.value.providerId, 'pi');
  assert.equal(created.value.model, 'openai-codex/gpt-5.4');

  // Formal employee source switch error/cancel must NEVER fake success
  const failSwitch = await ctrl.chooseLibrarySource();
  assert.equal(failSwitch.ok, false);
  assert.equal(snap.librarySource.id, 'src-1');
  assert.equal(snap.notice.tone, 'error');

  chooseOutcome = 'cancel';
  const cancelSwitch = await ctrl.chooseLibrarySource();
  assert.equal(cancelSwitch.value.cancelled, true);
  assert.equal(snap.librarySource.id, 'src-1');

  // Undeliverable formal employee status must remain honest & block talk
  await ctrl.selectLibrarySession('a'.repeat(64));
  assert.equal(snap.activeLibraryStatus.online, false);
  assert.equal(snap.activeLibraryStatus.canSend, false);
  assert.equal(snap.activeLibraryStatus.reason, empReason);
  ctrl.setLibraryDraft('a'.repeat(64), '尝试发送');
  const blockedTalk = await ctrl.talkToLibraryWorker('a'.repeat(64));
  assert.equal(blockedTalk.ok, false);

  ctrl.destroy();
});

test('closeTab returns to source/MRU tab, prunes closed inactive tabs, persists recentTabIds (oldest->newest), and restores return stack across reopen', async () => {
  // 1. format.normalizePersistedLayout recentTabIds sanitization
  const legacyCleaned = fmt.normalizePersistedLayout({
    v: 1,
    tabs: [
      { id: 'workbench', kind: 'workbench', title: '工作台' },
      { id: 'providers', kind: 'providers', title: '本机 AI 环境' }
    ],
    activeTabId: 'providers'
  });
  assert.equal(legacyCleaned.recentTabIds, undefined, 'legacy layout without recentTabIds must keep recentTabIds undefined');

  const mruCleaned = fmt.normalizePersistedLayout({
    v: 1,
    tabs: [
      { id: 'workbench', kind: 'workbench', title: '工作台' },
      { id: 'providers', kind: 'providers', title: '本机 AI 环境' },
      { id: 'settings', kind: 'settings', title: '设置' }
    ],
    activeTabId: 'settings',
    recentTabIds: ['settings', 'providers', 'closed-tab', 'workbench', 'providers', 'https://private.example/', null]
  });
  assert.deepEqual(mruCleaned.recentTabIds, ['workbench', 'providers', 'settings'], 'recentTabIds must dedupe oldest->newest, drop closed/invalid entries, and put activeTabId last');

  // 2. Controller MRU return stack + persistence across reopen
  const { makeMock } = await import(mockUrl);
  let persisted = null;
  const remembered = [];
  const baseMock = makeMock({ delay: 1, scenario: 'normal' });
  const makeBridge = () => ({
    ...baseMock,
    workspace: {
      async browser() { return { ok: true, value: { id: 'b' } }; },
      async restoreLayout() { return { ok: true, value: persisted ? structuredClone(persisted) : null }; },
      rememberLayout(layout) {
        persisted = structuredClone(layout);
        remembered.push(structuredClone(layout));
      },
      flushLayout(layout) {
        persisted = structuredClone(layout);
      },
      async publish() { return { ok: true, value: undefined }; },
      async reply() { return { ok: true, value: undefined }; }
    },
    tools: {
      async list() { return { ok: true, value: { tools: [{ name: 'settings.models.get' }, { name: 'usage.read' }] } }; },
      async call({ name }) {
        if (name === 'settings.models.get') return { ok: true, value: { session: null, title: null, image: null, imageAdapter: false } };
        if (name === 'usage.read') return { ok: true, value: { date: '2026-11-29', factory: { available: false }, desktop: { available: true, totals: { input: 0, output: 0, cached: 0, total: 0 } } } };
        return { ok: false, error: { code: 'unsupported', message: 'no' } };
      }
    }
  });

  let snap = null;
  const ctrl1 = createDeskController({ bridge: makeBridge(), layoutDebounceMs: 0, onStateChange: s => { snap = s; } });
  await ctrl1.init();

  // Open tabs: workbench -> sessionA -> providers -> settings -> usage
  const sA = await ctrl1.createSession({ providerId: 'codex', title: '来源会话 A' });
  const sidA = 'session:' + sA.value.id;
  ctrl1.openProviders();
  ctrl1.openSettingsTab();
  ctrl1.openUsageTab();
  // Jump non-adjacently back to sessionA, then jump to usage (MRU: workbench -> providers -> settings -> sessionA -> usage)
  await ctrl1.activateTab(sidA);
  await ctrl1.activateTab('usage');
  assert.deepEqual(remembered.at(-1).recentTabIds, ['workbench', 'providers', 'settings', sidA, 'usage']);

  // Closing inactive 'settings' prunes it without changing activeTabId ('usage')
  await ctrl1.closeTab('settings');
  assert.equal(snap.activeTabId, 'usage');
  assert.deepEqual(remembered.at(-1).recentTabIds, ['workbench', 'providers', sidA, 'usage']);

  // Reopen window from persisted layout -> MRU stack survives restart!
  ctrl1.flushLayout();
  ctrl1.destroy();

  const ctrl2 = createDeskController({ bridge: makeBridge(), layoutDebounceMs: 0, onStateChange: s => { snap = s; } });
  await ctrl2.init();
  assert.equal(snap.activeTabId, 'usage');

  // Closing active 'usage' returns to source MRU 'sessionA' (NOT adjacent 'providers'!)
  await ctrl2.closeTab('usage');
  assert.equal(snap.activeTabId, sidA, 'closing active tab must return to MRU/source tab even after restart');

  // Closing active 'sessionA' returns to next MRU 'providers'
  await ctrl2.closeTab(sidA);
  assert.equal(snap.activeTabId, 'providers');

  // Closing active 'providers' returns to 'workbench'
  await ctrl2.closeTab('providers');
  assert.equal(snap.activeTabId, 'workbench');
  assert.deepEqual(remembered.at(-1).recentTabIds, ['workbench']);
  ctrl2.destroy();

  // 3. Restoring an old layout without recentTabIds falls back cleanly to adjacent tab on close
  persisted = {
    v: 1,
    tabs: [
      { id: 'workbench', kind: 'workbench', title: '工作台' },
      { id: 'providers', kind: 'providers', title: '本机 AI 环境' },
      { id: 'settings', kind: 'settings', title: '设置' }
    ],
    activeTabId: 'settings'
  };
  const ctrl3 = createDeskController({ bridge: makeBridge(), layoutDebounceMs: 0, onStateChange: s => { snap = s; } });
  await ctrl3.init();
  await ctrl3.closeTab('settings');
  assert.equal(snap.activeTabId, 'providers', 'legacy layout without recentTabIds falls back to adjacent tab');
  ctrl3.destroy();
});

test('human prompt input removes 16K cap in ordinary & employee chat, persists >16K drafts without truncation, and preserves draft on chatTextUpstreamLimit', async () => {
  assert.equal('MESSAGE_MAX' in fmt, false, 'MESSAGE_MAX constant must be removed from format.js');
  const longText = '超长汉字人类输入内容🙂\n'.repeat(2000); // 20,000 Hanzi + 2,000 emoji + 2,000 newlines (>16K Hanzi!)
  assert((longText.match(/[\u4e00-\u9fff]/g) || []).length > 16000);
  assert(longText.includes('🙂') && longText.includes('\n'));

  // 1. validateMessage & normalizePersistedLayout allow >16K without truncating, while preserving non-empty or image requirement
  assert.equal(fmt.validateMessage('   ', { attachmentCount: 0 }).ok, false, 'blank text without images must remain blocked');
  assert.equal(fmt.validateMessage('', { attachmentCount: 1 }).ok, true, 'pure-image send must remain allowed');
  const valid = fmt.validateMessage(longText);
  assert.equal(valid.ok, true, 'validateMessage must NOT reject >16K human input');
  assert.equal(valid.length, longText.length);

  const restored = fmt.normalizePersistedLayout({
    v: 1,
    tabs: [
      { id: 'session:11111111-1111-4111-8111-111111111111', kind: 'session', title: '长文会话' },
      { id: 'library:' + 'a'.repeat(64), kind: 'library', title: '豹拉' }
    ],
    activeTabId: 'session:11111111-1111-4111-8111-111111111111',
    drafts: {
      'session:11111111-1111-4111-8111-111111111111': longText,
      ['library:' + 'a'.repeat(64)]: longText
    }
  });
  assert.equal(restored.drafts['session:11111111-1111-4111-8111-111111111111'], longText, 'session >16K draft must survive layout normalization untruncated');
  assert.equal(restored.drafts['library:' + 'a'.repeat(64)], longText, 'employee >16K draft must survive layout normalization untruncated');

  // 2. Controller: sends >16K in ordinary session, persists >16K in rememberLayout, and preserves >16K employee draft on chatTextUpstreamLimit without fake unknown receipt
  const sentPrompts = [];
  const talkedPrompts = [];
  const remembered = [];
  let rejectEmployeeUpstream = false;
  const empId = 'a'.repeat(64);
  const { makeMock } = await import(mockUrl);
  const base = makeMock({ delay: 1, scenario: 'normal' });
  const origSend = base.sessions.send.bind(base.sessions);
  const bridge = {
    ...base,
    sessions: {
      ...base.sessions,
      async send(payload) {
        sentPrompts.push(payload.text);
        return origSend({ ...payload, text: payload.text.slice(0, 100) });
      }
    },
    workspace: {
      async restoreLayout() { return { ok: true, value: null }; },
      rememberLayout(layout) { remembered.push(structuredClone(layout)); },
      flushLayout(layout) { remembered.push(structuredClone(layout)); },
      async publish() { return { ok: true, value: undefined }; },
      async reply() { return { ok: true, value: undefined }; }
    },
    library: {
      async list() {
        return { ok: true, value: { source: { id: 's1', connected: true, label: '本机工厂' }, items: [{ id: empId, title: '豹拉', providerId: 'codex', updatedAt: Date.now() }], next: null } };
      },
      async get() {
        return { ok: true, value: { session: { id: empId, title: '豹拉', providerId: 'codex', updatedAt: Date.now() }, messages: [], nextBefore: null } };
      },
      async status() { return { ok: true, value: { online: true, canSend: true } }; },
      async talk(payload) {
        talkedPrompts.push(payload.text);
        if (rejectEmployeeUpstream) {
          return { ok: false, error: { code: 'chatTextUpstreamLimit', message: '员工所在的工厂服务拒绝了这段长文，尚未发送。草稿已保留。' } };
        }
        return { ok: true, value: { operationId: payload.operationId, requestId: 'wtalk_long_1', status: 'processing' } };
      }
    }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, layoutDebounceMs: 0, onStateChange: s => { snap = s; } });
  await ctrl.init();

  // Ordinary session >16K draft -> rememberLayout untruncated -> send untruncated
  const created = await ctrl.createSession({ providerId: 'codex', title: '长文测试' });
  const sid = created.value.id;
  ctrl.setDraft(sid, longText);
  assert.equal(snap.canSendActive, true, '>16K ordinary session draft must be sendable');
  assert.equal(remembered.at(-1).drafts['session:' + sid].length, longText.length, 'rememberLayout must persist >16K draft untruncated');
  const sendRes = await ctrl.sendMessage(sid);
  assert.equal(sendRes.ok, true);
  assert.equal(sentPrompts[0], longText, 'ordinary session send must deliver full untruncated >16K text');

  // Employee chat >16K: legacy upstream rejection preserves draft & creates ZERO unknown receipts; modern upstream delivers full >16K
  await ctrl.selectLibrarySession(empId);
  ctrl.setLibraryDraft(empId, longText);
  assert.equal(snap.canTalkActiveLibrary, true, '>16K employee draft must be sendable');
  assert.equal(remembered.at(-1).drafts['library:' + empId].length, longText.length);

  rejectEmployeeUpstream = true;
  const rejRes = await ctrl.talkToLibraryWorker(empId);
  assert.equal(rejRes.ok, false);
  assert.equal(rejRes.error.code, 'chatTextUpstreamLimit');
  assert.equal(snap.activeLibraryDraft, longText, 'chatTextUpstreamLimit must preserve full >16K draft intact');
  assert.equal(snap.activeLibraryReceipts.length, 0, 'chatTextUpstreamLimit must NOT create a misleading unknown receipt');

  rejectEmployeeUpstream = false;
  const okTalk = await ctrl.talkToLibraryWorker(empId);
  assert.equal(okTalk.ok, true);
  assert.equal(talkedPrompts.at(-1), longText, 'employee talk must deliver full untruncated >16K text');
  assert.equal(snap.activeLibraryDraft, '');
  ctrl.destroy();
});

test('employee preview text, zero/unknown date safety, model/modelSource display, and coalesced library.directoryChanged silent merge', async () => {
  const now = Date.UTC(2026, 10, 29, 12, 0, 0);

  // 1. Date safety: 0 / negative / null / undefined must NEVER render 1970
  assert.equal(fmt.formatRelativeTime(0, now), '');
  assert.equal(fmt.formatRelativeTime(-1000, now), '');
  assert.equal(fmt.formatRelativeTime(null, now), '');
  assert.equal(fmt.formatRelativeTime(undefined, now), '');
  assert.equal(fmt.formatClockTime(0), '');
  assert.equal(fmt.formatFullTime(0), '');

  // 2. Employee subline: preview preferred (plain text single-line), date fallback only if real updatedAt > 0, else empty
  assert.deepEqual(
    fmt.formatEmployeeListSubline({ lastMessagePreview: '第一行\n<b>第二行</b>\t完成', updatedAt: now - 60000 }, now),
    { text: '第一行 <b>第二行</b> 完成', kind: 'preview' }
  );
  assert.deepEqual(
    fmt.formatEmployeeListSubline({ lastMessagePreview: '   ', updatedAt: now - 30 * 1000 }, now),
    { text: '刚刚', kind: 'date' }
  );
  assert.deepEqual(
    fmt.formatEmployeeListSubline({ lastMessagePreview: '', updatedAt: 0 }, now),
    { text: '', kind: 'empty' }
  );
  assert.deepEqual(
    fmt.formatEmployeeListSubline({ updatedAt: null }, now),
    { text: '', kind: 'empty' }
  );

  // 3. Model display: configured -> 当前配置, recent -> 最近任务, unknown/auto/empty -> blank (never substitutes providerId)
  assert.deepEqual(fmt.formatEmployeeModelMeta('gpt-5.4', 'configured'), {
    model: 'gpt-5.4',
    source: 'configured',
    sourceLabel: '当前配置',
    text: 'gpt-5.4 · 当前配置'
  });
  assert.deepEqual(fmt.formatEmployeeModelMeta('claude-sonnet-4-6', 'recent'), {
    model: 'claude-sonnet-4-6',
    source: 'recent',
    sourceLabel: '最近任务',
    text: 'claude-sonnet-4-6 · 最近任务'
  });
  assert.deepEqual(fmt.formatEmployeeModelMeta('gpt-5.4', ''), {
    model: 'gpt-5.4',
    source: '',
    sourceLabel: '',
    text: 'gpt-5.4'
  });
  for (const blank of ['', '  ', null, undefined, 'auto', 'default', 'unknown', 'unset']) {
    assert.deepEqual(fmt.formatEmployeeModelMeta(blank, 'configured'), {
      model: '',
      source: '',
      sourceLabel: '',
      text: ''
    });
  }

  // 4. tools.onEvent('library.directoryChanged'): valid sourceId silently merges current query without N+1, loading flash, or losing drafts
  const { makeMock } = await import(mockUrl);
  const base = makeMock({ delay: 1, scenario: 'normal' });
  const toolSubs = new Set();
  const listCalls = [];
  let pendingListResolvers = [];
  let deferList = false;
  let employees = [
    { id: 'emp-1', title: '豹拉', providerId: 'codex', model: 'gpt-5.4', modelSource: 'configured', lastMessagePreview: '初始摘要', updatedAt: now - 120000, sourceLabel: '本机工厂' },
    { id: 'emp-2', title: '豹冲', providerId: 'pi', updatedAt: 0, sourceLabel: '本机工厂' }
  ];

  const bridge = {
    ...base,
    tools: {
      async list() { return { ok: true, value: { tools: [] } }; },
      async call() { return { ok: false, error: { code: 'unsupported', message: 'unsupported' } }; },
      onEvent(fn) { toolSubs.add(fn); return () => toolSubs.delete(fn); }
    },
    library: {
      async list({ query } = {}) {
        listCalls.push({ query: query || '' });
        if (deferList) {
          await new Promise(resolve => pendingListResolvers.push(resolve));
        }
        const matched = employees.filter(e => !query || e.title.includes(query));
        return {
          ok: true,
          value: {
            source: { connected: true, label: '本机工厂', sourceId: 'src-valid-1' },
            items: matched.map(e => ({ ...e })),
            next: null
          }
        };
      },
      async get({ id }) {
        const item = employees.find(e => e.id === id);
        return { ok: true, value: { session: { ...item }, messages: [], nextBefore: null } };
      },
      async status() { return { ok: true, value: { online: true, canSend: true } }; }
    }
  };

  let snap = null;
  let sawLoadingDuringSilent = false;
  const ctrl = createDeskController({
    bridge,
    onStateChange: s => {
      snap = s;
      if (s.meta && s.meta.silent && (s.libraryLoading || s.librarySearchPending)) {
        sawLoadingDuringSilent = true;
      }
    }
  });
  await ctrl.init();
  await ctrl.selectLibrarySession('emp-1');
  ctrl.setLibraryDraft('emp-1', '写了一半的草稿');
  await ctrl.loadLibrary({ query: '豹' });
  const callsBeforeEvents = listCalls.length;

  // Mismatched or missing sourceId MUST be ignored
  for (const fn of toolSubs) {
    fn({ type: 'library.directoryChanged', sourceId: 'src-other' });
    fn({ type: 'library.directoryChanged', sourceId: '' });
    fn({ type: 'library.directoryChanged' });
  }
  await new Promise(r => setTimeout(r, 15));
  assert.equal(listCalls.length, callsBeforeEvents, 'mismatched or empty sourceId must be ignored');

  // Rapid burst of 4 matching events while list is in-flight must coalesce (max 2 requests, never 4 N+1 calls)
  employees = [
    { id: 'emp-1', title: '豹拉', providerId: 'codex', model: 'gpt-5.4-pro', modelSource: 'recent', lastMessagePreview: '最新后台摘要', updatedAt: now - 5000, sourceLabel: '本机工厂' },
    { id: 'emp-2', title: '豹冲', providerId: 'pi', updatedAt: 0, sourceLabel: '本机工厂' }
  ];
  deferList = true;
  for (const fn of toolSubs) {
    fn({ type: 'library.directoryChanged', sourceId: 'src-valid-1' });
    fn({ type: 'library.directoryChanged', sourceId: 'src-valid-1' });
    fn({ type: 'library.directoryChanged', sourceId: 'src-valid-1' });
    fn({ type: 'library.directoryChanged', sourceId: 'src-valid-1' });
  }
  assert.equal(listCalls.length, callsBeforeEvents + 1, 'rapid directoryChanged events must coalesce to a single in-flight request');
  assert.equal(listCalls.at(-1).query, '豹', 'silent merge must preserve active search query');
  assert.equal(snap.libraryLoading, false, 'silent merge must not flash loading spinner');
  assert.equal(snap.librarySearchPending, false, 'silent merge must not flash search pending');

  // Resolve in-flight + queued trailing merge
  deferList = false;
  while (pendingListResolvers.length > 0) {
    const r = pendingListResolvers.shift();
    r();
    await new Promise(res => setTimeout(res, 10));
  }
  await new Promise(r => setTimeout(r, 15));

  assert.equal(listCalls.length, callsBeforeEvents + 2, 'coalesced burst must run at most 1 in-flight + 1 trailing merge');
  assert.equal(sawLoadingDuringSilent, false);
  assert.equal(snap.libraryQuery, '豹', 'silent merge must preserve search query');
  assert.equal(snap.activeLibraryDraft, '写了一半的草稿', 'silent merge must preserve unsent draft');
  assert.equal(snap.libraryItems[0].lastMessagePreview, '最新后台摘要', 'silent merge must update lastMessagePreview');
  assert.equal(snap.activeLibrarySession.model, 'gpt-5.4-pro', 'silent merge must refresh active employee model');
  assert.equal(snap.activeLibrarySession.modelSource, 'recent', 'silent merge must refresh active employee modelSource');
  ctrl.destroy();
});

test('employee unread counts, refreshUnread on directory/foreground only, and single-shot markRead after visible detail activation', async () => {
  assert.equal(fmt.formatUnreadBadge(0), '');
  assert.equal(fmt.formatUnreadBadge(-3), '');
  assert.equal(fmt.formatUnreadBadge(null), '');
  assert.equal(fmt.formatUnreadBadge(7), '7');
  assert.equal(fmt.formatUnreadBadge(120), '99+');

  const { makeMock } = await import(mockUrl);
  const base = makeMock({ delay: 1, scenario: 'normal' });
  const toolSubs = new Set();
  const markReadCalls = [];
  const refreshUnreadCalls = [];
  let visible = false; // start hidden to prove ZERO implicit reads/refreshes while hidden
  let failNextMarkRead = false;

  const t1 = Date.UTC(2026, 10, 29, 10, 0, 0);
  const t2 = Date.UTC(2026, 10, 29, 10, 5, 0);
  const t3 = Date.UTC(2026, 10, 29, 10, 9, 0);

  const employees = new Map([
    ['emp-a', { id: 'emp-a', title: '豹拉', providerId: 'codex', model: 'gpt-5.4', modelSource: 'configured', humanUnreadCount: 3, lastUnreadAt: t1, updatedAt: t1 }],
    ['emp-b', { id: 'emp-b', title: '豹冲', providerId: 'pi', humanUnreadCount: 5, lastUnreadAt: t2, updatedAt: t2 }],
    ['emp-c', { id: 'emp-c', title: '阿牛', providerId: 'claude', humanUnreadCount: 0, lastUnreadAt: null, updatedAt: t1 }]
  ]);

  const bridge = {
    ...base,
    tools: {
      async list() { return { ok: true, value: { tools: [] } }; },
      async call() { return { ok: false, error: { code: 'unsupported', message: 'unsupported' } }; },
      onEvent(fn) { toolSubs.add(fn); return () => toolSubs.delete(fn); }
    },
    workspace: {
      // Restore emp-b as a BACKGROUND tab while workbench is active -> must NEVER mark emp-b read!
      async restoreLayout() {
        return {
          ok: true,
          value: {
            v: 1,
            tabs: [
              { id: 'workbench', kind: 'workbench', title: '工作台' },
              { id: 'library:emp-b', kind: 'library', title: '豹冲' }
            ],
            activeTabId: 'workbench'
          }
        };
      },
      rememberLayout() {},
      flushLayout() {},
      async publish() { return { ok: true, value: undefined }; },
      async reply() { return { ok: true, value: undefined }; }
    },
    library: {
      async list({ query } = {}) {
        const items = [...employees.values()].filter(e => !query || e.title.includes(query)).map(e => ({ ...e }));
        return {
          ok: true,
          value: {
            source: { connected: true, label: '本机工厂', sourceId: 'src-unread-1' },
            items,
            next: null
          }
        };
      },
      async get({ id }) {
        const item = employees.get(id);
        return { ok: true, value: { session: { ...item }, messages: [{ id: id + ':m1', role: 'assistant', text: '新汇报', time: item.updatedAt }], nextBefore: null } };
      },
      async status() { return { ok: true, value: { online: true, canSend: true } }; },
      async markRead(payload) {
        markReadCalls.push({ ...payload });
        if (failNextMarkRead) {
          failNextMarkRead = false;
          return { ok: false, error: { code: 'internal', message: 'temporary failure' } };
        }
        const emp = employees.get(payload.id);
        if (emp && emp.lastUnreadAt <= payload.lastUnreadAt) {
          emp.humanUnreadCount = 0;
          emp.lastUnreadAt = null;
        }
        return { ok: true, value: { ok: true } };
      },
      async refreshUnread(payload) {
        refreshUnreadCalls.push({ ...(payload || {}) });
        return { ok: true, value: { ok: true } };
      }
    }
  };

  let snap = null;
  const ctrl = createDeskController({
    bridge,
    isVisible: () => visible,
    onStateChange: s => { snap = s; }
  });
  await ctrl.init();

  // Hidden init + search + background tab must NOT call refreshUnread or markRead
  await ctrl.loadLibrary({ query: '豹' });
  await ctrl.loadLibrary({ query: '' });
  assert.equal(refreshUnreadCalls.length, 0, 'hidden init/search must not call refreshUnread');
  assert.equal(markReadCalls.length, 0, 'directory load, search, and background restored tab must never implicitly markRead');

  // Selecting emp-a while window is still hidden must NOT call markRead yet
  await ctrl.selectLibrarySession('emp-a');
  assert.equal(markReadCalls.length, 0, 'hidden window must not implicitly markRead even if employee tab is selected');

  // Return to foreground -> refreshUnread({}) fires ONCE and active visible emp-a marks read ONCE
  visible = true;
  ctrl.syncVisibleReceipts();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(refreshUnreadCalls.length, 1, 'returning to foreground must trigger refreshUnread({}) once');
  assert.deepEqual(markReadCalls, [{ sourceId: 'src-unread-1', id: 'emp-a', lastUnreadAt: t1 }], 'foreground activation of loaded employee detail must markRead once');
  assert.equal(snap.libraryItems.find(x => x.id === 'emp-a').humanUnreadCount, 0, 'marked employee unread count must clear locally');
  assert.equal(snap.libraryItems.find(x => x.id === 'emp-b').humanUnreadCount, 5, 'background emp-b must keep unread count untouched');

  // Entering employee directory sidebar triggers refreshUnread({}) (no background polling)
  ctrl.setSidebarSection('library');
  await new Promise(r => setTimeout(r, 15));
  assert.equal(refreshUnreadCalls.length, 2, 'entering employee directory must call refreshUnread({})');

  // Repeated syncVisibleReceipts while already visible + repeated directoryChanged must NOT loop markRead or refreshUnread
  ctrl.syncVisibleReceipts();
  for (const fn of toolSubs) fn({ type: 'library.directoryChanged', sourceId: 'src-unread-1' });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(refreshUnreadCalls.length, 2, 'already-visible syncVisibleReceipts must not spam refreshUnread');
  assert.equal(markReadCalls.length, 1, 'already-read watermark must not loop markRead');

  // Failure on emp-b must NOT trigger a POST retry loop on the same view
  failNextMarkRead = true;
  await ctrl.selectLibrarySession('emp-b');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(markReadCalls.length, 2);
  assert.deepEqual(markReadCalls[1], { sourceId: 'src-unread-1', id: 'emp-b', lastUnreadAt: t2 });
  await ctrl.loadLibraryDetail({ silent: true });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(markReadCalls.length, 2, 'failed markRead must NOT loop POST on the same view');

  // Strictly newer lastUnreadAt arriving for active visible emp-b triggers ONE new markRead
  employees.get('emp-b').humanUnreadCount = 6;
  employees.get('emp-b').lastUnreadAt = t3;
  for (const fn of toolSubs) fn({ type: 'library.directoryChanged', sourceId: 'src-unread-1' });
  await new Promise(r => setTimeout(r, 25));
  assert.equal(markReadCalls.length, 3);
  assert.deepEqual(markReadCalls[2], { sourceId: 'src-unread-1', id: 'emp-b', lastUnreadAt: t3 });
  assert.equal(snap.libraryItems.find(x => x.id === 'emp-b').humanUnreadCount, 0);

  // Employee with 0 unread / null lastUnreadAt never triggers markRead
  await ctrl.selectLibrarySession('emp-c');
  await new Promise(r => setTimeout(r, 15));
  assert.equal(markReadCalls.length, 3, 'employee with no unread must never call markRead');

  // Confirm no background polling timer fires refreshUnread when hidden
  visible = false;
  ctrl.syncVisibleReceipts();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(refreshUnreadCalls.length, 2, 'background must have zero unread polling');
  ctrl.destroy();
});


test('collaboration flows: flows-model parity with backend templates, snapping, Bezier routing, tidy layout, and run canvas projection', () => {
  const flowsModel = require('../renderer/flows-model.js');
  const backendTemplates = require('../src/flows/templates.cjs');

  const graph = {
    title: '强 Review 开发流程',
    brief: '双席并行开发后由独立临时会话评审，打回最多三轮。',
    owner: 'r_owner',
    roles: [
      { id: 'r_owner', name: '豹冲', kind: 'employee', occupancy: 'exclusive', employee: { sourceId: 'local', id: 'emp-baochong', name: '豹冲' } },
      { id: 'r_dev1', name: '主实现', kind: 'session', occupancy: 'shared', providerId: 'codex', model: 'gpt-5.4' },
      { id: 'r_dev2', name: '协作者', kind: 'binding', occupancy: 'exclusive', occupancyNote: '启动时选择员工' },
      { id: 'r_rev', name: '独立评审', kind: 'freshSession', occupancy: 'shared', modelHint: '随意的 gemini 模型' }
    ],
    groups: [
      { id: 'g_loop', title: '最多循环三次', brief: '最多打回三轮', x: 260, y: 70, width: 640, height: 260 }
    ],
    nodes: [
      { id: 'n_start', kind: 'start', title: '开始', x: 40, y: 160, executors: [] },
      { id: 'n_dev', kind: 'task', title: '功能开发', brief: '双席并行实现', x: 290, y: 120, groupId: 'g_loop', executors: ['r_dev1', 'r_dev2'] },
      { id: 'n_rev', kind: 'task', title: '代码 Review', brief: '独立临时会话审查', x: 630, y: 120, groupId: 'g_loop', executors: ['r_rev'] },
      { id: 'n_end', kind: 'end', title: '交付', x: 960, y: 160, executors: [] }
    ],
    edges: [
      { id: 'e1', from: 'n_start', to: 'n_dev', label: '同步派发' },
      { id: 'e2', from: 'n_dev', to: 'n_rev', label: '合并结果' },
      { id: 'e3', from: 'n_rev', to: 'n_dev', label: '不通过打回 · 最多三次' },
      { id: 'e4', from: 'n_rev', to: 'n_end', label: '评审通过' }
    ]
  };

  // Parity with real backend validator & bindingsFor
  const check = flowsModel.validateForPublish(graph);
  assert.equal(check.ok, true);
  assert.doesNotThrow(() => backendTemplates.validateGraph(check.graph, true));
  assert.deepEqual(flowsModel.extractStartRequirements(graph), backendTemplates.bindingsFor(check.graph));

  // Magnetic snapping aligns top edge to neighbor n_dev at y=120 and emits alignment guide
  const snapRes = flowsModel.computeSnapMove({
    movingId: 'n_rev',
    rawX: 625,
    rawY: 123,
    w: 256,
    h: 140,
    graph,
    snap: true
  });
  assert.equal(snapRes.y, 120, 'should magnetically align top edge with n_dev at y=120');
  assert.ok(snapRes.guides.some(g => g.axis === 'y' && g.pos === 120));

  // Forward edge vs curved dashed back-edge
  const fwd = flowsModel.computeEdgeGeometry(graph.nodes[1], graph.nodes[2]);
  const back = flowsModel.computeEdgeGeometry(graph.nodes[2], graph.nodes[1]);
  assert.equal(fwd.isBack, false);
  assert.equal(back.isBack, true);
  assert.ok(back.ly > fwd.ly, 'back-edge label must sweep below forward edge without overlap');

  // Auto-tidy layout keeps all nodes aligned on grid
  const tidied = flowsModel.tidyFlowLayout(graph);
  for (const n of tidied.nodes) {
    assert.equal(n.x % flowsModel.GRID_SIZE, 0);
    assert.equal(n.y % flowsModel.GRID_SIZE, 0);
  }

  // Run canvas projection: illuminates working node, dims idle, tracks per-seat state & locks terminal timer
  const t0 = 1_700_000_000_000;
  const liveRun = {
    id: 'run-1',
    state: 'running',
    graph,
    createdAt: t0,
    finishedAt: null,
    visits: [
      {
        id: 'v1',
        nodeId: 'n_dev',
        viaEdgeId: 'e1',
        round: 2,
        state: 'running',
        seats: [
          { seatId: 's1', roleId: 'r_dev1', roleName: '主实现', state: 'completed', startedAt: t0, finishedAt: t0 + 18000, conversation: { kind: 'session', id: 'sess-1' } },
          { seatId: 's2', roleId: 'r_dev2', roleName: '协作者', state: 'running', startedAt: t0 + 2000, finishedAt: null, conversation: { kind: 'employee', id: 'emp-05' } }
        ]
      }
    ],
    reports: [{ id: 'rep-1', text: '主实现已交卷，协作者收尾中。', createdAt: t0 + 19000 }],
    interventions: [{ id: 'int-1', text: '请补齐暗色主题截图', delivered: true, createdAt: t0 + 21000 }]
  };

  const proj = flowsModel.projectRunCanvasState(liveRun, t0 + 42000);
  assert.equal(proj.nodeStates.n_start, 'completed');
  assert.equal(proj.nodeStates.n_dev, 'working');
  assert.equal(proj.nodeStates.n_rev, 'idle');
  assert.equal(proj.nodeStates.n_end, 'idle');
  assert.equal(proj.activeEdgeIds.has('e1'), true);
  assert.equal(proj.groupLoopCounts.g_loop, 2);
  assert.equal(proj.seatStatesByNode.n_dev.r_dev1.state, 'completed');
  assert.equal(proj.seatStatesByNode.n_dev.r_dev2.state, 'working');
  assert.equal(proj.elapsedText, '00:42');
  assert.deepEqual(proj.timeline.map(x => x.kind), ['report', 'intervene']);

  // Terminal run locks elapsed duration at finishedAt
  const doneRun = { ...liveRun, state: 'completed', finishedAt: t0 + 65000 };
  assert.equal(flowsModel.projectRunCanvasState(doneRun, t0 + 999000).elapsedText, '01:05');
});

test('collaboration flows controller: empty draft, conflict preservation, offline honesty, start/intervene/stop, and flows.changed', async () => {
  const { SessionStore } = require('../src/core/store.cjs');
  const { Coordinator } = require('../src/flows/coordinator.cjs');

  const store = new SessionStore(':memory:');
  const toolSubs = [];
  const driver = {
    async submitOwner() { return { handle: { pending: true } }; },
    async inspectOwner() { return { state: 'running' }; },
    async submitSeat() { return { handle: { pending: true } }; },
    async inspectSeat() { return { state: 'running' }; }
  };
  const coord = new Coordinator({
    db: store.db,
    driver,
    changed: ev => { for (const fn of toolSubs) fn(ev); },
    pollMs: 60000
  });

  let offline = false;
  const mockTools = [
    { name: 'flows.list' }, { name: 'flows.get' }, { name: 'flows.save' },
    { name: 'flows.publish' }, { name: 'flows.start' }, { name: 'flows.runs' },
    { name: 'flows.run' }, { name: 'flows.intervene' }, { name: 'flows.stop' }
  ];

  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, adapter: 'chat' }] }; },
      async check() { return { ok: true, value: { ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [], next: null } }; },
      async get() { return { ok: false, error: { code: 'notFound', message: 'not found' } }; },
      async create() { return { ok: false, error: { code: 'unsupported', message: 'no' } }; },
      async send() { return { ok: false, error: { code: 'unsupported', message: 'no' } }; },
      onChange() { return () => {}; }
    },
    tools: {
      async list() { return { ok: true, value: { tools: mockTools } }; },
      async call({ name, input }) {
        if (offline) return { ok: false, error: { code: 'internal', message: '桌面服务离线' } };
        try {
          let value;
          if (name === 'flows.list') value = coord.listTemplates(input);
          else if (name === 'flows.get') value = coord.getTemplate(input);
          else if (name === 'flows.save') value = coord.saveTemplate(input, 'ui');
          else if (name === 'flows.publish') value = coord.publishTemplate(input);
          else if (name === 'flows.start') value = coord.start(input);
          else if (name === 'flows.runs') value = coord.runs(input);
          else if (name === 'flows.run') value = coord.run(input);
          else if (name === 'flows.intervene') value = coord.intervene(input);
          else if (name === 'flows.stop') value = coord.stop(input);
          else return { ok: false, error: { code: 'unsupported', message: 'unsupported' } };
          return { ok: true, value };
        } catch (err) {
          return { ok: false, error: { code: err.code || 'internal', message: err.message } };
        }
      },
      onEvent(fn) {
        toolSubs.push(fn);
        return () => {
          const i = toolSubs.indexOf(fn);
          if (i >= 0) toolSubs.splice(i, 1);
        };
      }
    }
  };

  let snap = null;
  const ctrl = createDeskController({
    bridge,
    onStateChange: s => { snap = s; },
    isVisible: () => true
  });

  try {
    await ctrl.init();
    assert.equal(snap.hasFlowsFeature, true);

    // 1. Open flows tab & save an empty draft cleanly
    ctrl.openFlowsTab();
    assert.equal(snap.view, 'flows');
    ctrl.createBlankFlowTemplate();
    const emptySave = await ctrl.saveFlowTemplate();
    assert.equal(emptySave.ok, true);
    assert.equal(snap.flowsDraftDirty, false);
    assert.equal(snap.flowsDraftRevision, 1);

    // 2. Concurrent external update -> conflict MUST preserve unsaved user draft!
    coord.saveTemplate({
      id: snap.flowsActiveTemplateId,
      expectedRevision: 1,
      graph: { ...snap.flowsDraftGraph, title: '远端并发修改' }
    }, 'agent');
    ctrl.updateFlowDraft(g => {
      g.title = '我的未保存草稿标题';
      g.owner = 'r_owner';
      g.roles = [
        { id: 'r_owner', name: '豹冲', kind: 'employee', occupancy: 'exclusive', employee: { sourceId: 'local', id: 'emp-baochong', name: '豹冲' } },
        { id: 'r_dyn', name: '动态开发', kind: 'binding', occupancy: 'exclusive' }
      ];
      g.nodes = [
        { id: 'n_start', kind: 'start', title: '开始', x: 40, y: 120, executors: [] },
        { id: 'n_task', kind: 'task', title: '功能实现', x: 300, y: 120, executors: ['r_dyn'] }
      ];
      g.edges = [{ id: 'e1', from: 'n_start', to: 'n_task', label: '开始实现' }];
    });
    const conflictRes = await ctrl.saveFlowTemplate();
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.error.code, 'flowConflict');
    assert.equal(snap.flowsConflict, true);
    assert.equal(snap.flowsDraftGraph.title, '我的未保存草稿标题', 'conflict must NEVER overwrite unsaved local draft');

    // Reload after conflict, apply valid graph, save & publish
    await ctrl.reloadFlowTemplateAfterConflict();
    assert.equal(snap.flowsConflict, false);
    assert.equal(snap.flowsDraftGraph.title, '远端并发修改');

    ctrl.updateFlowDraft(g => {
      g.title = '线上协作流程';
      g.owner = 'r_owner';
      g.roles = [
        { id: 'r_owner', name: '豹冲', kind: 'employee', occupancy: 'exclusive', employee: { sourceId: 'local', id: 'emp-baochong', name: '豹冲' } },
        { id: 'r_dyn', name: '动态开发', kind: 'binding', occupancy: 'exclusive' }
      ];
      g.nodes = [
        { id: 'n_start', kind: 'start', title: '开始', x: 40, y: 120, executors: [] },
        { id: 'n_task', kind: 'task', title: '功能实现', x: 300, y: 120, executors: ['r_dyn'] }
      ];
      g.edges = [{ id: 'e1', from: 'n_start', to: 'n_task', label: '开始实现' }];
    });

    // 3. Offline honesty: publish must NOT fake published state
    offline = true;
    const offlinePub = await ctrl.publishFlowTemplate();
    assert.equal(offlinePub.ok, false);
    assert.equal(snap.flowsActiveTemplate.publishedId, null);
    offline = false;

    const pubRes = await ctrl.publishFlowTemplate();
    assert.equal(pubRes.ok, true);
    assert.ok(snap.flowsActiveTemplate.publishedId);

    // 4. Start run -> switches to run mode -> intervene -> stop
    const startRes = await ctrl.startFlowRun({
      templateId: snap.flowsActiveTemplateId,
      input: '完成 v2 协作流程',
      bindings: { r_dyn: { sourceId: 'local', id: 'emp-05', name: '运维阿牛' } }
    });
    assert.equal(startRes.ok, true);
    assert.equal(snap.flowsMode, 'run');
    assert.equal(snap.flowsActiveRun.state, 'running');

    const intRes = await ctrl.interveneFlowRun('优先完成动画打磨');
    assert.equal(intRes.ok, true);
    assert.equal(snap.flowsActiveRun.interventions.length, 1);
    assert.equal(snap.flowsActiveRun.reports.length, 0, 'interventions must remain separate from coordinator reports');

    const stopRes = await ctrl.stopFlowRun(snap.flowsActiveRunId);
    assert.equal(stopRes.ok, true);
    assert.equal(snap.flowsActiveRun.state, 'stopped');
  } finally {
    ctrl.destroy();
    coord.close();
    store.close();
  }
});


test('reorderTab moves open tabs cleanly, clamps bounds, preserves activeTabId and MRU return history, and persists new order', async () => {
  const rememberedLayouts = [];
  const publishedSnapshots = [];
  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, adapter: 'chat' }] }; },
      async check() { return { ok: true, value: { ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [], next: null } }; },
      async get() { return { ok: false, error: { code: 'notFound', message: 'not found' } }; },
      async create() { return { ok: false, error: { code: 'unsupported', message: 'no' } }; },
      async send() { return { ok: false, error: { code: 'unsupported', message: 'no' } }; },
      onChange() { return () => {}; }
    },
    workspace: {
      async publish(payload) { publishedSnapshots.push(structuredClone(payload)); return { ok: true, value: { applied: true } }; },
      async rememberLayout(payload) { rememberedLayouts.push(structuredClone(payload)); return { ok: true, value: { saved: true } }; },
      async restoreLayout() { return { ok: true, value: null }; }
    },
    tools: {
      async list() { return { ok: true, value: { tools: [{ name: 'plugins.list' }, { name: 'settings.models.get' }, { name: 'usage.read' }] } }; },
      async call() { return { ok: true, value: { plugins: [] } }; },
      onEvent() { return () => {}; }
    }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; }, layoutDebounceMs: 0 });
  try {
    await ctrl.init();
    ctrl.openProviders();
    ctrl.openSettingsTab();
    ctrl.openUsageTab();
    assert.deepEqual(snap.tabs.map(t => t.id), ['workbench', 'providers', 'settings', 'usage']);
    assert.equal(snap.activeTabId, 'usage');

    // Reorder usage (index 3) to index 1
    assert.equal(ctrl.reorderTab('usage', 1), true);
    assert.deepEqual(snap.tabs.map(t => t.id), ['workbench', 'usage', 'providers', 'settings']);
    assert.equal(snap.activeTabId, 'usage');

    // Out-of-bounds clamps cleanly; moving to same index is a no-op
    assert.equal(ctrl.reorderTab('workbench', 99), true);
    assert.deepEqual(snap.tabs.map(t => t.id), ['usage', 'providers', 'settings', 'workbench']);
    assert.equal(ctrl.reorderTab('workbench', 3), false);

    // Persisted layout and workspace publish reflect exact new tab order
    const lastLayout = rememberedLayouts.at(-1);
    assert.deepEqual(lastLayout.tabs.map(t => t.id), ['usage', 'providers', 'settings', 'workbench']);
    assert.deepEqual(publishedSnapshots.at(-1).tabs.map(t => t.id), ['usage', 'providers', 'settings', 'workbench']);

    // Closing active tab still respects MRU return history (back to settings, not arbitrary index)
    await ctrl.closeTab('usage');
    assert.equal(snap.activeTabId, 'settings');
  } finally {
    ctrl.destroy();
  }
});


test('instant-clear composer: clicking send clears input immediately, shows in-bubble sending status, allows immediate follow-up, and restores draft only on explicit rejection', async () => {
  const talkDeferred = [];
  const sendDeferred = [];
  const defer = () => {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
  };

  const bridge = {
    version: 1,
    providers: {
      async list() { return { ok: true, value: [{ id: 'codex', name: 'Codex', found: true, adapter: 'chat' }] }; },
      async check() { return { ok: true, value: { ready: true } }; }
    },
    sessions: {
      async list() { return { ok: true, value: { items: [{ id: 's-fast', providerId: 'codex', title: '极速会话', updatedAt: Date.now() }], next: null } }; },
      async get() { return { ok: true, value: { session: { id: 's-fast', providerId: 'codex', title: '极速会话', updatedAt: Date.now() }, turns: [], nextBeforeSeq: null } }; },
      async create() { return { ok: false, error: { code: 'unsupported', message: 'no' } }; },
      send(payload) {
        const d = defer();
        sendDeferred.push({ payload, ...d });
        return d.promise;
      },
      onChange() { return () => {}; }
    },
    library: {
      async list() { return { ok: true, value: { source: { connected: true, label: '本地' }, items: [{ id: 'emp-fast', title: '豹冲', providerId: 'agy', updatedAt: Date.now() }], next: null } }; },
      async get() { return { ok: true, value: { session: { id: 'emp-fast', title: '豹冲', providerId: 'agy' }, messages: [], nextBefore: null } }; },
      async status() { return { ok: true, value: { online: true, canSend: true, reason: '' } }; },
      talk(payload) {
        const d = defer();
        talkDeferred.push({ payload, ...d });
        return d.promise;
      }
    }
  };

  let snap = null;
  const ctrl = createDeskController({ bridge, onStateChange: s => { snap = s; } });
  try {
    await ctrl.init();

    // 1. Employee chat: clicking Send immediately clears draft AND creates an in-bubble 'sending' receipt before backend resolves
    await ctrl.selectLibrarySession('emp-fast');
    ctrl.setLibraryDraft('emp-fast', '第一条立即发出');
    const p1 = ctrl.talkToLibraryWorker('emp-fast');
    assert.equal(snap.activeLibraryDraft, '', 'employee composer must clear immediately before backend responds');
    assert.equal(snap.activeLibraryReceipts.length, 1);
    assert.equal(snap.activeLibraryReceipts[0].status, 'sending', 'bubble must display sending state while in flight');
    assert.equal(snap.activeLibraryReceipts[0].text, '第一条立即发出');

    // User can immediately type and send a second message without waiting for the first backend response!
    ctrl.setLibraryDraft('emp-fast', '第二条连发不等待');
    assert.equal(snap.canTalkActiveLibrary, true, 'composer must stay unlocked for immediate follow-up');
    const p2 = ctrl.talkToLibraryWorker('emp-fast');
    assert.equal(snap.activeLibraryDraft, '');
    assert.equal(snap.activeLibraryReceipts.length, 2);
    assert.equal(snap.activeLibraryReceipts[1].status, 'sending');

    // Resolve first as accepted, reject second explicitly -> first updates cleanly, second removes bubble & restores draft!
    talkDeferred[0].resolve({ ok: true, value: { operationId: talkDeferred[0].payload.operationId, status: 'accepted', requestId: 'req-1' } });
    talkDeferred[1].resolve({ ok: false, error: { code: 'chatTextUpstreamLimit', message: '超长被拒' } });
    await Promise.all([p1, p2]);
    assert.equal(snap.activeLibraryReceipts.length, 1, 'explicitly rejected sending bubble must be removed');
    assert.equal(snap.activeLibraryReceipts[0].status, 'accepted');
    assert.equal(snap.activeLibraryDraft, '第二条连发不等待', 'explicitly rejected message must restore into empty composer');

    // 2. Ordinary session: clicking Send immediately clears draft AND shows optimistic 'sending' turn bubble
    await ctrl.selectSession('s-fast');
    ctrl.setDraft('s-fast', '普通会话秒清输入框');
    const sp = ctrl.sendMessage('s-fast');
    assert.equal(snap.activeDraft, '', 'ordinary composer must clear immediately before kernel responds');
    assert.equal(snap.turns.length, 1);
    assert.equal(snap.turns[0].state, 'sending', 'ordinary chat bubble must show sending status immediately');
    assert.equal(snap.turns[0].prompt, '普通会话秒清输入框');
    sendDeferred[0].resolve({ ok: true, value: { operationId: sendDeferred[0].payload.operationId } });
    await sp;
  } finally {
    ctrl.destroy();
  }
});


test('buildInterleavedMessageSegments preserves exact authored inline image positions and groups consecutive images without dumping at bottom', () => {
  const id1 = '11111111-1111-4111-8111-111111111111';
  const id2 = '22222222-2222-4222-8222-222222222222';
  const id3 = '33333333-3333-4333-8333-333333333333';
  const text = '编辑画布：\n\n运行实况：\n\n### 完成范围';
  const atts = [
    { id: id1, name: 'edit.png', mimeType: 'image/png', size: 120, url: 'oxdesk://app/chat-image/' + id1, afterLine: 1 },
    { id: id2, name: 'run.png', mimeType: 'image/png', size: 140, url: 'oxdesk://app/chat-image/' + id2, afterLine: 3 }
  ];

  const segs = fmt.buildInterleavedMessageSegments(text, atts);
  assert.deepEqual(
    segs.map(s => s.kind === 'text' ? ['text', s.text] : ['attachments', s.attachments.map(a => a.id)]),
    [
      ['text', '编辑画布：'],
      ['attachments', [id1]],
      ['text', '运行实况：'],
      ['attachments', [id2]],
      ['text', '### 完成范围']
    ]
  );

  // Consecutive images with only blank lines between them group cleanly into one attachment grid
  const grouped = fmt.buildInterleavedMessageSegments('开场\n\n结尾', [
    { id: id1, name: 'a.png', mimeType: 'image/png', size: 10, url: 'oxdesk://app/chat-image/' + id1, afterLine: 1 },
    { id: id2, name: 'b.png', mimeType: 'image/png', size: 10, url: 'oxdesk://app/chat-image/' + id2, afterLine: 2 },
    { id: id3, name: 'tail.png', mimeType: 'image/png', size: 10, url: 'oxdesk://app/chat-image/' + id3 }
  ]);
  assert.deepEqual(
    grouped.map(s => s.kind === 'text' ? ['text', s.text] : ['attachments', s.attachments.map(a => a.id)]),
    [
      ['text', '开场'],
      ['attachments', [id1, id2]],
      ['text', '结尾'],
      ['attachments', [id3]]
    ]
  );
});
