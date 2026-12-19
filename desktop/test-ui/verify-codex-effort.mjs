// Real headless Chromium rendered fixture acceptance for Codex model + reasoning effort (create & open session configure + in-place error recovery).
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
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error('Page eval error: ' + JSON.stringify(res.exceptionDetails));
    }
    return res.result ? res.result.value : undefined;
  }
  close() {
    this.ws.close();
  }
}

async function launchChrome() {
  const browserPath = findBrowser();
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ox-codex-cfg-qa-'));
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
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', code => {
      clearTimeout(timer);
      reject(new Error('Chrome 提前退出: ' + code + ' ' + stderr));
    });
  });

  const port = new URL(wsUrl).port;
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
  const pageTarget = targets.find(t => t.type === 'page') || targets[0];
  const cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  return {
    cdp,
    async dispose() {
      try { cdp.close(); } catch { /* ignore */ }
      try { proc.kill(); } catch { /* ignore */ }
      await new Promise(r => setTimeout(r, 250));
      try { await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }); } catch { /* ignore */ }
    }
  };
}

function buildMockPreloadScript() {
  return `(() => {
    const now = Date.now();
    const sessions = new Map([
      ['sess_astra', {
        id: 'sess_astra',
        providerId: 'codex',
        title: 'Astra 失败会话',
        model: 'gpt-6.2-astra',
        effort: 'xhigh',
        updatedAt: now - 1000
      }],
      ['sess_effort_err', {
        id: 'sess_effort_err',
        providerId: 'codex',
        title: '深度报错会话',
        model: 'gpt-5.4-mini',
        effort: 'xhigh',
        updatedAt: now - 2000
      }]
    ]);
    const turns = new Map([
      ['sess_astra', [
        {
          seq: 1,
          operationId: 'op_hist_1',
          state: 'completed',
          prompt: '先前的历史问题',
          answer: '先前的历史回答（改模型后必须完整保留）',
          error: null,
          createdAt: now - 5000,
          finishedAt: now - 4000
        },
        {
          seq: 2,
          operationId: 'op_fail_astra',
          state: 'failed',
          prompt: '帮我继续分析这个 bug',
          answer: null,
          error: { code: 'codexModelUnavailable', message: '当前 Codex 账号不能使用这个模型。请在此会话切换模型后再发送。' },
          createdAt: now - 2000,
          finishedAt: now - 1500
        }
      ]],
      ['sess_effort_err', [
        {
          seq: 1,
          operationId: 'op_fail_effort',
          state: 'failed',
          prompt: '再试一次',
          answer: null,
          error: { code: 'codexEffortUnavailable', message: '这个模型不支持所选思考深度。请选择其他档位或跟随默认。' },
          createdAt: now - 2500,
          finishedAt: now - 2000
        }
      ]]
    ]);
    let nextId = 1;
    window.__qa = {
      createCalls: [],
      sendCalls: [],
      configureCalls: [],
      failNextConfigure: null
    };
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
          return {
            ok: true,
            value: {
              allowCustom: true,
              items: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }]
            }
          };
        }
      },
      sessions: {
        list: async () => ({ ok: true, value: { items: [...sessions.values()], next: null } }),
        get: async ({ id }) => {
          const s = sessions.get(id);
          if (!s) return { ok: false, error: { code: 'notFound', message: '会话不存在' } };
          return { ok: true, value: { session: { ...s }, turns: turns.get(id) || [], nextBeforeSeq: null } };
        },
        create: async payload => {
          window.__qa.createCalls.push({ ...payload });
          const id = 'sess_new_' + (nextId++);
          const created = {
            id,
            providerId: payload.providerId,
            title: payload.title,
            model: Object.prototype.hasOwnProperty.call(payload, 'model') ? payload.model : null,
            effort: Object.prototype.hasOwnProperty.call(payload, 'effort') ? payload.effort : null,
            updatedAt: Date.now()
          };
          sessions.set(id, created);
          turns.set(id, []);
          return { ok: true, value: { ...created } };
        },
        send: async payload => {
          window.__qa.sendCalls.push({ ...payload });
          const list = turns.get(payload.sessionId) || [];
          list.push({
            seq: list.length + 1,
            operationId: payload.operationId,
            state: 'completed',
            prompt: payload.text,
            answer: '已收到测试消息',
            error: null,
            createdAt: Date.now(),
            finishedAt: Date.now()
          });
          turns.set(payload.sessionId, list);
          return { ok: true, value: { accepted: true, operationId: payload.operationId } };
        },
        configure: async payload => {
          window.__qa.configureCalls.push({ ...payload });
          if (window.__qa.failNextConfigure) {
            const msg = window.__qa.failNextConfigure;
            window.__qa.failNextConfigure = null;
            return { ok: false, error: { code: 'invalid', message: msg } };
          }
          const prev = sessions.get(payload.id);
          const next = {
            ...prev,
            ...(Object.prototype.hasOwnProperty.call(payload, 'model') ? { model: payload.model } : {}),
            ...(Object.prototype.hasOwnProperty.call(payload, 'effort') ? { effort: payload.effort } : {}),
            updatedAt: Date.now()
          };
          sessions.set(payload.id, next);
          return { ok: true, value: { ...next } };
        },
        setEffort: async ({ id, effort }) => window.oxDesktop.sessions.configure({ id, effort }),
        onChange: () => () => {}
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
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  cdp.on('Runtime.consoleAPICalled', ev => {
    if (ev.type === 'error') consoleErrors.push(ev.args.map(a => a.value || a.description).join(' '));
  });
  cdp.on('Runtime.exceptionThrown', ev => {
    pageExceptions.push(ev.exceptionDetails?.text || 'exception');
  });

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: buildMockPreloadScript() });
  await cdp.send('Page.navigate', { url });
  await new Promise(r => setTimeout(r, 700));

  // 1. Open failed gpt-6.2-astra session from sidebar -> verify in-place recovery button (no banner spam)
  await cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('.session-item-btn'));
    const hit = btns.find(b => b.textContent.includes('Astra 失败会话'));
    hit.click();
  })()`);
  await waitFor(cdp, `!document.getElementById('view-session').hidden && document.querySelectorAll('#turns-list .turn-item').length === 2`);

  const astraView = await cdp.eval(`({
    bannerHidden: document.getElementById('session-context-banner').hidden,
    cfgBtnText: document.getElementById('session-config-btn-label').textContent,
    jumpBtns: Array.from(document.querySelectorAll('#turns-list [data-action="open-session-config"]')).map(b => b.textContent),
    badges: Array.from(document.querySelectorAll('#turns-list .badge')).map(b => b.textContent)
  })`);
  assert.equal(astraView.bannerHidden, true, 'must not spam top context banner for codexModelUnavailable');
  assert.equal(astraView.cfgBtnText, 'gpt-6.2-astra · 超高');
  assert.deepEqual(astraView.jumpBtns, ['切换模型']);
  assert.ok(astraView.badges.includes('模型不可用'));

  // 2. Click in-place 「切换模型」 button on failed turn -> opens popover directly
  await cdp.eval(`document.querySelector('#turns-list [data-action="open-session-config"]').click()`);
  await waitFor(cdp, `!document.getElementById('session-config-popover').hidden && document.getElementById('session-config-model-select').options.length >= 4`);

  const popInitial = await cdp.eval(`(() => {
    const ms = document.getElementById('session-config-model-select');
    const es = document.getElementById('session-config-effort-select');
    return {
      modelVal: ms.value,
      modelOpts: Array.from(ms.options).map(o => ({ value: o.value, text: o.textContent })),
      effortVal: es.value,
      effortOpts: Array.from(es.options).map(o => o.value)
    };
  })()`);
  assert.equal(popInitial.modelVal, 'gpt-6.2-astra');
  assert.ok(popInitial.modelOpts.some(o => o.value === 'gpt-6.2-astra' && o.text.includes('当前')), 'out-of-catalog model must be marked as current');
  assert.ok(popInitial.modelOpts.some(o => o.value === '' && o.text.includes('跟随默认')));
  assert.equal(popInitial.effortVal, 'xhigh');

  // 3. Switch model to gpt-5.4-mini inside popover -> effort options narrow & stale xhigh clears!
  await cdp.eval(`(() => {
    const ms = document.getElementById('session-config-model-select');
    ms.value = 'gpt-5.4-mini';
    ms.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const afterMini = await cdp.eval(`(() => {
    const es = document.getElementById('session-config-effort-select');
    return {
      effortVal: es.value,
      effortOpts: Array.from(es.options).map(o => ({ value: o.value, text: o.textContent }))
    };
  })()`);
  assert.deepEqual(afterMini.effortOpts.map(o => o.value), ['', 'low', 'medium']);
  assert.equal(afterMini.effortVal, '', 'switching to gpt-5.4-mini must clear invalid xhigh');

  // 4. Pick medium and click Apply -> ONE sessions.configure call, zero auto-resend, history intact!
  await cdp.eval(`(() => {
    const es = document.getElementById('session-config-effort-select');
    es.value = 'medium';
    es.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('session-config-save-btn').click();
  })()`);
  await waitFor(cdp, `document.getElementById('session-config-popover').hidden && window.__qa.configureCalls.length === 1`);

  const afterSave = await cdp.eval(`({
    configureCalls: window.__qa.configureCalls,
    sendCalls: window.__qa.sendCalls,
    turnsCount: document.querySelectorAll('#turns-list .turn-item').length,
    pillText: document.getElementById('session-config-btn-label').textContent,
    meta: document.getElementById('session-meta').textContent
  })`);
  assert.equal(afterSave.configureCalls.length, 1);
  assert.deepEqual(afterSave.configureCalls[0], { id: 'sess_astra', model: 'gpt-5.4-mini', effort: 'medium' });
  assert.equal(afterSave.sendCalls.length, 0, 'configuring session must never auto-resend');
  assert.equal(afterSave.turnsCount, 2, 'session history must remain intact');
  assert.equal(afterSave.pillText, 'gpt-5.4-mini · 中');
  assert.ok(afterSave.meta.includes('gpt-5.4-mini') && afterSave.meta.includes('深度 中'));

  // 5. Re-open popover and trigger configure failure -> popover stays open, visible inline error, summary intact
  await cdp.eval(`document.getElementById('session-config-btn').click()`);
  await waitFor(cdp, `!document.getElementById('session-config-popover').hidden`);
  await cdp.eval(`(() => {
    window.__qa.failNextConfigure = '账号暂不可用该配置';
    const ms = document.getElementById('session-config-model-select');
    ms.value = 'gpt-5.4';
    ms.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('session-config-save-btn').click();
  })()`);
  await waitFor(cdp, `!document.getElementById('session-config-error').hidden`);
  const errPop = await cdp.eval(`({
    open: !document.getElementById('session-config-popover').hidden,
    errText: document.getElementById('session-config-error').textContent,
    pillText: document.getElementById('session-config-btn-label').textContent
  })`);
  assert.equal(errPop.open, true);
  assert.equal(errPop.errText, '账号暂不可用该配置');
  assert.equal(errPop.pillText, 'gpt-5.4-mini · 中');
  await cdp.eval(`document.getElementById('session-config-cancel-btn').click()`);

  // 6. Open codexEffortUnavailable session -> verify 「调整思考深度」 in-place jump
  await cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('.session-item-btn'));
    const hit = btns.find(b => b.textContent.includes('深度报错会话'));
    hit.click();
  })()`);
  await waitFor(cdp, `document.getElementById('session-title').textContent === '深度报错会话'`);
  const effortJump = await cdp.eval(`Array.from(document.querySelectorAll('#turns-list [data-action="open-session-config"]')).map(b => b.textContent)`);
  assert.deepEqual(effortJump, ['调整思考深度']);
  await cdp.eval(`document.querySelector('#turns-list [data-action="open-session-config"]').click()`);
  await waitFor(cdp, `!document.getElementById('session-config-popover').hidden`);
  await cdp.eval(`document.getElementById('session-config-close-btn').click()`);

  // 7. Create a new Codex session with explicit effort + send immediately, then verify Claude hides config
  await cdp.eval(`document.getElementById('new-session-btn').click()`);
  await cdp.eval(`document.getElementById('new-menu-session-btn').click()`);
  await waitFor(cdp, `document.getElementById('create-dialog').open && !document.getElementById('create-effort-group').hidden`);
  await cdp.eval(`(() => {
    const ms = document.getElementById('create-model-select');
    ms.value = 'gpt-5.4';
    ms.dispatchEvent(new Event('change', { bubbles: true }));
    const es = document.getElementById('create-effort-select');
    es.value = 'high';
    es.dispatchEvent(new Event('change', { bubbles: true }));
    const ti = document.getElementById('create-title-input');
    ti.value = '新建 Codex 验收';
    ti.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('create-submit-btn').click();
  })()`);
  await waitFor(cdp, `!document.getElementById('create-dialog').open && document.getElementById('session-title').textContent === '新建 Codex 验收'`);
  await cdp.eval(`(() => {
    const inp = document.getElementById('composer-input');
    inp.value = '测试新会话立即发送';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('composer-send').click();
  })()`);
  await waitFor(cdp, `window.__qa.sendCalls.length === 1`);
  assert.deepEqual(await cdp.eval(`window.__qa.createCalls[0]`), {
    providerId: 'codex',
    title: '新建 Codex 验收',
    model: 'gpt-5.4',
    effort: 'high'
  });

  // Create Claude session -> config control must be hidden
  await cdp.eval(`document.getElementById('new-session-btn').click()`);
  await cdp.eval(`document.getElementById('new-menu-session-btn').click()`);
  await waitFor(cdp, `document.getElementById('create-dialog').open`);
  await cdp.eval(`(() => {
    const ps = document.getElementById('create-provider-select');
    ps.value = 'claude';
    ps.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('create-submit-btn').click();
  })()`);
  await waitFor(cdp, `!document.getElementById('create-dialog').open && document.getElementById('session-meta').textContent.includes('Claude Code')`);
  assert.equal(await cdp.eval(`document.getElementById('session-config-wrap').hidden`), true);

  assert.deepEqual(consoleErrors, [], 'zero console errors expected');
  assert.deepEqual(pageExceptions, [], 'zero page exceptions expected');
  console.log('VERIFY_CODEX_CONFIG_CHROMIUM_OK');
} catch (err) {
  try {
    const diag = await chrome.cdp.eval(`({
      title: document.getElementById('session-title')?.textContent,
      popHidden: document.getElementById('session-config-popover')?.hidden,
      modelOpts: Array.from(document.getElementById('session-config-model-select')?.options || []).map(o => o.value + ':' + o.textContent),
      effortOpts: Array.from(document.getElementById('session-config-effort-select')?.options || []).map(o => o.value + ':' + o.textContent),
      errText: document.getElementById('session-config-error')?.textContent
    })`);
    console.error('DIAG:', JSON.stringify({ diag, consoleErrors, pageExceptions }, null, 2));
  } catch {}
  throw err;
} finally {
  await chrome.dispose();
  server.close();
}
