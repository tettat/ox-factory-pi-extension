// Real headless Chromium rendered fixture verification for employee assigned-task strip & public output drawer.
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
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ox-assigned-qa-'));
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
  let phase = 'running';
  window.__setAssignedPhase = p => { phase = p; };
  const baola = {
    id: 'emp-baola',
    title: '豹拉',
    providerId: 'codex',
    model: 'gpt-5.4',
    updatedAt: Date.now() - 60000,
    sourceLabel: '本机工厂 · ox-factory-device-hub',
    lastMessagePreview: '收到，这边已经处理完普通对话。',
    humanUnreadCount: 0,
    lastUnreadAt: null
  };
  const chatMessages = [
    { id: 'chat-1:q', role: 'user', text: '今天状态怎么样？', time: Date.now() - 120000, jobId: 'chat-1' },
    { id: 'chat-1:a', role: 'assistant', text: '收到，这边已经处理完普通对话。', time: Date.now() - 60000, jobId: 'chat-1', kind: 'final' }
  ];
  window.oxDesktop = {
    version: 1,
    providers: {
      list: async () => ok([{ id: 'codex', name: 'Codex', found: true, adapter: 'chat', ok: true }]),
      check: async () => ok({ ok: true })
    },
    sessions: {
      list: async () => ok({ items: [] }),
      get: async () => ok({ session: null, turns: [] }),
      create: async () => ok({ id: 's1' }),
      send: async () => ok({}),
      onChange: () => () => {}
    },
    library: {
      list: async () => ok({
        source: { connected: true, label: '本机工厂 · ox-factory-device-hub', sourceId: 'src-real' },
        items: [baola],
        next: null
      }),
      status: async () => ok({ online: true, canSend: true, reason: '', receipts: [] }),
      get: async () => ok({ session: baola, watchJobs: [], messages: chatMessages, nextBefore: null }),
      talk: async () => ok({ accepted: true }),
      assignedTasks: async ({ id }) => {
        if (id !== 'emp-baola') return ok({ items: [], hasActive: false });
        const runningActive = phase === 'running';
        return ok({
          hasActive: true,
          items: [
            {
              id: 'task-niulai-live',
              assignedBy: '牛来',
              title: '牛来派活',
              project: 'factory-task',
              status: runningActive ? 'running' : 'done',
              active: runningActive,
              createdAt: Date.now() - 45000,
              updatedAt: Date.now() - 5000,
              taskSummary: '核查账号配额与活跃任务',
              hasOutput: !runningActive
            },
            {
              id: 'task-queued',
              assignedBy: '豹冲',
              title: '豹冲派活',
              project: 'factory-task',
              status: 'queued',
              active: true,
              createdAt: Date.now() - 10000,
              updatedAt: Date.now() - 10000,
              taskSummary: '等待排队核对页面截图',
              hasOutput: false
            },
            {
              id: '20261211083508-_-hlnmy0',
              assignedBy: 'Codex',
              title: 'Codex 派活',
              project: 'factory-task',
              status: 'done',
              active: false,
              createdAt: Date.now() - 3600000,
              updatedAt: Date.now() - 3500000,
              taskSummary: '核查客户端额度问题',
              hasOutput: true
            }
          ]
        });
      },
      assignedTaskDetail: async ({ jobId }) => {
        if (jobId === 'task-niulai-live') {
          if (phase === 'running') {
            return ok({
              task: {
                id: jobId,
                assignedBy: '牛来',
                title: '牛来派活',
                project: 'factory-task',
                status: 'running',
                active: true,
                createdAt: Date.now() - 45000,
                updatedAt: Date.now() - 3000,
                taskSummary: '核查账号配额与活跃任务',
                taskBody: '请帮我核查当前账号的配额状态并回传结论。',
                progressBlocks: [
                  { id: jobId + ':public:0', seq: 0, text: '已连接本机接口，正在汇总额度数据…', time: Date.now() - 3000 }
                ],
                finalOutput: '',
                error: ''
              }
            });
          }
          return ok({
            task: {
              id: jobId,
              assignedBy: '牛来',
              title: '牛来派活',
              project: 'factory-task',
              status: 'done',
              active: false,
              createdAt: Date.now() - 45000,
              updatedAt: Date.now() - 1000,
              taskSummary: '核查账号配额与活跃任务',
              taskBody: '请帮我核查当前账号的配额状态并回传结论。',
              progressBlocks: [],
              finalOutput: '**配额核查完成**：当前额度充足，所有任务队列正常。',
              error: ''
            }
          });
        }
        return ok({
          task: {
            id: jobId,
            assignedBy: 'Codex',
            title: 'Codex 派活',
            project: 'factory-task',
            status: 'done',
            active: false,
            createdAt: Date.now() - 3600000,
            updatedAt: Date.now() - 3500000,
            taskSummary: '核查客户端额度问题',
            taskBody: '核查客户端额度问题',
            progressBlocks: [],
            finalOutput: '已确认额度接口返回正常。',
            error: ''
          }
        });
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

    await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 8000;
        const tick = () => {
          const item = document.querySelector('#library-list button');
          if (item) return resolve(true);
          if (Date.now() > end) return reject(new Error('employee list did not render'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);

    // Click 豹拉 in sidebar
    await cdp.eval(`document.querySelector('#library-list button').click()`);

    // Wait for assigned-task pills to appear
    const pillLabels = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 8000;
        const tick = () => {
          const pills = [...document.querySelectorAll('#library-assigned-strip .library-assigned-pill')];
          if (pills.length === 3) return resolve(pills.map(p => ({ text: p.textContent.trim(), status: p.dataset.status })));
          if (Date.now() > end) return reject(new Error('assigned pills did not render'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.deepEqual(pillLabels, [
      { text: '牛来派活 · 进行中', status: 'running' },
      { text: '豹冲派活 · 排队中', status: 'queued' },
      { text: 'Codex 派活 · 已完成', status: 'done' }
    ]);

    // Verify normal chat list has ONLY the 2 chat messages (zero assigned task impersonation)
    const chatTexts = await cdp.eval(`[...document.querySelectorAll('#library-messages-list .turn-item')].map(n => n.textContent.trim())`);
    assert.equal(chatTexts.length, 2);
    assert.ok(!chatTexts.join('\n').includes('牛来派活'), 'chat list must not impersonate assigned tasks');

    // Click "牛来派活 · 进行中" pill to open live public output drawer
    await cdp.eval(`document.querySelector('#library-assigned-strip .library-assigned-pill[data-job-id="task-niulai-live"]').click()`);

    const runningDrawer = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          const drawer = document.getElementById('library-assigned-drawer');
          const bodyText = document.getElementById('library-assigned-drawer-body')?.textContent || '';
          if (drawer && !drawer.hidden && bodyText.includes('正在汇总额度数据')) {
            return resolve({
              title: document.getElementById('library-assigned-drawer-title').textContent.trim(),
              status: document.getElementById('library-assigned-drawer-status').textContent.trim(),
              bodyText
            });
          }
          if (Date.now() > end) return reject(new Error('running drawer did not render live output'));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.equal(runningDrawer.title, '牛来派活');
    assert.equal(runningDrawer.status, '进行中');
    assert.ok(runningDrawer.bodyText.includes('已连接本机接口，正在汇总额度数据…'));

    // Transition to done and refresh drawer -> shows final result & pill updates to 已完成
    await cdp.eval(`window.__setAssignedPhase('done'); document.getElementById('library-assigned-drawer-refresh').click();`);
    const doneDrawer = await cdp.eval(`
      new Promise((resolve, reject) => {
        const end = Date.now() + 5000;
        const tick = () => {
          const status = document.getElementById('library-assigned-drawer-status')?.textContent.trim();
          const bodyText = document.getElementById('library-assigned-drawer-body')?.textContent || '';
          const pillText = document.querySelector('#library-assigned-strip .library-assigned-pill[data-job-id="task-niulai-live"]')?.textContent.trim();
          if (status === '已完成' && bodyText.includes('配额核查完成') && pillText === '牛来派活 · 已完成') {
            return resolve({ status, bodyText, pillText });
          }
          if (Date.now() > end) return reject(new Error('done drawer did not update: ' + JSON.stringify({ status, pillText, bodyText })));
          setTimeout(tick, 40);
        };
        tick();
      })
    `);
    assert.equal(doneDrawer.status, '已完成');
    assert.equal(doneDrawer.pillText, '牛来派活 · 已完成');

    // Close drawer button hides drawer cleanly
    await cdp.eval(`document.getElementById('library-assigned-drawer-close').click()`);
    const drawerHidden = await cdp.eval(`document.getElementById('library-assigned-drawer').hidden`);
    assert.equal(drawerHidden, true);

    assert.deepEqual(consoleErrors, [], 'zero console errors under production CSP');
    assert.deepEqual(pageErrors, [], 'zero uncaught page errors under production CSP');
    console.log('verify-assigned-tasks: PASS (real Chromium + production CSP)');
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
