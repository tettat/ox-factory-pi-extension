// Local-only E2E + visual UI acceptance script for Projects Workbench, Connectors, and 独立提问 copy rename.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { CSP } = require('../src/host-policy.cjs');

const testUiDir = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(testUiDir, '..');
const rendererDir = path.join(desktopRoot, 'renderer');

const shotsArgIdx = process.argv.indexOf('--shots-dir');
const shotsDir = shotsArgIdx !== -1 && process.argv[shotsArgIdx + 1]
  ? path.resolve(process.argv[shotsArgIdx + 1])
  : '';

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

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 4, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crcBuf]);
}

function makeSyntheticPhotoPng(width, height, topRgb, botRgb, accentRgb) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    const t = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const off = 1 + x * 4;
      const cx = width * 0.68, cy = height * 0.36;
      const dist = Math.hypot(x - cx, y - cy);
      const isSun = dist < Math.min(width, height) * 0.16;
      const isWave = y > height * (0.64 + 0.08 * Math.sin(x / width * Math.PI * 2.2));
      let r = Math.round(topRgb[0] * (1 - t) + botRgb[0] * t);
      let g = Math.round(topRgb[1] * (1 - t) + botRgb[1] * t);
      let b = Math.round(topRgb[2] * (1 - t) + botRgb[2] * t);
      if (isSun) { r = accentRgb[0]; g = accentRgb[1]; b = accentRgb[2]; }
      else if (isWave) { r = Math.round(r * 0.72); g = Math.round(g * 0.72); b = Math.round(b * 0.78); }
      row[off] = r; row[off + 1] = g; row[off + 2] = b; row[off + 3] = 255;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(Buffer.concat(rows));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

const syntheticPhotos = {
  'banner.png': makeSyntheticPhotoPng(320, 120, [48, 62, 78], [198, 124, 82], [250, 226, 185]),
  'wall-1.png': makeSyntheticPhotoPng(220, 150, [34, 84, 78], [148, 192, 176], [244, 211, 140]),
  'wall-2.png': makeSyntheticPhotoPng(150, 200, [86, 62, 104], [218, 154, 124], [255, 232, 200]),
  'wall-3.png': makeSyntheticPhotoPng(180, 180, [52, 82, 118], [176, 198, 224], [248, 206, 134]),
  'default.png': makeSyntheticPhotoPng(200, 140, [74, 84, 96], [196, 172, 150], [245, 218, 178])
};

async function startStaticServer() {
  const assets = JSON.parse(await fs.readFile(path.join(rendererDir, 'assets.json'), 'utf8'));
  const allowed = new Set(assets);

  const server = http.createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0].replace(/^\//, '') || 'index.html';
    if (pathname.startsWith('project-photo/')) {
      const key = pathname.slice('project-photo/'.length).replace(/\/thumb$/, '');
      const photoBuf = syntheticPhotos[key] || syntheticPhotos['default.png'];
      res.writeHead(200, {
        'Content-Type': key.endsWith('.webp') && syntheticPhotos[key] ? 'image/webp' : 'image/png',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      });
      res.end(photoBuf);
      return;
    }
    if (!allowed.has(pathname)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = pathname.split('.').at(-1);
    const body = await fs.readFile(path.join(rendererDir, pathname));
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
  return { server, origin: `http://127.0.0.1:${port}`, url: `http://127.0.0.1:${port}/index.html` };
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
  async screenshot(filePath) {
    if (!shotsDir || !filePath) return;
    await fs.mkdir(shotsDir, { recursive: true });
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(shotsDir, filePath), Buffer.from(data, 'base64'));
  }
  close() {
    this.ws.close();
  }
}

