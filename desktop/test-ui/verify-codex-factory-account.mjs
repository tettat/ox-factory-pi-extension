// Real headless Chromium + production CSP verification for factory-wide Codex account switch
// and per-session / per-employee follow-vs-pin controls.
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
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ox-codex-factory-qa-'));
  const proc = spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,860',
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
    { id: 'team', label: '团队备用号' }
  ];

  const calls = {
    profiles: 0,
    setDefault: [],
    factoryStatus: 0,
    switchFactory: [],
    binding: [],
    switch: [],
    setFollow: []
  };
  window.__calls = calls;

  let factoryRunStage = 0;
  let factoryState = {
    accountId: 'personal',
    expected: 'fexp_1',
    items: profiles.map(p => ({ ...p })),
    running: false,
    applied: 2,
    waiting: 0,
    pinned: 1,
    failed: 0,
    errors: [],
    updatedAt: Date.now() - 5000
  };

  const sessions = new Map([
    ['s-codex', {
      id: 's-codex',
      providerId: 'codex',
      title: 'Codex 普通会话',
      model: 'gpt-5.4',
      effort: 'medium',
      codexAccount: 'personal',
      updatedAt: Date.now() - 3000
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
    }]
  ]);

  let sessionBind = {
    accountId: 'work',
    expected: 'sexp_1',
    canSwitch: true,
    follow: true,
    factoryAccountId: 'work'
  };

  let empBindCalls = 0;
  let empBind = {
    accountId: 'personal',
    expected: 'eexp_1',
    canSwitch: false,
    reason: '员工正在执行任务，暂不可修改账号或跟随策略',
    follow: true,
    factoryAccountId: null
  };

  window.oxDesktop = {
    version: 1,
    providers: {
      list: async () => ok([{ id: 'codex', name: 'Codex', found: true, adapter: 'chat', ok: true }]),
      check: async () => ok({ ok: true }),
      models: async () => ok({
        items: [{ id: 'gpt-5.4', label: 'gpt-5.4', effortLevels: ['low', 'medium', 'high'], defaultEffort: 'medium' }],
        allowCustom: true,
        defaultModel: 'gpt-5.4',
        effortLevels: ['low', 'medium', 'high']
      })
    },
    sessions: {
      list: async () => ok({ items: [...sessions.values()] }),
      get: async ({ id }) => ok({
        session: sessions.get(id),
        turns: [{ seq: 1, state: 'completed', prompt: '历史问题', answer: '历史回答', createdAt: Date.now() - 2500, finishedAt: Date.now() - 2000 }]
      }),
      create: async payload => ok({ id: 's-new', providerId: payload.providerId, title: payload.title || '新会话', updatedAt: Date.now() }),
      configure: async ({ id, model, effort }) => ok({ ...sessions.get(id), model, effort }),
      send: async () => ok({}),
      onChange: () => () => {}
    },
    library: {
      list: async () => ok({
        items: [...employees.values()],
        source: { connected: true, id: 'src-local', label: '本机工厂' }
      }),
      get: async ({ id }) => ok({
        session: employees.get(id),
        messages: [{ id: 'm1', role: 'user', text: '历史记录', createdAt: Date.now() - 2000 }]
      }),
      status: async () => ok({ online: true, canSend: true, backend: 'codex' }),
      talk: async () => ok({})
    },
    accounts: {
      profiles: async () => {
        calls.profiles++;
        return ok({ items: profiles.map(p => ({ ...p })), defaultId });
      },
      setDefault: async ({ id }) => {
        calls.setDefault.push(id);
        defaultId = id;
        return ok({ items: profiles.map(p => ({ ...p })), defaultId });
      },
      profileQuota: async () => ok({
        state: 'available',
        windows: [{ label: '5 小时', remaining: 88, resetAt: Date.now() + 3600000 }]
      }),
      factoryStatus: async () => {
        calls.factoryStatus++;
        if (factoryState.running) {
          factoryRunStage++;
          if (factoryRunStage >= 1) {
            factoryState = {
              ...factoryState,
              expected: 'fexp_3',
              running: false,
              applied: 3,
              waiting: 0,
              pinned: 1,
              failed: 1,
              errors: [{ label: '豹冲', reason: '目标当前离线' }],
              updatedAt: Date.now()
            };
          }
        }
        return ok({ ...factoryState, items: factoryState.items.map(p => ({ ...p })), errors: factoryState.errors.map(e => ({ ...e })) });
      },
      switchFactory: async payload => {
        calls.switchFactory.push(payload);
        defaultId = payload.accountId;
        if (calls.switchFactory.length === 1) {
          factoryRunStage = 0;
          factoryState = {
            accountId: payload.accountId,
            expected: 'fexp_2',
            items: profiles.map(p => ({ ...p })),
            running: true,
            applied: 2,
            waiting: 1,
            pinned: 1,
            failed: 1,
            errors: [{ label: '豹冲', reason: '目标当前离线' }],
            updatedAt: Date.now()
          };
          sessions.set('s-codex', { ...sessions.get('s-codex'), codexAccount: payload.accountId });
          return ok({ ...factoryState });
        }
        // 2nd call: same-target retry succeeds completely
        factoryState = {
          accountId: payload.accountId,
          expected: 'fexp_4',
          items: profiles.map(p => ({ ...p })),
          running: false,
          applied: 4,
          waiting: 0,
          pinned: 1,
          failed: 0,
          errors: [],
          updatedAt: Date.now()
        };
        return ok({ ...factoryState });
      },
      binding: async payload => {
        calls.binding.push(payload);
        if (payload.kind === 'session') {
          return ok({ ...sessionBind, items: profiles.map(p => ({ ...p })) });
        }
        empBindCalls++;
        if (empBindCalls >= 2) {
          empBind = {
            ...empBind,
            expected: 'eexp_2',
            canSwitch: true,
            reason: '',
            follow: false,
            factoryAccountId: null
          };
        }
        return ok({ ...empBind, items: profiles.map(p => ({ ...p })) });
      },
      switch: async payload => {
        calls.switch.push(payload);
        if (payload.kind === 'session') {
          sessionBind = {
            ...sessionBind,
            accountId: payload.accountId,
            expected: payload.expected + ':sw',
            follow: false
          };
          sessions.set('s-codex', { ...sessions.get('s-codex'), codexAccount: payload.accountId });
          return ok({ ...sessionBind, items: profiles.map(p => ({ ...p })) });
        }
        empBind = {
          ...empBind,
          accountId: payload.accountId,
          expected: payload.expected + ':sw',
          follow: false
        };
        return ok({ ...empBind, items: profiles.map(p => ({ ...p })) });
      },
      setFollow: async payload => {
        calls.setFollow.push(payload);
        if (payload.kind === 'session') {
          sessionBind = {
            ...sessionBind,
            expected: payload.expected + ':fl',
            follow: payload.follow,
            accountId: (payload.follow && sessionBind.factoryAccountId) ? sessionBind.factoryAccountId : sessionBind.accountId
          };
          sessions.set('s-codex', { ...sessions.get('s-codex'), codexAccount: sessionBind.accountId });
          return ok({ ...sessionBind, items: profiles.map(p => ({ ...p })) });
        }
        empBind = {
          ...empBind,
          expected: payload.expected + ':fl',
          follow: payload.follow
        };
        return ok({ ...empBind, items: profiles.map(p => ({ ...p })) });
      }
    }
  };
})();
`;

async function waitFor(cdp, expr, desc, timeoutMs = 6000) {
  return cdp.eval(`
    new Promise((resolve, reject) => {
      const end = Date.now() + ${timeoutMs};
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

    // Wait for Settings nav & sidebar lists
    await waitFor(cdp, `() => document.getElementById('nav-settings-btn') && !document.getElementById('nav-settings-btn').hidden`, 'settings nav ready');

    // 1. Open Settings -> verify factory switch panel & distinct default-new-session dropdown
    await cdp.eval(`document.getElementById('nav-settings-btn').click()`);
    const settingsInit = await waitFor(cdp, `() => {
      const panel = document.getElementById('settings-codex-factory-panel');
      const sel = document.getElementById('settings-codex-factory-select');
      const defLabel = document.getElementById('settings-codex-default-label')?.textContent || '';
      if (!panel || panel.hidden || !sel || sel.options.length < 3) return null;
      return {
        currentText: document.getElementById('settings-codex-factory-current')?.textContent || '',
        defLabel,
        defHint: document.getElementById('settings-codex-default-hint')?.textContent || '',
        factoryCalls: window.__calls.factoryStatus,
        switchFactoryCalls: window.__calls.switchFactory.length
      };
    }`, 'settings factory panel rendered');
    assert.ok(settingsInit.currentText.includes('个人主号'));
    assert.equal(settingsInit.defLabel, '新建默认账号');
    assert.ok(settingsInit.defHint.includes('不触发全厂切换'));
    assert.equal(settingsInit.factoryCalls, 1);
    assert.equal(settingsInit.switchFactoryCalls, 0);

    // Changing original default select must ONLY call setDefault, NEVER switchFactory
    await cdp.eval(`(() => {
      const d = document.getElementById('settings-codex-default-select');
      d.value = 'team';
      d.dispatchEvent(new Event('change'));
    })()`);
    await waitFor(cdp, `() => window.__calls.setDefault.includes('team')`, 'setDefault fired');
    assert.equal(await cdp.eval(`window.__calls.switchFactory.length`), 0, 'changing default dropdown must NEVER trigger switchFactory');

    // Selecting 'work' in factory dropdown must NOT fire switchFactory; clicking trigger opens explicit confirm
    const confirmOpened = await cdp.eval(`(() => {
      const s = document.getElementById('settings-codex-factory-select');
      s.value = 'work';
      s.dispatchEvent(new Event('change'));
      const beforeClick = window.__calls.switchFactory.length;
      document.getElementById('settings-codex-factory-trigger-btn').click();
      return {
        beforeClick,
        afterTrigger: window.__calls.switchFactory.length,
        confirmHidden: document.getElementById('settings-codex-factory-confirm').hidden,
        confirmText: document.getElementById('settings-codex-factory-confirm-text').textContent
      };
    })()`);
    assert.equal(confirmOpened.beforeClick, 0);
    assert.equal(confirmOpened.afterTrigger, 0, 'clicking trigger opens confirm, does not fire yet');
    assert.equal(confirmOpened.confirmHidden, false);
    assert.ok(confirmOpened.confirmText.includes('工作副号'));

    // Click confirm -> fires switchFactory({ accountId: 'work', expected: 'fexp_1' }), shows running + stats + failure list, syncs profiles
    await cdp.eval(`document.getElementById('settings-codex-factory-confirm-btn').click()`);
    const runningState = await waitFor(cdp, `() => {
      const badge = document.getElementById('settings-codex-factory-badge')?.textContent || '';
      const errBox = document.getElementById('settings-codex-factory-errors-box');
      if (!badge.includes('推进中') || !errBox || errBox.hidden) return null;
      return {
        badge,
        stats: document.getElementById('settings-codex-factory-stats')?.textContent || '',
        errors: document.getElementById('settings-codex-factory-errors-list')?.textContent || '',
        defaultVal: document.getElementById('settings-codex-default-select')?.value || '',
        switchPayload: window.__calls.switchFactory[0]
      };
    }`, 'factory switch running state displayed');
    assert.deepEqual(runningState.switchPayload, { accountId: 'work', expected: 'fexp_1' });
    assert.ok(runningState.stats.includes('已切换 2'));
    assert.ok(runningState.stats.includes('等待空闲 1'));
    assert.ok(runningState.stats.includes('已固定 1'));
    assert.ok(runningState.stats.includes('失败 1'));
    assert.ok(runningState.errors.includes('豹冲'));
    assert.equal(runningState.defaultVal, 'work', 'profiles default must sync after switchFactory');

    // Manual refresh advances running -> finished (with 1 failure remaining), then explicit Retry resubmits same target 'work'
    await cdp.eval(`document.getElementById('settings-codex-factory-refresh').click()`);
    await waitFor(cdp, `() => {
      const stats = document.getElementById('settings-codex-factory-stats')?.textContent || '';
      const badge = document.getElementById('settings-codex-factory-badge')?.textContent || '';
      return stats.includes('已切换 3') && stats.includes('等待空闲 0') && badge.includes('失败 1');
    }`, 'factory status refreshed to finished with 1 failure');

    await cdp.eval(`document.getElementById('settings-codex-factory-retry-btn').click()`);
    const afterRetry = await waitFor(cdp, `() => {
      const badge = document.getElementById('settings-codex-factory-badge')?.textContent || '';
      const errBox = document.getElementById('settings-codex-factory-errors-box');
      if (!badge.includes('已同步') || !errBox || !errBox.hidden) return null;
      return {
        badge,
        stats: document.getElementById('settings-codex-factory-stats')?.textContent || '',
        retryPayload: window.__calls.switchFactory[1]
      };
    }`, 'same-target retry succeeded');
    assert.deepEqual(afterRetry.retryPayload, { accountId: 'work', expected: 'fexp_3' });
    assert.ok(afterRetry.stats.includes('已切换 4'));
    assert.ok(afterRetry.stats.includes('失败 0'));

    // 2. Ordinary Codex session ('s-codex') -> follow toggle, manual switch auto-pins, re-follow switches back immediately
    await cdp.eval(`document.querySelector('#sessions-list button[data-session-id="s-codex"]').click()`);
    await waitFor(cdp, `() => (document.getElementById('session-title')?.textContent || '').includes('Codex 普通会话')`, 'session opened');
    await cdp.eval(`document.getElementById('session-config-btn').click()`);
    const sessionFollowInit = await waitFor(cdp, `() => {
      const row = document.getElementById('session-config-account-follow-row');
      if (!row || row.hidden) return null;
      return {
        followPressed: document.getElementById('session-config-account-follow-on').getAttribute('aria-pressed'),
        pinPressed: document.getElementById('session-config-account-follow-off').getAttribute('aria-pressed'),
        meta: document.getElementById('session-config-account-follow-meta').textContent
      };
    }`, 'session follow controls rendered');
    assert.equal(sessionFollowInit.followPressed, 'true');
    assert.equal(sessionFollowInit.pinPressed, 'false');
    assert.ok(sessionFollowInit.meta.includes('工作副号'));

    // Manual switch to 'personal' -> auto-pins (follow=false)
    await cdp.eval(`(() => {
      const sel = document.getElementById('session-config-account-select');
      sel.value = 'personal';
      sel.dispatchEvent(new Event('change'));
      document.getElementById('session-config-account-switch-btn').click();
    })()`);
    const afterManualPin = await waitFor(cdp, `() => {
      const pinPressed = document.getElementById('session-config-account-follow-off').getAttribute('aria-pressed');
      if (pinPressed !== 'true') return null;
      return {
        followPressed: document.getElementById('session-config-account-follow-on').getAttribute('aria-pressed'),
        meta: document.getElementById('session-config-account-follow-meta').textContent,
        sessionMeta: document.getElementById('session-meta').textContent
      };
    }`, 'manual switch auto-pinned session');
    assert.equal(afterManualPin.followPressed, 'false');
    assert.ok(afterManualPin.meta.includes('不随全厂'));
    assert.ok(afterManualPin.sessionMeta.includes('账号 个人主号'));

    // Click '跟随全厂' -> calls setFollow(true), immediately switches idle session back to 'work'
    await cdp.eval(`document.getElementById('session-config-account-follow-on').click()`);
    const afterReFollow = await waitFor(cdp, `() => {
      const followPressed = document.getElementById('session-config-account-follow-on').getAttribute('aria-pressed');
      const sessionMeta = document.getElementById('session-meta')?.textContent || '';
      if (followPressed !== 'true' || !sessionMeta.includes('账号 工作副号')) return null;
      return {
        sessionMeta,
        setFollowPayload: window.__calls.setFollow.at(-1)
      };
    }`, 'session re-follow synced immediately');
    assert.deepEqual(afterReFollow.setFollowPayload, {
      kind: 'session',
      id: 's-codex',
      expected: 'sexp_1:sw',
      follow: true
    });

    // 3. Codex employee ('emp-codex') -> disabled while busy, enabled after refresh, policy-only update when factoryAccountId=null
    await cdp.eval(`document.querySelector('#library-list button[data-library-id="emp-codex"]').click()`);
    await waitFor(cdp, `() => (document.getElementById('library-title')?.textContent || '').includes('豹拉')`, 'employee opened');
    await cdp.eval(`document.getElementById('library-account-pill').click()`);
    const empBusyFollow = await waitFor(cdp, `() => {
      const row = document.getElementById('library-account-follow-row');
      const reason = document.getElementById('library-account-reason');
      if (!row || row.hidden || !reason || reason.hidden) return null;
      return {
        onDisabled: document.getElementById('library-account-follow-on').disabled,
        offDisabled: document.getElementById('library-account-follow-off').disabled,
        reasonText: reason.textContent
      };
    }`, 'busy employee disables follow buttons');
    assert.equal(empBusyFollow.onDisabled, true);
    assert.equal(empBusyFollow.offDisabled, true);
    assert.ok(empBusyFollow.reasonText.includes('员工正在执行任务'));

    // Refresh employee -> now idle & pinned & factoryAccountId=null -> click 跟随全厂 updates policy only
    await cdp.eval(`document.getElementById('library-account-refresh-btn').click()`);
    await waitFor(cdp, `() => !document.getElementById('library-account-follow-on').disabled && document.getElementById('library-account-follow-off').getAttribute('aria-pressed') === 'true'`, 'employee refreshed idle');
    await cdp.eval(`document.getElementById('library-account-follow-on').click()`);
    const empPolicyOnly = await waitFor(cdp, `() => {
      const onPressed = document.getElementById('library-account-follow-on').getAttribute('aria-pressed');
      const notice = document.getElementById('library-account-notice')?.textContent || '';
      if (onPressed !== 'true' || !notice.includes('全厂暂未指定')) return null;
      return {
        notice,
        meta: document.getElementById('library-account-follow-meta').textContent,
        payload: window.__calls.setFollow.at(-1)
      };
    }`, 'employee policy-only follow succeeded');
    assert.deepEqual(empPolicyOnly.payload, {
      kind: 'employee',
      id: 'emp-codex',
      expected: 'eexp_2',
      follow: true
    });
    assert.ok(empPolicyOnly.meta.includes('全厂暂未指定'));

    assert.deepEqual(consoleErrors, [], 'zero console errors under production CSP');
    assert.deepEqual(pageErrors, [], 'zero uncaught page errors under production CSP');
    console.log('verify-codex-factory-account: PASS (real Chromium + production CSP)');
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
