// Real headless Chromium + production CSP verification for Codex account transfer UI
// (existing ordinary Codex sessions + Codex employees).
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
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ox-codex-transfer-qa-'));
  const proc = spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,840',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
    let buf = '';
    proc.stderr.on('data', chunk => {
      buf += chunk.toString('utf8');
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', code => {
      clearTimeout(timer);
      reject(new Error('Chrome exited early: ' + code));
    });
  });

  const targets = await fetch(wsUrl.replace(/^ws:\/\//, 'http://').replace(/\/devtools\/browser\/.*$/, '/json/list')).then(r => r.json());
  const pageTarget = targets.find(t => t.type === 'page') || targets[0];
  return { proc, userDataDir, pageWsUrl: pageTarget.webSocketDebuggerUrl };
}

const PRELOAD_MOCK_SCRIPT = `
(() => {
  const ok = value => ({ ok: true, value });
  let defaultId = 'personal';
  const profiles = [
    { id: 'personal', label: '个人主号' },
    { id: 'work', label: '工作副号' },
    { id: 'backup', label: '备用号' }
  ];

  const calls = {
    binding: [],
    switch: [],
    setDefault: [],
    profileQuota: [],
    sessionSend: 0,
    libraryTalk: 0
  };
  window.__calls = calls;

  const sessions = new Map([
    ['s-codex', {
      id: 's-codex',
      providerId: 'codex',
      title: 'Codex 普通会话',
      model: 'gpt-5.4',
      effort: 'medium',
      codexAccount: 'personal',
      updatedAt: Date.now() - 4000
    }],
    ['s-claude', {
      id: 's-claude',
      providerId: 'claude',
      title: 'Claude 普通会话',
      model: 'claude-sonnet',
      updatedAt: Date.now() - 8000
    }]
  ]);

  const employees = new Map([
    ['emp-codex', {
      id: 'emp-codex',
      title: '豹拉',
      providerId: 'codex',
      model: 'gpt-5.4',
      modelSource: 'worker',
      updatedAt: Date.now() - 2000
    }],
    ['emp-agy', {
      id: 'emp-agy',
      title: '豹冲',
      providerId: 'agy',
      model: 'gemini-2.5-pro',
      modelSource: 'worker',
      updatedAt: Date.now() - 6000
    }]
  ]);

  const sessionBindingState = {
    accountId: 'personal',
    expected: 'exp_s_1',
    canSwitch: true
  };
  let empBindingLoads = 0;
  let empSwitchAttempts = 0;
  const empBindingState = {
    accountId: 'personal',
    expected: 'exp_e_1',
    canSwitch: false,
    reason: '员工正在执行任务，请稍后再切'
  };

  window.oxDesktop = {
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
      list: async () => ok({ items: [...sessions.values()] }),
      get: async ({ id }) => ok({
        session: sessions.get(id),
        turns: [{ seq: 1, state: 'completed', prompt: '保留的历史提问', answer: '保留的历史回复', createdAt: Date.now() - 3000, finishedAt: Date.now() - 2500 }]
      }),
      create: async payload => ok({ id: 's-new', providerId: payload.providerId, title: payload.title || '新会话', updatedAt: Date.now() }),
      configure: async ({ id, model, effort }) => {
        const s = sessions.get(id);
        const next = { ...s, model: model ?? s.model, effort: effort ?? s.effort };
        sessions.set(id, next);
        return ok(next);
      },
      send: async () => {
        calls.sessionSend++;
        return ok({});
      },
      onChange: () => () => {}
    },
    library: {
      list: async () => ok({
        items: [...employees.values()],
        source: { connected: true, id: 'src-local', label: '本机工厂' }
      }),
      get: async ({ id }) => ok({
        session: employees.get(id),
        messages: [
          { id: 'm1', role: 'user', text: '员工历史对话', createdAt: Date.now() - 2500 },
          { id: 'm2', role: 'assistant', text: '员工历史答复', createdAt: Date.now() - 2000 }
        ]
      }),
      status: async ({ id }) => ok({
        online: true,
        canSend: true,
        backend: employees.get(id)?.providerId || 'unknown'
      }),
      talk: async () => {
        calls.libraryTalk++;
        return ok({});
      }
    },
    accounts: {
      profiles: async () => ok({ items: profiles.map(p => ({ ...p })), defaultId }),
      setDefault: async ({ id }) => {
        calls.setDefault.push(id);
        defaultId = id;
        return ok({ items: profiles.map(p => ({ ...p })), defaultId });
      },
      profileQuota: async ({ id }) => {
        calls.profileQuota.push(id);
        if (id === 'work') {
          return ok({
            state: 'available',
            windows: [
              { label: '5 小时', remaining: 94, resetAt: Date.now() + 3600000 },
              { label: '每周', remaining: 88, resetAt: null }
            ]
          });
        }
        return ok({
          state: 'available',
          windows: [{ label: '5 小时', remaining: 2, resetAt: Date.now() + 1800000 }]
        });
      },
      binding: async payload => {
        calls.binding.push(payload);
        if (payload.kind === 'session' && payload.id === 's-codex') {
          return ok({
            accountId: sessionBindingState.accountId,
            expected: sessionBindingState.expected,
            canSwitch: sessionBindingState.canSwitch,
            items: profiles.map(p => ({ ...p }))
          });
        }
        if (payload.kind === 'employee' && payload.id === 'emp-codex') {
          empBindingLoads++;
          if (empBindingLoads >= 2) {
            empBindingState.canSwitch = true;
            empBindingState.reason = '';
            empBindingState.expected = 'exp_e_2';
          }
          return ok({
            accountId: empBindingState.accountId,
            expected: empBindingState.expected,
            canSwitch: empBindingState.canSwitch,
            ...(empBindingState.reason ? { reason: empBindingState.reason } : {}),
            items: profiles.map(p => ({ ...p }))
          });
        }
        return { ok: false, error: { code: 'notFound', message: '未找到绑定' } };
      },
      switch: async payload => {
        calls.switch.push(payload);
        if (payload.kind === 'session' && payload.id === 's-codex') {
          sessionBindingState.accountId = payload.accountId;
          sessionBindingState.expected = 'exp_s_2';
          const s = sessions.get('s-codex');
          sessions.set('s-codex', { ...s, codexAccount: payload.accountId });
          return ok({
            accountId: sessionBindingState.accountId,
            expected: sessionBindingState.expected,
            canSwitch: true,
            items: profiles.map(p => ({ ...p }))
          });
        }
        if (payload.kind === 'employee' && payload.id === 'emp-codex') {
          empSwitchAttempts++;
          if (empSwitchAttempts === 1) {
            return { ok: false, error: { code: 'busy', message: '员工刚刚收到新任务，请稍后再试' } };
          }
          empBindingState.accountId = payload.accountId;
          empBindingState.expected = 'exp_e_3';
          empBindingState.canSwitch = true;
          empBindingState.reason = '';
          return ok({
            accountId: empBindingState.accountId,
            expected: empBindingState.expected,
            canSwitch: true,
            items: profiles.map(p => ({ ...p }))
          });
        }
        return { ok: false, error: { code: 'invalid', message: '不支持切换' } };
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
          const val = (${expr})();
          if (val) return resolve(val);
        } catch (err) {
          return reject(err);
        }
        if (Date.now() > end) return reject(new Error(${JSON.stringify('Timeout: ' + desc)}));
        setTimeout(tick, 40);
      };
      tick();
    })
  `);
}

