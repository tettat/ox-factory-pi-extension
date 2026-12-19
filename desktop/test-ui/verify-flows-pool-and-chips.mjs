// Real headless Chromium verification for compact approval chips + Flows left-rail reusable pool & model/effort/hint controls.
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
  for (const p of candidates) {
    if (fsSync.existsSync(p)) return p;
  }
  throw new Error('未找到本地 Chrome / Edge 浏览器。');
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
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}/index.html` };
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
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ox-flows-pool-qa-'));
  const proc = spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Chrome 启动超时: ' + stderr)), 15000);
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', code => { clearTimeout(timer); reject(new Error('Chrome 提前退出: ' + code)); });
  });
  const port = new URL(wsUrl).port;
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
  const cdp = new CDPClient((targets.find(t => t.type === 'page') || targets[0]).webSocketDebuggerUrl);
  await cdp.connect();
  return {
    cdp,
    async dispose() {
      try { cdp.close(); } catch {}
      try { proc.kill(); } catch {}
      await new Promise(r => setTimeout(r, 250));
      try { await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }); } catch {}
    }
  };
}

function buildMockPreload() {
  return `(() => {
    let rules = [
      { key: 'links.open', label: '打开本机链接或系统应用', updatedAt: 7 },
      { key: 'employees.history', label: '本机工具请求', updatedAt: 6 },
      { key: 'plugins.enable', label: '启用插件', updatedAt: 5 },
      { key: 'sessions.create', label: '本机工具请求', updatedAt: 4 },
      { key: 'projects.get', label: '本机工具请求', updatedAt: 3 }
    ];
    let savedTemplate = {
      id: 'tpl_1',
      title: '演示协作流程',
      revision: 1,
      publishedId: null,
      hasUnpublishedChanges: true,
      graph: {
        title: '演示协作流程',
        brief: '多节点复用验证',
        owner: null,
        roles: [],
        groups: [],
        nodes: [
          { id: 'n_start', kind: 'start', title: '开始', x: 40, y: 140, executors: [] },
          { id: 'n_dev', kind: 'task', title: '开发节点', x: 280, y: 140, executors: [] },
          { id: 'n_fix', kind: 'task', title: '修复节点', x: 580, y: 140, executors: [] }
        ],
        edges: [
          { id: 'e1', from: 'n_start', to: 'n_dev' },
          { id: 'e2', from: 'n_dev', to: 'n_fix' }
        ]
      }
    };
    window.__qa = { savedGraphs: [], revokedKeys: [] };
    window.oxDesktop = {
      version: 1,
      providers: {
        list: async () => ({
          ok: true,
          value: [
            { id: 'codex', name: 'Codex', found: true, adapter: 'chat' },
            { id: 'claude', name: 'Claude Code', found: true, adapter: 'chat' }
          ]
        }),
        check: async () => ({ ok: true, value: [] }),
        models: async ({ id }) => {
          if (id === 'codex') {
            return {
              ok: true,
              value: {
                defaultModel: 'gpt-5.4',
                effortLevels: ['low', 'medium', 'high', 'xhigh'],
                allowCustom: true,
                items: [
                  { id: 'gpt-5.4', label: 'GPT-5.4', effortLevels: ['medium', 'high', 'xhigh'], defaultEffort: 'high' },
                  { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', effortLevels: ['low', 'medium'], defaultEffort: 'medium' }
                ]
              }
            };
          }
          return { ok: true, value: { items: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }], allowCustom: true } };
        }
      },
      sessions: {
        list: async () => ({ ok: true, value: { items: [], next: null } }),
        get: async () => ({ ok: false, error: { code: 'notFound', message: 'not found' } }),
        create: async () => ({ ok: true, value: { id: 's1', providerId: 'codex', title: '新会话', updatedAt: Date.now() } }),
        send: async () => ({ ok: true, value: { accepted: true } }),
        onChange: () => () => {}
      },
      approvals: {
        onRequest: () => () => {},
        reply: async () => ({ ok: true, value: { ok: true, rules } }),
        rules: async () => ({ ok: true, value: { rules } }),
        revoke: async ({ key }) => {
          window.__qa.revokedKeys.push(key);
          rules = key === '*' ? [] : rules.filter(r => r.key !== key);
          return { ok: true, value: { rules } };
        }
      },
      tools: {
        list: async () => ({
          ok: true,
          value: {
            tools: [
              { name: 'flows.list' },
              { name: 'flows.get' },
              { name: 'flows.save' },
              { name: 'flows.publish' },
              { name: 'flows.runs' },
              { name: 'settings.models.get' }
            ]
          }
        }),
        call: async ({ name, input }) => {
          if (name === 'flows.list') return { ok: true, value: { items: [savedTemplate] } };
          if (name === 'flows.get') return { ok: true, value: savedTemplate };
          if (name === 'flows.runs') {
            const first = input.cursor ? 10 : 20 + (window.__qa.added || 0);
            const items = Array.from({ length: 10 }, (_, i) => ({
              id: 'r' + (first - i), seq: first - i, state: 'completed'
            }));
            return { ok: true, value: { items, nextCursor: input.cursor ? null : 'older' } };
          }
          if (name === 'flows.run') return { ok: true, value: {
            id: input.id, state: 'completed', graph: savedTemplate.graph,
            reports: Array.from({ length: 30 }, (_, i) => ({ id: String(i), text: input.id + ' report ' + i }))
          } };
          if (name === 'flows.save') {
            window.__qa.savedGraphs.push(JSON.parse(JSON.stringify(input.graph)));
            savedTemplate = { ...savedTemplate, revision: savedTemplate.revision + 1, title: input.graph.title || savedTemplate.title, graph: input.graph };
            return { ok: true, value: savedTemplate };
          }
          if (name === 'settings.models.get') return { ok: true, value: { session: null, title: null, image: null } };
          return { ok: true, value: {} };
        },
        onEvent: fn => { window.__qa.emit = fn; return () => {}; }
      }
    };
  })();`;
}

async function waitFor(cdp, expr, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await cdp.eval(expr);
    if (val) return val;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('等待超时: ' + expr);
}

const { server, url } = await startStaticServer();
const chrome = await launchChrome();
const consoleErrors = [];
const pageExceptions = [];

try {
  const { cdp } = chrome;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 860, deviceScaleFactor: 1, mobile: false });
  cdp.on('Runtime.consoleAPICalled', ev => {
    if (ev.type === 'error') consoleErrors.push(ev.args.map(a => a.value || a.description).join(' '));
  });
  cdp.on('Runtime.exceptionThrown', ev => pageExceptions.push(ev.exceptionDetails?.text || 'exception'));

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: buildMockPreload() });
  await cdp.send('Page.navigate', { url });
  await new Promise(r => setTimeout(r, 700));

  // 1. Settings -> compact approval chips (zero '本机工具请求' spam!)
  await cdp.eval(`document.getElementById('nav-settings-btn').click()`);
  await waitFor(cdp, `!document.getElementById('view-settings').hidden && !document.getElementById('settings-approvals-section').hidden`);
  const chips = await cdp.eval(`Array.from(document.querySelectorAll('#settings-approvals-list .approval-rule-chip-text')).map(n => n.textContent)`);
  assert.deepEqual(chips, ['打开本机链接', '读取员工历史', '启用插件', '新建普通会话', '查看项目详情']);
  assert.equal(chips.includes('本机工具请求'), false);

  // Revoke one chip via × button
  await cdp.eval(`document.querySelectorAll('#settings-approvals-list .approval-rule-chip-remove')[1].click()`);
  await waitFor(cdp, `document.querySelectorAll('#settings-approvals-list .approval-rule-chip').length === 4`);
  assert.deepEqual(await cdp.eval(`window.__qa.revokedKeys`), ['employees.history']);

  // 2. Open Flows -> left rail pool visible, create 动态员工 A & 会话 A
  await cdp.eval(`document.getElementById('nav-flows-btn').click()`);
  await waitFor(cdp, `!document.getElementById('view-flows').hidden && !document.getElementById('flows-pool-panel').hidden`);

  await cdp.eval(`document.getElementById('flows-pool-add-binding-btn').click()`);
  await waitFor(cdp, `document.querySelectorAll('#flows-pool-bindings-list .flows-pool-item').length === 1`);

  await cdp.eval(`document.getElementById('flows-pool-add-session-btn').click()`);
  await waitFor(cdp, `document.querySelectorAll('#flows-pool-sessions-list .flows-pool-item').length === 1 && !document.getElementById('flows-inspector').hidden`);

  // Configure 会话 A with Codex + gpt-5.4 + xhigh + separate text hint
  await cdp.eval(`(() => {
    const sels = document.querySelectorAll('#flows-inspector-body .flows-model-controls select');
    sels[0].value = 'codex';
    sels[0].dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(cdp, `document.querySelectorAll('#flows-inspector-body .flows-model-controls select').length === 3`);
  await cdp.eval(`(() => {
    const sels = document.querySelectorAll('#flows-inspector-body .flows-model-controls select');
    sels[1].value = 'gpt-5.4';
    sels[1].dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await cdp.eval(`(() => {
    const sels = document.querySelectorAll('#flows-inspector-body .flows-model-controls select');
    sels[2].value = 'xhigh';
    sels[2].dispatchEvent(new Event('change', { bubbles: true }));
    const hint = document.querySelector('#flows-inspector-body .flows-model-controls input');
    hint.value = '偏工程稳健风格';
    hint.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);

  // 3. Assign the SAME 动态员工 A & 会话 A to BOTH 开发节点 and 修复节点!
  const assignBothToNode = async nodeTitle => {
    await cdp.eval(`(() => {
      const nodes = Array.from(document.querySelectorAll('#flows-nodes-layer .flows-node-card'));
      const hit = nodes.find(n => n.textContent.includes(${JSON.stringify(nodeTitle)}));
      hit.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
      hit.click();
    })()`);
    await waitFor(cdp, `document.getElementById('flows-inspector-title').textContent === '节点配置'`);
    // Pick 动态员工 A
    await cdp.eval(`(() => {
      const sel = document.querySelector('#flows-inspector-body .flows-exec-picker-box select');
      const opt = Array.from(sel.options).find(o => o.textContent.includes('动态员工 A'));
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    // Pick 会话 A
    await cdp.eval(`(() => {
      const sel = document.querySelector('#flows-inspector-body .flows-exec-picker-box select');
      const opt = Array.from(sel.options).find(o => o.textContent.includes('会话 A'));
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  };

  await assignBothToNode('开发节点');
  await assignBothToNode('修复节点');

  // Verify left rail shows "2 节点" for both 动态员工 A and 会话 A!
  const poolBadges = await cdp.eval(`({
    binding: document.querySelector('#flows-pool-bindings-list .flows-pool-item-count').textContent,
    session: document.querySelector('#flows-pool-sessions-list .flows-pool-item-count').textContent,
    sessionMeta: document.querySelector('#flows-pool-sessions-list .flows-pool-item-meta').textContent
  })`);
  assert.equal(poolBadges.binding, '2 节点');
  assert.equal(poolBadges.session, '2 节点');
  assert.ok(poolBadges.sessionMeta.includes('gpt-5.4') && poolBadges.sessionMeta.includes('超高') && poolBadges.sessionMeta.includes('偏工程稳健风格'));

  // Save and verify both nodes reference the EXACT SAME role IDs!
  await cdp.eval(`document.getElementById('flows-save-btn').click()`);
  await waitFor(cdp, `window.__qa.savedGraphs.length === 1`);
  const g = await cdp.eval(`window.__qa.savedGraphs[0]`);
  const nDev = g.nodes.find(n => n.id === 'n_dev');
  const nFix = g.nodes.find(n => n.id === 'n_fix');
  assert.deepEqual(nDev.executors, nFix.executors, 'both nodes must share the exact same dynamic employee & persistent session role IDs');
  assert.equal(nDev.executors.length, 2);
  const sessRole = g.roles.find(r => r.kind === 'session');
  assert.equal(sessRole.providerId, 'codex');
  assert.equal(sessRole.model, 'gpt-5.4');
  assert.equal(sessRole.effort, 'xhigh');
  assert.equal(sessRole.modelHint, '偏工程稳健风格');

  await cdp.eval("document.getElementById('flows-mode-run-btn').click()");
  await waitFor(cdp, "document.querySelectorAll('.flows-run-chip').length === 10");
  await cdp.eval(`
    window.row = document.getElementById('flows-run-tabs-row');
    window.feed = document.getElementById('flows-report-feed');
    row.scrollTop = row.scrollHeight;
    row.querySelector('.flows-run-more').click();
  `);
  await waitFor(cdp, "row.querySelectorAll('.flows-run-chip').length === 20");
  await cdp.eval(`
    row.scrollTop = row.scrollHeight;
    window.oldTop = row.scrollTop;
    row.querySelector('[data-run-id="r1"]').click();
  `);
  await waitFor(cdp, "feed.textContent.includes('r1 report')");
  assert.ok(await cdp.eval('oldTop > 0 && row.scrollTop === oldTop && !row.querySelector(".flows-run-more")'));
  await cdp.eval(`
    feed.scrollTop = 30;
    window.__qa.added = 1;
    window.__qa.emit({type:'flows.changed'});
  `);
  await waitFor(cdp, "row.querySelectorAll('.flows-run-chip').length === 21");
  assert.ok(await cdp.eval(`row.scrollTop > oldTop && feed.scrollTop === 30 &&
    row.querySelector('[aria-selected="true"]').dataset.runId === 'r1' &&
    row.querySelector('[data-run-id="r1"]').getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom + 1`));

  assert.deepEqual(consoleErrors, [], 'zero console errors expected');
  assert.deepEqual(pageExceptions, [], 'zero page exceptions expected');
  console.log('VERIFY_FLOWS_POOL_AND_CHIPS_OK');
} finally {
  await chrome.dispose();
  server.close();
}
