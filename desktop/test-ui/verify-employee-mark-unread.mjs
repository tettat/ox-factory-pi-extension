// Real headless Chromium + production CSP verification for employee list "标为未读 / 标为已读"
// including right-click menu, row action menu, max(real, 1), unread filter/summary, persistence, and factory isolation.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { CSP } = require('../src/host-policy.cjs');

const testUiDir = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(testUiDir, '..');
const rendererDir = path.join(desktopRoot, 'renderer');

const MIME = {
  html: 'text/html; charset=UTF-8',
  js: 'application/javascript; charset=UTF-8',
  css: 'text/css; charset=UTF-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  woff2: 'font/woff2'
};

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  for (const p of candidates) if (fsSync.existsSync(p)) return p;
  throw new Error('未找到本地 Chrome / Edge 浏览器用于无头验收。');
}

async function startStaticServer() {
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/+/, '') || 'index.html';
    const full = path.resolve(rendererDir, pathname);
    if (!full.startsWith(rendererDir + path.sep) || !fsSync.existsSync(full)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = pathname.split('.').at(-1);
    const body = await fs.readFile(full);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store'
    });
    res.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/index.html` };
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        const fns = this.listeners.get(msg.method);
        if (fns) for (const fn of fns) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error('Page eval error: ' + JSON.stringify(res.exceptionDetails));
    return res.result ? res.result.value : undefined;
  }
  close() { this.ws.close(); }
}

async function launchChrome() {
  const browserPath = findBrowser();
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ox-mark-unread-qa-'));
  const proc = spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,820',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
    let buf = '';
    proc.stderr.on('data', chunk => {
      buf += chunk.toString('utf8');
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', code => { clearTimeout(timer); reject(new Error('Chrome exited early: ' + code)); });
  });

  const targets = await fetch(wsUrl.replace(/^ws:\/\//, 'http://').replace(/\/devtools\/browser\/.*$/, '/json/list')).then(r => r.json());
  return { proc, userDataDir, pageWsUrl: (targets.find(t => t.type === 'page') || targets[0]).webSocketDebuggerUrl };
}

const PRELOAD_MOCK_SCRIPT = `
(() => {
  const ok = value => ({ ok: true, value });
  let activeSourceId = 'src-a';
  const sources = {
    'src-a': {
      label: '本机主工厂',
      employees: [
        { id: 'emp-a', title: '豹拉', providerId: 'codex', updatedAt: Date.now() - 2000, humanUnreadCount: 0, lastUnreadAt: null },
        { id: 'emp-b', title: '豹冲', providerId: 'agy', updatedAt: Date.now() - 4000, humanUnreadCount: 0, lastUnreadAt: null },
        { id: 'emp-c', title: '阿牛', providerId: 'claude', updatedAt: Date.now() - 6000, humanUnreadCount: 0, lastUnreadAt: null }
      ]
    },
    'src-b': {
      label: '另一工厂',
      employees: [
        { id: 'emp-a', title: '另一厂豹拉', providerId: 'codex', updatedAt: Date.now() - 1000, humanUnreadCount: 0, lastUnreadAt: null }
      ]
    }
  };
  let toolCb = null;
  const calls = { markRead: [], get: [] };
  window.__calls = calls;
  window.__pushRealUnread = (empId, count) => {
    const emp = sources['src-a'].employees.find(e => e.id === empId);
    if (!emp) return;
    emp.humanUnreadCount = count;
    emp.lastUnreadAt = count > 0 ? Date.now() : null;
    if (toolCb) {
      toolCb({
        type: 'library.directoryChanged',
        sourceId: 'src-a',
        items: [{ ...emp, sourceId: 'src-a', sourceLabel: sources['src-a'].label }]
      });
    }
  };

  window.oxDesktop = {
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
      list: async () => ok({ tools: [] }),
      call: async () => ok({}),
      onEvent: cb => { toolCb = cb; return () => { toolCb = null; }; }
    },
    workspace: {
      restoreLayout: async () => {
        const saved = window.localStorage.getItem('__mock_layout');
        return ok(saved ? JSON.parse(saved) : null);
      },
      rememberLayout: layout => {
        window.localStorage.setItem('__mock_layout', JSON.stringify(layout));
      },
      flushLayout: layout => {
        window.localStorage.setItem('__mock_layout', JSON.stringify(layout));
      }
    },
    library: {
      list: async () => ok({
        items: sources[activeSourceId].employees.map(e => ({ ...e, sourceId: activeSourceId, sourceLabel: sources[activeSourceId].label })),
        source: { connected: true, id: activeSourceId, label: sources[activeSourceId].label }
      }),
      get: async ({ id }) => {
        calls.get.push({ sourceId: activeSourceId, id });
        const e = sources[activeSourceId].employees.find(x => x.id === id) || sources[activeSourceId].employees[0];
        return ok({
          session: { ...e, sourceId: activeSourceId, sourceLabel: sources[activeSourceId].label },
          messages: [{ id: 'm1', role: 'assistant', text: '历史消息', createdAt: Date.now() - 1000 }]
        });
      },
      status: async () => ok({ online: true, canSend: true, backend: 'codex' }),
      refreshUnread: async () => ok({
        items: sources[activeSourceId].employees.map(e => ({ ...e, sourceId: activeSourceId, sourceLabel: sources[activeSourceId].label }))
      }),
      markRead: async payload => {
        calls.markRead.push(payload);
        const emp = sources[payload.sourceId]?.employees.find(e => e.id === payload.id);
        if (emp) { emp.humanUnreadCount = 0; emp.lastUnreadAt = null; }
        return ok({ marked: true });
      },
      chooseSource: async () => {
        activeSourceId = activeSourceId === 'src-a' ? 'src-b' : 'src-a';
        return ok({ changed: true, source: { connected: true, id: activeSourceId, label: sources[activeSourceId].label } });
      }
    }
  };
})();
`;

async function waitFor(cdp, expr, desc) {
  return cdp.eval(`
    new Promise((resolve, reject) => {
      const end = Date.now() + 5000;
      const tick = () => {
        try {
          const v = (${expr})();
          if (v) return resolve(v);
        } catch (e) { return reject(e); }
        if (Date.now() > end) return reject(new Error(${JSON.stringify('Timeout: ' + desc)}));
        setTimeout(tick, 40);
      };
      tick();
    })
  `);
}

export async function verifyEmployeePage(extraPreload = '', scenario = null) {
  const { server, url } = await startStaticServer();
  const { proc, userDataDir, pageWsUrl } = await launchChrome();
  const cdp = new CDPClient(pageWsUrl);
  const consoleErrors = [];
  const pageErrors = [];

  try {
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    cdp.on('Runtime.consoleAPICalled', p => {
      if (p.type === 'error') consoleErrors.push((p.args || []).map(a => a.value || a.description || '').join(' '));
    });
    cdp.on('Runtime.exceptionThrown', p => pageErrors.push(p.exceptionDetails?.text || JSON.stringify(p.exceptionDetails)));
    cdp.on('Log.entryAdded', p => { if (p.entry?.level === 'error') consoleErrors.push(p.entry.text || JSON.stringify(p.entry)); });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PRELOAD_MOCK_SCRIPT + ';' + extraPreload });
    await cdp.send('Page.navigate', { url });

    if (scenario) {
      await scenario(cdp, waitFor);
      assert.deepEqual(consoleErrors, [], 'zero console errors under production CSP');
      assert.deepEqual(pageErrors, [], 'zero uncaught page errors under production CSP');
      return;
    }

    // Switch sidebar to Employees tab and wait for rows
    await waitFor(cdp, `() => document.querySelector('#library-list button[data-library-id="emp-a"]')`, 'employee list rendered');
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);

    // 1. User accidentally clicks into emp-a, then right-clicks emp-a in sidebar and marks unread
    await cdp.eval(`document.querySelector('#library-list button[data-library-id="emp-a"]').click()`);
    await waitFor(cdp, `() => (document.getElementById('library-title')?.textContent || '').includes('豹拉')`, 'emp-a opened');

    await cdp.eval(`(() => {
      const btn = document.querySelector('#library-list button[data-library-id="emp-a"]');
      btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 220 }));
    })()`);
    const markUnreadMenu = await waitFor(cdp, `() => {
      const m = document.getElementById('session-context-menu');
      const item = m && !m.hidden && m.querySelector('button[data-menu-action="mark-unread"]');
      return item ? item.textContent : null;
    }`, 'context menu shows 标为未读');
    assert.equal(markUnreadMenu, '标为未读');

    await cdp.eval(`document.querySelector('#session-context-menu button[data-menu-action="mark-unread"]').click()`);
    const afterMarkA = await waitFor(cdp, `() => {
      const badge = document.querySelector('#library-list li[data-library-id="emp-a"] .unread-badge');
      const tabBadge = document.getElementById('library-unread-badge');
      if (!badge || !tabBadge || tabBadge.hidden) return null;
      return {
        rowBadge: badge.textContent,
        manualAttr: badge.dataset.manualUnread,
        tabBadge: tabBadge.textContent,
        filterText: document.getElementById('library-unread-filter-btn')?.textContent || '',
        markReadCalls: window.__calls.markRead.length
      };
    }`, 'emp-a shows 1 manual unread badge');
    assert.equal(afterMarkA.rowBadge, '1');
    assert.equal(afterMarkA.manualAttr, 'true');
    assert.equal(afterMarkA.tabBadge, '1');
    assert.equal(afterMarkA.filterText, '未读 1');
    assert.equal(afterMarkA.markReadCalls, 0);

    // 2. Use row ⋯ button on emp-b (WITHOUT opening emp-b!) -> mark unread -> active view stays emp-a!
    const getsBeforeB = await cdp.eval(`window.__calls.get.length`);
    await cdp.eval(`document.querySelector('#library-list button[data-library-menu-id="emp-b"]').click()`);
    await waitFor(cdp, `() => document.querySelector('#session-context-menu button[data-menu-action="mark-unread"][data-library-id="emp-b"]')`, 'emp-b menu opened');
    await cdp.eval(`document.querySelector('#session-context-menu button[data-menu-action="mark-unread"]').click()`);
    const afterMarkB = await waitFor(cdp, `() => {
      const badgeB = document.querySelector('#library-list li[data-library-id="emp-b"] .unread-badge');
      const tabBadge = document.getElementById('library-unread-badge');
      if (!badgeB || !tabBadge || tabBadge.textContent !== '2') return null;
      return {
        badgeB: badgeB.textContent,
        activeTitle: document.getElementById('library-title')?.textContent || '',
        getsAfter: window.__calls.get.length
      };
    }`, 'emp-b marked unread without opening');
    assert.equal(afterMarkB.badgeB, '1');
    assert.ok(afterMarkB.activeTitle.includes('豹拉'), 'marking emp-b unread must NOT switch away from emp-a');
    assert.equal(afterMarkB.getsAfter, getsBeforeB, 'marking emp-b unread must NOT open emp-b');

    // 3. Unread-only filter shows only emp-a and emp-b (hiding emp-c)
    await cdp.eval(`document.getElementById('library-unread-filter-btn').click()`);
    const filteredIds = await waitFor(cdp, `() => {
      const ids = [...document.querySelectorAll('#library-list > li')].map(li => li.dataset.libraryId);
      return ids.length === 2 ? ids : null;
    }`, 'unread filter applied');
    assert.deepEqual(filteredIds, ['emp-a', 'emp-b']);

    // 4. Real new messages (2) arrive on emp-b -> max(2, 1) = 2 (NOT 3!), total = 1 + 2 = 3
    await cdp.eval(`window.__pushRealUnread('emp-b', 2)`);
    const afterRealPush = await waitFor(cdp, `() => {
      const badgeB = document.querySelector('#library-list li[data-library-id="emp-b"] .unread-badge');
      const tabBadge = document.getElementById('library-unread-badge');
      if (!badgeB || badgeB.textContent !== '2') return null;
      return { badgeB: badgeB.textContent, tabBadge: tabBadge?.textContent || '' };
    }`, 'max(real, 1) updated');
    assert.equal(afterRealPush.badgeB, '2');
    assert.equal(afterRealPush.tabBadge, '3');

    // 5. Simulate app restart (Page.reload) -> persisted manual unread survives even while emp-a is restored active tab!
    await cdp.eval(`document.getElementById('library-unread-filter-btn').click()`);
    const reloaded = new Promise(resolve => {
      const onLoad = () => {
        cdp.listeners.get('Page.loadEventFired')?.delete(onLoad);
        resolve();
      };
      cdp.on('Page.loadEventFired', onLoad);
    });
    await cdp.send('Page.reload', {});
    await reloaded;
    const afterReload = await waitFor(cdp, `() => {
      const badgeA = document.querySelector('#library-list li[data-library-id="emp-a"] .unread-badge');
      const badgeB = document.querySelector('#library-list li[data-library-id="emp-b"] .unread-badge');
      if (!badgeA || !badgeB) return null;
      return {
        a: badgeA.textContent,
        b: badgeB.textContent,
        activeTitle: document.getElementById('library-title')?.textContent || ''
      };
    }`, 'persisted manual unread restored after reload');
    assert.equal(afterReload.a, '1');
    assert.equal(afterReload.b, '1');
    assert.ok(afterReload.activeTitle.includes('豹拉'));

    // 6. Actively clicking emp-a clears emp-a's manual unread; right-clicking emp-b -> 标为已读 clears emp-b
    await cdp.eval(`document.querySelector('#library-list button[data-library-id="emp-a"]').click()`);
    await waitFor(cdp, `() => !document.querySelector('#library-list li[data-library-id="emp-a"] .unread-badge')`, 'emp-a cleared on active open');

    await cdp.eval(`document.querySelector('#library-list button[data-library-menu-id="emp-b"]').click()`);
    await waitFor(cdp, `() => document.querySelector('#session-context-menu button[data-menu-action="mark-read"][data-library-id="emp-b"]')`, 'emp-b shows 标为已读');
    await cdp.eval(`document.querySelector('#session-context-menu button[data-menu-action="mark-read"]').click()`);
    await waitFor(cdp, `() => !document.querySelector('#library-list li[data-library-id="emp-b"] .unread-badge') && document.getElementById('library-unread-badge').hidden`, 'emp-b cleared via 标为已读');

    // 7. Re-mark emp-a unread in src-a, switch to src-b (same id emp-a) -> zero leaked badge!
    await cdp.eval(`document.querySelector('#library-list button[data-library-menu-id="emp-a"]').click()`);
    await waitFor(cdp, `() => document.querySelector('#session-context-menu button[data-menu-action="mark-unread"]')`, 'mark emp-a unread before source switch');
    await cdp.eval(`document.querySelector('#session-context-menu button[data-menu-action="mark-unread"]').click()`);
    await waitFor(cdp, `() => document.querySelector('#library-list li[data-library-id="emp-a"] .unread-badge')?.textContent === '1'`, 'emp-a badge 1 before switch');

    await cdp.eval(`document.getElementById('library-choose-btn').click()`);
    const afterSwitchB = await waitFor(cdp, `() => {
      const label = document.getElementById('library-source-label')?.textContent || '';
      const row = document.querySelector('#library-list li[data-library-id="emp-a"]');
      if (!label.includes('另一工厂') || !row) return null;
      return {
        label,
        hasBadge: Boolean(row.querySelector('.unread-badge')),
        tabBadgeHidden: document.getElementById('library-unread-badge').hidden
      };
    }`, 'switched to factory B with isolated unread state');
    assert.equal(afterSwitchB.hasBadge, false);
    assert.equal(afterSwitchB.tabBadgeHidden, true);

    assert.deepEqual(consoleErrors, [], 'zero console errors under production CSP');
    assert.deepEqual(pageErrors, [], 'zero uncaught page errors under production CSP');
    console.log('verify-employee-mark-unread: PASS (real Chromium + production CSP)');
  } catch (err) {
    if (consoleErrors.length) console.error('consoleErrors:', consoleErrors);
    if (pageErrors.length) console.error('pageErrors:', pageErrors);
    throw err;
  } finally {
    cdp.close();
    proc.kill();
    server.close();
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) verifyEmployeePage().catch(err => {
  console.error(err);
  process.exit(1);
});