async function main() {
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
      if (p.type === 'error') {
        consoleErrors.push((p.args || []).map(a => a.value || a.description || '').join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', p => {
      pageErrors.push(p.exceptionDetails?.text || JSON.stringify(p.exceptionDetails));
    });
    cdp.on('Log.entryAdded', p => {
      if (p.entry?.level === 'error') {
        consoleErrors.push(p.entry.text || JSON.stringify(p.entry));
      }
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PRELOAD_MOCK_SCRIPT });
    await cdp.send('Page.navigate', { url });

    // Wait for sidebar sessions & employees to load
    await waitFor(cdp, `() => document.querySelector('#sessions-list button[data-session-id="s-codex"]') && document.querySelector('#library-list button[data-library-id="emp-codex"]')`, 'sidebar lists rendered');

    // 1. Open ordinary Codex session -> binding must NOT be queried until popover opens
    await cdp.eval(`document.querySelector('#sessions-list button[data-session-id="s-codex"]').click()`);
    await waitFor(cdp, `() => (document.getElementById('session-title')?.textContent || '').includes('Codex 普通会话') && (document.getElementById('session-meta')?.textContent || '').includes('账号')`, 'codex session rendered');
    const callsBeforeOpen = await cdp.eval(`window.__calls.binding.length`);
    assert.equal(callsBeforeOpen, 0, 'opening session must not eagerly query accounts.binding');

    // Open session settings popover -> triggers on-demand binding({ kind: 'session', id: 's-codex' })
    await cdp.eval(`document.getElementById('session-config-btn').click()`);
    const sessionPopoverLoaded = await waitFor(cdp, `() => {
      const sec = document.getElementById('session-config-account-section');
      const sel = document.getElementById('session-config-account-select');
      const btn = document.getElementById('session-config-account-switch-btn');
      if (!sec || sec.hidden || !sel || sel.options.length < 3) return null;
      return {
        value: sel.value,
        options: [...sel.options].map(o => ({ value: o.value, text: o.textContent })),
        switchDisabled: btn.disabled,
        calls: window.__calls.binding.slice()
      };
    }`, 'session account binding loaded');
    assert.equal(sessionPopoverLoaded.value, 'personal');
    assert.equal(sessionPopoverLoaded.switchDisabled, true, 'switch button stays disabled when current account is selected');
    assert.deepEqual(sessionPopoverLoaded.calls, [{ kind: 'session', id: 's-codex' }]);

    // Select 'work' -> honest pre-switch notice appears & switch button enables
    const afterSelectWork = await cdp.eval(`(() => {
      const sel = document.getElementById('session-config-account-select');
      sel.value = 'work';
      sel.dispatchEvent(new Event('change'));
      return {
        hintHidden: document.getElementById('session-config-account-transfer-note').hidden,
        hintText: document.getElementById('session-config-account-transfer-note').textContent,
        switchDisabled: document.getElementById('session-config-account-switch-btn').disabled
      };
    })()`);
    assert.equal(afterSelectWork.hintHidden, false);
    assert.ok(afterSelectWork.hintText.includes('用新账号开启底层线程'));
    assert.ok(afterSelectWork.hintText.includes('最近公开对话'));
    assert.ok(afterSelectWork.hintText.includes('不会重发'));
    assert.ok(afterSelectWork.hintText.includes('不改全局默认'));
    assert.ok(afterSelectWork.hintText.includes('不保证复制完整历史'));
    assert.equal(afterSelectWork.switchDisabled, false);

    // On-demand quota check for selected candidate 'work'
    await cdp.eval(`document.getElementById('session-config-account-quota-btn').click()`);
    const sessionQuota = await waitFor(cdp, `() => {
      const q = document.getElementById('session-config-account-quota-note');
      if (!q || q.hidden || !q.textContent.includes('94%')) return null;
      return { text: q.textContent, calls: window.__calls.profileQuota.slice() };
    }`, 'session candidate quota displayed');
    assert.ok(sessionQuota.text.includes('94%'));
    assert.ok(sessionQuota.text.includes('88%'));
    assert.ok(sessionQuota.calls.includes('work'));

    // Click switch -> verify exact payload, UI update, intact history, zero setDefault/send
    await cdp.eval(`document.getElementById('session-config-account-switch-btn').click()`);
    const afterSessionSwitch = await waitFor(cdp, `() => {
      const notice = document.getElementById('session-config-account-notice');
      if (!notice || notice.hidden || !notice.textContent.includes('工作副号')) return null;
      return {
        notice: notice.textContent,
        meta: document.getElementById('session-meta')?.textContent || '',
        messagesText: document.getElementById('turns-list')?.textContent || '',
        switchCalls: window.__calls.switch.slice(),
        setDefaultCalls: window.__calls.setDefault.slice(),
        sessionSend: window.__calls.sessionSend
      };
    }`, 'session account switched');
    assert.deepEqual(afterSessionSwitch.switchCalls[0], {
      kind: 'session',
      id: 's-codex',
      accountId: 'work',
      expected: 'exp_s_1'
    });
    assert.ok(afterSessionSwitch.notice.includes('下一条消息生效'));
    assert.ok(afterSessionSwitch.meta.includes('账号 工作副号'));
    assert.ok(afterSessionSwitch.messagesText.includes('保留的历史回复'));
    assert.deepEqual(afterSessionSwitch.setDefaultCalls, []);
    assert.equal(afterSessionSwitch.sessionSend, 0);

    // 2. Non-Codex ordinary session ('s-claude') must NEVER show account switch section
    await cdp.eval(`document.querySelector('#sessions-list button[data-session-id="s-claude"]').click()`);
    const claudeCheck = await waitFor(cdp, `() => {
      const title = document.getElementById('session-title')?.textContent || '';
      if (!title.includes('Claude')) return null;
      return {
        wrapHidden: document.getElementById('session-config-wrap').hidden,
        acctHidden: document.getElementById('session-config-account-section').hidden,
        bindingCount: window.__calls.binding.length
      };
    }`, 'claude session rendered');
    assert.equal(claudeCheck.acctHidden, true);
    assert.equal(claudeCheck.bindingCount, 1);

    // 3. Codex employee ('emp-codex') -> pill visible, on-demand binding, canSwitch=false, busy error, then success
    await cdp.eval(`document.querySelector('#library-list button[data-library-id="emp-codex"]').click()`);
    const empReady = await waitFor(cdp, `() => {
      const title = document.getElementById('library-title')?.textContent || '';
      const wrap = document.getElementById('library-account-switch-wrap');
      if (!title.includes('豹拉') || !wrap || wrap.hidden) return null;
      return {
        pillText: document.getElementById('library-account-pill-label')?.textContent || '',
        bindingCount: window.__calls.binding.length
      };
    }`, 'codex employee pill rendered');
    assert.equal(empReady.bindingCount, 1, 'opening employee must not eagerly query binding');

    // Open employee account popover -> 1st load returns canSwitch:false + reason
    await cdp.eval(`document.getElementById('library-account-pill').click()`);
    const empBlocked = await waitFor(cdp, `() => {
      const reason = document.getElementById('library-account-reason');
      const sel = document.getElementById('library-account-select');
      if (!reason || reason.hidden || !sel || sel.options.length < 3) return null;
      sel.value = 'work';
      sel.dispatchEvent(new Event('change'));
      return {
        reasonText: reason.textContent,
        switchDisabled: document.getElementById('library-account-switch-btn').disabled,
        lastBinding: window.__calls.binding.at(-1)
      };
    }`, 'employee canSwitch=false rendered');
    assert.deepEqual(empBlocked.lastBinding, { kind: 'employee', id: 'emp-codex' });
    assert.ok(empBlocked.reasonText.includes('员工正在执行任务'));
    assert.equal(empBlocked.switchDisabled, true);

    // Refresh binding -> 2nd load returns canSwitch:true with expected 'exp_e_2'
    await cdp.eval(`document.getElementById('library-account-refresh-btn').click()`);
    await waitFor(cdp, `() => {
      const reason = document.getElementById('library-account-reason');
      const btn = document.getElementById('library-account-switch-btn');
      return reason && reason.hidden && btn && !btn.disabled;
    }`, 'employee binding refreshed to canSwitch=true');

    // Attempt switch -> mock returns busy error -> must show error and NEVER auto-retry
    await cdp.eval(`document.getElementById('library-account-switch-btn').click()`);
    const empBusy = await waitFor(cdp, `() => {
      const err = document.getElementById('library-account-error');
      if (!err || err.hidden) return null;
      return {
        errText: err.textContent,
        switchCount: window.__calls.switch.length
      };
    }`, 'employee busy error rendered');
    assert.ok(empBusy.errText.includes('请稍后再试'));
    assert.equal(empBusy.switchCount, 2, 'must not auto-retry after busy error');

    // Manually click switch again -> succeeds, updates pill label, notice, zero setDefault/libraryTalk
    await cdp.eval(`document.getElementById('library-account-switch-btn').click()`);
    const empSwitched = await waitFor(cdp, `() => {
      const notice = document.getElementById('library-account-notice');
      if (!notice || notice.hidden || !notice.textContent.includes('工作副号')) return null;
      return {
        notice: notice.textContent,
        pillText: document.getElementById('library-account-pill-label')?.textContent || '',
        empMessagesText: document.getElementById('library-messages-list')?.textContent || '',
        lastSwitch: window.__calls.switch.at(-1),
        setDefaultCalls: window.__calls.setDefault.slice(),
        libraryTalk: window.__calls.libraryTalk
      };
    }`, 'employee account switched');
    assert.deepEqual(empSwitched.lastSwitch, {
      kind: 'employee',
      id: 'emp-codex',
      accountId: 'work',
      expected: 'exp_e_2'
    });
    assert.equal(empSwitched.pillText, '账号 · 工作副号');
    assert.ok(empSwitched.empMessagesText.includes('员工历史答复'));
    assert.deepEqual(empSwitched.setDefaultCalls, []);
    assert.equal(empSwitched.libraryTalk, 0);

    // 4. Non-Codex employee ('emp-agy') hides account pill completely
    await cdp.eval(`document.querySelector('#library-list button[data-library-id="emp-agy"]').click()`);
    const agyHidden = await waitFor(cdp, `() => {
      const title = document.getElementById('library-title')?.textContent || '';
      const wrap = document.getElementById('library-account-switch-wrap');
      if (!title.includes('豹冲') || !wrap) return null;
      return {
        wrapHidden: wrap.hidden,
        popHidden: document.getElementById('library-account-switch-popover').hidden
      };
    }`, 'non-codex employee hides account switch');
    assert.equal(agyHidden.wrapHidden, true);
    assert.equal(agyHidden.popHidden, true);

    // 5. Settings copy must not mislead with '已有绑定会话不换号'
    await cdp.eval(`document.getElementById('nav-settings-btn').click()`);
    const settingsHint = await waitFor(cdp, `() => {
      const el = document.getElementById('settings-codex-profiles-hint');
      return el && el.textContent ? el.textContent : null;
    }`, 'settings codex hint rendered');
    assert.equal(settingsHint.includes('已有绑定会话不换号'), false, 'must remove misleading copy');
    assert.ok(settingsHint.includes('可在各自设置中手动切号'));

    assert.deepEqual(consoleErrors, [], 'zero console errors under production CSP');
    assert.deepEqual(pageErrors, [], 'zero uncaught page errors under production CSP');
    console.log('verify-codex-transfer: PASS (real Chromium + production CSP)');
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

main().catch(err => {
  console.error(err);
  process.exit(1);
});