async function launchChrome() {
  const browserPath = findBrowser();
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ox-proj-conn-qa-'));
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
      try { await fs.rm(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  };
}

function buildMockPreloadScript(origin) {
  return `(() => {
    const now = Date.now();
    const PHOTO_BASE = ${JSON.stringify(origin)} + '/project-photo/';
    window.__mockCalls = [];
    window.__photoAddCalls = [];
    const projects = [
      {
        id: 'proj-desktop-v2',
        name: '牛马工厂桌面端原生工作台升级',
        summary: '将项目工作台与连接器接入桌面客户端原生标签页，统一深浅色皮肤并精简信息密度。',
        status: 'active',
        priority: 'p0',
        updatedAt: now - 12 * 60 * 1000,
        memberCount: 3,
        openTodoCount: 2,
        documentCount: 3
      },
      {
        id: 'proj-quant-b016',
        name: '音频与量化联合实验室 #B016（空白主页无照片态）',
        summary: '未挂照片时保持原主页，不摆占位框，只在顶部提供小入口。',
        status: 'blocked',
        priority: 'p1',
        updatedAt: now - 3 * 3600 * 1000,
        memberCount: 2,
        openTodoCount: 1,
        documentCount: 1
      },
      {
        id: 'proj-sparse',
        name: '未来实验室（无内容纯照片墙）',
        summary: '',
        status: 'done',
        priority: '',
        updatedAt: now - 5 * 86400 * 1000,
        memberCount: 0,
        openTodoCount: 0,
        documentCount: 0
      }
    ];
    const homes = {
      'proj-desktop-v2': {
        id: 'proj-desktop-v2',
        sourceId: 'src-local',
        revision: 3,
        coverId: 'p-banner',
        photos: [
          { id: 'p-banner', name: 'lab-banner.webp', url: PHOTO_BASE + 'banner.png', thumbUrl: PHOTO_BASE + 'banner.png/thumb', width: 1600, height: 600, x: 0.5, y: 0.15 },
          { id: 'p-wall-1', name: 'acoustic-rig.webp', url: PHOTO_BASE + 'wall-1.png', thumbUrl: PHOTO_BASE + 'wall-1.png/thumb', width: 1320, height: 900, x: 0.12, y: 0.12 },
          { id: 'p-wall-2', name: 'prototype-board.webp', url: PHOTO_BASE + 'wall-2.png', thumbUrl: PHOTO_BASE + 'wall-2.png/thumb', width: 900, height: 1200, x: 0.78, y: 0.58 }
        ]
      },
      'proj-quant-b016': {
        id: 'proj-quant-b016',
        sourceId: 'src-local',
        revision: 1,
        coverId: null,
        photos: []
      },
      'proj-sparse': {
        id: 'proj-sparse',
        sourceId: 'src-local',
        revision: 2,
        coverId: null,
        photos: [
          { id: 'sp-1', name: 'desk-sketch.webp', url: PHOTO_BASE + 'wall-1.png', width: 1200, height: 820, x: 0.14, y: 0.18 },
          { id: 'sp-2', name: 'model-shot.webp', url: PHOTO_BASE + 'wall-3.png', width: 960, height: 960, x: 0.72, y: 0.34 }
        ]
      }
    };
    const details = {
      'proj-desktop-v2': {
        ...projects[0],
        links: [
          { label: '主文档', type: 'doc', primary: true, ref: 'docs/desktop-workbench-spec.md', target: 'F:/docs/desktop-workbench-spec.md' },
          { label: '前端渲染器主分支', type: 'web', primary: false, ref: 'https://example.com/ox-desktop/pulls/128', target: 'https://example.com/ox-desktop/pulls/128' },
          { label: '线下口头评审结论（无附件链接）', type: 'note', primary: false, ref: '2026-12-06 评审记录', target: null }
        ],
        members: [
          { worker: '豹拉', relation: '后端接口', note: '负责 core 工具合同、设备状态聚合与安装包发布' },
          { worker: '前端小马', relation: '界面设计', note: '负责桌面端原生视图、深浅色适配与无障碍验收' },
          { worker: '未入库成员', relation: '顾问', note: '测试点击未匹配成员时的温和提示' }
        ],
        responsibilities: [
          { worker: '豹拉', relation: 'Core', scope: '维护 projects.list / projects.get / connectors.list 工具合同与只读权限隔离。' },
          { worker: '前端小马', relation: 'Renderer', scope: '落地项目工作台与连接器页面，改名「独立提问」并保证零轮询和快速切换防串。' }
        ],
        todos: [
          { id: 't1', title: '完成项目工作台双栏布局与深浅色视觉打磨', status: 'done', owner: '前端小马' },
          { id: 't2', title: '核对连接器折叠态与只读边界（无执行/认证按钮）', status: 'in_progress', owner: '前端小马' },
          { id: 't3', title: '接入生产环境 projects.get 后端数据源并打包发布', status: 'open', owner: '豹拉' }
        ],
        progress: [
          { id: 'p1', summary: '已完成前端双栏工作台、连接器卡片网格与单元测试，零 CSP 违规。', worker: '前端小马', updatedAt: now - 15 * 60 * 1000 },
          { id: 'p2', summary: '确认 core 工具入参均为对象，links 主文档由 primary 标记且不可打开项 target 为 null。', worker: '豹拉', updatedAt: now - 90 * 60 * 1000 }
        ]
      },
      'proj-quant-b016': {
        ...projects[1],
        links: [
          { label: '回测报告 #B016', type: 'file', primary: false, ref: 'reports/B016-summary.md', target: 'F:/reports/B016-summary.md' }
        ],
        members: [
          { worker: '巴菲特', relation: '策略', note: '负责策略建模' }
        ],
        responsibilities: [],
        todos: [
          { id: 'qt1', title: '等待桌面端热更新后重跑流程', status: 'blocked', owner: '巴菲特' }
        ],
        progress: []
      },
      'proj-sparse': {
        ...projects[2],
        links: [],
        members: [],
        responsibilities: [],
        todos: [],
        progress: []
      }
    };

    const connectorsPayload = {
      deviceId: 'WIN-WORKSTATION-01',
      connectors: [
        {
          id: 'feishu-bot',
          name: '飞书协作',
          description: '同步团队通知、日程与只读云文档索引。',
          state: 'ready',
          setup: '配置文件 ~/.ox-factory/connectors/feishu.json',
          actions: [
            { id: 'feishu-doc-read', label: '读取云文档', description: '按文档 token 拉取只读正文与标题' },
            { id: 'feishu-chat-summary', label: '群消息摘要', description: '检索最近 24 小时已授权频道消息' }
          ]
        },
        {
          id: 'github-local',
          name: 'GitHub CLI',
          description: '读取仓库 Issue、PR 评审状态与 CI 流水线结果。',
          state: 'needs-setup',
          setup: '缺少 GITHUB_TOKEN，运行 gh auth status 检查登录状态。',
          actions: [
            { id: 'gh-pr-list', label: '拉取 PR 列表', description: '列出指定仓库开放中的 Pull Request' }
          ]
        },
        {
          id: 'local-browser-dpapi',
          name: '本机浏览器桥',
          description: '通过本机 DPAPI IPC 提供受控网页阅读能力。',
          state: 'draft',
          setup: '',
          actions: []
        },
        {
          id: 'jira-sync',
          name: 'Jira 工单同步',
          description: '连接内网 Jira 实例查询迭代任务进度。',
          state: 'disabled',
          setup: '当前已停用。',
          actions: [
            { id: 'jira-issue-get', label: '查询工单详情', description: '按工单编号读取标题、经办人与状态' }
          ]
        }
      ]
    };

    window.oxDesktop = {
      version: 1,
      providers: {
        list: async () => ({ ok: true, value: { items: [{ id: 'codex', name: 'Codex', found: true, kind: 'chat' }] } }),
        check: async () => ({ ok: true, value: {} })
      },
      sessions: {
        list: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        get: async () => ({ ok: true, value: { session: null, items: [], nextBefore: null } }),
        create: async () => ({ ok: true, value: {} }),
        send: async () => ({ ok: true, value: {} }),
        onChange: () => () => {}
      },
      library: {
        list: async () => ({
          ok: true,
          value: {
            source: { connected: true, label: '本地工厂' },
            items: [
              { id: 'emp-baola', title: '豹拉', providerId: 'codex', updatedAt: now - 60000 },
              { id: 'emp-buffett', title: '巴菲特', providerId: 'codex', updatedAt: now - 120000 }
            ],
            nextCursor: null
          }
        }),
        get: async ({ id }) => ({
          ok: true,
          value: {
            session: { id, title: id === 'emp-baola' ? '豹拉' : '巴菲特', providerId: 'codex', updatedAt: now - 60000 },
            items: [{ id: 'm1', role: 'assistant', text: '收到，接口合同已对齐。', time: now - 60000 }],
            nextBefore: null
          }
        }),
        status: async () => ({ ok: true, value: { online: true, canSend: true } }),
        branch: async ({ id }) => ({
          ok: true,
          value: { id: 'sess-branch-' + id, title: '独立提问会话', providerId: 'codex', updatedAt: Date.now() }
        })
      },
      workspace: {
        restoreLayout: async () => ({ ok: true, value: null }),
        rememberLayout: async () => ({ ok: true, value: {} })
      },
      projectHome: {
        add: async (req) => {
          const bytes = req && req.bytes instanceof Uint8Array ? req.bytes : new Uint8Array();
          const thumbBytes = req && req.thumbBytes instanceof Uint8Array ? req.thumbBytes : null;
          window.__photoAddCalls.push({
            id: req.id,
            sourceId: req.sourceId,
            revision: req.revision,
            name: req.name,
            byteLength: bytes.byteLength,
            header: Array.from(bytes.slice(0, 12)),
            hasThumb: Boolean(thumbBytes),
            thumbByteLength: thumbBytes ? thumbBytes.byteLength : 0,
            thumbHeader: thumbBytes ? Array.from(thumbBytes.slice(0, 12)) : [],
            thumbReused: Boolean(thumbBytes && thumbBytes === bytes)
          });
          const cur = homes[req.id];
          if (!cur) return { ok: false, error: { code: 'not_found', message: '未找到项目' } };
          const nextRev = cur.revision + 1;
          const added = {
            id: 'added-' + nextRev,
            name: req.name,
            url: PHOTO_BASE + 'wall-3.png',
            thumbUrl: thumbBytes ? PHOTO_BASE + 'wall-3.png/thumb' : PHOTO_BASE + 'wall-3.png',
            width: 1200,
            height: 800,
            x: 0.45,
            y: 0.45
          };
          homes[req.id] = { ...cur, revision: nextRev, photos: [...cur.photos, added] };
          return { ok: true, value: homes[req.id] };
        }
      },
      tools: {
        list: async () => ({
          ok: true,
          value: {
            tools: [
              { name: 'projects.list' },
              { name: 'projects.get' },
              { name: 'projects.photos.edit' },
              { name: 'connectors.list' },
              { name: 'links.open' },
              { name: 'flows.list' },
              { name: 'flows.save' },
              { name: 'plugins.list' },
              { name: 'usage.read' },
              { name: 'settings.models.get' }
            ]
          }
        }),
        call: async (req) => {
          window.__mockCalls.push(req);
          if (req.name === 'projects.list') return { ok: true, value: { projects } };
          if (req.name === 'projects.get') {
            const id = req.input && req.input.id;
            const p = details[id];
            return p ? { ok: true, value: { project: { ...p, home: homes[id] || null } } } : { ok: false, error: { code: 'not_found', message: '未找到项目' } };
          }
          if (req.name === 'projects.photos.edit') {
            const { id, photoId, action, x, y } = req.input || {};
            const cur = homes[id];
            if (!cur) return { ok: false, error: { code: 'not_found', message: '未找到项目' } };
            let nextPhotos = cur.photos.slice();
            let nextCoverId = cur.coverId;
            if (action === 'move') nextPhotos = nextPhotos.map(p => p.id === photoId ? { ...p, x, y } : p);
            else if (action === 'cover') nextCoverId = photoId;
            else if (action === 'uncover') nextCoverId = null;
            else if (action === 'remove') {
              nextPhotos = nextPhotos.filter(p => p.id !== photoId);
              if (nextCoverId === photoId) nextCoverId = null;
            }
            homes[id] = { ...cur, revision: cur.revision + 1, coverId: nextCoverId, photos: nextPhotos };
            return { ok: true, value: homes[id] };
          }
          if (req.name === 'connectors.list') return { ok: true, value: connectorsPayload };
          if (req.name === 'links.open') return { ok: true, value: { opened: true } };
          if (req.name === 'plugins.list') return { ok: true, value: { items: [] } };
          return { ok: true, value: {} };
        },
        onEvent: () => () => {}
      }
    };
  })();`;
}

async function run() {
  const { server, origin, url } = await startStaticServer();
  const browser = await launchChrome();
  const { cdp } = browser;
  const pageErrors = [];
  const consoleErrors = [];

  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 860,
      deviceScaleFactor: 1,
      mobile: false
    });

    cdp.on('Runtime.exceptionThrown', params => {
      pageErrors.push(params.exceptionDetails?.text || JSON.stringify(params));
    });
    cdp.on('Runtime.consoleAPICalled', params => {
      if (params.type === 'error') {
        consoleErrors.push(params.args.map(a => a.value || a.description).join(' '));
      }
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: buildMockPreloadScript(origin) });
    await cdp.send('Page.navigate', { url });
    await new Promise(r => setTimeout(r, 700));

    // 1. Verify all 6 global nav icon buttons are visible and fit cleanly in 1 row
    const navCheck = await cdp.eval(`(() => {
      const nav = document.getElementById('sidebar-global-nav');
      const btns = Array.from(nav.querySelectorAll('button')).filter(b => !b.hidden);
      return {
        hidden: nav.hidden,
        count: btns.length,
        ids: btns.map(b => b.id),
        overflowX: nav.scrollWidth > nav.clientWidth + 1,
        sameRow: new Set(btns.map(b => Math.round(b.getBoundingClientRect().top))).size === 1
      };
    })()`);
    assert.equal(navCheck.hidden, false);
    assert.equal(navCheck.count, 6);
    assert.equal(navCheck.overflowX, false, '6 global nav icons must not overflow sidebar footer');
    assert.equal(navCheck.sameRow, true, '6 global nav icons must sit on one crisp row');

    // 2. Click Projects icon -> verify native tab, rich detail, primary doc badge, link open, target:null static row
    await cdp.eval(`document.getElementById('nav-projects-btn').click()`);
    await new Promise(r => setTimeout(r, 300));
    const projState = await cdp.eval(`(() => {
      const view = document.getElementById('view-projects');
      const listItems = document.querySelectorAll('#projects-list .proj-list-item');
      const sections = Array.from(document.querySelectorAll('#projects-detail-sections .proj-section .proj-section-title')).map(el => el.textContent);
      const primaryBadges = Array.from(document.querySelectorAll('.proj-link-primary .ws-badge')).map(b => b.textContent);
      const actionTexts = Array.from(document.querySelectorAll('#projects-detail-sections .proj-link-action')).map(el => el.textContent);
      const openableLinks = document.querySelectorAll('#projects-detail-sections .proj-link-openable').length;
      const staticLinks = document.querySelectorAll('#projects-detail-sections .proj-link-static').length;
      return {
        viewHidden: view.hidden,
        hash: window.location.hash,
        listCount: listItems.length,
        heroTitle: document.querySelector('.proj-hero-title')?.textContent || '',
        sections,
        primaryBadges,
        actionTexts,
        openableLinks,
        staticLinks,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth
      };
    })()`);
    assert.equal(projState.viewHidden, false);
    assert.equal(projState.hash, '#projects');
    assert.equal(projState.listCount, 3);
    assert.equal(projState.heroTitle, '牛马工厂桌面端原生工作台升级');
    assert.deepEqual(projState.sections, ['文档与链接', '成员与职责', '待办', '最近进展']);
    assert.deepEqual(projState.primaryBadges, ['主文档'], 'primary doc must not duplicate 文档 badge');
    assert.deepEqual(projState.actionTexts, ['↗', '↗'], 'openable links should show concise arrow without repetitive 打开 text');
    assert.equal(projState.openableLinks, 2);
    assert.equal(projState.staticLinks, 1);
    assert.equal(projState.overflowX, false);

    // Verify Project Home cover banner + non-duplicate wall photos + zero overlap on wide 1440px viewport
    const homeCheck = await cdp.eval(`(() => {
      const cover = document.querySelector('#projects-detail-hero .proj-cover-stage');
      const wallWrap = document.getElementById('projects-photo-wall-wrap');
      const sectionsEl = document.getElementById('projects-detail-sections');
      const wallIds = Array.from(document.querySelectorAll('#projects-photo-wall .proj-photo-card')).map(c => c.dataset.photoId);
      const secRect = sectionsEl.getBoundingClientRect();
      const wallRect = wallWrap.getBoundingClientRect();
      const coverImgSrc = document.querySelector('#projects-detail-hero .proj-cover-img')?.getAttribute('src') || '';
      const wallImgSrcs = Array.from(document.querySelectorAll('#projects-photo-wall .proj-photo-img')).map(i => i.getAttribute('src') || '');
      return {
        hasCover: Boolean(cover),
        coverImgSrc,
        wallImgSrcs,
        wallHidden: wallWrap.hidden,
        wallLayout: document.getElementById('projects-photo-wall')?.dataset.layout || '',
        wallIds,
        addBtnVisible: Boolean(document.getElementById('projects-add-photo-btn')),
        nonOverlappingWide: wallRect.left >= secRect.right - 2
      };
    })()`);
    assert.equal(homeCheck.hasCover, true, 'cover banner must render in hero');
    assert.equal(homeCheck.coverImgSrc.endsWith('/banner.png'), true, 'cover banner must load full url, not /thumb');
    assert.equal(homeCheck.wallImgSrcs.every(s => s.endsWith('/thumb')), true, 'wall photos must load thumbUrl when available');
    assert.equal(homeCheck.wallHidden, false);
    assert.equal(homeCheck.wallLayout, 'freeform', 'wide side-by-side photo wall must be freeform draggable');
    assert.deepEqual(homeCheck.wallIds, ['p-wall-1', 'p-wall-2'], 'cover photo p-banner must NOT be duplicated on the wall');
    assert.equal(homeCheck.addBtnVisible, true);
    assert.equal(homeCheck.nonOverlappingWide, true, 'on wide 1440px screen photo wall must sit in whitespace beside sections without overlapping');
    await cdp.screenshot('01-projects-wide-light.png');

    // Test real pointer drag on freeform wall photo -> commits projects.photos.edit(move)
    await cdp.eval(`(() => {
      const card = document.querySelector('#projects-photo-wall .proj-photo-card[data-photo-id="p-wall-1"]');
      const r = card.getBoundingClientRect();
      const sx = r.left + r.width / 2, sy = r.top + r.height / 2;
      card.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: sx, clientY: sy, bubbles: true }));
      card.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, button: 0, clientX: sx + 40, clientY: sy + 30, bubbles: true }));
      card.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, button: 0, clientX: sx + 40, clientY: sy + 30, bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 150));
    const dragMoveCall = await cdp.eval(`window.__mockCalls.find(c => c.name === 'projects.photos.edit' && c.input && c.input.action === 'move')`);
    assert.equal(dragMoveCall?.input?.photoId, 'p-wall-1', 'pointer drag must commit move');
    assert.ok(dragMoveCall?.input?.x > 0.12 && dragMoveCall?.input?.x <= 1);
    assert.ok(dragMoveCall?.input?.y > 0.12 && dragMoveCall?.input?.y <= 1);

    // Test real keyboard arrow nudge on wall photo -> commits projects.photos.edit(move)
    const movesBeforeKey = await cdp.eval(`window.__mockCalls.filter(c => c.name === 'projects.photos.edit' && c.input && c.input.action === 'move').length`);
    await cdp.eval(`(() => {
      const card = document.querySelector('#projects-photo-wall .proj-photo-card[data-photo-id="p-wall-1"]');
      card.focus();
      card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    })()`);
    await new Promise(r => setTimeout(r, 150));
    const movesAfterKey = await cdp.eval(`window.__mockCalls.filter(c => c.name === 'projects.photos.edit' && c.input && c.input.action === 'move').length`);
    assert.ok(movesAfterKey > movesBeforeKey, 'keyboard arrow must commit move');

    // Test uncovering banner -> cover disappears and p-banner reappears on the wall!
    await cdp.eval(`document.querySelector('.proj-cover-act-btn').click()`);
    await new Promise(r => setTimeout(r, 200));
    const afterUncover = await cdp.eval(`(() => ({
      hasCover: Boolean(document.querySelector('#projects-detail-hero .proj-cover-stage')),
      wallIds: Array.from(document.querySelectorAll('#projects-photo-wall .proj-photo-card')).map(c => c.dataset.photoId)
    }))()`);
    assert.equal(afterUncover.hasCover, false);
    assert.ok(afterUncover.wallIds.includes('p-banner'), 'uncovered banner photo must reappear on the wall');

    // Restore banner via wall photo '横幅' button
    await cdp.eval(`(() => {
      const card = document.querySelector('#projects-photo-wall .proj-photo-card[data-photo-id="p-banner"]');
      Array.from(card.querySelectorAll('button')).find(b => b.textContent === '横幅').click();
    })()`);
    await new Promise(r => setTimeout(r, 200));
    assert.equal(await cdp.eval(`Boolean(document.querySelector('#projects-detail-hero .proj-cover-stage'))`), true);

    // Test real local input[type=file] -> canvas WebP re-encoding:
    // 1) Large 2400x1600 PNG -> full <=1920/3MiB WebP + separate thumbBytes <=480/256KiB WebP
    // 2) Small 320x240 PNG -> reuses full bytes as thumbBytes (<=480, <=256KiB)
    await cdp.eval(`(async () => {
      async function makePngFile(w, h, name) {
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        const g = ctx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, '#c65020'); g.addColorStop(1, '#1d4ed8');
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#faf9f6'; ctx.fillRect(Math.round(w * 0.1), Math.round(h * 0.15), Math.round(w * 0.4), Math.round(h * 0.35));
        const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
        return new File([blob], name, { type: 'image/png' });
      }
      const bigFile = await makePngFile(2400, 1600, 'raw-camera-shot.png');
      const smallFile = await makePngFile(320, 240, 'tiny-sketch.png');
      const dt = new DataTransfer();
      dt.items.add(bigFile);
      dt.items.add(smallFile);
      const input = document.getElementById('projects-photo-input');
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 700));
    const addCalls = await cdp.eval(`window.__photoAddCalls`);
    assert.equal(addCalls.length, 2, 'serial multi-file import must invoke projectHome.add for both photos');
    const [bigCall, smallCall] = addCalls;
    assert.equal(bigCall.name, 'raw-camera-shot.webp');
    assert.ok(bigCall.byteLength > 0 && bigCall.byteLength <= 3 * 1024 * 1024);
    assert.deepEqual(bigCall.header.slice(0, 4), [82, 73, 70, 70], 'full bytes must start with RIFF');
    assert.deepEqual(bigCall.header.slice(8, 12), [87, 69, 66, 80], 'full bytes must be WebP');
    assert.equal(bigCall.hasThumb, true, 'large photo must also produce thumbBytes');
    assert.equal(bigCall.thumbReused, false, 'large 2400x1600 photo must encode separate <=480 thumbBytes');
    assert.ok(bigCall.thumbByteLength > 0 && bigCall.thumbByteLength <= 256 * 1024);
    assert.deepEqual(bigCall.thumbHeader.slice(0, 4), [82, 73, 70, 70], 'thumbBytes must start with RIFF');
    assert.deepEqual(bigCall.thumbHeader.slice(8, 12), [87, 69, 66, 80], 'thumbBytes must be WebP');

    assert.equal(smallCall.name, 'tiny-sketch.webp');
    assert.equal(smallCall.hasThumb, true, 'small photo must supply thumbBytes');
    assert.equal(smallCall.thumbReused, true, 'small <=480 & <=256KiB photo must reuse main bytes as thumbBytes');
    assert.equal(smallCall.thumbByteLength, smallCall.byteLength);

    // Click first openable link -> verify links.open({ target }) invoked
    await cdp.eval(`document.querySelector('#projects-detail-sections .proj-link-openable').click()`);
    await new Promise(r => setTimeout(r, 120));
    const openedLink = await cdp.eval(`window.__mockCalls.find(c => c.name === 'links.open')`);
    assert.equal(openedLink?.input?.target, 'F:/docs/desktop-workbench-spec.md');

    // Switch to project without primary doc AND with 0 photos -> keeps original homepage cleanly (wall hidden, no big placeholder!)
    await cdp.eval(`document.querySelector('[data-project-id="proj-quant-b016"]').click()`);
    await new Promise(r => setTimeout(r, 200));
    const noPrimaryCheck = await cdp.eval(`(() => ({
      primaryRows: document.querySelectorAll('#projects-detail-sections .proj-link-primary').length,
      hasPrimaryText: document.getElementById('projects-detail-sections').textContent.includes('主文档'),
      wallHidden: document.getElementById('projects-photo-wall-wrap').hidden,
      hasCover: Boolean(document.querySelector('#projects-detail-hero .proj-cover-stage')),
      addBtnVisible: Boolean(document.getElementById('projects-add-photo-btn'))
    }))()`);
    assert.equal(noPrimaryCheck.primaryRows, 0, 'project without primary:true link must not highlight index 0 as primary');
    assert.equal(noPrimaryCheck.hasPrimaryText, false);
    assert.equal(noPrimaryCheck.wallHidden, true, 'unset project must hide photo wall without empty dropzone');
    assert.equal(noPrimaryCheck.hasCover, false);
    assert.equal(noPrimaryCheck.addBtnVisible, true, 'unset project still shows subtle add-photo entry');

    // Switch to sparse project (0 sections, 2 wall photos) -> renders clean open gallery wall below Hero
    await cdp.eval(`document.querySelector('[data-project-id="proj-sparse"]').click()`);
    await new Promise(r => setTimeout(r, 200));
    const sparseCheck = await cdp.eval(`(() => ({
      sections: document.querySelectorAll('#projects-detail-sections .proj-section').length,
      wallHidden: document.getElementById('projects-photo-wall-wrap').hidden,
      wallCount: document.querySelectorAll('#projects-photo-wall .proj-photo-card').length
    }))()`);
    assert.equal(sparseCheck.sections, 0, 'sparse project with no links/members/todos/progress must render zero empty modules');
    assert.equal(sparseCheck.wallHidden, false);
    assert.equal(sparseCheck.wallCount, 2);
    await cdp.screenshot('02-projects-sparse-gallery-light.png');

    // Switch back to first project & click member chip '豹拉' -> opens Employee view and verify 「独立提问」 copy
    await cdp.eval(`document.querySelector('[data-project-id="proj-desktop-v2"]').click()`);
    await new Promise(r => setTimeout(r, 200));
    await cdp.eval(`Array.from(document.querySelectorAll('.proj-worker-chip-btn')).find(b => b.textContent === '豹拉').click()`);
    await new Promise(r => setTimeout(r, 250));
    const empCheck = await cdp.eval(`(() => ({
      viewHidden: document.getElementById('view-library').hidden,
      title: document.getElementById('library-title')?.textContent || '',
      branchBtnText: document.getElementById('library-branch-btn')?.textContent || '',
      branchBtnTitle: document.getElementById('library-branch-btn')?.title || '',
      hasOldCopy: document.body.textContent.includes('另开普通会话')
    }))()`);
    assert.equal(empCheck.viewHidden, false);
    assert.equal(empCheck.title, '豹拉');
    assert.equal(empCheck.branchBtnText, '独立提问');
    assert.ok(empCheck.branchBtnTitle.includes('独立提问'));
    assert.equal(empCheck.hasOldCopy, false);

    // 3. Click Connectors icon -> verify read-only cards, deviceId pill, collapsed by default, expand details
    await cdp.eval(`document.getElementById('nav-connectors-btn').click()`);
    await new Promise(r => setTimeout(r, 250));
    const connState = await cdp.eval(`(() => {
      const cards = document.querySelectorAll('#connectors-grid .conn-card');
      const stateLabels = Array.from(document.querySelectorAll('#connectors-grid .conn-state-badge')).map(b => b.textContent.trim());
      const openDetails = document.querySelectorAll('#connectors-grid details[open]').length;
      const totalDetails = document.querySelectorAll('#connectors-grid details').length;
      const actionButtonsInsideCards = document.querySelectorAll('#connectors-grid button').length;
      return {
        viewHidden: document.getElementById('view-connectors').hidden,
        hash: window.location.hash,
        devicePill: document.getElementById('connectors-device-pill')?.textContent || '',
        summaryPill: document.getElementById('connectors-summary-pill')?.textContent || '',
        cardCount: cards.length,
        stateLabels,
        hasRawDraft: document.getElementById('connectors-grid').textContent.includes('draft'),
        openDetails,
        totalDetails,
        actionButtonsInsideCards,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth
      };
    })()`);
    assert.equal(connState.viewHidden, false);
    assert.equal(connState.hash, '#connectors');
    assert.equal(connState.devicePill, '设备 · WIN-WORKSTATION-01');
    assert.equal(connState.summaryPill, '1/4 可用');
    assert.equal(connState.cardCount, 4);
    assert.deepEqual(connState.stateLabels, ['可用', '待配置', '草稿', '已停用']);
    assert.equal(connState.hasRawDraft, false, 'draft state must render in concise Chinese without raw English draft');
    assert.equal(connState.openDetails, 0, 'connector details must be collapsed by default');
    assert.equal(connState.totalDetails, 3, 'connector without actions & setup must not show empty details disclosure');
    assert.equal(connState.actionButtonsInsideCards, 0, 'connectors view must be strictly read-only with no execute/auth buttons');
    assert.equal(connState.overflowX, false);

    // Expand first two connector details and take light + dark screenshots
    await cdp.eval(`document.querySelectorAll('#connectors-grid details summary')[0].click(); document.querySelectorAll('#connectors-grid details summary')[1].click();`);
    await new Promise(r => setTimeout(r, 150));
    const expandedCount = await cdp.eval(`document.querySelectorAll('#connectors-grid details[open]').length`);
    assert.equal(expandedCount, 2);
    await cdp.screenshot('02-connectors-light.png');

    // Switch to dark theme and screenshot both views
    await cdp.eval(`document.documentElement.setAttribute('data-theme', 'dark')`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.screenshot('03-connectors-dark.png');

    await cdp.eval(`document.getElementById('nav-projects-btn').click()`);
    await new Promise(r => setTimeout(r, 180));
    await cdp.screenshot('04-projects-dark.png');

    // Narrow viewport check (560x720) — switches cleanly to responsive grid with zero horizontal overflow
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 560,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false
    });
    await new Promise(r => setTimeout(r, 220));
    const narrowCheck = await cdp.eval(`(() => ({
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      wallLayout: document.getElementById('projects-photo-wall')?.dataset.layout || ''
    }))()`);
    assert.equal(narrowCheck.overflowX, false, 'narrow viewport must not horizontally overflow');
    await cdp.screenshot('05-projects-narrow.png');

    assert.deepEqual(pageErrors, [], 'zero page runtime errors');
    assert.deepEqual(consoleErrors, [], 'zero console/CSP errors');
    console.log('PASS: Projects Workbench, Connectors, and 独立提问 E2E + CSP + responsive verification succeeded.');
  } finally {
    await browser.dispose();
    server.close();
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
