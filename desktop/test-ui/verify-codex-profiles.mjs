// Real headless Chromium + production CSP verification for Codex multi-account profiles UI.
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
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ox-codex-profiles-qa-'));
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
  let defaultId = 'default';
  let profilesMode = 'fail';
  window.__setProfilesMode = m => { profilesMode = m; };
  const profiles = [
    { id: 'default', label: '内置默认' },
    { id: 'factory', label: '工厂内置' },
    { id: 'ext', label: '外部引用', external: true },
    { id: 'personal', label: '个人主号' },
    { id: 'work', label: '工作副号' }
  ];
  const loginCalls = [];
  window.__loginCalls = loginCalls;
  const created = [];
  window.__createdSessions = created;
  const sessions = new Map([
    ['s-old', { id: 's-old', providerId: 'codex', title: '旧绑定会话', model: 'gpt-5.4', effort: 'medium', codexAccount: 'personal', updatedAt: Date.now() - 5000 }]
  ]);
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
      get: async ({ id }) => ok({ session: sessions.get(id), turns: [{ seq: 1, state: 'done', prompt: 'hi', answer: 'hello', createdAt: Date.now() - 4000 }] }),
      create: async payload => {
        created.push(payload);
        const s = { id: 's-new-' + created.length, providerId: payload.providerId, title: payload.title || '新会话', codexAccount: payload.codexAccount || defaultId, updatedAt: Date.now() };
        sessions.set(s.id, s);
        return ok(s);
      },
      configure: async ({ id, model, effort }) => {
        const s = sessions.get(id);
        return ok({ ...s, model: model ?? s.model, effort: effort ?? s.effort });
      },
      send: async () => ok({}),
      onChange: () => () => {}
    },
    accounts: {
      quota: async () => ok({observedAt:Date.now(),accounts:[
        {provider:'codex',label:'桌面默认',state:'available',windows:[{label:'7 天',remainingPercent:91,resetAt:Date.now()+3600000}]},
        {provider:'codex',label:'工作副号',state:'available',windows:[{label:'7 天',remainingPercent:17,resetAt:Date.now()+7200000}]},
        {provider:'agy',label:'Google Antigravity',state:'unavailable',windows:[]}
      ]}),
      profiles: async () => {
        if (profilesMode === 'fail') {
          return { ok: false, error: { code: 'internal', message: '桌面服务暂时不可用' } };
        }
        if (profilesMode === 'empty') {
          return ok({ items: [], defaultId: '' });
        }
        return ok({ items: profiles.map(p => ({ ...p })), defaultId });
      },
      setDefault: async ({ id }) => {
        defaultId = id;
        return ok({ items: profiles.map(p => ({ ...p })), defaultId });
      },
      profileQuota: async ({ id }) => {
        if (id === 'personal' || id === 'default' || id === 'factory') {
          return ok({
            state: 'available',
            windows: [
              { label: '5 小时', remaining: 86, resetAt: Date.now() + 3600000 },
              { label: '每周', remaining: 71, resetAt: null }
            ]
          });
        }
        return ok({ state: 'login', windows: [] });
      },
      login: async payload => {
        loginCalls.push(payload);
        if (payload.id === 'work') {
          const hit = profiles.find(p => p.id === 'work');
          hit.state = 'available';
          return ok({ id: 'work', label: '工作副号', state: 'available' });
        }
        const added = { id: 'p_team', label: payload.label, state: 'available' };
        profiles.push(added);
        return ok(added);
      }
    }
  };
})();
`;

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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    cdp.on('Runtime.consoleAPICalled', p => {
      if (p.type === 'error') consoleErrors.push(p.args.map(a => a.value || a.description).join(' '));
    });
    cdp.on('Runtime.exceptionThrown', p => {
      pageErrors.push(p.exceptionDetails?.text || JSON.stringify(p));
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PRELOAD_MOCK_SCRIPT });
    await cdp.send('Page.navigate', { url });

    // Wait for Settings nav button to become visible (hasSettingsFeature enabled by codexAccounts!)
    await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 8000;
        const tick = () => {
          const btn = document.getElementById('nav-settings-btn');
          if (btn && !btn.hidden) return resolve(true);
          if (Date.now() > end) return reject(new Error('settings button did not appear'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);

    // 1. Open Settings -> initial profiles failure must NOT show empty-list login prompt, and offers retry
    await cdp.eval(`document.getElementById('nav-settings-btn').click()`);
    const initialErrState = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 6000;
        const tick = () => {
          const errBox = document.getElementById('settings-codex-profiles-error');
          const errText = document.getElementById('settings-codex-profiles-error-text')?.textContent || '';
          const retryBtn = document.getElementById('settings-codex-profiles-retry');
          const listEl = document.getElementById('settings-codex-profiles-list');
          if (errBox && !errBox.hidden && errText.includes('桌面服务暂时不可用') && retryBtn && !retryBtn.hidden) {
            return resolve({
              errText,
              listHidden: listEl.hidden,
              listText: listEl.textContent
            });
          }
          if (Date.now() > end) return reject(new Error('initial profiles error state did not render'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.equal(initialErrState.listHidden, true, 'failed initial load must hide empty list');
    assert.ok(!initialErrState.listText.includes('尚未发现可用 Codex 账号'), 'must NEVER show empty CLI login prompt on query error');

    // 1b. Retry with genuinely empty profiles -> error clears and empty prompt IS shown
    await cdp.eval(`window.__setProfilesMode('empty'); document.getElementById('settings-codex-profiles-retry').click();`);
    const genuineEmptyState = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 6000;
        const tick = () => {
          const errBox = document.getElementById('settings-codex-profiles-error');
          const listEl = document.getElementById('settings-codex-profiles-list');
          if (errBox && errBox.hidden && listEl && !listEl.hidden && listEl.textContent.includes('尚未发现可用 Codex 账号')) {
            return resolve({ text: listEl.textContent });
          }
          if (Date.now() > end) return reject(new Error('genuine empty state did not render'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.ok(genuineEmptyState.text.includes('尚未发现可用 Codex 账号'));

    // 1c. Load real profiles, then simulate refresh failure -> preserves existing rows with zero empty-list prompt
    await cdp.eval(`window.__setProfilesMode('ok'); document.getElementById('settings-codex-profiles-refresh').click();`);
    const rowsBefore = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 6000;
        const tick = () => {
          const rows = [...document.querySelectorAll('#settings-codex-profiles-list .codex-profile-row')];
          if (rows.length === 5) return resolve(rows.map(r => r.dataset.codexProfileId));
          if (Date.now() > end) return reject(new Error('codex profile rows did not render'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.deepEqual(rowsBefore, ['default', 'factory', 'ext', 'personal', 'work']);

    await cdp.eval(`window.__setProfilesMode('fail'); document.getElementById('settings-codex-profiles-refresh').click();`);
    const preservedOnRefreshErr = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 6000;
        const tick = () => {
          const errBox = document.getElementById('settings-codex-profiles-error');
          const retryBtn = document.getElementById('settings-codex-profiles-retry');
          const rows = [...document.querySelectorAll('#settings-codex-profiles-list .codex-profile-row')];
          if (errBox && !errBox.hidden && retryBtn && !retryBtn.hidden) {
            return resolve({
              count: rows.length,
              text: document.getElementById('settings-codex-profiles-list').textContent
            });
          }
          if (Date.now() > end) return reject(new Error('refresh error did not render'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.equal(preservedOnRefreshErr.count, 5, 'previously loaded profiles must be preserved on refresh error');
    assert.ok(!preservedOnRefreshErr.text.includes('尚未发现可用 Codex 账号'));

    // Recover via retry button and proceed with normal verification
    await cdp.eval(`window.__setProfilesMode('ok'); document.getElementById('settings-codex-profiles-retry').click();`);
    await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          if (document.getElementById('settings-codex-profiles-error').hidden) return resolve(true);
          if (Date.now() > end) return reject(new Error('error did not clear after retry'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);

    await cdp.eval("document.getElementById('account-quota-refresh').click()");
    const overview = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 6000;
        const tick = () => {
          const list = document.getElementById('account-quota-list');
          const group = list.querySelector('section');
          if (group && list.children.length === 2) return resolve({codex:group.textContent,other:list.children[1].textContent});
          if (Date.now() > end) return reject(new Error('Codex overview group did not render'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.match(overview.codex, /桌面默认.*剩余 91%.*工作副号.*剩余 17%/s);
    assert.match(overview.other, /Google Antigravity/);

    // Query independent quotas for personal, work, and ext
    await cdp.eval(`document.querySelector('[data-codex-quota-btn="personal"]').click(); document.querySelector('[data-codex-quota-btn="work"]').click(); document.querySelector('[data-codex-quota-btn="ext"]').click();`);
    const quotaTexts = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 6000;
        const tick = () => {
          const p = document.querySelector('[data-codex-profile-id="personal"]')?.textContent || '';
          const w = document.querySelector('[data-codex-profile-id="work"]')?.textContent || '';
          const workLoginBtn = document.querySelector('[data-codex-login-btn="work"]');
          if (p.includes('剩余 86%') && w.includes('需要本机 CLI 登录') && workLoginBtn) {
            return resolve({
              p, w,
              hasDefaultLogin: Boolean(document.querySelector('[data-codex-login-btn="default"]')),
              hasFactoryLogin: Boolean(document.querySelector('[data-codex-login-btn="factory"]')),
              hasExtLogin: Boolean(document.querySelector('[data-codex-login-btn="ext"]')),
              hasPersonalLogin: Boolean(document.querySelector('[data-codex-login-btn="personal"]')),
              hasWorkLogin: true
            });
          }
          if (Date.now() > end) return reject(new Error('independent quotas did not render: ' + JSON.stringify({ p, w })));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.ok(quotaTexts.p.includes('剩余 86%'));
    assert.ok(quotaTexts.w.includes('需要本机 CLI 登录'));
    assert.equal(quotaTexts.hasDefaultLogin, false, 'builtin default must not show login button');
    assert.equal(quotaTexts.hasFactoryLogin, false, 'builtin factory must not show login button');
    assert.equal(quotaTexts.hasExtLogin, false, 'external profile must not show login button');
    assert.equal(quotaTexts.hasPersonalLogin, false, 'available profile must not offer re-login');

    // Click login on empty named profile 'work' -> refreshes profiles & removes login button
    await cdp.eval(`document.querySelector('[data-codex-login-btn="work"]').click()`);
    const afterWorkLogin = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          const notice = document.getElementById('settings-codex-login-status-text')?.textContent || '';
          const btn = document.querySelector('[data-codex-login-btn="work"]');
          if (notice.includes('工作副号') && !btn) return resolve({ notice, calls: window.__loginCalls.slice() });
          if (Date.now() > end) return reject(new Error('work login did not finish: ' + notice));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.deepEqual(afterWorkLogin.calls[0], { id: 'work' });

    // Add & login new named account via inline panel (no password input!)
    const addPanelNoPassword = await cdp.eval(`(() => {
      document.getElementById('settings-codex-add-btn').click();
      const panel = document.getElementById('settings-codex-add-panel');
      return {
        open: !panel.hidden,
        hasPasswordInput: Boolean(panel.querySelector('input[type="password"]'))
      };
    })()`);
    assert.equal(addPanelNoPassword.open, true);
    assert.equal(addPanelNoPassword.hasPasswordInput, false);

    await cdp.eval(`(() => {
      const inp = document.getElementById('settings-codex-add-label');
      inp.value = '团队新号';
      document.getElementById('settings-codex-add-submit').click();
    })()`);
    const afterAddLogin = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          const row = document.querySelector('[data-codex-profile-id="p_team"]');
          if (row) return resolve({ text: row.textContent, calls: window.__loginCalls.slice() });
          if (Date.now() > end) return reject(new Error('new logged-in profile did not appear'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.ok(afterAddLogin.text.includes('团队新号'));
    assert.deepEqual(afterAddLogin.calls[1], { label: '团队新号' });

    // Set work as default
    await cdp.eval(`document.querySelector('[data-codex-set-default-btn="work"]').click()`);
    const newDefault = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          const sel = document.getElementById('settings-codex-default-select');
          if (sel && sel.value === 'work') return resolve(sel.value);
          if (Date.now() > end) return reject(new Error('default select did not switch to work'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.equal(newDefault, 'work');

    // 2. Open Providers view -> Codex card shows default account selector synced to 'work'
    await cdp.eval(`document.getElementById('providers-nav-btn').click()`);
    const providerSelectVal = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          const sel = document.querySelector('[data-codex-default-select="providers"]');
          if (sel && sel.value === 'work') return resolve(sel.value);
          if (Date.now() > end) return reject(new Error('providers codex default select missing'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.equal(providerSelectVal, 'work');

    // 3. Open Create Session modal -> Codex shows account picker, Claude hides it, explicit pick sends codexAccount
    await cdp.eval(`document.getElementById('new-session-btn').click(); document.getElementById('new-menu-session-btn').click();`);
    const createCodexState = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          const grp = document.getElementById('create-codex-account-group');
          const sel = document.getElementById('create-codex-account-select');
          if (grp && !grp.hidden && sel && sel.options.length === 7) {
            return resolve([...sel.options].map(o => ({ value: o.value, text: o.textContent })));
          }
          if (Date.now() > end) return reject(new Error('create dialog codex account picker did not appear'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.equal(createCodexState[0].text, '跟随默认（工作副号）');
    assert.ok(createCodexState.some(o => o.value === 'personal'));
    assert.ok(createCodexState.some(o => o.value === 'p_team' && o.text === '团队新号'));

    // Switch provider to claude -> codex account group must hide
    const hiddenForClaude = await cdp.eval(`(() => {
      const p = document.getElementById('create-provider-select');
      p.value = 'claude';
      p.dispatchEvent(new Event('change'));
      return document.getElementById('create-codex-account-group').hidden;
    })()`);
    assert.equal(hiddenForClaude, true);

    // Switch back to codex, explicitly select 'personal', submit -> verify payload.codexAccount === 'personal'
    await cdp.eval(`(() => {
      const p = document.getElementById('create-provider-select');
      p.value = 'codex';
      p.dispatchEvent(new Event('change'));
      const a = document.getElementById('create-codex-account-select');
      a.value = 'personal';
      a.dispatchEvent(new Event('change'));
      document.getElementById('create-title-input').value = '主号新会话';
      document.getElementById('create-form').requestSubmit();
    })()`);
    const createdPayloads = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          if (window.__createdSessions.length === 1) return resolve(window.__createdSessions);
          if (Date.now() > end) return reject(new Error('session create did not fire'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.equal(createdPayloads[0].providerId, 'codex');
    assert.equal(createdPayloads[0].codexAccount, 'personal');

    // 4. Open existing bound session on legacy host (no accounts.binding/switch) -> account switcher stays hidden
    await cdp.eval(`document.querySelector('#session-list button[data-session-id="s-old"]')?.click()`);
    const existingSessionCheck = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          const meta = document.getElementById('session-meta')?.textContent || '';
          const pop = document.getElementById('session-config-popover');
          if (meta.includes('账号 个人主号') && pop) {
            const acctSection = pop.querySelector('#session-config-account-section');
            return resolve({
              meta,
              hasVisibleAccountSwitcher: Boolean(acctSection && !acctSection.hidden)
            });
          }
          if (Date.now() > end) return reject(new Error('existing session did not render: ' + meta));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.equal(existingSessionCheck.hasVisibleAccountSwitcher, false, 'legacy host without accounts.binding/switch must hide account switcher');

    assert.deepEqual(consoleErrors, [], 'zero console errors under production CSP');
    assert.deepEqual(pageErrors, [], 'zero uncaught page errors under production CSP');
    console.log('verify-codex-profiles: PASS (real Chromium + production CSP)');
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
