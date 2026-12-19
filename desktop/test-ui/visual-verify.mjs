// Local-only visual, CSP, and E2E verification harness using headless Chrome + loopback 127.0.0.1.
// Verifies browser-style tab bar (natural width, avatars + neutral placeholder, few/many tabs, long Chinese names,
// narrow 540x420, tab overflow picker, drag spacer, direct worker talk/offline, and legacy v1 degradation).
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
const shotsDir = process.argv.includes('--scratch')
  ? path.join(desktopRoot, '.qa', 'visual-current')
  : path.join(testUiDir, 'screenshots');

const MIME = {
  html: 'text/html; charset=UTF-8',
  js: 'application/javascript; charset=UTF-8',
  css: 'text/css; charset=UTF-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  webp: 'image/webp',
  woff2: 'font/woff2'
};

// Generate tiny valid 32x32 PNG avatar fixtures purely in memory for local test server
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

function makeAvatarPng(bgRgb, fgRgb) {
  const size = 32;
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    row[0] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - 15.5;
      const dyHead = y - 11.5;
      const dyBody = y - 27.5;
      const isHead = dx * dx + dyHead * dyHead <= 5.6 * 5.6;
      const isBody = (dx * dx) / (10.5 * 10.5) + (dyBody * dyBody) / (9.2 * 9.2) <= 1;
      const rgb = (isHead || isBody) ? fgRgb : bgRgb;
      const off = 1 + x * 4;
      row[off] = rgb[0];
      row[off + 1] = rgb[1];
      row[off + 2] = rgb[2];
      row[off + 3] = 255;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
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

function makeTinyBmp(width, height, bgRgb, fgRgb) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelSize = rowStride * height;
  const fileSize = 54 + pixelSize;
  const buf = Buffer.alloc(fileSize);
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(pixelSize, 34);
  for (let y = 0; y < height; y++) {
    const rowOff = 54 + (height - 1 - y) * rowStride;
    for (let x = 0; x < width; x++) {
      const border = x < 4 || y < 4 || x >= width - 4 || y >= height - 4;
      const rgb = border ? fgRgb : bgRgb;
      const off = rowOff + x * 3;
      buf[off] = rgb[2];
      buf[off + 1] = rgb[1];
      buf[off + 2] = rgb[0];
    }
  }
  return buf;
}

const AVATAR_FIXTURES = {
  'avatars/baola.png': makeAvatarPng([200, 80, 31], [255, 250, 244]),
  'avatars/baochong.png': makeAvatarPng([37, 99, 235], [244, 248, 255]),
  'avatars/aniu.png': makeAvatarPng([21, 128, 61], [242, 253, 246]),
  'avatars/xiaoma.png': makeAvatarPng([124, 58, 237], [248, 245, 255]),
  'file-preview/diagram.png': makeAvatarPng([15, 118, 110], [240, 253, 250]),
  'file-preview/sample.bmp': makeTinyBmp(48, 32, [238, 242, 255], [79, 70, 229]),
  'file-preview/missing-broken.png': Buffer.from('not-a-valid-raster-image')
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
  throw new Error('未找到本地 Chrome / Edge 浏览器用于无头截图验收。');
}

async function startStaticServer() {
  const assets = JSON.parse(await fs.readFile(path.join(rendererDir, 'assets.json'), 'utf8'));
  const allowed = new Set(assets);
  const tileFitPng = makeAvatarPng([30, 64, 175], [239, 246, 255]);
  const tilePatchPng = makeAvatarPng([15, 118, 110], [204, 251, 241]);
  const tileRequests = [];

  const server = http.createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0].replace(/^\//, '') || 'index.html';
    if (pathname === '__tile-requests') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=UTF-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(tileRequests));
      return;
    }
    if (pathname === '__tile-requests-reset') {
      tileRequests.length = 0;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=UTF-8', 'Cache-Control': 'no-store' });
      res.end('[]');
      return;
    }
    const chatImgM = /^chat-image\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(pathname);
    if (chatImgM) {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      });
      res.end(tileFitPng);
      return;
    }
    const tileM = /^local-tiles\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/(fit|(?:0|[1-9]\d{0,6})\/(?:0|[1-9]\d{0,6}))$/i.exec(pathname);
    if (tileM) {
      tileRequests.push(pathname);
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      });
      res.end(tileM[2] === 'fit' ? tileFitPng : tilePatchPng);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(AVATAR_FIXTURES, pathname)) {
      res.writeHead(200, {
        'Content-Type': pathname.endsWith('.bmp') ? 'image/bmp' : 'image/png',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      });
      res.end(AVATAR_FIXTURES[pathname]);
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
  return { server, url: `http://127.0.0.1:${port}/index.html`, tileRequests };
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

const KATEX_TEST_MD = [
  '中文混排：设$x_1 + x_2 > 0$，则有 \\(\\alpha_i + \\beta_j = \\frac{\\pi}{2}\\)。',
  '',
  '$$',
  '\\int_0^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}',
  '$$',
  '',
  '\\[\\sum_{k=1}^{n} a_k x^k = a_1 x + a_2 x^2 + a_3 x^3 + a_4 x^4 + a_5 x^5 + a_6 x^6 + a_7 x^7 + a_8 x^8 + a_9 x^9 + a_{10} x^{10} + a_{11} x^{11} + a_{12} x^{12} + \\cdots + a_n x^n\\]',
  '',
  '价格保护：原价 $99.9，现价 $79.9（$10 到 $20）；行内代码 `$E=mc^2$`；未闭合 $a+b 与错误命令 $\\nonexistentcmd{x}$ 与不信任命令 $\\href{javascript:alert(1)}{click}$。',
  '',
  '```tex',
  '$$\\frac{1}{2}$$',
  '```'
].join('\n');

function buildMockPreload(mode) {
  return `(() => {
    const now = Date.now();
    const subs = new Set();
    const winSubs = new Set();
    let maximized = false;
    const emit = (sessionId, operationId) => { for (const fn of subs) fn({ sessionId, operationId }); };
    const ok = value => ({ ok: true, value: structuredClone(value) });
    const err = (code, message) => ({ ok: false, error: { code, message } });

    const isLegacyV1 = ${JSON.stringify(mode === 'v1-legacy')};
    const providers = isLegacyV1
      ? [
        { id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' },
        { id: 'claude', name: 'Claude Code', found: true, kind: 'launcher', adapter: 'detect-only' },
        { id: 'pi', name: 'Pi', found: false, kind: null, adapter: 'detect-only' },
        { id: 'agy', name: 'Antigravity (agy)', found: false, kind: null, adapter: 'detect-only' }
      ]
      : [
        { id: 'codex', name: 'Codex', found: true, kind: 'native', adapter: 'chat' },
        { id: 'claude', name: 'Claude Code', found: true, kind: 'launcher', adapter: 'chat' },
        { id: 'pi', name: 'Pi', found: true, kind: 'package', adapter: 'chat' },
        { id: 'agy', name: 'Antigravity (agy)', found: true, kind: 'native', adapter: 'detect-only' },
        { id: 'kimi', name: 'Kimi', found: true, kind: 'package', adapter: 'chat' },
        { id: 'zcode', name: 'ZCode', found: false, kind: null, adapter: 'chat' }
      ];

    const sessions = new Map();
    const ops = new Map();
    const stagedChatImages = new Map();
    let stageImgSeq = 0;
    let seq = 0;

    if (!isLegacyV1) {
      const s1 = {
        id: '11111111-1111-4111-8111-111111111111',
        providerId: 'claude',
        model: 'claude-sonnet-4-6',
        title: '排查桌面多标签在窄窗与超长中文标题下的布局体验',
        updatedAt: now - 2 * 60 * 1000,
        turns: [
          {
            seq: ++seq,
            operationId: '00000000-0000-4000-8000-000000000001',
            state: 'completed',
            prompt: '请确认普通会话标签仍显示会话标题，且不会被员工头像样式影响。',
            answer: ${JSON.stringify(mode === 'katex-math' ? KATEX_TEST_MD : '已确认普通会话保持会话标题和圆点标识，员工标签使用头像加完整显示名，互不混淆。')},
            error: null,
            createdAt: now - 15 * 60 * 1000,
            finishedAt: now - 15 * 60 * 1000 + 1400
          }
        ]
      };
      sessions.set(s1.id, s1);

      const mdFixture = ${JSON.stringify([
        '## 桌面发版验收摘要',
        '',
        '第一行结论：支持 **加粗**、`npm test` 行内代码、[安全文档](https://example.com/docs)、[本机服务](http://localhost:3000/status)、[内网服务](http://192.168.1.24:3100/) 与本地链接 [设计说明](C:/ox-factory/README.md)、[中文文件](file://localhost/C:/My%20Docs/中文%20说明.md#L18)、[空格路径](C:/My Docs/说明.md#L12)。',
        '第二行保留普通换行；非安全或受限链接保持可选中纯文本：[明文HTTP](http://example.com/plain)、[元数据](https://169.254.169.254/latest/meta-data)、[带认证](https://user:pass@example.com/secret)、[危险链接](javascript:alert(3))、[远端UNC](file://evil/share/a.txt)；注入 <script>alert(1)</script><img src="https://evil.example/x.png" onerror="alert(2)"> 与 ![远图](https://evil.example/pic.png)。',
        '',
        '- 员工与普通会话统一安全 DOM 渲染',
        '- 禁止 raw HTML 与危险 scheme',
        '',
        '1. 先核对单元回归测试',
        '2. 再核对无头浏览器截图',
        '',
        '```js',
        'const safe = true;',
        'console.log("<b>no raw html</b>");',
        '```',
        '',
        '| 模块 | 状态 | 备注 |',
        '| :--- | :---: | ---: |',
        '| Markdown | **通过** | 安全 DOM |',
        '| 发送按钮 | 通过 | 按员工隔离 |'
      ].join('\n'))};

      const s2 = {
        id: '22222222-2222-4222-8222-222222222222',
        providerId: 'codex',
        model: 'gpt-5.4',
        title: '桌面发版验收清单',
        updatedAt: now - 40 * 60 * 1000,
        turns: [
          {
            seq: ++seq,
            operationId: '00000000-0000-4000-8000-000000000002',
            state: 'completed',
            prompt: ${JSON.stringify('请输出 **发版 Markdown** 验收清单：\n- 核对 `queue | steer` 表格')},
            answer: mdFixture,
            error: null,
            createdAt: now - 40 * 60 * 1000,
            finishedAt: now - 40 * 60 * 1000 + 900
          }
        ]
      };
      sessions.set(s2.id, s2);
    }

    const employees = [
      { id: 'emp-baola', title: '豹拉', providerId: 'codex', model: 'gpt-5.4', modelSource: 'configured', lastMessagePreview: '已完成构建校验，请查看最新报告', humanUnreadCount: 3, lastUnreadAt: now - 4 * 60 * 1000, updatedAt: now - 5 * 60 * 1000, sourceLabel: '本机工厂', avatarUrl: 'avatars/baola.png' },
      { id: 'emp-baochong', title: '豹冲', providerId: 'agy', humanUnreadCount: 120, lastUnreadAt: now - 2 * 60 * 1000, updatedAt: 0, sourceLabel: '本机工厂' }, // missing avatar + unknown/0 updatedAt + 99+ unread
      { id: 'emp-longname', title: '资深跨端桌面客户端架构与性能负责人王小牛', providerId: 'claude', model: 'claude-sonnet-4-6', modelSource: 'recent', lastMessagePreview: '已整理完性能火焰图摘要', humanUnreadCount: 0, lastUnreadAt: null, updatedAt: now - 20 * 60 * 1000, sourceLabel: '本机工厂', avatarUrl: 'avatars/aniu.png' },
      { id: 'emp-offline', title: '小马同学', providerId: 'pi', updatedAt: now - 35 * 60 * 1000, sourceLabel: '本机工厂', avatarUrl: 'avatars/xiaoma.png' },
      { id: 'emp-05', title: '运维阿牛', providerId: 'codex', humanUnreadCount: 4, lastUnreadAt: now - 3 * 60 * 1000, updatedAt: now - 50 * 60 * 1000, sourceLabel: '本机工厂', avatarUrl: 'avatars/baochong.png' },
      { id: 'emp-06', title: '测试工程师林夕', providerId: 'claude', updatedAt: now - 65 * 60 * 1000, sourceLabel: '本机工厂' },
      { id: 'emp-07', title: '文档整理专员小鹿', providerId: 'kimi', updatedAt: now - 80 * 60 * 1000, sourceLabel: '本机工厂', avatarUrl: 'avatars/aniu.png' },
      { id: 'emp-08', title: '安全审计员陈默', providerId: 'codex', updatedAt: now - 95 * 60 * 1000, sourceLabel: '本机工厂', avatarUrl: 'avatars/baola.png' },
      { id: 'emp-09', title: '产品策划阿橙', providerId: 'claude', updatedAt: now - 110 * 60 * 1000, sourceLabel: '本机工厂' },
      { id: 'emp-10', title: '前端交互设计师苏晴', providerId: 'agy', updatedAt: now - 130 * 60 * 1000, sourceLabel: '本机工厂', avatarUrl: 'avatars/xiaoma.png' },
      { id: 'emp-11', title: '构建与打包负责人老周', providerId: 'codex', updatedAt: now - 150 * 60 * 1000, sourceLabel: '本机工厂', avatarUrl: 'avatars/baochong.png' },
      { id: 'emp-12', title: '接口联调协调员小满', providerId: 'pi', updatedAt: now - 170 * 60 * 1000, sourceLabel: '本机工厂' }
    ];
    window.__mockEmployees = employees;
    window.__libraryUnreadLog = { markRead: [], refreshUnread: [] };

    const summary = ({ turns, ...rest }) => rest;
    const api = {
      version: 1,
      providers: {
        async list() { return ok(providers); },
        async check({ id }) {
          const p = providers.find(x => x.id === id);
          if (!p || !p.found) return err('missing', '这台电脑上没有找到这个客户端。');
          if (p.adapter !== 'chat') return err('unsupported', '当前版本仅检测这个客户端，还不能用它对话。');
          if (id === 'pi') return ok({ id, version: '0.85.1', ready: true, auth: 'unverified' });
          return ok({ id, version: '0.153.4-mock', ready: true, auth: 'verified' });
        }
      },
      sessions: {
        async list({ limit = 50, before, archived = false } = {}) {
          const wantArchived = Boolean(archived);
          const all = [...sessions.values()]
            .filter(s => Boolean(s.archived) === wantArchived)
            .filter(s => !before || s.updatedAt < before.updatedAt || (s.updatedAt === before.updatedAt && s.id < before.id))
            .sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
          const items = all.slice(0, limit).map(summary);
          const last = items.at(-1);
          return ok({ items, next: all.length > limit ? { id: last.id, updatedAt: last.updatedAt } : null });
        },
        async get({ id, beforeSeq = Infinity, limit = 50 }) {
          const s = sessions.get(id);
          if (!s) return err('notFound', '找不到这段对话。');
          const all = s.turns.filter(t => t.seq < beforeSeq);
          const turns = all.slice(-limit);
          return ok({ session: summary(s), turns, nextBeforeSeq: all.length > limit ? turns[0].seq : null });
        },
        async create(input) {
          window.__createPayloads = window.__createPayloads || [];
          window.__createPayloads.push(structuredClone(input));
          const { providerId, title, model } = input;
          const p = providers.find(x => x.id === providerId);
          if (!p || !p.found || p.adapter !== 'chat') return err('unsupported', '暂不支持对话');
          if (!title || !title.trim() || title.trim().length > 80) return err('invalid', '名称无效');
          const s = { id: crypto.randomUUID(), providerId, ...(typeof model === 'string' && model ? { model } : {}), title: title.trim(), updatedAt: Date.now(), turns: [] };
          sessions.set(s.id, s);
          emit(s.id);
          return ok(summary(s));
        },
        async send({ sessionId, operationId, text, attachmentIds }) {
          window.__sendPayloads = window.__sendPayloads || [];
          window.__sendPayloads.push(structuredClone({ sessionId, operationId, text, attachmentIds }));
          const s = sessions.get(sessionId);
          if (!s) return err('notFound', '找不到这段对话。');
          const forcedErr = window.__mockNextSendError || null;
          window.__mockNextSendError = null;
          if (forcedErr) return err(forcedErr.code || 'unsupported', forcedErr.message || '当前 AI 不支持发送图片');
          const old = ops.get(operationId);
          if (old) return old.s === s && old.t.prompt === text ? ok({ operationId, duplicate: true }) : err('conflict', '请求冲突');
          const atts = Array.isArray(attachmentIds)
            ? attachmentIds.map(id => stagedChatImages.get(id)).filter(Boolean)
            : [];
          const t = { seq: ++seq, operationId, state: 'running', prompt: text, ...(atts.length ? { attachments: structuredClone(atts) } : {}), answer: null, error: null, createdAt: Date.now(), finishedAt: null };
          s.turns.push(t);
          s.updatedAt = t.createdAt;
          ops.set(operationId, { s, t });
          emit(sessionId, operationId);
          setTimeout(() => {
            t.finishedAt = Date.now();
            s.updatedAt = t.finishedAt;
            t.state = 'completed';
            t.answer = atts.length ? '已收到你的图片，画面清晰。' : '这是联调样例回复，不是真实模型。';
            emit(sessionId, operationId);
          }, 80);
          return ok({ operationId, duplicate: false });
        },
        onChange(fn) {
          subs.add(fn);
          return () => subs.delete(fn);
        }
      }
    };

    if (!isLegacyV1) {
      api.sessions.archive = async ({ id, archived }) => {
        window.__archiveCalls = window.__archiveCalls || [];
        window.__archiveCalls.push({ id, archived: Boolean(archived) });
        const s = sessions.get(id);
        if (!s) return err('notFound', '找不到这段对话。');
        s.archived = Boolean(archived);
        emit(id);
        return ok(summary(s));
      };
      api.providers.models = async ({ id }) => ok({
        items: id === 'claude'
          ? [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }]
          : id === 'pi'
            ? [
              { id: 'openai-codex/gpt-5.4', label: 'gpt-5.4 · openai-codex' },
              { id: 'openai-codex/gpt-5.4-mini', label: 'gpt-5.4-mini · openai-codex' }
            ]
            : [{ id: 'gpt-5.4', label: 'GPT-5.4' }],
        allowCustom: true
      });
      api.providers.configure = async () => ok({ configured: true });

      api.window = {
        async minimize() { return ok({ maximized }); },
        async toggleMaximize() {
          maximized = !maximized;
          for (const fn of winSubs) fn({ maximized });
          return ok({ maximized });
        },
        async close() { return ok(true); },
        async getState() { return ok({ maximized }); },
        onState(fn) { winSubs.add(fn); return () => winSubs.delete(fn); }
      };

      const receipts = new Map();
      api.library = {
        async list({ query } = {}) {
          const delayMs = Number(window.__mockLibraryListDelayMs || 0);
          if (delayMs > 0) {
            window.__mockLibraryListDelayMs = 0;
            await new Promise(r => setTimeout(r, delayMs));
          }
          const items = employees.filter(x => !query || x.title.includes(query));
          return ok({
            source: { connected: true, label: '本机工厂 · ox-factory', sourceId: 'src-ox-local' },
            items: items.map(x => ({ ...x })),
            next: null
          });
        },
        async get({ id }) {
          const item = employees.find(x => x.id === id);
          if (!item) return err('notFound', '找不到该员工记录。');
          const IMG_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
          const IMG_REPLY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
          const isChatImagesMode = ${JSON.stringify(mode === 'chat-images')};
          const baseMsgs = [
            {
              id: id + ':q1',
              role: 'user',
              text: ${JSON.stringify('## 派活检查\n请核对 **标签栏头像** 与 `natural-width` 在常见中文名和极多标签时的显示效果。')},
              ...(isChatImagesMode ? {
                attachments: [
                  { id: IMG_USER_ID, name: 'user-shot.png', mimeType: 'image/png', size: 1024, url: window.location.origin + '/chat-image/' + IMG_USER_ID },
                  { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'evil.png', mimeType: 'image/png', size: 128, url: 'https://evil.example/tracker.png' }
                ]
              } : {}),
              time: now - 30 * 60 * 1000
            },
            {
              id: id + ':a1',
              role: 'assistant',
              text: ${JSON.stringify(mode === 'katex-math' ? KATEX_TEST_MD : (mode === 'chat-images' ? '已处理完成，结果图如下（Markdown 远图 ![外链](https://evil.example/pic.png) 不会加载）：' : '已确认：**员工标签**使用真实头像（缺图时使用中性占位），移除常态“员工”徽标；\n有空间时按自然宽度完整显示常见中文名，多标签或长名时才平滑收窄省略，并保留 `tab-overview-btn` 与顶栏拖动空间。'))},
              ...(isChatImagesMode ? {
                attachments: [
                  { id: IMG_REPLY_ID, name: 'result-chart.png', mimeType: 'image/png', size: 2048, url: window.location.origin + '/chat-image/' + IMG_REPLY_ID }
                ]
              } : {}),
              time: now - 28 * 60 * 1000
            }
          ];
          return ok({
            session: item,
            messages: baseMsgs,
            nextBefore: null
          });
        },
        async status({ id }) {
          if (id === 'emp-offline') {
            return ok({ online: false, canSend: false, reason: '当前工厂服务离线，历史记录仍可完整浏览，上线后点击刷新即可继续对话。' });
          }
          return ok({ online: true, canSend: true });
        },
        async talk(payload) {
          window.__talkPayloads = window.__talkPayloads || [];
          window.__talkPayloads.push(structuredClone(payload));
          const { operationId, text, mode } = payload;
          const forced = window.__mockNextTalkOutcome || '';
          window.__mockNextTalkOutcome = '';
          if (forced === 'unknown') {
            return err('internal', '连接中断，暂未确认是否送达。');
          }
          if (forced === 'unsupported') {
            return err('unsupported', '当前员工暂不支持发送图片。');
          }
          if (forced === 'failed') {
            receipts.set(operationId, { operationId, requestId: 'wtalk_fail_01', status: 'failed', mode, text, error: '员工执行异常，未自动重发。' });
            return ok({ operationId, requestId: 'wtalk_fail_01', status: 'failed', error: '员工执行异常，未自动重发。' });
          }
          receipts.set(operationId, { operationId, requestId: 'wtalk_demo_01', status: 'processing', mode, text });
          return ok({ operationId, requestId: 'wtalk_demo_01', status: 'processing' });
        },
        async receipt({ operationId }) {
          const rec = receipts.get(operationId);
          return ok({
            operationId,
            requestId: rec ? rec.requestId : 'wtalk_demo_01',
            status: rec ? rec.status : 'processing',
            ...(rec && rec.error ? { error: rec.error } : {})
          });
        },
        async chooseSource() {
          return ok({ connected: true, label: '本机工厂 · ox-factory', sourceId: 'src-ox-local' });
        },
        async markRead(payload) {
          window.__libraryUnreadLog.markRead.push(structuredClone(payload));
          const emp = employees.find(x => x.id === payload.id);
          if (emp && (!emp.lastUnreadAt || emp.lastUnreadAt <= payload.lastUnreadAt)) {
            emp.humanUnreadCount = 0;
            emp.lastUnreadAt = null;
          }
          return ok({ ok: true });
        },
        async refreshUnread(payload) {
          window.__libraryUnreadLog.refreshUnread.push(structuredClone(payload || {}));
          return ok({ ok: true });
        },
        async branch({ id }) {
          const item = employees.find(x => x.id === id);
          if (!item) return err('notFound', '找不到该记录。');
          const copy = {
            id: crypto.randomUUID(),
            providerId: item.providerId === 'agy' ? 'codex' : item.providerId,
            ...(item.model ? { model: item.model } : {}),
            title: item.title + '（桌面副本）',
            updatedAt: Date.now(),
            turns: []
          };
          sessions.set(copy.id, copy);
          emit(copy.id);
          return ok(summary(copy));
        }
      };
      let serviceState = {
        core: 'online',
        nativeRunning: 0,
        employeesRunning: 1,
        employeesQueued: 2,
        employeeService: 'online',
        lanOrigin: 'http://192.168.1.24:3100'
      };
      const mkQr = size => Array.from({ length: size }, (_, r) =>
        Array.from({ length: size }, (_, c) => {
          const inTL = r < 7 && c < 7;
          const inTR = r < 7 && c >= size - 7;
          const inBL = r >= size - 7 && c < 7;
          if (inTL || inTR || inBL) {
            const lr = inBL ? r - (size - 7) : r;
            const lc = inTR ? c - (size - 7) : c;
            if (lr === 0 || lr === 6 || lc === 0 || lc === 6) return '1';
            if (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4) return '1';
            return '0';
          }
          return (((r * 17 + c * 31 + r * c * 7) % 5) < 2) ? '1' : '0';
        }).join('')
      );
      window.__setMockService = patch => { serviceState = { ...serviceState, ...patch }; };
      window.__serviceCalls = { status: 0, start: 0, restart: 0, pair: 0 };
      api.service = {
        async status() { window.__serviceCalls.status++; return ok(serviceState); },
        async start() {
          window.__serviceCalls.start++;
          serviceState = { ...serviceState, core: 'online', nativeRunning: 0 };
          return ok({ started: true });
        },
        async restart() {
          window.__serviceCalls.restart++;
          return ok({ started: true });
        },
        async pair() {
          window.__serviceCalls.pair++;
          return ok({ origin: serviceState.lanOrigin || 'http://192.168.1.24:3100', modules: mkQr(29) });
        }
      };
      const browserSubs = new Set();
      const toolEventSubs = new Set();
      window.__workspaceLog = { browser: [], pdf: [], publish: [], reply: [], toolCalls: [], rememberLayout: [], flushLayout: [] };
      window.__emitToolEvent = ev => { for (const fn of toolEventSubs) fn(ev); };
      let mockPlugins = [
        {
          id: 'plug-summary',
          name: '日报助手',
          enabled: true,
          capabilities: ['ui.page', 'message.decorate', 'ai.ask'],
          source: 'builtin',
          needsApproval: false,
          settings: [{ id: 'summaryModel', title: '总结模型', type: 'model' }],
          contributes: {
            sidebar: [{ id: 'sb-daily', title: '每日摘要', page: 'summary' }],
            pages: [{
              id: 'summary',
              title: '每日摘要',
              text: '此插件页由受控纯文本与按钮组成，不向网页暴露任何宿主接口。',
              actions: [{ id: 'collect', title: '生成今日概览' }]
            }],
            fileActions: [{ id: 'summarize', title: '请总结这个文件', for: 'text' }],
            message: { suffix: '· 已由「日报助手」归档标记' },
            shortcuts: [{ key: 'Alt+K', action: 'collect' }]
          }
        },
        {
          id: 'plug-audit',
          name: '本地合规检查',
          enabled: false,
          capabilities: ['files.read'],
          source: 'local',
          needsApproval: true,
          contributes: {
            sidebar: [{ id: 'sb-audit', title: '合规报告', page: 'audit' }],
            pages: [{ id: 'audit', title: '合规报告', text: '仅在启用后可见。', actions: [{ id: 'scan', title: '扫描' }] }],
            fileActions: [{ id: 'audit-file', title: '不应出现的未启用动作', for: 'text' }],
            message: { prefix: '[不应出现的未启用前缀]' }
          }
        }
      ];
      const mockPluginSettings = { 'plug-summary': { summaryModel: null } };
      const mockFileActionRuns = new Map();

      window.__mockPickFolderCancelNext = false;
      window.__mockPickFolderCount = 0;
      window.__mockFileScopeValid = true;
      window.__mockPickFolderNextRoot = { rootId: 'root-demo', label: 'ox-factory 文档库' };
      window.__mockFileAccessMode = 'ask';
      window.__mockFileAccessApproveNext = true;
      window.__mockFileAccessReads = 0;
      window.__mockFileAccessActions = [];
      api.workspace = {
        async browser(input) {
          window.__workspaceLog.browser.push(structuredClone(input));
          if (input.action === 'open' || input.action === 'navigate') {
            setTimeout(() => {
              for (const fn of browserSubs) {
                fn({ id: input.id, url: input.url, title: '隔离浏览器示例页', canBack: input.action === 'navigate', canForward: false });
              }
            }, 30);
          }
          return ok({ id: input.id });
        },
        onBrowser(fn) { browserSubs.add(fn); return () => browserSubs.delete(fn); },
        async pdf(input) {
          window.__workspaceLog.pdf.push(structuredClone(input));
          return ok({ id: input.id });
        },
        async pickFolder() {
          window.__mockPickFolderCount++;
          if (window.__mockPickFolderCancelNext) {
            window.__mockPickFolderCancelNext = false;
            return ok(null);
          }
          return ok(structuredClone(window.__mockPickFolderNextRoot));
        },
        async fileAccess() {
          window.__mockFileAccessReads++;
          return ok({ mode: window.__mockFileAccessMode });
        },
        async configureFileAccess({ action }) {
          window.__mockFileAccessActions.push(action);
          if (action === 'request') {
            window.__mockFileAccessMode = window.__mockFileAccessApproveNext ? 'allowed' : 'declined';
            return ok({ mode: window.__mockFileAccessMode });
          }
          if (action === 'revoke') {
            window.__mockFileAccessMode = 'declined';
            return ok({ mode: window.__mockFileAccessMode });
          }
          return err('invalid', '无效操作');
        },
        async publish(payload) { window.__workspaceLog.publish.push(structuredClone(payload)); return ok(undefined); },
        async reply(payload) { window.__workspaceLog.reply.push(structuredClone(payload)); return ok(undefined); },
        async restoreLayout() {
          if (${JSON.stringify(mode === 'restore-layout')}) {
            return ok({
              v: 1,
              tabs: [
                { id: 'workbench', kind: 'workbench', title: '工作台' },
                { id: 'session:22222222-2222-4222-8222-222222222222', kind: 'session', title: '桌面发版验收清单' },
                { id: 'library:emp-baola', kind: 'library', title: '豹拉' },
                { id: 'browser:aaaa1111-2222-4333-8444-555566667777', kind: 'browser', title: '文档站', url: 'https://example.com/restored' },
                { id: 'files', kind: 'files', title: '文件', rootId: 'stale-root-never-restore', path: 'docs' },
                { id: 'plugin:plug-summary:summary', kind: 'plugin', title: '每日摘要' },
                { id: 'usage', kind: 'usage', title: '用量' }
              ],
              activeTabId: 'library:emp-baola',
              sidebarSection: 'library',
              drafts: {
                'session:22222222-2222-4222-8222-222222222222': '普通会话重启保留草稿',
                'library:emp-baola': '员工聊天重启保留草稿'
              }
            });
          }
          return ok(null);
        },
        rememberLayout(layout) { window.__workspaceLog.rememberLayout.push(structuredClone(layout)); },
        flushLayout(layout) { window.__workspaceLog.flushLayout.push(structuredClone(layout)); }
      };

      let mockModelSettings = {
        session: null,
        title: null,
        image: null,
        imageAdapter: false
      };
      let mockOpeningPrefs = { web: 'tab', files: 'tab' };
      window.__mockUsageMode = 'ready'; // 'ready' | 'trend-loading' | 'trend-unavailable' | 'desktop-zero'
      const mockPromotions = new Map();

      api.tools = {
        async list() {
          return ok({
            tools: [
              { name: 'files.list', description: '列目录', capability: 'files' },
              { name: 'files.preview', description: '只读多类型预览', capability: 'files' },
              { name: 'files.textPage', description: '按字节游标分页读取文本', capability: 'files' },
              { name: 'files.read', description: '只读预览', capability: 'files' },
              { name: 'files.scope', description: '校验目录授权有效性', capability: 'files' },
              { name: 'files.openLocation', description: '在文件夹或终端打开位置', capability: 'files' },
              ...(${JSON.stringify(mode === 'files-computer')} ? [
                { name: 'files.computer', description: '读取此电脑磁盘列表', capability: 'files' },
                { name: 'files.openDrive', description: '打开本机磁盘根目录', capability: 'files' }
              ] : []),
              { name: 'links.open', description: '统一打开链接', capability: 'links' },
              { name: 'plugins.list', description: '插件列表', capability: 'plugins' },
              { name: 'plugins.enable', description: '启用插件', capability: 'plugins' },
              { name: 'plugins.disable', description: '停用插件', capability: 'plugins' },
              { name: 'plugins.run', description: '执行插件', capability: 'plugins' },
              { name: 'plugins.settings.get', description: '读取插件设置', capability: 'plugins' },
              { name: 'plugins.settings.set', description: '保存插件设置', capability: 'plugins' },
              { name: 'plugins.runFileAction', description: '触发文件插件动作', capability: 'plugins' },
              { name: 'plugins.fileResult', description: '读取文件插件结果', capability: 'plugins' },
              { name: 'settings.models.get', description: '读取默认模型设置', capability: 'settings' },
              { name: 'settings.models.set', description: '保存默认模型设置', capability: 'settings' },
              { name: 'settings.opening.get', description: '读取链接打开方式', capability: 'settings' },
              { name: 'settings.opening.set', description: '保存链接打开方式', capability: 'settings' },
              { name: 'usage.read', description: '读取工厂与桌面用量', capability: 'usage' },
              { name: 'usage.workers', description: '分页读取员工用量快照', capability: 'usage' },
              { name: 'sessions.promote', description: '提交转员工申请', capability: 'sessions' },
              { name: 'sessions.promotion', description: '查询转员工状态', capability: 'sessions' },
              { name: 'flows.list', description: '列出协作流程模板', capability: 'flows.read' },
              { name: 'flows.get', description: '读取协作流程模板', capability: 'flows.read' },
              { name: 'flows.save', description: '保存协作流程草稿', capability: 'flows.author' },
              { name: 'flows.publish', description: '发布协作流程模板', capability: 'flows.author' },
              { name: 'flows.start', description: '启动协作流程运行', capability: 'flows.run' },
              { name: 'flows.runs', description: '列出协作流程运行', capability: 'flows.read' },
              { name: 'flows.run', description: '读取协作流程运行详情', capability: 'flows.read' },
              { name: 'flows.intervene', description: '向流程负责人发送干预消息', capability: 'flows.run' },
              { name: 'flows.stop', description: '停止协作流程运行', capability: 'flows.run' }
            ]
          });
        },
        async call(req) {
          window.__workspaceLog.toolCalls.push(structuredClone(req));
          if (req.name === 'files.list') {
            if (req.input.path === 'docs') {
              return ok({ entries: [{ name: 'architecture.md', type: 'file', size: 842 }], truncated: false });
            }
            if (${JSON.stringify(mode === 'files-large')}) {
              return ok({
                entries: [
                  { name: 'panorama.bmp', type: 'file', size: 29360128 },
                  { name: 'huge.log', type: 'file', size: 196608 }
                ],
                truncated: false
              });
            }
            return ok({
              entries: [
                { name: 'docs', type: 'folder', size: 0 },
                { name: 'README.md', type: 'file', size: 1520 },
                { name: 'spec.pdf', type: 'file', size: 245760 },
                { name: 'diagram.png', type: 'file', size: 4200 },
                { name: 'sample.bmp', type: 'file', size: 4662 },
                { name: 'broken.png', type: 'file', size: 128 },
                { name: 'archive.bin', type: 'file', size: 12800 },
                { name: 'changelog.txt', type: 'file', size: 420 }
              ],
              truncated: false
            });
          }
          if (req.name === 'files.textPage') {
            const ver = '0123456789abcdef0123456789abcdef';
            const off = Number(req.input && req.input.offset) || 0;
            const chunks = {
              0: { text: '[PAGE-1] 第一页日志内容（0 - 64 KB）\\nline 1: boot ok\\nline 2: tiles ready\\n', nextOffset: 65536 },
              65536: { text: '[PAGE-2] 第二页日志内容（64 KB - 128 KB）\\nline 1001: decode 70000px ok\\n', nextOffset: 131072 },
              131072: { text: '[PAGE-3] 第三页日志内容（128 KB - 192 KB，末页）\\nline 2001: all done\\n', nextOffset: null }
            };
            const hit = chunks[off];
            if (!hit) return err('invalid', '无效偏移');
            return ok({ text: hit.text, offset: off, nextOffset: hit.nextOffset, size: 196608, version: ver });
          }
          if (req.name === 'files.preview') {
            const p = String(req.input.path || '');
            if (p.endsWith('panorama.bmp')) {
              const tid = '11111111-2222-4333-8444-555566667777';
              return ok({
                kind: 'image',
                name: 'panorama.bmp',
                size: 29360128,
                canOpenSystem: true,
                imageMode: 'tiled',
                imageWidth: 70000,
                imageHeight: 4000,
                tileSize: 768,
                url: window.location.origin + '/local-tiles/' + tid + '/fit',
                tileBase: window.location.origin + '/local-tiles/' + tid + '/'
              });
            }
            if (p.endsWith('huge.log')) {
              return ok({
                kind: 'text',
                name: 'huge.log',
                size: 196608,
                canOpenSystem: true,
                text: '[PAGE-1] 第一页日志内容（0 - 64 KB）\\nline 1: boot ok\\nline 2: tiles ready\\n',
                truncated: true,
                page: { offset: 0, nextOffset: 65536, size: 196608, version: '0123456789abcdef0123456789abcdef' }
              });
            }
            if (p.endsWith('.md')) {
              return ok({
                kind: 'markdown',
                name: p.split('/').pop(),
                size: 1520,
                text: ${JSON.stringify(mode === 'katex-math')}
                  ? ${JSON.stringify(KATEX_TEST_MD)}
                  : (${JSON.stringify('# ox-factory 文档库\n\n只读 Markdown 预览：支持 [架构文档](./docs/architecture.md) 与 [外部文档](https://example.com/guide)。\n\n- 当前查看：`')} + p + ${JSON.stringify('`')}),
                contextId: 'ctx-' + p.replace(/[^a-z0-9]/gi, '-'),
                truncated: false,
                canOpenSystem: true
              });
            }
            if (p.endsWith('.pdf')) {
              return ok({
                kind: 'pdf',
                pdfId: '99999999-1111-4222-8333-444444444444',
                name: p.split('/').pop(),
                size: 245760,
                canOpenSystem: true
              });
            }
            if (p.endsWith('sample.bmp')) {
              return ok({
                kind: 'image',
                name: 'sample.bmp',
                size: 4662,
                url: window.location.origin + '/file-preview/sample.bmp',
                truncated: false,
                canOpenSystem: true
              });
            }
            if (p.endsWith('broken.png')) {
              return ok({
                kind: 'image',
                name: 'broken.png',
                size: 128,
                url: window.location.origin + '/file-preview/missing-broken.png',
                truncated: false,
                canOpenSystem: true
              });
            }
            if (p.endsWith('.png')) {
              return ok({
                kind: 'image',
                name: p.split('/').pop(),
                size: 4200,
                url: window.location.origin + '/file-preview/diagram.png',
                truncated: false,
                canOpenSystem: true
              });
            }
            if (p.endsWith('.bin')) {
              return ok({
                kind: 'unsupported',
                name: p.split('/').pop(),
                size: 12800,
                truncated: false,
                canOpenSystem: true
              });
            }
            return ok({
              kind: 'text',
              name: p.split('/').pop(),
              size: 420,
              text: ${JSON.stringify('v0.1.0-alpha.7\n只读纯文本预览：')} + p,
              contextId: 'ctx-' + p.replace(/[^a-z0-9]/gi, '-'),
              truncated: false,
              canOpenSystem: true
            });
          }
          if (req.name === 'files.scope') {
            return ok({ valid: Boolean(window.__mockFileScopeValid) });
          }
          if (req.name === 'files.computer') {
            const m = window.__mockFileAccessMode || 'ask';
            return ok({
              mode: m,
              drives: m === 'allowed'
                ? [{ id: 'C:', label: 'C:' }, { id: 'D:', label: 'D:' }]
                : []
            });
          }
          if (req.name === 'files.openDrive') {
            if (window.__mockFileAccessMode !== 'allowed') {
              return err('denied', '尚未允许访问本机磁盘。');
            }
            const id = String(req.input && req.input.id || 'C:');
            return ok({ rootId: 'root-drive-' + id, label: id });
          }
          if (req.name === 'files.openLocation') {
            return ok({ opened: true, where: req.input && req.input.where });
          }
          if (req.name === 'files.read') {
            return ok({
              text: '# ox-factory 文档库\\n\\n只读文件预览：不修改原文件，不向页面暴露绝对系统路径。\\n当前查看：' + req.input.path,
              truncated: false
            });
          }
          if (req.name === 'links.open') {
            const { target, rootId, basePath, destination } = req.input || {};
            const targetStr = String(target || '');
            const lowerTarget = targetStr.toLowerCase();
            const isWeb = lowerTarget.startsWith('https://') || lowerTarget.startsWith('http://');
            const dest = destination || (isWeb ? mockOpeningPrefs.web : mockOpeningPrefs.files);
            if (dest === 'system') return ok({ opened: 'system' });
            if (isWeb) return ok({ opened: 'browser' });
            const lineMatch = /#L([1-9]\\d{0,6})/i.exec(targetStr);
            const line = lineMatch ? Number(lineMatch[1]) : 12;
            const stripped = targetStr.startsWith('./') ? targetStr.slice(2) : targetStr;
            const resolvedPath = rootId
              ? (basePath ? (basePath + '/' + stripped) : stripped)
              : 'README.md';
            for (const fn of toolEventSubs) {
              fn({
                type: 'ui.command',
                requestId: 'reveal-' + window.__workspaceLog.toolCalls.length,
                name: 'files.reveal',
                input: { rootId: rootId || 'root-demo', label: 'ox-factory 文档库', path: resolvedPath, entry: 'file', singleFile: false, line }
              });
            }
            return ok({ opened: 'files' });
          }
          if (req.name === 'settings.opening.get') {
            return ok(structuredClone(mockOpeningPrefs));
          }
          if (req.name === 'settings.opening.set') {
            mockOpeningPrefs = {
              web: req.input && (req.input.web === 'tab' || req.input.web === 'system') ? req.input.web : mockOpeningPrefs.web,
              files: req.input && (req.input.files === 'tab' || req.input.files === 'system') ? req.input.files : mockOpeningPrefs.files
            };
            return ok(structuredClone(mockOpeningPrefs));
          }
          if (req.name === 'plugins.list') return ok({ plugins: structuredClone(mockPlugins) });
          if (req.name === 'plugins.enable') {
            mockPlugins = mockPlugins.map(p => p.id === req.input.id ? { ...p, enabled: true } : p);
            return ok({ enabled: true });
          }
          if (req.name === 'plugins.disable') {
            mockPlugins = mockPlugins.map(p => p.id === req.input.id ? { ...p, enabled: false } : p);
            return ok({ enabled: false });
          }
          if (req.name === 'plugins.run') {
            return ok({ result: { plugin: req.input.id, action: req.input.action, items: 3, status: 'ok' } });
          }
          if (req.name === 'plugins.settings.get') {
            return ok({ values: structuredClone(mockPluginSettings[req.input.id] || {}) });
          }
          if (req.name === 'plugins.settings.set') {
            const cur = { ...(mockPluginSettings[req.input.id] || {}) };
            cur[req.input.key] = req.input.value ? structuredClone(req.input.value) : null;
            mockPluginSettings[req.input.id] = cur;
            return ok({ values: structuredClone(cur) });
          }
          if (req.name === 'plugins.runFileAction') {
            const opId = req.input.operationId;
            const sid = 'sess-file-' + opId.slice(0, 8);
            const saved = (mockPluginSettings[req.input.id] || {}).summaryModel || null;
            const providerId = saved ? saved.providerId : 'claude';
            const model = saved ? saved.model : 'claude-sonnet-4-6';
            const answerMd = ${JSON.stringify('### 文档要点总结\n\n- **架构清晰**：只读预览与受控链接路由分离。\n- **安全边界**：<script>alert(1)</script> ![](https://evil.test/x.png) 已由安全渲染器拦截。\n- 源文件未被修改。')};
            const sessObj = {
              id: sid,
              providerId,
              model,
              title: '文件总结 · README.md',
              updatedAt: Date.now(),
              turns: [{ seq: 1, state: 'completed', userText: '请总结这个文件', assistantText: answerMd, createdAt: Date.now() }]
            };
            sessions.set(sid, sessObj);
            mockFileActionRuns.set(opId, { sessionId: sid, operationId: opId, state: 'running', answer: '', error: null });
            setTimeout(() => {
              const r = mockFileActionRuns.get(opId);
              if (r) {
                r.state = 'completed';
                r.answer = answerMd;
                emit(sid);
              }
            }, 60);
            return ok({
              result: { sessionId: sid, operationId: opId },
              truncated: true,
              providerId,
              model
            });
          }
          if (req.name === 'plugins.fileResult') {
            const rec = mockFileActionRuns.get(req.input.operationId);
            if (!rec) return err('notFound', '无此文件动作记录');
            return ok(structuredClone(rec));
          }
          if (req.name === 'settings.models.get') {
            return ok(structuredClone(mockModelSettings));
          }
          if (req.name === 'settings.models.set') {
            const { purpose, providerId, model } = req.input || {};
            mockModelSettings = {
              ...mockModelSettings,
              [purpose]: providerId ? { providerId, model: model || null } : null,
              imageAdapter: false
            };
            return ok(structuredClone(mockModelSettings));
          }
          if (req.name === 'usage.read') {
            const d = (req.input && req.input.date) || '2026-11-27';
            const days = (req.input && req.input.days) || 7;
            if (d === '2026-01-01') {
              return ok({
                date: d,
                factory: { available: false, reportState: 'unavailable', trendState: 'unavailable', updating: false, totals: { input: null, output: null, cached: null, total: null }, workers: [], trend: [] },
                desktop: { available: false, totals: { input: null, output: null, cached: null, total: null }, measuredTurns: null, totalTurns: null }
              });
            }
            if (d === '2026-11-24') {
              return ok({
                date: d,
                factory: {
                  available: true,
                  reportState: 'ready',
                  trendState: 'ready',
                  updating: false,
                  totals: { input: 100, cached: 80, output: 20, total: 120 },
                  workers: [
                    { name: '缓存验证员', input: 100, cached: 80, output: 20, total: 120 }
                  ],
                  trend: [
                    { date: '2026-11-24', input: 100, cached: 80, output: 20, total: 120 }
                  ]
                },
                desktop: { available: true, totals: { input: 100, cached: 80, output: 20, total: 120 }, measuredTurns: 1, totalTurns: 1 }
              });
            }
            if (d === '2026-11-25' && !window.__usageStaleResolved) {
              return ok({
                date: d,
                factory: {
                  available: true,
                  reportState: 'stale',
                  trendState: 'loading',
                  updating: true,
                  totals: { input: 68000, output: 15200, cached: null, total: 83200 },
                  workers: [
                    { name: '豹拉', input: 42000, output: 9200, cached: null, total: 51200 },
                    { name: '豹冲', input: 26000, output: 6000, cached: 3100, total: 32000 }
                  ],
                  trend: []
                },
                desktop: {
                  available: true,
                  totals: { input: null, output: null, cached: null, total: null },
                  measuredTurns: 0,
                  totalTurns: 0
                }
              });
            }
            const uMode = window.__mockUsageMode || 'ready';
            const trendLoading = uMode === 'trend-loading';
            const trendUnavailable = uMode === 'trend-unavailable';
            const desktopZero = uMode === 'desktop-zero';
            const allMockWorkers = [
              { name: '豹拉', input: 51200, output: 11250, cached: null, total: 62450 },
              { name: '豹冲', input: 33000, output: 8400, cached: 4100, total: 41400 },
              { name: '王小牛', input: 21500, output: 5400, cached: 1800, total: 26900 },
              { name: '运维阿牛', input: 16400, output: 4100, cached: null, total: 20500 },
              { name: '林夕', input: 12800, output: 3200, cached: 900, total: 16000 },
              { name: '小鹿', input: 9400, output: 2100, cached: null, total: 11500 },
              { name: '陈默', input: 7200, output: 1600, cached: 400, total: 8800 }
            ];
            const wLimit = req.input && Number.isInteger(req.input.workerLimit) ? req.input.workerLimit : null;
            const pageWorkers = wLimit ? allMockWorkers.slice(0, wLimit) : allMockWorkers;
            const snapHash = '11223344556677889900aabb';
            const wNext = (wLimit && pageWorkers.length < allMockWorkers.length)
              ? (snapHash + '.' + pageWorkers.length)
              : null;
            return ok({
              date: d,
              unit: 'tokens',
              factory: {
                available: true,
                reportState: 'ready',
                trendState: trendLoading ? 'loading' : (trendUnavailable ? 'unavailable' : 'ready'),
                updating: trendLoading,
                reportAt: 1764244900000,
                totals: { input: 84200, output: 19650, cached: null, total: 103850 },
                workers: pageWorkers,
                ...(wLimit ? { workersCount: allMockWorkers.length, workersNext: wNext } : {}),
                trend: (trendLoading || trendUnavailable) ? [] : [
                  { date: d, input: 84200, output: 19650, cached: null, total: 103850 },
                  { date: '2026-11-26', input: 61000, output: 14200, cached: 2800, total: 75200 },
                  { date: '2026-11-25', input: 68000, output: 15200, cached: null, total: 83200 },
                  { date: '2026-11-24', input: 54000, output: 12100, cached: 1900, total: 66100 },
                  { date: '2026-11-23', input: 49500, output: 11400, cached: null, total: 60900 },
                  { date: '2026-11-22', input: 72300, output: 16800, cached: 3400, total: 89100 },
                  { date: '2026-11-21', input: 43200, output: 9800, cached: 1200, total: 53000 },
                  ...(days > 7 ? [
                    { date: '2026-11-20', input: 39800, output: 8900, cached: null, total: 48700 },
                    { date: '2026-11-19', input: 44100, output: 10200, cached: 1500, total: 54300 }
                  ] : [])
                ]
              },
              desktop: desktopZero
                ? { available: true, totals: { input: null, output: null, cached: null, total: null }, measuredTurns: 0, totalTurns: 0 }
                : { available: true, totals: { input: 4200, output: 1350, cached: null, total: 5550 }, measuredTurns: 4, totalTurns: 6 }
            });
          }
          if (req.name === 'usage.workers') {
            const d = (req.input && req.input.date) || '2026-11-27';
            const allMockWorkers = [
              { name: '豹拉', input: 51200, output: 11250, cached: null, total: 62450 },
              { name: '豹冲', input: 33000, output: 8400, cached: 4100, total: 41400 },
              { name: '王小牛', input: 21500, output: 5400, cached: 1800, total: 26900 },
              { name: '运维阿牛', input: 16400, output: 4100, cached: null, total: 20500 },
              { name: '林夕', input: 12800, output: 3200, cached: 900, total: 16000 },
              { name: '小鹿', input: 9400, output: 2100, cached: null, total: 11500 },
              { name: '陈默', input: 7200, output: 1600, cached: 400, total: 8800 }
            ];
            const snapHash = '11223344556677889900aabb';
            const lim = (req.input && Number.isInteger(req.input.limit)) ? req.input.limit : 20;
            let offset = 0;
            if (req.input && typeof req.input.cursor === 'string' && req.input.cursor.includes('.')) {
              offset = Number(req.input.cursor.split('.')[1]) || 0;
            }
            const items = allMockWorkers.slice(offset, offset + lim);
            const n = offset + items.length;
            return ok({
              date: d,
              unit: 'tokens',
              state: 'ready',
              items,
              next: n < allMockWorkers.length ? (snapHash + '.' + n) : null,
              count: allMockWorkers.length
            });
          }
          if (req.name === 'sessions.promotion') {
            const cur = mockPromotions.get(req.input.sessionId) || { state: 'none' };
            return ok(structuredClone(cur));
          }
          if (req.name === 'sessions.promote') {
            const rec = { state: 'requested', requestId: 'promo_demo_01' };
            mockPromotions.set(req.input.sessionId, rec);
            return ok(structuredClone(rec));
          }
          if (req.name.startsWith('flows.')) {
            if (!window.__mockFlowsState) {
              const tplId = 'aaaa1111-1111-4111-8111-111111111111';
              const pubId = 'bbbb1111-1111-4111-8111-111111111111';
              const run1Id = 'cccc1111-1111-4111-8111-111111111111';
              const run2Id = 'cccc2222-2222-4222-8222-222222222222';
              const demoGraph = {
                title: '强 Review 开发流程',
                brief: '负责人统筹任务分派，双席并行开发后进入独立评审，不通过按回路打回，最多三轮。',
                owner: 'r_owner',
                roles: [
                  { id: 'r_owner', name: '豹冲', kind: 'employee', occupancy: 'exclusive', employee: { sourceId: 'local', id: 'emp-baochong', name: '豹冲' } },
                  { id: 'r_dev1', name: '主实现', kind: 'session', occupancy: 'shared', providerId: 'codex', model: 'gpt-5.4' },
                  { id: 'r_dev2', name: '协作者', kind: 'binding', occupancy: 'shared', occupancyNote: '启动时选择员工' },
                  { id: 'r_rev', name: '独立评审', kind: 'freshSession', occupancy: 'shared', modelHint: '随意的 gemini 模型' }
                ],
                groups: [
                  { id: 'g_loop', title: '最多循环三次', brief: '审查不通过则打回开发重做，最多三轮', x: 260, y: 74, width: 650, height: 268 }
                ],
                nodes: [
                  { id: 'n_start', kind: 'start', title: '开始', x: 40, y: 168, executors: [] },
                  { id: 'n_dev', kind: 'task', title: '功能开发', brief: '两位执行人同时拿到相同输入并行开发，各自输出实现与测试。', x: 290, y: 118, groupId: 'g_loop', executors: ['r_dev1', 'r_dev2'] },
                  { id: 'n_rev', kind: 'task', title: '代码 Review', brief: '如果 OK 就通过；若有缺陷或漏测就打回修改。', x: 630, y: 124, groupId: 'g_loop', executors: ['r_rev'] },
                  { id: 'n_end', kind: 'end', title: '结束交付', x: 960, y: 168, executors: [] }
                ],
                edges: [
                  { id: 'e1', from: 'n_start', to: 'n_dev', label: '同步派发' },
                  { id: 'e2', from: 'n_dev', to: 'n_rev', label: '合并结果' },
                  { id: 'e3', from: 'n_rev', to: 'n_dev', label: '不通过打回 · 最多三次' },
                  { id: 'e4', from: 'n_rev', to: 'n_end', label: '评审通过' }
                ]
              };
              const tpl = {
                id: tplId,
                title: demoGraph.title,
                brief: demoGraph.brief,
                revision: 2,
                publishedId: pubId,
                publishedRevision: 2,
                hasUnpublishedChanges: false,
                nodeCount: demoGraph.nodes.length,
                roleCount: demoGraph.roles.length,
                bindingCount: 1,
                createdBy: 'ui',
                createdAt: now - 3600000,
                updatedAt: now - 120000,
                graph: demoGraph,
                published: { id: pubId, revision: 2, title: demoGraph.title, graph: demoGraph, publishedAt: now - 120000 }
              };
              const run1 = {
                id: run1Id,
                seq: 1,
                templateId: tplId,
                publicationId: pubId,
                title: demoGraph.title,
                state: 'running',
                waitReason: null,
                error: null,
                input: '完成桌面端协作流程画布与实时亮灯运行页，补齐单测。',
                owner: { roleId: 'r_owner', name: '豹冲', kind: 'employee', occupancy: 'exclusive', employee: { sourceId: 'local', id: 'emp-baochong', name: '豹冲' } },
                bindings: { r_dev2: { sourceId: 'local', id: 'emp-05', name: '运维阿牛' } },
                graph: demoGraph,
                visits: [
                  {
                    id: 'v1',
                    nodeId: 'n_dev',
                    nodeTitle: '功能开发',
                    viaEdgeId: 'e1',
                    round: 1,
                    state: 'running',
                    startedAt: now - 42000,
                    finishedAt: null,
                    seats: [
                      { seatId: 's1', roleId: 'r_dev1', roleName: '主实现', kind: 'session', occupancy: 'shared', state: 'completed', startedAt: now - 42000, finishedAt: now - 24000, conversation: { kind: 'session', id: '11111111-1111-4111-8111-111111111111', title: '主实现' } },
                      { seatId: 's2', roleId: 'r_dev2', roleName: '协作者', kind: 'binding', occupancy: 'shared', state: 'running', startedAt: now - 42000, finishedAt: null, conversation: { kind: 'employee', sourceId: 'local', id: 'emp-05', title: '运维阿牛' } }
                    ]
                  }
                ],
                reports: [
                  { id: 'rep1', text: '已启动流程，正在将任务同步派发给「功能开发」的两位并行执行人（gpt-5.4 与 运维阿牛）。', nodeId: 'n_dev', createdAt: now - 38000 },
                  { id: 'rep2', text: '主实现（gpt-5.4）已交卷（18s），运维阿牛仍在收尾动效与测试部分，双方完成后我会合并结果送去代码 Review。', nodeId: 'n_dev', createdAt: now - 16000 }
                ],
                interventions: [],
                createdAt: now - 42000,
                updatedAt: now - 16000,
                finishedAt: null
              };
              const run2 = {
                id: run2Id,
                seq: 2,
                templateId: tplId,
                publicationId: pubId,
                title: demoGraph.title,
                state: 'queued',
                waitReason: '等待负责人「豹冲」（独占模式）空闲',
                error: null,
                input: '补充移动端同步适配',
                owner: run1.owner,
                bindings: run1.bindings,
                graph: demoGraph,
                visits: [],
                reports: [],
                interventions: [],
                createdAt: now - 11000,
                updatedAt: now - 11000,
                finishedAt: null
              };
              window.__mockFlowsState = { templates: [tpl], runs: [run1, run2] };
            }
            const fsState = window.__mockFlowsState;
            if (req.name === 'flows.list') {
              return ok({ items: fsState.templates.map(({ graph, published, ...sum }) => structuredClone(sum)) });
            }
            if (req.name === 'flows.get') {
              const hit = fsState.templates.find(t => t.id === req.input.id);
              return hit ? ok(structuredClone(hit)) : err('flowNotFound', '找不到该流程');
            }
            if (req.name === 'flows.save') {
              const g = structuredClone(req.input.graph);
              let hit = req.input.id ? fsState.templates.find(t => t.id === req.input.id) : null;
              if (!hit) {
                hit = { id: crypto.randomUUID(), revision: 1, publishedId: null, publishedRevision: null, hasUnpublishedChanges: true, createdBy: 'ui', createdAt: Date.now(), updatedAt: Date.now(), graph: g, published: null };
                fsState.templates.unshift(hit);
              } else {
                hit.revision += 1;
                hit.graph = g;
                hit.hasUnpublishedChanges = true;
                hit.updatedAt = Date.now();
              }
              hit.title = g.title || '未命名协作流程';
              hit.brief = g.brief || '';
              hit.nodeCount = (g.nodes || []).length;
              return ok(structuredClone(hit));
            }
            if (req.name === 'flows.publish') {
              const hit = fsState.templates.find(t => t.id === req.input.id);
              if (!hit) return err('flowNotFound', '找不到该流程');
              hit.publishedId = crypto.randomUUID();
              hit.publishedRevision = hit.revision;
              hit.hasUnpublishedChanges = false;
              hit.published = { id: hit.publishedId, revision: hit.revision, title: hit.title, graph: structuredClone(hit.graph), publishedAt: Date.now() };
              return ok(structuredClone(hit));
            }
            if (req.name === 'flows.runs') {
              return ok({ items: fsState.runs.map(({ graph, visits, reports, interventions, ...sum }) => structuredClone(sum)) });
            }
            if (req.name === 'flows.run') {
              const hit = fsState.runs.find(r => r.id === req.input.id);
              return hit ? ok(structuredClone(hit)) : err('flowNotFound', '找不到该运行');
            }
            if (req.name === 'flows.intervene') {
              const hit = fsState.runs.find(r => r.id === req.input.runId);
              if (!hit) return err('flowNotFound', '找不到该运行');
              hit.interventions.push({ id: crypto.randomUUID(), text: req.input.text, delivered: false, createdAt: Date.now() });
              return ok(structuredClone(hit));
            }
            if (req.name === 'flows.stop') {
              const hit = fsState.runs.find(r => r.id === req.input.runId);
              if (!hit) return err('flowNotFound', '找不到该运行');
              hit.state = 'stopped';
              hit.finishedAt = Date.now();
              return ok(structuredClone(hit));
            }
          }
          return err('unsupported', '未知工具');
        },
        onEvent(fn) { toolEventSubs.add(fn); return () => toolEventSubs.delete(fn); }
      };
      window.__emitToolEvent = ev => {
        for (const fn of toolEventSubs) fn(ev);
      };

      window.__chatImageLog = { stage: [], discard: [] };
      api.chatImages = {
        async stage({ scope, name, mimeType, bytes }) {
          const byteLen = bytes && typeof bytes.byteLength === 'number' ? bytes.byteLength : 0;
          window.__chatImageLog.stage.push({ scope, name, mimeType, byteLen });
          const delayMs = Number(window.__mockChatImageDelayMs || 0);
          if (delayMs > 0) {
            window.__mockChatImageDelayMs = 0;
            await new Promise(r => setTimeout(r, delayMs));
          }
          const id = '99999999-9999-4999-8999-' + String(++stageImgSeq).padStart(12, '0');
          const desc = { id, name, mimeType, size: byteLen, url: window.location.origin + '/chat-image/' + id };
          stagedChatImages.set(id, desc);
          return ok(desc);
        },
        async discard({ scope, id }) {
          window.__chatImageLog.discard.push({ scope, id });
          stagedChatImages.delete(id);
          return ok({ discarded: true });
        }
      };

      if (${JSON.stringify(mode === 'live-steer')}) {
        let phase = 0, injected = '';
        const q = {id:'parent:q',jobId:'parent',role:'user',time:now-9000,text:'帮我对比两个方案。'};
        const before = {id:'parent:public:0',streamId:'parent',seq:0,kind:'progress',role:'assistant',time:now-7000,text:'我先比较两者的 **成本**。'};
        const steer = () => ({id:'child:q',jobId:'child',streamId:'parent',seq:1,kind:'steer',role:'user',time:now-5000,text:injected,authorLabel:'我 · 插话'});
        const after = () => ({id:'parent:public:2',streamId:'parent',seq:2,kind:'progress',role:'assistant',time:now-3000,text:phase<2?${JSON.stringify('好，我也对比 **维护成本**。\n```ts\nconst cost = 1;')}:${JSON.stringify('好，我也对比 **维护成本**。第二种更低。\n```ts\nconst cost = 1;\n```')}});
        const final = {id:'parent:a',jobId:'parent',kind:'final',role:'assistant',time:now,text:${JSON.stringify('综合购置和 **维护成本**，我建议第二种。\n\n| 方案 | 结论 |\n|--|--|\n| 方案二 | `推荐` |')}};
        const baseGet=api.library.get;
        api.library.get=async ({id})=>id!=='emp-baola'?baseGet({id}):ok({session:employees[0],watchJobs:phase===3?[]:['parent'],nextBefore:null,messages:phase===3?[q,steer(),final]:[q]});
        api.library.live=async ()=>ok({groups:[{id:'parent',active:phase!==3,final:phase===3,messages:phase===3?[q,steer(),final]:[q,before,...(phase?[steer(),after()]:[])]}]});
        api.library.talk=async ({mode,operationId,text})=>{if(mode!=='steer')return err('invalid','expected steer');injected=text;phase=1;return ok({operationId,status:'accepted'});};
        api.library.receipt=async ({operationId})=>ok({operationId,status:'delivered',jobId:'child'});
        window.fixtureAdvance=()=>++phase;
      }
    }

    window.oxDesktop = api;
  })();`;
}

async function run() {
  await fs.mkdir(shotsDir, { recursive: true });
  for (const f of await fs.readdir(shotsDir)) {
    if (f.endsWith('.png')) await fs.unlink(path.join(shotsDir, f));
  }

  const browserPath = findBrowser();
  const { server, url, tileRequests } = await startStaticServer();
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ox-tabbar-chrome-'));

  const chrome = spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  let wsEndpoint = '';
  const stderrLines = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome startup timeout: ' + stderrLines.join('\n'))), 15000);
    chrome.stderr.on('data', chunk => {
      const text = chunk.toString('utf8');
      stderrLines.push(text);
      const m = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/.exec(text);
      if (m) {
        clearTimeout(timer);
        wsEndpoint = m[1];
        resolve();
      }
    });
    chrome.once('exit', code => {
      clearTimeout(timer);
      reject(new Error('Chrome exited early: ' + code));
    });
  });

  try {
    const port = new URL(wsEndpoint).port;
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
    const pageTarget = targets.find(t => t.type === 'page');
    assert(pageTarget, 'no page target');

    const cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    const errors = [];
    cdp.on('Runtime.exceptionThrown', p => errors.push('Exception: ' + JSON.stringify(p.exceptionDetails)));
    cdp.on('Log.entryAdded', p => {
      if (p.entry && p.entry.level === 'error') errors.push('Log error: ' + p.entry.text);
    });

    async function loadScenario(mode, width, height) {
      const script = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: buildMockPreload(mode)
      });
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false
      });
      const loaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
      await cdp.send('Page.navigate', { url });
      await loaded;
      await new Promise(r => setTimeout(r, 180));
      await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    }

    async function shot(name) {
      const overflow = await cdp.eval('document.documentElement.scrollWidth > window.innerWidth');
      assert.equal(overflow, false, `horizontal overflow detected at ${name}`);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(shotsDir, name);
      await fs.writeFile(file, Buffer.from(data, 'base64'));
      return file;
    }

    // 1. Workbench overview (wide 1000x730): airy layout, no duplicate desktop sidebar brand header, icon accessibility
    await loadScenario('full', 1000, 730);
    assert.equal(await cdp.eval(`!document.getElementById('win-controls').hidden`), true);
    assert.equal(await cdp.eval(`Boolean(document.querySelector('[data-configure-provider="zcode"]'))`), true);

    const wbCheck = await cdp.eval(`(() => {
      const sideRect = document.getElementById('sidebar').getBoundingClientRect();
      const titleRect = document.getElementById('titlebar').getBoundingClientRect();
      const allIconBtns = [...document.querySelectorAll('button.icon-btn, #titlebar-brand-btn, #tab-add-btn, #tab-overview-btn, .win-btn')];
      const badIcons = allIconBtns.filter(b => {
        const missingLabel = !/[\u4e00-\u9fff]/.test(b.getAttribute('aria-label') || '') ||
          !/[\u4e00-\u9fff]/.test(b.getAttribute('title') || '');
        const visible = !b.closest('[hidden], dialog:not([open])') && getComputedStyle(b).display !== 'none';
        const r = b.getBoundingClientRect();
        const tooSmall = visible && (r.width < 26 || r.height < 26);
        return missingLabel || tooSmall;
      }).map(b => b.id || b.className);
      return {
        sidebarFullHeight: Math.round(sideRect.top) === 0 && Math.round(sideRect.height) === window.innerHeight,
        tabbarRightOfSidebar: titleRect.left >= sideRect.right - 1,
        workbenchHasRedundantTopbar: Boolean(document.querySelector('#view-workbench > .topbar')),
        badIcons
      };
    })()`);
    assert.equal(wbCheck.sidebarFullHeight, true, 'global left sidebar must span full window height from top');
    assert.equal(wbCheck.tabbarRightOfSidebar, true, 'browser-style tab bar must sit to the right of global sidebar');
    assert.equal(wbCheck.workbenchHasRedundantTopbar, false, 'workbench must not repeat a redundant topbar');
    assert.deepEqual(wbCheck.badIcons, [], 'all visible icon buttons must have Chinese aria-label, title, and >=26px hit area');
    await shot('01-after-workbench.png');

    // Verify flat sidebar text nav is gone and bottom-left global nav has ONLY Plugins / Usage / Settings standalone icons
    const sidebarIconCheck = await cdp.eval(`(() => {
      const legacyStrip = document.getElementById('sidebar-workspace-nav');
      const legacyBrowser = document.getElementById('nav-browser-btn');
      const legacyFiles = document.getElementById('nav-files-btn');
      const globalNav = document.getElementById('sidebar-global-nav');
      const btns = globalNav ? [...globalNav.querySelectorAll('button:not([hidden])')] : [];
      const settingsSvg = document.querySelector('#nav-settings-btn svg');
      const lightThemeTpl = document.getElementById('icon-theme-light-tpl');
      return {
        hasLegacyStrip: Boolean(legacyStrip || legacyBrowser || legacyFiles),
        globalVisible: Boolean(globalNav && !globalNav.hidden),
        ids: btns.map(b => b.id),
        tooltips: btns.map(b => ({ label: b.getAttribute('aria-label'), title: b.title, tip: b.dataset.tooltip })),
        settingsIconKind: settingsSvg?.dataset?.icon || '',
        settingsHasSunCircle: Boolean(settingsSvg?.querySelector('circle')),
        settingsDistinctFromSun: Boolean(settingsSvg && lightThemeTpl && settingsSvg.innerHTML.trim() !== lightThemeTpl.content.querySelector('svg')?.innerHTML.trim())
      };
    })()`);
    assert.equal(sidebarIconCheck.hasLegacyStrip, false, 'flat text strip and sidebar Browser/Files entries must be removed');
    assert.equal(sidebarIconCheck.globalVisible, true, 'compact global icon strip must be visible');
    assert.deepEqual(sidebarIconCheck.ids, ['nav-flows-btn', 'nav-plugins-btn', 'nav-usage-btn', 'nav-settings-btn'], 'bottom-left global icons must be Flows / Plugins / Usage / Settings');
    assert.deepEqual(sidebarIconCheck.tooltips, [
      { label: '协作流程', title: '协作流程', tip: '协作流程' },
      { label: '插件', title: '插件', tip: '插件' },
      { label: '用量', title: '用量', tip: '用量' },
      { label: '设置', title: '设置', tip: '设置' }
    ], 'global icon buttons must carry Chinese aria-label, title, and hover/focus tooltip');
    assert.equal(sidebarIconCheck.settingsIconKind, 'settings-wrench', 'settings icon must be an unmistakable wrench tool icon');
    assert.equal(sidebarIconCheck.settingsHasSunCircle, false, 'settings icon must not look like a sun circle with rays');
    assert.equal(sidebarIconCheck.settingsDistinctFromSun, true, 'settings icon must be visually distinct from light-theme sun icon');

    // '+' button opens lightweight launcher popover with STRICTLY 3 items: 会话, 浏览器, 本地文件
    await cdp.eval(`document.getElementById('tab-add-btn').click()`);
    await new Promise(r => setTimeout(r, 90));
    const launcherItems = await cdp.eval(`document.getElementById('tab-launcher-popover').hidden ? [] : [...document.querySelectorAll('#tab-launcher-body .launcher-item-btn')].map(b => ({ kind: b.dataset.launcherKind, title: b.querySelector('.launcher-item-title')?.textContent?.trim() }))`);
    assert.deepEqual(launcherItems, [
      { kind: 'session', title: '会话' },
      { kind: 'browser', title: '浏览器' },
      { kind: 'files', title: '本地文件' }
    ], '+ launcher must strictly show ONLY 会话, 浏览器, 本地文件 (no Usage/Plugins/Settings/employees)');
    await shot('13-tab-launcher-popover.png');
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 60));

    // Keyboard Ctrl+N opens 新建 chooser focused on 会话; pressing Ctrl+N again (or Enter) opens create dialog, model picker loads dynamically, Escape closes cleanly
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await cdp.eval(`!document.getElementById('new-menu-popover').hidden && document.activeElement?.id === 'new-menu-session-btn'`), true, 'Ctrl+N must open 新建 chooser focused on 会话');
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 150));
    assert.equal(await cdp.eval(`document.getElementById('create-dialog').open`), true, 'second Ctrl+N must open create dialog immediately');
    await cdp.eval(`(() => { const s = document.getElementById('create-provider-select'); s.value = 'claude'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await new Promise(r => setTimeout(r, 120));
    assert((await cdp.eval(`document.getElementById('create-model-select').options.length`)) >= 3);
    await cdp.eval(`document.getElementById('create-cancel-btn').click()`);

    // 2. Few tabs (3 tabs: 工作台 + 豹拉 real avatar + 豹冲 missing avatar neutral placeholder) + clean Employee Chat
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn')[0].click()`); // 豹拉 (avatar)
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn')[1].click()`); // 豹冲 (no avatar)
    await new Promise(r => setTimeout(r, 140));

    const fewCheck = await cdp.eval(`(() => {
      const tabs = [...document.querySelectorAll('#tab-strip .tab-item')];
      const baola = tabs.find(t => t.dataset.tabId === 'library:emp-baola');
      const baochong = tabs.find(t => t.dataset.tabId === 'library:emp-baochong');
      const baolaImg = baola.querySelector('img.avatar-img');
      const baochongPh = baochong.querySelector('.avatar-placeholder');
      const dragW = document.getElementById('titlebar-drag-spacer').getBoundingClientRect().width;
      const hasLegacyTag = Boolean(document.querySelector('#tab-strip .tab-tag'));
      const copyBtn = document.querySelector('#library-messages-list .msg-copy-btn');
      return {
        count: tabs.length,
        hasLegacyTag,
        baolaW: Math.round(baola.getBoundingClientRect().width),
        baolaFull: baola.querySelector('.tab-title').scrollWidth <= baola.querySelector('.tab-title').clientWidth + 1,
        baolaImgOk: Boolean(baolaImg && baolaImg.complete && baolaImg.naturalWidth > 0),
        baochongW: Math.round(baochong.getBoundingClientRect().width),
        baochongPhVisible: Boolean(baochongPh && !baochongPh.hidden),
        dragW: Math.round(dragW),
        copyIconAccessible: Boolean(copyBtn && /复制/.test(copyBtn.getAttribute('aria-label') || '') && copyBtn.title)
      };
    })()`);
    assert.equal(fewCheck.count, 3);
    assert.equal(fewCheck.hasLegacyTag, false, 'permanent 员工 badge must be removed from tabs');
    assert.equal(fewCheck.baolaImgOk, true, 'real avatar PNG must load cleanly');
    assert.equal(fewCheck.baochongPhVisible, true, 'missing avatar must render neutral placeholder');
    assert.equal(fewCheck.baolaFull, true, 'short Chinese name must not truncate when space is plentiful');
    assert(fewCheck.baolaW < 140, `tab should use natural width, not stretch equally (got ${fewCheck.baolaW}px)`);
    assert(fewCheck.dragW >= 180, `drag spacer should stay spacious with few tabs in right tab bar (got ${fewCheck.dragW}px)`);
    assert.equal(fewCheck.copyIconAccessible, true, 'message copy icon button must have Chinese aria-label and title');
    const modeControlInit = await cdp.eval(`(() => {
      const hasNativeSelect = Boolean(document.querySelector('#library-composer-dock select'));
      const sessionHasSteer = Boolean(document.querySelector('#view-session [data-talk-mode]'));
      const btns = [...document.querySelectorAll('#library-mode-group [data-talk-mode]')];
      const active = btns.find(b => b.getAttribute('aria-checked') === 'true');
      return {
        hasNativeSelect,
        sessionHasSteer,
        value: active ? active.dataset.talkMode : '',
        selectedLabel: active ? active.textContent.trim() : '',
        options: btns.map(b => ({ value: b.dataset.talkMode, label: b.textContent.trim(), type: b.type }))
      };
    })()`);
    assert.deepEqual(modeControlInit, {
      hasNativeSelect: false,
      sessionHasSteer: false,
      value: 'queue',
      selectedLabel: '排队',
      options: [
        { value: 'queue', label: '排队', type: 'button' },
        { value: 'steer', label: '插话', type: 'button' }
      ]
    }, 'employee composer must use dual-state segmented buttons (no native select, default queue, none on ordinary session)');
    await shot('02-after-employee-chat.png');

    // 3. Long Chinese employee name + ordinary session tab + direct talk receipt on 豹拉
    await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn')[2].click()`); // long Chinese name
    await new Promise(r => setTimeout(r, 100));
    await cdp.eval(`document.getElementById('nav-tab-sessions').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelectorAll('#sessions-list .session-item-btn')[0].click()`); // ordinary session
    await new Promise(r => setTimeout(r, 100));
    await shot('04-after-ordinary-chat.png');

    // Verify Ctrl+Tab keyboard cycling works
    const beforeTabId = await cdp.eval(`document.querySelector('#tab-strip [aria-selected="true"]').dataset.tabId`);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 80));
    const afterTabId = await cdp.eval(`document.querySelector('#tab-strip [aria-selected="true"]').dataset.tabId`);
    assert.notEqual(beforeTabId, afterTabId, 'Ctrl+Tab must switch active tab');

    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="library:emp-baola"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`(() => {
      const box = document.getElementById('library-talk-input');
      box.value = '确认员工标签使用真实头像和完整名称，普通会话仍显示标题。';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('library-talk-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 140));
    assert.equal(await cdp.eval(`!document.getElementById('library-receipts-wrap').hidden`), true, 'mock send must still render its receipt');
    assert.equal(await cdp.eval(`document.getElementById('library-receipts-wrap').querySelector('button')===null && document.getElementById('library-context-banner').hidden`), true, 'normal delivery should not ask the user to check progress');
    assert.equal(await cdp.eval(`window.__talkPayloads?.[0]?.mode`), 'queue', 'default send payload must explicitly carry mode=queue');

    // Click segmented button '插话' ONCE -> selects without sending; keyboard ArrowLeft/Right toggles; then send verifies mode='steer' and Markdown receipt
    const clickNoSendCheck = await cdp.eval(`(() => {
      const before = (window.__talkPayloads || []).length;
      document.getElementById('library-mode-steer').click();
      const afterClick = (window.__talkPayloads || []).length;
      const steerChecked = document.getElementById('library-mode-steer').getAttribute('aria-checked');
      const queueChecked = document.getElementById('library-mode-queue').getAttribute('aria-checked');
      // Keyboard ArrowLeft switches back to queue, ArrowRight switches to steer
      document.getElementById('library-mode-group').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      const afterLeft = document.getElementById('library-mode-queue').getAttribute('aria-checked');
      document.getElementById('library-mode-group').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      const afterRight = document.getElementById('library-mode-steer').getAttribute('aria-checked');
      return { before, afterClick, steerChecked, queueChecked, afterLeft, afterRight };
    })()`);
    assert.deepEqual(clickNoSendCheck, {
      before: 1,
      afterClick: 1,
      steerChecked: 'true',
      queueChecked: 'false',
      afterLeft: 'true',
      afterRight: 'true'
    }, 'clicking segmented toggle must select without sending and support keyboard arrows');

    await cdp.eval(`(() => {
      const box = document.getElementById('library-talk-input');
      box.value = ${JSON.stringify('补一句 **插话测试**，验证 payload 明确携带 `steer`。')};
      box.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('library-talk-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 120));
    const steerVerify = await cdp.eval(`(() => {
      const active = document.querySelector('#library-mode-group [aria-checked="true"]');
      const receiptStrong = document.querySelector('#library-receipts-list .receipt-prompt strong')?.textContent || '';
      const statusPill = document.getElementById('library-status-pill');
      const badgesInNormalList = document.querySelectorAll('#library-receipts-list .badge').length;
      const metaLabels = [...document.querySelectorAll('#library-receipts-list .turn-meta-line > span')].map(s => s.textContent.trim());
      return {
        selectedValue: active ? active.dataset.talkMode : '',
        selectedLabel: active ? active.textContent.trim() : '',
        stored: localStorage.getItem('oxdesk-talk-mode'),
        payloadMode: window.__talkPayloads?.[1]?.mode,
        receiptStrong,
        topbarStatus: statusPill ? statusPill.textContent.trim() : '',
        topbarBusy: statusPill ? statusPill.getAttribute('data-busy') : '',
        badgesInNormalList,
        metaLabels
      };
    })()`);
    assert.deepEqual(steerVerify, {
      selectedValue: 'steer',
      selectedLabel: '插话',
      stored: 'steer',
      payloadMode: 'steer',
      receiptStrong: '插话测试',
      topbarStatus: '工作中',
      topbarBusy: 'true',
      badgesInNormalList: 0,
      metaLabels: ['我', '我 · 插话']
    }, 'employee work state must appear in topbar (工作中) while normal sent messages carry ZERO redundant status badges and clearly tag steer');
    const longCheck = await cdp.eval(`(() => {
      const longTab = document.querySelector('#tab-strip [data-tab-id="library:emp-longname"]');
      const av = longTab.querySelector('.avatar-frame').getBoundingClientRect();
      const close = longTab.querySelector('.tab-close-btn').getBoundingClientRect();
      const title = longTab.querySelector('.tab-title');
      return {
        tabW: Math.round(longTab.getBoundingClientRect().width),
        avatarW: Math.round(av.width),
        closeW: Math.round(close.width),
        ellipsized: title.scrollWidth > title.clientWidth
      };
    })()`);
    assert(longCheck.tabW <= 214, `long tab must cap max-width (got ${longCheck.tabW})`);
    assert.equal(longCheck.avatarW, 20, 'avatar must stay 20px uncrushed');
    assert.equal(longCheck.closeW, 19, 'close button must stay 19px uncrushed');
    assert.equal(longCheck.ellipsized, true, 'very long Chinese name should smoothly ellipsize');
    await shot('03-after-chat-receipt.png');

    // 4. Many tabs (15 open tabs) at 1000x730 + Ctrl+Shift+A All-Tabs Quick Picker
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);
    await new Promise(r => setTimeout(r, 60));
    const libCount = await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn').length`);
    for (let i = 3; i < libCount; i++) {
      await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn')[${i}].click()`);
      await new Promise(r => setTimeout(r, 45));
    }
    await cdp.eval(`document.getElementById('nav-tab-sessions').click()`);
    await new Promise(r => setTimeout(r, 45));
    await cdp.eval(`document.querySelectorAll('#sessions-list .session-item-btn')[1].click()`);
    await new Promise(r => setTimeout(r, 120));

    const manyWideCheck = await cdp.eval(`(() => {
      const strip = document.getElementById('tab-strip');
      const active = strip.querySelector('[aria-selected="true"]');
      const sRect = strip.getBoundingClientRect();
      const aRect = active.getBoundingClientRect();
      const dragW = document.getElementById('titlebar-drag-spacer').getBoundingClientRect().width;
      const empTabs = [...strip.querySelectorAll('[data-tab-kind="library"]')];
      const minAvatar = Math.min(...empTabs.map(t => Math.round(t.querySelector('.avatar-frame').getBoundingClientRect().width)));
      const minClose = Math.min(...empTabs.map(t => Math.round(t.querySelector('.tab-close-btn').getBoundingClientRect().width)));
      return {
        total: strip.querySelectorAll('.tab-item').length,
        overflows: strip.scrollWidth > strip.clientWidth + 2,
        overviewVisible: !document.getElementById('tab-overview-btn').hidden,
        activeInView: aRect.left >= sRect.left - 2 && aRect.right <= sRect.right + 2,
        dragW: Math.round(dragW),
        minAvatar,
        minClose
      };
    })()`);
    assert.equal(manyWideCheck.total, 15);
    assert.equal(manyWideCheck.overflows, true, '15 tabs should trigger horizontal scroll');
    assert.equal(manyWideCheck.overviewVisible, true, 'all-tabs overview button must be visible when overflowing');
    assert.equal(manyWideCheck.activeInView, true, 'active tab must stay visible inside strip');
    assert(manyWideCheck.dragW >= 32, `drag spacer must remain usable with 15 tabs (got ${manyWideCheck.dragW}px)`);
    assert.equal(manyWideCheck.minAvatar, 20, 'avatars must never collapse even with 15 tabs');
    assert.equal(manyWideCheck.minClose, 19, 'close buttons must never collapse even with 15 tabs');

    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 100));
    const pickerOpen = await cdp.eval(`!document.getElementById('tab-picker-popover').hidden && document.querySelectorAll('#tab-picker-list .tab-picker-row').length === 15`);
    assert.equal(pickerOpen, true, 'Ctrl+Shift+A should open full 15-tab picker');
    await shot('06-after-many-tabs-picker.png');
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 60));

    // 5. Narrow 540x420 with 15 open tabs (active employee chat)
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="library:emp-baola"]').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 540,
      height: 420,
      deviceScaleFactor: 1,
      mobile: false
    });
    await new Promise(r => setTimeout(r, 150));
    const narrowCheck = await cdp.eval(`(() => {
      const dragW = document.getElementById('titlebar-drag-spacer').getBoundingClientRect().width;
      const winRight = document.getElementById('win-controls').getBoundingClientRect().right;
      const modeRect = document.getElementById('library-mode-group').getBoundingClientRect();
      const dockRect = document.getElementById('library-composer-dock').getBoundingClientRect();
      return {
        dragW: Math.round(dragW),
        winFits: winRight <= window.innerWidth + 1,
        overviewVisible: !document.getElementById('tab-overview-btn').hidden,
        modeFits: modeRect.width > 40 && modeRect.right <= dockRect.right + 1 && modeRect.left >= dockRect.left - 1
      };
    })()`);
    assert(narrowCheck.dragW >= 24, `narrow 540px window must preserve drag spacer (got ${narrowCheck.dragW}px)`);
    assert.equal(narrowCheck.winFits, true, 'window controls must not overflow 540px width');
    assert.equal(narrowCheck.overviewVisible, true, 'tab overview button must be visible on narrow window');
    assert.equal(narrowCheck.modeFits, true, 'dual-state mode toggle must fit cleanly on 540px narrow window');
    await shot('05-after-narrow-540.png');

    // Narrow drawer opens with compact drawer header and closes cleanly
    await cdp.eval(`document.getElementById('titlebar-menu-btn').click()`);
    await new Promise(r => setTimeout(r, 180));
    assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.sidebar-header')).display`), 'flex');
    await cdp.eval(`document.getElementById('sidebar-close').click()`);
    await new Promise(r => setTimeout(r, 120));

    // 6. Dark + Maximized + Offline employee + Local AI Providers view
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1000,
      height: 730,
      deviceScaleFactor: 1,
      mobile: false
    });
    await new Promise(r => setTimeout(r, 100));
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="library:emp-offline"]').click()`);
    await cdp.eval(`document.getElementById('win-max-btn').click()`);
    await cdp.eval(`document.documentElement.setAttribute('data-theme', 'dark')`);
    await new Promise(r => setTimeout(r, 140));
    const offlineState = await cdp.eval(`({
      inputDisabled: document.getElementById('library-talk-input').disabled,
      sendDisabled: document.getElementById('library-talk-send').disabled,
      pill: document.getElementById('library-status-pill').textContent,
      headerImgOk: Boolean(document.querySelector('#library-header-avatar img.avatar-img')?.naturalWidth > 0)
    })`);
    assert.equal(offlineState.inputDisabled, false, 'offline status must preserve editable draft textarea');
    assert.equal(offlineState.sendDisabled, true, 'offline status must keep Send button disabled');
    assert.match(offlineState.pill, /离线/);
    assert.equal(offlineState.headerImgOk, true);
    await shot('07-after-dark-offline.png');

    // Dark Workbench + Light Providers check
    await cdp.eval(`document.getElementById('providers-nav-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`document.documentElement.removeAttribute('data-theme')`);
    await new Promise(r => setTimeout(r, 80));
    const providersHeaderCheck = await cdp.eval(`({
      hasBackBtn: Boolean(document.getElementById('providers-back-btn')),
      hasBackText: document.getElementById('view-providers').textContent.includes('返回对话'),
      topRightBtns: [...document.querySelectorAll('#view-providers .topbar-right button')].map(b => b.textContent.trim())
    })`);
    assert.deepEqual(providersHeaderCheck, {
      hasBackBtn: false,
      hasBackText: false,
      topRightBtns: ['重新检测']
    }, 'Local AI providers page must not show useless 返回对话 button');
    await shot('08-after-providers.png');

    // 7. Service Panel: online + local QR canvas (>=4 white quiet zone) + nativeRunning>0 guard + narrow 540 + dark
    await cdp.eval(`document.getElementById('service-toggle-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(await cdp.eval(`!document.getElementById('service-panel').hidden`), true, 'service panel should open');
    assert.equal(await cdp.eval(`document.getElementById('service-restart-btn').disabled`), false, 'restart enabled when online and nativeRunning===0');
    await cdp.eval(`document.getElementById('service-pair-toggle-btn').click()`);
    await new Promise(r => setTimeout(r, 140));
    const qrCheck = await cdp.eval(`(() => {
      const c = document.getElementById('service-qr-canvas');
      const ctx = c.getContext('2d');
      const px = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
      const isWhite = p => p[0] === 255 && p[1] === 255 && p[2] === 255 && p[3] === 255;
      const isBlack = p => p[0] === 0 && p[1] === 0 && p[2] === 0 && p[3] === 255;
      const scale = Math.floor(c.width / (29 + 8));
      const quietPx = 4 * scale;
      let quietAllWhite = true;
      for (let x = 0; x < c.width; x++) {
        if (!isWhite(px(x, 0)) || !isWhite(px(x, quietPx - 1)) || !isWhite(px(x, c.height - 1))) { quietAllWhite = false; break; }
      }
      const finderBlack = isBlack(px(quietPx, quietPx));
      return {
        origin: document.getElementById('service-pair-origin').textContent,
        width: c.width,
        height: c.height,
        scale,
        quietAllWhite,
        finderBlack,
        noteHonest: /配对码|密码/.test(document.querySelector('.service-pair-note').textContent)
      };
    })()`);
    assert.equal(qrCheck.origin, 'http://192.168.1.24:3100');
    assert.equal(qrCheck.quietAllWhite, true, 'QR canvas must preserve >=4 module white quiet zone');
    assert.equal(qrCheck.finderBlack, true, 'QR finder pattern must render dark modules');
    assert.equal(qrCheck.noteHonest, true, 'QR note must honestly state pairing code/password is still required');
    await shot('11-service-panel-qr-light.png');

    // Busy nativeRunning > 0 must disable restart and show clear warning
    await cdp.eval(`window.__setMockService({ nativeRunning: 2 }); document.getElementById('service-refresh-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    const guardCheck = await cdp.eval(`({
      disabled: document.getElementById('service-restart-btn').disabled,
      guardVisible: !document.getElementById('service-restart-guard').hidden,
      guardText: document.getElementById('service-restart-guard-text').textContent
    })`);
    assert.equal(guardCheck.disabled, true, 'restart must be disabled when nativeRunning > 0');
    assert.equal(guardCheck.guardVisible, true, 'restart guard must be visible when nativeRunning > 0');
    assert.match(guardCheck.guardText, /2/);
    await cdp.eval(`document.documentElement.setAttribute('data-theme', 'dark')`);
    await new Promise(r => setTimeout(r, 100));
    await shot('12-service-panel-guard-dark.png');
    await cdp.eval(`document.documentElement.removeAttribute('data-theme')`);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await cdp.eval(`document.getElementById('service-panel').hidden`), true, 'Esc must close service panel');

    // 7b. '+' Browser tab (focuses URL input + show bounds + hide before overlays + zero iframe/webview) & '+' Local Files (cancel stays put, confirm opens & lists, enhanced preview & files.reveal)
    await cdp.eval(`document.getElementById('tab-add-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelector('#tab-launcher-body [data-launcher-kind="browser"]').click()`);
    await new Promise(r => setTimeout(r, 90));
    assert.equal(await cdp.eval(`document.activeElement?.id`), 'browser-url-input', '+ Browser must open browser tab and focus URL input');
    await cdp.eval(`(() => {
      const inp = document.getElementById('browser-url-input');
      inp.value = 'example.com/workbench';
      document.getElementById('browser-url-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 140));
    const browserCheck = await cdp.eval(`(() => {
      const log = window.__workspaceLog.browser;
      const showCall = [...log].reverse().find(x => x.action === 'show');
      return {
        hasIframeOrWebview: Boolean(document.querySelector('iframe, webview')),
        opened: log.some(x => x.action === 'open' && x.id.startsWith('browser:')),
        showOk: Boolean(showCall && showCall.bounds && showCall.bounds.width > 200 && showCall.bounds.height > 200),
        titleUpdated: document.querySelector('#tab-strip [aria-selected="true"] .tab-title').textContent === '隔离浏览器示例页'
      };
    })()`);
    assert.equal(browserCheck.hasIframeOrWebview, false, 'renderer must never mount iframe or webview');
    assert.equal(browserCheck.opened, true, 'browser open must use browser:UUID');
    assert.equal(browserCheck.showOk, true, 'browser show must report real stage bounds');
    assert.equal(browserCheck.titleUpdated, true, 'onBrowser must update browser tab title');
    await shot('14-browser-tab.png');

    // Opening '+' launcher over browser tab MUST trigger hide first
    await cdp.eval(`document.getElementById('tab-add-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await cdp.eval(`window.__workspaceLog.browser.at(-1)?.action`), 'hide', 'opening menu over browser must hide host view');

    // '+ 本地文件' when user cancels folder picker -> stays on current browser tab, ZERO empty shell Files tab!
    await cdp.eval(`window.__mockPickFolderCancelNext = true; document.querySelector('#tab-launcher-body [data-launcher-kind="files"]').click()`);
    await new Promise(r => setTimeout(r, 100));
    const cancelFilesCheck = await cdp.eval(`({
      activeKind: document.querySelector('#tab-strip [aria-selected="true"]')?.dataset?.tabKind || '',
      hasFilesTab: Boolean(document.querySelector('#tab-strip [data-tab-kind="files"]'))
    })`);
    assert.deepEqual(cancelFilesCheck, { activeKind: 'browser', hasFilesTab: false }, 'cancelling + Local Files pickFolder must stay on current tab without empty shell Files tab');

    // Plugin ui.tab.open{kind:'files'} when unauthorized & cancelled -> replies ok:false, NO empty shell Files tab!
    await cdp.eval(`window.__mockPickFolderCancelNext = true; window.__emitToolEvent({ type: 'ui.command', requestId: 'v-files-cancel', name: 'ui.tab.open', input: { kind: 'files' } })`);
    await new Promise(r => setTimeout(r, 100));
    const cmdFilesCancelCheck = await cdp.eval(`({
      activeKind: document.querySelector('#tab-strip [aria-selected="true"]')?.dataset?.tabKind || '',
      hasFilesTab: Boolean(document.querySelector('#tab-strip [data-tab-kind="files"]')),
      reply: window.__workspaceLog.reply.find(r => r.requestId === 'v-files-cancel') || null
    })`);
    assert.deepEqual(cmdFilesCancelCheck, {
      activeKind: 'browser',
      hasFilesTab: false,
      reply: { requestId: 'v-files-cancel', ok: false }
    }, 'ui.tab.open{kind:files} without authorization/cancel must stay put and reply ok:false');

    // '+ 本地文件' when user approves folder picker -> opens Files tab & immediately lists entries with icons, breadcrumbs & filter
    await cdp.eval(`document.getElementById('tab-add-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelector('#tab-launcher-body [data-launcher-kind="files"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const filesOpenCheck = await cdp.eval(`({
      activeKind: document.querySelector('#tab-strip [aria-selected="true"]')?.dataset?.tabKind || '',
      entryCount: document.querySelectorAll('#files-entries-list .files-entry-btn').length,
      iconCount: document.querySelectorAll('#files-entries-list .files-entry-icon svg').length,
      crumbsVisible: !document.getElementById('files-breadcrumbs').hidden,
      filterVisible: !document.getElementById('files-filter-wrap').hidden
    })`);
    assert.deepEqual(filesOpenCheck, {
      activeKind: 'files',
      entryCount: 8,
      iconCount: 8,
      crumbsVisible: true,
      filterVisible: true
    }, '+ Local Files confirm must open Files tab and render icons, breadcrumbs, and filter');

    // Directory-level openLocation buttons (folder + terminal, no command field)
    await cdp.eval(`document.getElementById('files-open-folder-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`document.getElementById('files-open-terminal-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    const dirLocCalls = await cdp.eval(`window.__workspaceLog.toolCalls.filter(c => c.name === 'files.openLocation').map(c => c.input)`);
    assert.deepEqual(dirLocCalls, [
      { rootId: 'root-demo', path: '', where: 'folder' },
      { rootId: 'root-demo', path: '', where: 'terminal' }
    ], 'Files Explorer directory buttons must call files.openLocation with folder and terminal');

    // Close Files tab -> expire root (files.scope returns valid:false) -> + Local Files prompts pickFolder; cancel stays put!
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-kind="files"] .tab-close-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`window.__mockFileScopeValid = false; window.__mockPickFolderCancelNext = true; document.getElementById('tab-add-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelector('#tab-launcher-body [data-launcher-kind="files"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    const expiredScopeCheck = await cdp.eval(`({
      scopeCalls: window.__workspaceLog.toolCalls.filter(c => c.name === 'files.scope').length,
      hasFilesTab: Boolean(document.querySelector('#tab-strip [data-tab-kind="files"]'))
    })`);
    assert.deepEqual(expiredScopeCheck, { scopeCalls: 1, hasFilesTab: false }, 'expired root must validate via files.scope, prompt pickFolder, and stay put on cancel');

    // Re-open via ui.tab.open{kind:'files'} with approved pickFolder -> replies ok:true and opens Files tab!
    await cdp.eval(`window.__mockFileScopeValid = true; window.__emitToolEvent({ type: 'ui.command', requestId: 'v-files-ok', name: 'ui.tab.open', input: { kind: 'files' } })`);
    await new Promise(r => setTimeout(r, 140));
    assert.deepEqual(await cdp.eval(`window.__workspaceLog.reply.find(r => r.requestId === 'v-files-ok')`), { requestId: 'v-files-ok', ok: true }, 'authorized ui.tab.open{kind:files} must reply ok:true');

    // Click README.md -> routes via links.open -> files.reveal -> files.preview (Markdown with relative link carrying rootId & basePath)
    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="README.md"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const mdFilePreviewCheck = await cdp.eval(`({
      mdVisible: !document.getElementById('files-preview-md').hidden,
      h1Text: document.querySelector('#files-preview-md h1')?.textContent || '',
      lineBadge: document.getElementById('files-preview-line-badge').textContent,
      sysOpenVisible: !document.getElementById('files-open-system-btn').hidden,
      relLinkTag: document.querySelector('#files-preview-md .md-file-link')?.tagName || '',
      relLinkHasHref: document.querySelector('#files-preview-md .md-file-link')?.hasAttribute('href')
    })`);
    assert.deepEqual(mdFilePreviewCheck, {
      mdVisible: true,
      h1Text: 'ox-factory 文档库',
      lineBadge: '第 12 行',
      sysOpenVisible: true,
      relLinkTag: 'SPAN',
      relLinkHasHref: false
    }, 'Markdown file preview must render safe DOM Markdown and non-href file links');
    await shot('15-files-explorer.png');

    // Click relative Markdown link inside Files preview -> passes rootId & basePath to links.open -> reveals docs/architecture.md
    await cdp.eval(`document.querySelector('#files-preview-md .md-file-link').click()`);
    await new Promise(r => setTimeout(r, 140));
    const relLinkCall = await cdp.eval(`window.__workspaceLog.toolCalls.filter(c => c.name === 'links.open').at(-1)?.input || null`);
    assert.deepEqual(relLinkCall, { target: './docs/architecture.md', rootId: 'root-demo', basePath: '', destination: 'tab' }, 'relative link in Files Markdown preview must pass rootId and basePath');
    assert.equal(await cdp.eval(`document.getElementById('files-preview-name').textContent`), 'docs/architecture.md');

    // File-level openLocation passes actual selected file path ('docs/architecture.md') so host can select file in Explorer and take dirname for terminal
    await cdp.eval(`document.getElementById('files-open-folder-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`document.getElementById('files-open-terminal-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    const fileLocCalls = await cdp.eval(`window.__workspaceLog.toolCalls.filter(c => c.name === 'files.openLocation').slice(-2).map(c => c.input)`);
    assert.deepEqual(fileLocCalls, [
      { rootId: 'root-demo', path: 'docs/architecture.md', where: 'folder' },
      { rootId: 'root-demo', path: 'docs/architecture.md', where: 'terminal' }
    ], 'selected file openLocation must send actual selected file path for both folder and terminal');

    // Floating file assistant on Markdown file with contextId: shows ONLY enabled plugin action, manual click runs & renders truncated safe Markdown, opens result session
    const fabPreCheck = await cdp.eval(`({
      dockVisible: !document.getElementById('files-assistant-dock').hidden,
      panelHidden: document.getElementById('files-assistant-panel').hidden,
      runCount: window.__workspaceLog.toolCalls.filter(c => c.name === 'plugins.runFileAction').length
    })`);
    assert.deepEqual(fabPreCheck, { dockVisible: true, panelHidden: true, runCount: 0 }, 'floating assistant must appear on text preview with contextId without auto-running');

    await cdp.eval(`document.getElementById('files-assistant-fab').click()`);
    await new Promise(r => setTimeout(r, 60));
    const fabActionBtns = await cdp.eval(`Array.from(document.querySelectorAll('#files-assistant-actions button')).map(b => ({ pluginId: b.dataset.fileActionPlugin, actionId: b.dataset.fileActionId, text: b.textContent.trim() }))`);
    assert.deepEqual(fabActionBtns, [
      { pluginId: 'plug-summary', actionId: 'summarize', text: '请总结这个文件' }
    ], 'floating assistant must list ONLY enabled plugin fileActions (never disabled plug-audit)');

    await cdp.eval(`document.querySelector('#files-assistant-actions button').click()`);
    await new Promise(r => setTimeout(r, 200));
    const fabRunCheck = await cdp.eval(`(() => {
      const lastCall = window.__workspaceLog.toolCalls.filter(c => c.name === 'plugins.runFileAction').at(-1);
      const ans = document.getElementById('files-assistant-answer');
      return {
        inputKeys: lastCall ? Object.keys(lastCall.input).sort() : [],
        truncVisible: !document.getElementById('files-assistant-truncated').hidden,
        truncText: document.getElementById('files-assistant-truncated').textContent,
        ansVisible: !ans.hidden,
        ansText: ans.textContent,
        scriptCount: ans.querySelectorAll('script').length,
        imgCount: ans.querySelectorAll('img').length,
        openSessVisible: !document.getElementById('files-assistant-open-session-btn').hidden
      };
    })()`);
    assert.deepEqual(fabRunCheck.inputKeys, ['action', 'contextId', 'id', 'operationId'], 'runFileAction must NEVER send raw text/path/rootId from renderer');
    assert.equal(fabRunCheck.truncVisible, true);
    assert.match(fabRunCheck.truncText, /12,000/);
    assert.equal(fabRunCheck.ansVisible, true);
    assert.match(fabRunCheck.ansText, /文档要点总结/);
    assert.equal(fabRunCheck.scriptCount, 0, 'assistant Markdown must strip/escape script tags');
    assert.equal(fabRunCheck.imgCount, 0, 'assistant Markdown must not render remote images');
    assert.equal(fabRunCheck.openSessVisible, true);
    await shot('15b-files-assistant.png');

    // Open result session from assistant, then switch back to Files tab
    await cdp.eval(`document.getElementById('files-assistant-open-session-btn').click()`);
    await new Promise(r => setTimeout(r, 140));
    assert.equal(await cdp.eval(`document.querySelector('#tab-strip [aria-selected="true"]')?.dataset?.tabKind || ''`), 'session', '打开会话 must switch to the file summary session');
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-kind="files"]').click()`);
    await new Promise(r => setTimeout(r, 100));

    // Breadcrumb click returns to root; instant filter narrows list; image preview (PNG + BMP + 1:1 toggle + broken.png honest error) & unsupported preview with 系统打开 work
    await cdp.eval(`document.querySelector('#files-breadcrumbs [data-crumb-path=""]').click()`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`(() => { const f = document.getElementById('files-filter-input'); f.value = 'diagram'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(await cdp.eval(`document.querySelectorAll('#files-entries-list .files-entry-btn').length`), 1, 'instant filter must filter current directory entries');
    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="diagram.png"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const imgPrevCheck = await cdp.eval(`({
      wrapVisible: !document.getElementById('files-preview-img-wrap').hidden,
      loaded: document.getElementById('files-preview-img').complete && document.getElementById('files-preview-img').naturalWidth > 0,
      zoomMode: document.getElementById('files-preview-img-wrap').dataset.zoom,
      metaText: document.getElementById('files-img-meta-chip').textContent,
      fabHiddenOnImage: document.getElementById('files-assistant-dock').hidden
    })`);
    assert.equal(imgPrevCheck.wrapVisible, true, 'image preview must render safe local image cleanly');
    assert.equal(imgPrevCheck.loaded, true);
    assert.equal(imgPrevCheck.zoomMode, 'fit');
    assert.match(imgPrevCheck.metaText, /32 × 32/);
    assert.equal(imgPrevCheck.fabHiddenOnImage, true, 'floating assistant must stay hidden on image preview');

    // Toggle 适应窗口 <-> 原寸 1:1
    await cdp.eval(`document.getElementById('files-img-zoom-btn').click()`);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(await cdp.eval(`document.getElementById('files-preview-img-wrap').dataset.zoom`), 'actual');
    await cdp.eval(`document.getElementById('files-img-zoom-btn').click()`);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(await cdp.eval(`document.getElementById('files-preview-img-wrap').dataset.zoom`), 'fit');

    // Clear filter -> verify BMP image loads cleanly AND broken.png fails honestly (never pretends success!)
    await cdp.eval(`(() => { const f = document.getElementById('files-filter-input'); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="sample.bmp"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const bmpCheck = await cdp.eval(`({
      wrapVisible: !document.getElementById('files-preview-img-wrap').hidden,
      nw: document.getElementById('files-preview-img').naturalWidth,
      nh: document.getElementById('files-preview-img').naturalHeight
    })`);
    assert.deepEqual(bmpCheck, { wrapVisible: true, nw: 48, nh: 32 }, 'BMP preview must render cleanly with real dimensions');

    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="broken.png"]').click()`);
    await new Promise(r => setTimeout(r, 160));
    const brokenImgCheck = await cdp.eval(`({
      wrapHidden: document.getElementById('files-preview-img-wrap').hidden,
      fallbackVisible: !document.getElementById('files-preview-unsupported').hidden,
      fallbackText: document.getElementById('files-preview-unsupported-meta').textContent
    })`);
    assert.equal(brokenImgCheck.wrapHidden, true, 'broken/non-image file must hide image container instead of pretending success');
    assert.equal(brokenImgCheck.fallbackVisible, true);
    assert.match(brokenImgCheck.fallbackText, /图片加载失败/);

    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="archive.bin"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const unsupCheck = await cdp.eval(`({
      visible: !document.getElementById('files-preview-unsupported').hidden,
      meta: document.getElementById('files-preview-unsupported-meta').textContent,
      sysBtnVisible: !document.getElementById('files-preview-unsupported-open').hidden
    })`);
    assert.equal(unsupCheck.visible, true);
    assert.match(unsupCheck.meta, /暂不支持应用内预览/);
    assert.equal(unsupCheck.sysBtnVisible, true);
    await cdp.eval(`document.getElementById('files-preview-unsupported-open').click()`);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await cdp.eval(`window.__workspaceLog.toolCalls.filter(c => c.name === 'links.open').at(-1)?.input?.destination`), 'system', '系统打开 button must call links.open with destination=system');

    // Plugins manager (generic model settings save & reset) + enabled plugin page + ui.command reply
    await cdp.eval(`document.getElementById('nav-plugins-btn').click()`);
    await new Promise(r => setTimeout(r, 140));
    assert.equal(await cdp.eval(`document.querySelectorAll('#plugins-list [data-plugin-id]').length`), 2);
    const pluginSettingInit = await cdp.eval(`({
      hasBox: Boolean(document.querySelector('[data-plugin-id="plug-summary"] .plugin-settings-box')),
      badgeText: document.querySelector('[data-plugin-setting-badge="plug-summary:summaryModel"]')?.textContent?.trim() || '',
      disabledHasNoBox: !document.querySelector('[data-plugin-id="plug-audit"] .plugin-settings-box')
    })`);
    assert.deepEqual(pluginSettingInit, { hasBox: true, badgeText: '跟随默认', disabledHasNoBox: true }, 'plugin model settings must render generically from plugin.settings');

    await cdp.eval(`(() => {
      const pSel = document.querySelector('[data-plugin-setting-provider="plug-summary:summaryModel"]');
      pSel.value = 'claude';
      pSel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`(() => {
      const mSel = document.querySelector('[data-plugin-setting-model="plug-summary:summaryModel"]');
      mSel.value = 'claude-sonnet-4-6';
      mSel.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('[data-plugin-setting-save="plug-summary:summaryModel"]').click();
    })()`);
    await new Promise(r => setTimeout(r, 120));
    const pluginSettingSaved = await cdp.eval(`({
      badgeText: document.querySelector('[data-plugin-setting-badge="plug-summary:summaryModel"]')?.textContent?.trim() || '',
      lastSet: window.__workspaceLog.toolCalls.filter(c => c.name === 'plugins.settings.set').at(-1)?.input || null
    })`);
    assert.match(pluginSettingSaved.badgeText, /Claude Code/);
    assert.deepEqual(pluginSettingSaved.lastSet, {
      id: 'plug-summary',
      key: 'summaryModel',
      value: { providerId: 'claude', model: 'claude-sonnet-4-6' }
    });
    await shot('16-plugins-manager.png');

    await cdp.eval(`document.querySelector('[data-plugin-setting-reset="plug-summary:summaryModel"]').click()`);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(await cdp.eval(`document.querySelector('[data-plugin-setting-badge="plug-summary:summaryModel"]')?.textContent?.trim()`), '跟随默认');

    await cdp.eval(`window.__emitToolEvent({ type: 'ui.command', requestId: 'v-req-1', name: 'ui.tab.open', input: { kind: 'plugin', pluginId: 'plug-summary', page: 'summary' } })`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`document.querySelector('#plugin-page-actions [data-plugin-action="collect"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    const plugPageCheck = await cdp.eval(`({
      repliedOk: Boolean(window.__workspaceLog.reply.find(r => r.requestId === 'v-req-1' && r.ok === true)),
      resultText: document.getElementById('plugin-page-result-pre').textContent
    })`);
    assert.equal(plugPageCheck.repliedOk, true, 'ui.command must reply via workspace.reply');
    assert.match(plugPageCheck.resultText, /"action": "collect"/);
    await shot('17-plugin-page.png');

    // 7b. Settings tab (local file access allow/cancel/revoke/re-enter + opening prefs + default models -> prefill create dialog -> override with 客户端默认 model:null + blank title '新会话')
    await cdp.eval(`document.getElementById('nav-settings-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    const settingsCheck = await cdp.eval(`({
      fileAccessVisible: !document.getElementById('settings-file-access-section').hidden,
      fileAccessMode: document.getElementById('settings-file-access-badge').dataset.mode,
      allowVisible: !document.getElementById('settings-file-access-allow-btn').hidden,
      revokeVisible: !document.getElementById('settings-file-access-revoke-btn').hidden,
      openingVisible: !document.getElementById('settings-opening-section').hidden,
      webTabChecked: document.getElementById('settings-opening-web-tab').getAttribute('aria-checked'),
      filesTabChecked: document.getElementById('settings-opening-files-tab').getAttribute('aria-checked'),
      cardCount: document.querySelectorAll('#settings-models-grid [data-settings-purpose]').length,
      hasNoImgBadge: document.getElementById('settings-models-grid').textContent.includes('无图像适配器')
    })`);
    assert.deepEqual(settingsCheck, {
      fileAccessVisible: true,
      fileAccessMode: 'ask',
      allowVisible: true,
      revokeVisible: false,
      openingVisible: true,
      webTabChecked: 'true',
      filesTabChecked: 'true',
      cardCount: 3,
      hasNoImgBadge: true
    }, 'settings view must show local file access (ask -> Allow), opening prefs (default 应用内) + 3 model groups + honest 无图像适配器 badge');

    // Local file access: cancel (declined) -> allow (allowed -> Revoke) -> revoke (declined -> Allow) -> re-enter Settings syncs state
    await cdp.eval(`window.__mockFileAccessApproveNext = false; document.getElementById('settings-file-access-allow-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    assert.deepEqual(await cdp.eval(`({
      mode: document.getElementById('settings-file-access-badge').dataset.mode,
      label: document.getElementById('settings-file-access-badge').textContent,
      allowVisible: !document.getElementById('settings-file-access-allow-btn').hidden,
      revokeVisible: !document.getElementById('settings-file-access-revoke-btn').hidden
    })`), { mode: 'declined', label: '未允许', allowVisible: true, revokeVisible: false }, 'cancelling file access prompt must show 未允许 and keep Allow button');

    await cdp.eval(`window.__mockFileAccessApproveNext = true; document.getElementById('settings-file-access-allow-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    assert.deepEqual(await cdp.eval(`({
      mode: document.getElementById('settings-file-access-badge').dataset.mode,
      label: document.getElementById('settings-file-access-badge').textContent,
      allowVisible: !document.getElementById('settings-file-access-allow-btn').hidden,
      revokeVisible: !document.getElementById('settings-file-access-revoke-btn').hidden
    })`), { mode: 'allowed', label: '已允许', allowVisible: false, revokeVisible: true }, 'approving file access must show 已允许 and switch to Revoke button');

    await cdp.eval(`document.getElementById('settings-file-access-revoke-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await cdp.eval(`document.getElementById('settings-file-access-badge').dataset.mode`), 'declined', 'revoking file access must return to declined');

    // Leave Settings, simulate host-side allow, re-enter Settings -> re-reads workspace.fileAccess()
    await cdp.eval(`document.getElementById('nav-plugins-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`window.__mockFileAccessMode = 'allowed'; document.getElementById('nav-settings-btn').click()`);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(await cdp.eval(`document.getElementById('settings-file-access-badge').dataset.mode`), 'allowed', 're-entering Settings must sync latest fileAccess state from host');
    assert.deepEqual(await cdp.eval(`window.__mockFileAccessActions`), ['request', 'request', 'revoke']);

    // Toggle web opening pref to 系统 and back to 应用内 via settings.opening.set
    await cdp.eval(`document.getElementById('settings-opening-web-system').click()`);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(await cdp.eval(`document.getElementById('settings-opening-web-system').getAttribute('aria-checked')`), 'true');
    assert.deepEqual(await cdp.eval(`window.__workspaceLog.toolCalls.filter(c => c.name === 'settings.opening.set').at(-1)?.input`), { web: 'system' });
    await cdp.eval(`document.getElementById('settings-opening-web-tab').click()`);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(await cdp.eval(`document.getElementById('settings-opening-web-tab').getAttribute('aria-checked')`), 'true');
    await cdp.eval(`(() => {
      const pSel = document.getElementById('settings-provider-session');
      pSel.value = 'claude';
      pSel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`(() => {
      const mSel = document.getElementById('settings-model-session');
      mSel.value = 'claude-sonnet-4-6';
      mSel.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('[data-settings-save="session"]').click();
    })()`);
    await new Promise(r => setTimeout(r, 120));
    await shot('18-settings-models.png');

    // Verify left sidebar labels ('会话' / '员工') and 新建 split menu (hover / click / Ctrl+N keyboard chooser + real session & employee entries)
    const sidebarNewCheck = await cdp.eval(`({
      sessionsTabText: document.querySelector('#nav-tab-sessions span:first-child')?.textContent?.trim(),
      employeesTabText: document.querySelector('#nav-tab-library span:first-child')?.textContent?.trim(),
      newBtnText: document.querySelector('#new-session-btn .sidebar-new-label')?.textContent?.trim(),
      menuInitiallyHidden: document.getElementById('new-menu-popover').hidden
    })`);
    assert.deepEqual(sidebarNewCheck, {
      sessionsTabText: '会话',
      employeesTabText: '员工',
      newBtnText: '新建',
      menuInitiallyHidden: true
    }, 'left sidebar must label tabs 会话/员工 and main button 新建');

    // Hover opens 新建 menu with 会话 & 员工; click outside closes; Ctrl+N opens with focus on 会话, ArrowDown moves to 员工, Escape closes
    await cdp.eval(`document.getElementById('new-menu-wrap').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))`);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(await cdp.eval(`document.getElementById('new-menu-popover').hidden`), false, 'hovering 新建 must show 会话/员工 menu');
    await shot('18b-new-menu-popover.png');
    await cdp.eval(`document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(await cdp.eval(`document.getElementById('new-menu-popover').hidden`), true);

    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 80));
    const ctrlNCheck = await cdp.eval(`({
      open: !document.getElementById('new-menu-popover').hidden,
      focusedId: document.activeElement?.id || ''
    })`);
    assert.deepEqual(ctrlNCheck, { open: true, focusedId: 'new-menu-session-btn' }, 'Ctrl+N must open 新建 chooser focused on 会话');

    await cdp.eval(`document.getElementById('new-menu-popover').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 40));
    assert.equal(await cdp.eval(`document.activeElement?.id`), 'new-menu-employee-btn', 'ArrowDown in 新建 menu must focus 员工');
    await cdp.eval(`document.getElementById('new-menu-popover').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await new Promise(r => setTimeout(r, 40));
    assert.equal(await cdp.eval(`document.getElementById('new-menu-popover').hidden`), true, 'Escape must close 新建 menu');

    // Click 新建 -> 员工 opens real promote dialog with source session selector & honest wording (never fakes employee creation)
    await cdp.eval(`document.getElementById('new-session-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.getElementById('new-menu-employee-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    const newEmpDialogCheck = await cdp.eval(`({
      open: document.getElementById('promote-dialog').open,
      hasSessionSelect: !document.getElementById('promote-session-group').hidden && document.getElementById('promote-session-select').options.length > 0,
      honestNote: document.getElementById('promote-honest-note').textContent
    })`);
    assert.equal(newEmpDialogCheck.open, true, '新建 -> 员工 must open real onboarding application dialog');
    assert.equal(newEmpDialogCheck.hasSessionSelect, true, '新建 -> 员工 must offer source session selection');
    assert.match(newEmpDialogCheck.honestNote, /入职申请/);
    await cdp.eval(`document.getElementById('promote-cancel-btn').click()`);
    await new Promise(r => setTimeout(r, 60));

    // Open New Session modal via 新建 -> 会话 -> prefilled with claude + claude-sonnet-4-6 -> user explicitly picks 客户端默认 & leaves title blank -> sends { title: '新会话', model: null }
    await cdp.eval(`document.getElementById('new-session-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.getElementById('new-menu-session-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    const prefillCheck = await cdp.eval(`({
      provider: document.getElementById('create-provider-select').value,
      model: document.getElementById('create-model-select').value,
      firstOptionLabel: document.getElementById('create-model-select').options[0]?.textContent?.trim()
    })`);
    assert.deepEqual(prefillCheck, {
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      firstOptionLabel: '客户端默认'
    }, 'create modal must prefill saved session default model and label default option as 客户端默认');

    await cdp.eval(`(() => {
      const mSel = document.getElementById('create-model-select');
      mSel.value = '';
      mSel.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('create-title-input').value = '';
      document.getElementById('create-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 140));
    const createdCheck = await cdp.eval(`({
      payload: window.__createPayloads?.[0] || null,
      title: document.getElementById('session-title').textContent,
      meta: document.getElementById('session-meta').textContent
    })`);
    assert.deepEqual(createdCheck.payload, { providerId: 'claude', title: '新会话', model: null }, 'blank title must default to 新会话 and explicit 客户端默认 must send model:null');
    assert.equal(createdCheck.title, '新会话');
    assert.match(createdCheck.meta, /客户端默认/, 'unconfigured model session header must display 客户端默认');

    // 7c. Promote ordinary session -> formal employee application (never 已入职, no blind resend)
    await cdp.eval(`document.getElementById('session-promote-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`(() => {
      const n = document.getElementById('promote-name-input');
      n.value = '豹新';
      n.dispatchEvent(new Event('input', { bubbles: true }));
      const r = document.getElementById('promote-role-select');
      r.value = 'researcher';
      r.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('promote-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 140));
    const promoCheck = await cdp.eval(`({
      badge: document.getElementById('session-promote-badge').textContent,
      btn: document.getElementById('session-promote-btn').textContent,
      dialogOpen: document.getElementById('promote-dialog').open,
      promoteCalls: window.__workspaceLog.toolCalls.filter(c => c.name === 'sessions.promote').map(c => c.input)
    })`);
    assert.equal(promoCheck.badge, '已提交入职申请');
    assert(!promoCheck.badge.includes('已入职'), 'must never claim 已入职');
    assert.equal(promoCheck.btn, '刷新状态');
    assert.equal(promoCheck.dialogOpen, false);
    assert.equal(promoCheck.promoteCalls.length, 1);
    assert.equal(promoCheck.promoteCalls[0].name, '豹新');
    assert.equal(promoCheck.promoteCalls[0].role, 'researcher');
    assert.match(promoCheck.promoteCalls[0].operationId, /^[0-9a-f-]{8,}$/i);
    await shot('19-session-promote.png');

    // 7d. Usage tab (Gemini zero-CLS SVG charts, K/M & raw Token units, workers/trend pagination, split reportState/trendState + usage.changed, honest 0-turn desktop, offline '—')
    await cdp.eval(`window.__mockUsageMode = 'ready'; document.getElementById('nav-usage-btn').click()`);
    await new Promise(r => setTimeout(r, 140));
    const usageOnlineCheck = await cdp.eval(`({
      calls: window.__workspaceLog.toolCalls.filter(c => c.name === 'usage.read').length,
      text: document.getElementById('usage-content').textContent,
      hasUnitToggle: Boolean(document.getElementById('usage-unit-group')),
      hasRawToggleText: document.getElementById('view-usage').textContent.includes('原始 Tokens') || document.getElementById('view-usage').textContent.includes('K/M 紧凑'),
      exactTitleTooltip: document.querySelector('#usage-content [data-metric-key="input"] .usage-metric-val')?.title || '',
      readyBadgeCount: document.querySelectorAll('#usage-content [data-usage-state-badge], #usage-content [data-usage-badge]').length,
      contentTop: Math.round(document.getElementById('usage-content').getBoundingClientRect().top),
      trendStageH: Math.round(document.getElementById('usage-trend-chart-stage').getBoundingClientRect().height),
      workersStageH: Math.round(document.getElementById('usage-workers-chart-stage').getBoundingClientRect().height),
      trendBarsCount: document.querySelectorAll('#usage-trend-svg .chart-day-group').length,
      workerBarsCount: document.querySelectorAll('#usage-workers-svg .chart-worker-row').length,
      visibleWorkerRows: document.querySelectorAll('#usage-workers-table tbody tr').length,
      hasWorkersMoreBtn: Boolean(document.getElementById('usage-workers-more-btn'))
    })`);
    assert.equal(usageOnlineCheck.calls, 1, 'usage must fetch on entering usage tab');
    assert.equal(usageOnlineCheck.hasUnitToggle, false, 'K/M vs raw token toggle button must be removed');
    assert.equal(usageOnlineCheck.hasRawToggleText, false, 'usage page must not show K/M vs raw token switch wording');
    assert.equal(usageOnlineCheck.readyBadgeCount, 0, 'normal ready state must omit redundant 已采集 / 趋势·已采集 badges');
    assert.equal(usageOnlineCheck.text.includes('已采集'), false, 'normal ready usage view must not display 已采集');
    assert.match(usageOnlineCheck.text, /84\.2K/, 'compact token unit must be displayed');
    assert.equal(usageOnlineCheck.text.includes('84,200'), false, 'usage page should display K/M compact values rather than raw token numbers');
    assert.equal(usageOnlineCheck.exactTitleTooltip, '84,200 Tokens', 'exact token count stays available on hover tooltip');
    assert.match(usageOnlineCheck.text, /Tokens/, 'explicit Tokens unit label must be displayed');
    assert.match(usageOnlineCheck.text, /—/, 'null cached usage must render as —');
    assert.match(usageOnlineCheck.text, /已计量轮次 4 \/ 6/);
    assert.equal(usageOnlineCheck.trendBarsCount, 7, 'trend SVG chart must render 7 day groups');
    assert.equal(usageOnlineCheck.workerBarsCount, 5, 'workers SVG chart must render top 5 visible workers');
    assert.equal(usageOnlineCheck.visibleWorkerRows, 5, 'workers table must paginate to 5 rows initially');
    assert.equal(usageOnlineCheck.hasWorkersMoreBtn, true, 'workers list must show load-more pagination button when >5 workers');

    // Click '加载更多' on workers list -> pulls page 2 via usage.workers cursor (5 -> 7 rows) and same-snapshot refresh preserves all 7 rows!
    const firstUsageReadInput = await cdp.eval(`window.__workspaceLog.toolCalls.filter(c => c.name === 'usage.read')[0]?.input || null`);
    assert.equal(firstUsageReadInput?.workerLimit, 5, 'usage.read must request workerLimit=5 (first page size) when usage.workers tool exists');
    assert.equal(await cdp.eval(`window.__workspaceLog.toolCalls.filter(c => c.name === 'usage.workers').length`), 0, 'first page must use usage.read workers/workersNext/workersCount directly without extra usage.workers call');
    await cdp.eval(`document.getElementById('usage-workers-more-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await cdp.eval(`document.querySelectorAll('#usage-workers-table tbody tr').length`), 7, 'clicking load-more must fetch remaining workers via usage.workers cursor');
    assert.equal(await cdp.eval(`window.__workspaceLog.toolCalls.filter(c => c.name === 'usage.workers').length`), 1, 'load-more must call usage.workers once with snapshot cursor');
    await cdp.eval(`document.getElementById('usage-refresh-btn').click()`);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(await cdp.eval(`document.querySelectorAll('#usage-workers-table tbody tr').length`), 7, 'refreshing on the same snapshot must preserve already-loaded worker pages');
    await shot('20-usage-stats.png');

    // Test split stale/loading state + honest 0-turn desktop -> usage.changed event push update with ZERO layout shift (Zero CLS)
    await cdp.eval(`(() => {
      const inp = document.getElementById('usage-date-input');
      inp.value = '2026-11-25';
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 120));
    const staleStageCheck = await cdp.eval(`({
      reportState: document.querySelector('[data-usage-section="factory"]')?.dataset?.reportState,
      trendState: document.querySelector('[data-usage-section="factory"]')?.dataset?.trendState,
      reportBadgeState: document.querySelector('[data-usage-state-badge="report"]')?.dataset?.state || '',
      trendBadgeState: document.querySelector('[data-usage-state-badge="trend"]')?.dataset?.state || '',
      desktopAvailable: document.querySelector('[data-usage-section="desktop"]')?.dataset?.available || '',
      desktopBadge: document.querySelector('[data-usage-badge="desktop"]')?.textContent || '',
      text: document.getElementById('usage-content').textContent,
      loadingVisible: !document.getElementById('usage-loading').hidden,
      contentTop: Math.round(document.getElementById('usage-content').getBoundingClientRect().top),
      trendStageH: Math.round(document.getElementById('usage-trend-chart-stage').getBoundingClientRect().height),
      workersStageH: Math.round(document.getElementById('usage-workers-chart-stage').getBoundingClientRect().height),
      skeletonBars: document.querySelectorAll('#usage-trend-svg .chart-bar-skeleton').length
    })`);
    assert.equal(staleStageCheck.reportState, 'stale');
    assert.equal(staleStageCheck.trendState, 'loading');
    assert.equal(staleStageCheck.reportBadgeState, 'stale', 'non-ready stale badge must still show');
    assert.equal(staleStageCheck.trendBadgeState, 'loading', 'non-ready trend loading badge must still show');
    assert.equal(staleStageCheck.desktopAvailable, 'true', '0 desktop turns must NEVER be shown as offline or read failure');
    assert.equal(staleStageCheck.desktopBadge, '', 'ready desktop section with 0 turns must omit redundant 已采集 badge');
    assert.match(staleStageCheck.text, /已计量轮次 0 \/ 0/);
    assert.match(staleStageCheck.text, /当日暂无普通会话轮次/);
    assert.equal(staleStageCheck.loadingVisible, true, 'inline updating pill should be visible while factory.updating is true');
    assert.equal(staleStageCheck.contentTop, usageOnlineCheck.contentTop, 'inline loading indicator must NEVER shift #usage-content vertically');
    assert.equal(staleStageCheck.trendStageH, usageOnlineCheck.trendStageH, 'trend chart stage height must stay identical during loading');
    assert.equal(staleStageCheck.workersStageH, usageOnlineCheck.workersStageH, 'workers chart stage height must stay identical');
    assert.equal(staleStageCheck.skeletonBars, 7, 'loading trend chart must render fixed skeleton bars inside same stage');

    // Emit usage.changed(date, days) -> silently updates to ready without polling, layout shift, or redundant ready badges
    await cdp.eval(`(() => {
      window.__usageStaleResolved = true;
      window.__emitToolEvent({ type: 'usage.changed', date: '2026-11-25', days: 7 });
    })()`);
    await new Promise(r => setTimeout(r, 120));
    const afterPushCheck = await cdp.eval(`({
      reportState: document.querySelector('[data-usage-section="factory"]')?.dataset?.reportState,
      trendState: document.querySelector('[data-usage-section="factory"]')?.dataset?.trendState,
      readyBadgeCount: document.querySelectorAll('#usage-content [data-usage-state-badge], #usage-content [data-usage-badge]').length,
      hasCollectedText: document.getElementById('usage-content').textContent.includes('已采集'),
      contentTop: Math.round(document.getElementById('usage-content').getBoundingClientRect().top),
      trendStageH: Math.round(document.getElementById('usage-trend-chart-stage').getBoundingClientRect().height),
      trendBars: document.querySelectorAll('#usage-trend-svg .chart-day-group').length
    })`);
    assert.equal(afterPushCheck.reportState, 'ready');
    assert.equal(afterPushCheck.trendState, 'ready');
    assert.equal(afterPushCheck.readyBadgeCount, 0, 'once ready, redundant 已采集 / 趋势·已采集 badges must disappear cleanly');
    assert.equal(afterPushCheck.hasCollectedText, false);
    assert.equal(afterPushCheck.contentTop, usageOnlineCheck.contentTop, 'push update must cause zero vertical layout shift');
    assert.equal(afterPushCheck.trendStageH, usageOnlineCheck.trendStageH);
    assert.equal(afterPushCheck.trendBars, 7);

    // Cached-included-in-input accounting (100/80/20 total=120) across composition, trend, and worker bars
    await cdp.eval(`(() => {
      const inp = document.getElementById('usage-date-input');
      inp.value = '2026-11-24';
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 120));
    const cachedAccountingCheck = await cdp.eval(`(() => {
      const compSvg = document.querySelector('[data-usage-section="factory"] .usage-comp-svg');
      const compW = cls => Number(compSvg?.querySelector('.' + cls)?.getAttribute('width') || 0);
      const trendSvg = document.getElementById('usage-trend-svg');
      const trendDay = trendSvg?.querySelector('.chart-day-group[data-trend-date="2026-11-24"]');
      const trendH = cls => Number(trendDay?.querySelector('.' + cls)?.getAttribute('height') || 0);
      const workersSvg = document.getElementById('usage-workers-svg');
      const workerRow = workersSvg?.querySelector('.chart-worker-row[data-worker-name="缓存验证员"]');
      const workerW = cls => Number(workerRow?.querySelector('.' + cls)?.getAttribute('width') || 0);
      return {
        compDenom: Number(compSvg?.getAttribute('data-denom') || 0),
        compWidths: { input: compW('chart-bar-input'), cached: compW('chart-bar-cached'), output: compW('chart-bar-output') },
        trendPeak: Number(trendSvg?.getAttribute('data-peak') || 0),
        trendHeights: { input: trendH('chart-bar-input'), cached: trendH('chart-bar-cached'), output: trendH('chart-bar-output') },
        workerMax: Number(workersSvg?.getAttribute('data-max-worker-total') || 0),
        workerWidths: { input: workerW('chart-bar-input'), cached: workerW('chart-bar-cached'), output: workerW('chart-bar-output') }
      };
    })()`);
    assert.deepEqual(cachedAccountingCheck, {
      compDenom: 120,
      compWidths: { input: 100, cached: 400, output: 100 },
      trendPeak: 120,
      trendHeights: { input: 24, cached: 96, output: 24 },
      workerMax: 120,
      workerWidths: { input: 69, cached: 274, output: 69 }
    }, 'cached tokens are already included in input (100/80/20 => total 120 across composition, trend, and worker bars)');

    // Offline date 2026-01-01 -> all 8 metric values display '—' and never fake 0, with zero stage height jitter
    const callsBeforeOffline = await cdp.eval(`window.__workspaceLog.toolCalls.filter(c => c.name === 'usage.read').length`);
    await cdp.eval(`(() => {
      const inp = document.getElementById('usage-date-input');
      inp.value = '2026-01-01';
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 120));
    const usageOfflineCheck = await cdp.eval(`({
      calls: window.__workspaceLog.toolCalls.filter(c => c.name === 'usage.read').length,
      metricVals: [...document.querySelectorAll('#usage-content .usage-metric-val')].map(e => e.textContent),
      trendStageH: Math.round(document.getElementById('usage-trend-chart-stage').getBoundingClientRect().height)
    })`);
    assert.equal(usageOfflineCheck.calls, callsBeforeOffline + 1, 'changing date must pull usage.read');
    assert.deepEqual(usageOfflineCheck.metricVals, ['—', '—', '—', '—', '—', '—', '—', '—'], 'offline usage must display — and never fake 0');
    assert.equal(usageOfflineCheck.trendStageH, usageOnlineCheck.trendStageH, 'offline state must preserve exact chart stage height');

    await cdp.eval(`window.__emitToolEvent({ type: 'ui.command', requestId: 'v-req-set', name: 'ui.tab.open', input: { kind: 'settings' } })`);
    await cdp.eval(`window.__emitToolEvent({ type: 'ui.command', requestId: 'v-req-use', name: 'ui.tab.open', input: { kind: 'usage' } })`);
    await new Promise(r => setTimeout(r, 120));
    const cmdKindsCheck = await cdp.eval(`({
      repliedSet: Boolean(window.__workspaceLog.reply.find(r => r.requestId === 'v-req-set' && r.ok === true)),
      repliedUse: Boolean(window.__workspaceLog.reply.find(r => r.requestId === 'v-req-use' && r.ok === true)),
      publishedKinds: window.__workspaceLog.publish.at(-1)?.tabs?.map(t => t.kind) || []
    })`);
    assert.equal(cmdKindsCheck.repliedSet, true);
    assert.equal(cmdKindsCheck.repliedUse, true);
    assert(cmdKindsCheck.publishedKinds.includes('settings') && cmdKindsCheck.publishedKinds.includes('usage'));

    // 7e. DOM Send Reliability: offline draft stays editable + explicit reason + Chinese IME compositionend enables Send on employee & ordinary session
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="library:emp-offline"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    const offlineDomCheck = await cdp.eval(`(() => {
      const inp = document.getElementById('library-talk-input');
      const btn = document.getElementById('library-talk-send');
      const hint = document.getElementById('library-talk-hint');
      inp.value = '离线时仍可先写好草稿';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        inputDisabled: inp.disabled,
        btnDisabled: btn.disabled,
        hintText: hint.textContent,
        btnTitle: btn.title
      };
    })()`);
    assert.equal(offlineDomCheck.inputDisabled, false, 'offline status must NOT disable the draft textarea');
    assert.equal(offlineDomCheck.btnDisabled, true, 'offline employee Send button must remain disabled');
    assert.match(offlineDomCheck.hintText, /离线/, 'disabled hint must show real offline reason');
    assert.match(offlineDomCheck.btnTitle, /离线/, 'disabled button title must show real offline reason');

    // Chinese IME compositionend (without extra input event) MUST sync draft & enable Send on BOTH employee chat and ordinary session
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="library:emp-baola"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    const empImeCheck = await cdp.eval(`(() => {
      const inp = document.getElementById('library-talk-input');
      const btn = document.getElementById('library-talk-send');
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const disabledWhenEmpty = btn.disabled;
      inp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      inp.value = '中文输入法提交测试';
      inp.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文输入法提交测试' }));
      return { disabledWhenEmpty, disabledAfterIme: btn.disabled };
    })()`);
    assert.deepEqual(empImeCheck, { disabledWhenEmpty: true, disabledAfterIme: false }, 'employee chat Send button must enable immediately on Chinese IME compositionend');

    await cdp.eval(`document.querySelector('#tab-strip [data-tab-kind="session"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    const sessImeCheck = await cdp.eval(`(() => {
      const inp = document.getElementById('composer-input');
      const btn = document.getElementById('composer-send');
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const disabledWhenEmpty = btn.disabled;
      inp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      inp.value = '普通会话中文输入法';
      inp.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '普通会话中文输入法' }));
      return { disabledWhenEmpty, disabledAfterIme: btn.disabled };
    })()`);
    assert.deepEqual(sessImeCheck, { disabledWhenEmpty: true, disabledAfterIme: false }, 'ordinary session Send button must enable immediately on Chinese IME compositionend');

    // 7f. Safe Markdown DOM rendering on BOTH employee chat & ordinary session (fails on old <pre>-only code!)
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="library:emp-baola"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    const empMdCheck = await cdp.eval(`(() => {
      const userBody = document.querySelector('#library-messages-list .turn-user-bubble .message-markdown');
      const body = document.querySelector('#library-messages-list .turn-assistant-card .message-markdown');
      return {
        hasUserH2: Boolean(userBody?.querySelector('h2')),
        userStrong: userBody?.querySelector('strong')?.textContent || '',
        hasBody: Boolean(body),
        strongText: body?.querySelector('strong')?.textContent || '',
        inlineCode: body?.querySelector('code.md-inline-code')?.textContent || '',
        brCount: body ? body.querySelectorAll('br').length : 0,
        imgCount: body ? body.querySelectorAll('img').length : -1,
        scriptCount: body ? body.querySelectorAll('script').length : -1
      };
    })()`);
    assert.deepEqual(empMdCheck, {
      hasUserH2: true,
      userStrong: '标签栏头像',
      hasBody: true,
      strongText: '员工标签',
      inlineCode: 'tab-overview-btn',
      brCount: 1,
      imgCount: 0,
      scriptCount: 0
    }, 'employee user/assigned-task AND AI replies must both render safe Markdown with preserved line breaks');

    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="session:22222222-2222-4222-8222-222222222222"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const sessMdCheck = await cdp.eval(`(() => {
      const userBody = document.querySelector('#turns-list .turn-user-bubble .message-markdown');
      const body = document.querySelector('#turns-list .turn-assistant-card .message-markdown');
      const links = body ? [...body.querySelectorAll('a')].map(a => ({ href: a.getAttribute('href'), text: a.textContent, rel: a.rel, target: a.target })) : [];
      return {
        userStrong: userBody?.querySelector('strong')?.textContent || '',
        userListCount: userBody ? userBody.querySelectorAll('ul > li').length : 0,
        hasH2: Boolean(body?.querySelector('h2')),
        h2Text: body?.querySelector('h2')?.textContent || '',
        strongCount: body ? body.querySelectorAll('strong').length : 0,
        ulItems: body ? body.querySelectorAll('ul > li').length : 0,
        olItems: body ? body.querySelectorAll('ol > li').length : 0,
        inlineCode: body?.querySelector('code.md-inline-code')?.textContent || '',
        codeBlockText: body?.querySelector('pre.md-code-block code')?.textContent || '',
        tableRows: body ? body.querySelectorAll('table.md-table tbody tr').length : 0,
        brCount: body ? body.querySelectorAll('br').length : 0,
        links,
        imgCount: body ? body.querySelectorAll('img').length : -1,
        scriptCount: body ? body.querySelectorAll('script').length : -1,
        hasLiteralScriptText: Boolean(body && body.textContent.includes('<script>alert(1)</script>')),
        hasImgPlaceholder: Boolean(body && body.textContent.includes('[图片: 远图]'))
      };
    })()`);
    assert.equal(sessMdCheck.userStrong, '发版 Markdown', 'ordinary session user prompt must render Markdown');
    assert.equal(sessMdCheck.userListCount, 1);
    assert.equal(sessMdCheck.hasH2, true, 'ordinary session AI reply must render headings');
    assert.equal(sessMdCheck.h2Text, '桌面发版验收摘要');
    assert(sessMdCheck.strongCount >= 2);
    assert.equal(sessMdCheck.ulItems, 2);
    assert.equal(sessMdCheck.olItems, 2);
    assert.equal(sessMdCheck.inlineCode, 'npm test');
    assert.match(sessMdCheck.codeBlockText, /console\.log\("<b>no raw html<\/b>"\);/);
    assert.equal(sessMdCheck.tableRows, 2);
    assert(sessMdCheck.brCount >= 1);
    assert.deepEqual(sessMdCheck.links, [
      { href: 'https://example.com/docs', text: '安全文档', rel: 'noopener noreferrer', target: '' },
      { href: 'http://localhost:3000/status', text: '本机服务', rel: 'noopener noreferrer', target: '' },
      { href: 'http://192.168.1.24:3100/', text: '内网服务', rel: 'noopener noreferrer', target: '' }
    ], 'public HTTPS + explicit http/https loopback & private LAN links allowed; public http/metadata/auth/dangerous/UNC links must not render as <a>');
    assert.equal(sessMdCheck.imgCount, 0, 'remote markdown/raw-html images must NEVER render <img>');
    assert.equal(sessMdCheck.scriptCount, 0, 'raw <script> must NEVER be injected');
    assert.equal(sessMdCheck.hasLiteralScriptText, true, 'raw HTML must stay visible as safe escaped text');
    assert.equal(sessMdCheck.hasImgPlaceholder, true);
    await shot('21-markdown-render.png');

    // Real DOM selection preservation + real DOM click on supported external HTTPS link -> opens built-in browser tab
    const selClickCheck = await cdp.eval(`(() => {
      const a = document.querySelector('#turns-list .message-markdown a.md-link');
      const beforeCount = window.__workspaceLog.browser.length;
      const range = document.createRange();
      range.selectNodeContents(a);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const selectedText = sel.toString();
      a.click();
      const afterSelClick = window.__workspaceLog.browser.length;
      sel.removeAllRanges();
      return { selectedText, beforeCount, afterSelClick };
    })()`);
    assert.equal(selClickCheck.selectedText, '安全文档', 'user must remain able to select link text for copying');
    assert.equal(selClickCheck.afterSelClick, selClickCheck.beforeCount, 'clicking while text is selected must not hijack copy selection');

    await cdp.eval(`document.querySelector('#turns-list .message-markdown a.md-link').click()`);
    await new Promise(r => setTimeout(r, 140));
    const routedBrowserCheck = await cdp.eval(`({
      activeKind: document.querySelector('#tab-strip [aria-selected="true"]')?.dataset?.tabKind || '',
      urlVal: document.getElementById('browser-url-input').value,
      lastOpen: window.__workspaceLog.browser.findLast(b => b.action === 'open') || null,
      lastLinkCall: window.__workspaceLog.toolCalls.findLast(c => c.name === 'links.open')?.input || null
    })`);
    assert.equal(routedBrowserCheck.activeKind, 'browser', 'clicking supported external HTTPS link must route to built-in browser tab');
    assert.equal(routedBrowserCheck.urlVal, 'https://example.com/docs');
    assert.equal(routedBrowserCheck.lastOpen?.url, 'https://example.com/docs');
    assert.deepEqual(routedBrowserCheck.lastLinkCall, { target: 'https://example.com/docs', destination: 'tab' }, 'web link click must route through links.open');
    assert.match(routedBrowserCheck.lastOpen?.id || '', /^browser:/);

    // Local file link in Markdown renders as non-href <span role="link"> and routes through links.open without rootId
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="session:22222222-2222-4222-8222-222222222222"]').click()`);
    await new Promise(r => setTimeout(r, 100));
    const chatFileLinkCheck = await cdp.eval(`(() => {
      const span = document.querySelector('#turns-list .message-markdown .md-file-link');
      return {
        exists: Boolean(span),
        tag: span?.tagName || '',
        role: span?.getAttribute('role') || '',
        hasHref: Boolean(span?.hasAttribute('href')),
        target: span?.dataset?.fileTarget || ''
      };
    })()`);
    assert.deepEqual(chatFileLinkCheck, {
      exists: true,
      tag: 'SPAN',
      role: 'link',
      hasHref: false,
      target: 'C:/ox-factory/README.md'
    }, 'chat local file link must be non-href accessible span');
    await cdp.eval(`document.querySelector('#turns-list .message-markdown .md-file-link').click()`);
    await new Promise(r => setTimeout(r, 140));
    assert.deepEqual(await cdp.eval(`window.__workspaceLog.toolCalls.findLast(c => c.name === 'links.open')?.input`), { target: 'C:/ox-factory/README.md', destination: 'tab' }, 'chat local file link must call links.open without rootId');
    assert.equal(await cdp.eval(`document.querySelector('#tab-strip [aria-selected="true"]')?.dataset?.tabKind`), 'files', 'local file link in tab mode must reveal Files tab');

    // Click local loopback & private LAN web links + file://localhost/ CJK %20 #L18 link in Markdown -> links.open
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="session:22222222-2222-4222-8222-222222222222"]').click()`);
    await new Promise(r => setTimeout(r, 100));
    await cdp.eval(`document.querySelectorAll('#turns-list .message-markdown a.md-link')[1].click()`);
    await new Promise(r => setTimeout(r, 140));
    assert.deepEqual(await cdp.eval(`window.__workspaceLog.toolCalls.findLast(c => c.name === 'links.open')?.input`), { target: 'http://localhost:3000/status', destination: 'tab' }, 'Markdown localhost link must call links.open');
    assert.equal(await cdp.eval(`document.getElementById('browser-url-input').value`), 'http://localhost:3000/status');

    // Address bar real DOM form submissions: localhost:port, 127.0.0.1, [::1], LAN http/https, local file path + file://localhost/ with spaces/#L/CJK/%20, and blocked javascript:/UNC/custom
    for (const [typed, expectedUrl] of [
      ['localhost:5173/dev', 'http://localhost:5173/dev'],
      ['127.0.0.1', 'http://127.0.0.1/'],
      ['[::1]:8787/api', 'http://[::1]:8787/api'],
      ['http://192.168.1.24:3100/', 'http://192.168.1.24:3100/'],
      ['https://10.0.0.5:8443/app', 'https://10.0.0.5:8443/app']
    ]) {
      await cdp.eval(`(() => {
        const inp = document.getElementById('browser-url-input');
        inp.value = ${JSON.stringify(typed)};
        document.getElementById('browser-url-form').requestSubmit();
      })()`);
      await new Promise(r => setTimeout(r, 90));
      assert.equal(await cdp.eval(`window.__workspaceLog.browser.findLast(b => b.action === 'navigate' || b.action === 'open')?.url`), expectedUrl, 'address bar must normalize and open: ' + typed);
    }

    // Blocked schemes/UNC in address bar show visible error banner and make ZERO browser open/navigate or links.open calls
    const beforeBlockedCounts = await cdp.eval(`({ b: window.__workspaceLog.browser.filter(x => x.action === 'open' || x.action === 'navigate').length, l: window.__workspaceLog.toolCalls.filter(c => c.name === 'links.open').length })`);
    for (const blocked of ['javascript:alert(1)', '\\\\server\\share\\a.txt', 'customapp://open']) {
      await cdp.eval(`(() => {
        const inp = document.getElementById('browser-url-input');
        inp.value = ${JSON.stringify(blocked)};
        document.getElementById('browser-url-form').requestSubmit();
      })()`);
      await new Promise(r => setTimeout(r, 60));
      assert.equal(await cdp.eval(`!document.getElementById('browser-error').hidden`), true, 'blocked address must show error banner: ' + blocked);
    }
    const afterBlockedCounts = await cdp.eval(`({ b: window.__workspaceLog.browser.filter(x => x.action === 'open' || x.action === 'navigate').length, l: window.__workspaceLog.toolCalls.filter(c => c.name === 'links.open').length })`);
    assert.deepEqual(afterBlockedCounts, beforeBlockedCounts, 'blocked schemes/UNC must never invoke browser open/navigate or links.open');

    // Typing file://localhost/ with %20, CJK, #L24 in address bar routes straight to read-only Files viewer without calling workspace.browser open/navigate
    await cdp.eval(`(() => {
      const inp = document.getElementById('browser-url-input');
      inp.value = 'file://localhost/C:/My%20Docs/中文%20说明.md#L24';
      document.getElementById('browser-url-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 140));
    const addrFileCheck = await cdp.eval(`({
      activeKind: document.querySelector('#tab-strip [aria-selected="true"]')?.dataset?.tabKind || '',
      lineText: document.getElementById('files-preview-line-badge')?.textContent || '',
      lastLink: window.__workspaceLog.toolCalls.findLast(c => c.name === 'links.open')?.input || null,
      browserNavCount: window.__workspaceLog.browser.filter(x => x.action === 'open' || x.action === 'navigate').length
    })`);
    assert.equal(addrFileCheck.activeKind, 'files', 'typing file://localhost/ in address bar must open read-only Files viewer');
    assert.equal(addrFileCheck.lineText, '第 24 行', 'address bar #L24 must highlight line badge in Files viewer');
    assert.deepEqual(addrFileCheck.lastLink, { target: 'file:///C:/My%20Docs/中文%20说明.md#L24', destination: 'tab' });
    assert.equal(addrFileCheck.browserNavCount, beforeBlockedCounts.b, 'local file submit must never call workspace.browser open/navigate');

    // Click Markdown file://localhost/ CJK %20 #L18 link directly in chat -> routes to Files viewer with 第 18 行
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="session:22222222-2222-4222-8222-222222222222"]').click()`);
    await new Promise(r => setTimeout(r, 100));
    await cdp.eval(`document.querySelectorAll('#turns-list .message-markdown .md-file-link')[1].click()`);
    await new Promise(r => setTimeout(r, 140));
    assert.deepEqual(await cdp.eval(`window.__workspaceLog.toolCalls.findLast(c => c.name === 'links.open')?.input`), { target: 'file:///C:/My%20Docs/中文%20说明.md#L18', destination: 'tab' });
    assert.equal(await cdp.eval(`document.getElementById('files-preview-line-badge')?.textContent || ''`), '第 18 行');

    // 8. Talk mode reopen persistence (steer remembered across reload) + legacy auto -> queue migration
    await loadScenario('full', 1000, 730);
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn')[0].click()`);
    await new Promise(r => setTimeout(r, 100));
    const reopenedMode = await cdp.eval(`(() => {
      const active = document.querySelector('#library-mode-group [aria-checked="true"]');
      return {
        value: active ? active.dataset.talkMode : '',
        label: active ? active.textContent.trim() : '',
        stored: localStorage.getItem('oxdesk-talk-mode')
      };
    })()`);
    assert.deepEqual(reopenedMode, { value: 'steer', label: '插话', stored: 'steer' }, 'reopening window must remember last explicit choice steer');

    await cdp.eval(`localStorage.setItem('oxdesk-talk-mode', 'auto')`);
    await loadScenario('full', 1000, 730);
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn')[0].click()`);
    await new Promise(r => setTimeout(r, 100));
    const migratedMode = await cdp.eval(`(() => {
      const active = document.querySelector('#library-mode-group [aria-checked="true"]');
      return {
        value: active ? active.dataset.talkMode : '',
        label: active ? active.textContent.trim() : '',
        stored: localStorage.getItem('oxdesk-talk-mode')
      };
    })()`);
    assert.deepEqual(migratedMode, { value: 'queue', label: '排队', stored: 'queue' }, 'legacy stored auto must migrate to queue on reopen');

    // 9. Legacy v1 graceful degradation (no bridge.service / workspace / tools -> all optional UI completely hidden)
    await loadScenario('v1-legacy', 1000, 730);
    const v1WinHidden = await cdp.eval(`document.getElementById('win-controls').hidden`);
    assert.equal(v1WinHidden, true);
    assert.equal(await cdp.eval(`document.getElementById('service-toggle-btn').hidden && document.getElementById('service-panel').hidden && document.getElementById('sidebar-global-nav').hidden && document.getElementById('sidebar-plugins-nav').hidden`), true, 'optional service/global-nav/plugin UI must stay hidden on legacy v1');
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);
    await new Promise(r => setTimeout(r, 80));
    await shot('09-after-v1-degraded.png');

    // Real renderer, isolated bridge: delivered steer does not stop the parent.
    await loadScenario('live-steer', 1600, 760);
    await cdp.eval("document.querySelector('#nav-tab-library').click()");
    const waitDom=async expression=>{
      const deadline=Date.now()+9000;
      do {if(await cdp.eval(expression))return;await new Promise(r=>setTimeout(r,80));} while(Date.now()<deadline);
      assert.fail('renderer condition timed out: '+expression);
    };
    await waitDom("document.querySelectorAll('#library-list .session-item-btn').length>=5");
    for(let i=0;i<5;i++)await cdp.eval("document.querySelectorAll('#library-list .session-item-btn')["+i+"].click()");
    await waitDom("document.querySelectorAll('#tab-strip .tab-item').length===6");
    assert(await cdp.eval("document.getElementById('tab-overview-btn').hidden"),'six tabs that fit should not summon a picker');
    await cdp.eval("document.querySelectorAll('#library-list .session-item-btn')[0].click()");
    await waitDom("!!document.querySelector('[data-msg-id=\"parent:public:0\"]')");
    await cdp.eval(`(() => {
      window.beforeRow=document.querySelector('[data-msg-id="parent:public:0"]');
      document.querySelector('#library-mode-steer').click();
      const input=document.querySelector('#library-talk-input');input.value='请也算上 **维护成本**。';input.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('#library-talk-form').requestSubmit();
    })()`);
    const ids=()=>cdp.eval("Array.from(document.querySelectorAll('#library-messages-list > li'),li=>li.dataset.msgId)");
    await waitDom("!!document.querySelector('[data-msg-id=\"parent:public:2\"]') && document.getElementById('library-receipts-wrap').hidden");
    assert.equal(await cdp.eval("document.getElementById('library-status-pill').textContent.trim()"), '工作中', 'active live employee job must display 工作中 in topbar');
    assert.equal(await cdp.eval("document.getElementById('library-status-pill').getAttribute('data-busy')"), 'true');
    assert.deepEqual(await ids(),['parent:q','parent:public:0','child:q','parent:public:2']);
    assert(await cdp.eval("window.beforeRow===document.querySelector('[data-msg-id=\"parent:public:0\"]')"),'earlier selected/read rows must remain mounted after an injection');
    assert.equal(await cdp.eval("document.querySelector('[data-msg-id=\"parent:public:2\"] pre.md-code-block code')?.textContent"), 'const cost = 1;', 'unclosed live streaming code fence must render as code block');
    assert.equal(await cdp.eval("document.querySelector('[data-msg-id=\"child:q\"] strong')?.textContent"), '维护成本', 'live injected steer user message must render Markdown');
    await cdp.eval("window.afterRow=document.querySelector('[data-msg-id=\"parent:public:2\"]');window.fixtureAdvance()");
    await waitDom("window.afterRow.textContent.includes('第二种更低')");
    await shot('10-steer-in-sequence.png');
    await cdp.eval("window.fixtureAdvance()");
    await waitDom("!!document.querySelector('[data-msg-id=\"parent:a\"]')");
    assert.equal(await cdp.eval("document.getElementById('library-status-pill').textContent.trim()"), '在线', 'completed live employee job must return topbar status to 在线');
    assert.equal(await cdp.eval("document.getElementById('library-status-pill').getAttribute('data-busy')"), 'false');
    assert.deepEqual(await ids(),['parent:q','child:q','parent:a']);
    assert.equal(await cdp.eval("document.querySelector('[data-msg-id=\"parent:a\"] table.md-table tbody tr td code.md-inline-code')?.textContent"), '推荐', 'final employee reply compact table must render Markdown');

    // 10. Real Chromium DOM layout restore on restart (exact order, avatar, drafts in textareas, lazy browser/files/usage, zero startup overwrite, beforeunload flush)
    await loadScenario('restore-layout', 1100, 730);
    const restoredDomCheck = await cdp.eval(`(() => {
      const tabs = [...document.querySelectorAll('#tab-strip .tab-item')];
      const active = tabs.find(t => t.getAttribute('aria-selected') === 'true');
      const baolaImg = active?.querySelector('img.avatar-img');
      return {
        tabIds: tabs.map(t => t.dataset.tabId),
        activeId: active ? active.dataset.tabId : '',
        baolaAvatarOk: Boolean(baolaImg && baolaImg.complete && baolaImg.naturalWidth > 0),
        sidebarLibrarySelected: document.getElementById('nav-tab-library').getAttribute('aria-selected'),
        employeeDraftInDom: document.getElementById('library-talk-input').value,
        rememberCountOnBoot: window.__workspaceLog.rememberLayout.length,
        browserCallsOnBoot: window.__workspaceLog.browser.length,
        pickFolderOnBoot: window.__mockPickFolderCount,
        usageCallsOnBoot: window.__workspaceLog.toolCalls.filter(c => c.name === 'usage.read').length,
        pluginRunOnBoot: window.__workspaceLog.toolCalls.filter(c => c.name === 'plugins.run').length,
        talkSentOnBoot: (window.__talkPayloads || []).length
      };
    })()`);
    assert.deepEqual(restoredDomCheck, {
      tabIds: [
        'workbench',
        'session:22222222-2222-4222-8222-222222222222',
        'library:emp-baola',
        'browser:aaaa1111-2222-4333-8444-555566667777',
        'files',
        'plugin:plug-summary:summary',
        'usage'
      ],
      activeId: 'library:emp-baola',
      baolaAvatarOk: true,
      sidebarLibrarySelected: 'true',
      employeeDraftInDom: '员工聊天重启保留草稿',
      rememberCountOnBoot: 0,
      browserCallsOnBoot: 0,
      pickFolderOnBoot: 0,
      usageCallsOnBoot: 0,
      pluginRunOnBoot: 0,
      talkSentOnBoot: 0
    }, 'restart layout restore must preserve 7 tabs in exact order, active employee avatar & draft, and stay lazy/safe on startup');

    // Click restored session tab -> populates session draft in DOM textarea
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="session:22222222-2222-4222-8222-222222222222"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(await cdp.eval(`document.getElementById('composer-input').value`), '普通会话重启保留草稿', 'switching to restored session tab must populate restored draft into composer textarea');

    // Click restored files tab -> stays honest '未选择目录' without prompting pickFolder or restoring old rootId
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="files"]').click()`);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await cdp.eval(`document.getElementById('files-root-label').textContent`), '未选择目录');
    assert.equal(await cdp.eval(`window.__mockPickFolderCount`), 0, 'restored files tab must not auto-prompt pickFolder');

    // Click restored browser tab -> lazily opens safe URL
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="browser:aaaa1111-2222-4333-8444-555566667777"]').click()`);
    await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(await cdp.eval(`window.__workspaceLog.browser[0]`), { id: 'browser:aaaa1111-2222-4333-8444-555566667777', action: 'open', url: 'https://example.com/restored' }, 'clicking restored browser tab must lazily open its safe URL');

    // Trigger beforeunload -> calls flushLayout once with current activeTabId & both drafts preserved
    const flushedDom = await cdp.eval(`(() => {
      window.dispatchEvent(new Event('beforeunload'));
      return window.__workspaceLog.flushLayout;
    })()`);
    assert.equal(flushedDom.length, 1, 'beforeunload must flush layout synchronously once');
    assert.equal(flushedDom[0].activeTabId, 'browser:aaaa1111-2222-4333-8444-555566667777');
    assert.equal(flushedDom[0].drafts['session:22222222-2222-4222-8222-222222222222'], '普通会话重启保留草稿');
    assert.equal(flushedDom[0].drafts['library:emp-baola'], '员工聊天重启保留草稿');

    // 11. Files default 「此电脑」 view (files.computer / files.openDrive): no auto pickFolder, in-page auth -> drive cards -> openDrive -> breadcrumb back to 此电脑 -> Markdown reveal direct jump
    await loadScenario('files-computer', 1100, 730);
    await cdp.eval(`document.getElementById('tab-add-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelector('#tab-launcher-body [data-launcher-kind="files"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const pcAskCheck = await cdp.eval(`({
      pickCount: window.__mockPickFolderCount,
      computerVisible: !document.getElementById('files-computer-view').hidden,
      authVisible: !document.getElementById('files-computer-auth').hidden,
      authMode: document.getElementById('files-computer-auth-badge').dataset.mode,
      splitHidden: document.getElementById('files-split-body').hidden,
      crumbText: document.querySelector('#files-breadcrumbs [data-crumb-computer="true"]')?.textContent?.trim() || ''
    })`);
    assert.deepEqual(pcAskCheck, {
      pickCount: 0,
      computerVisible: true,
      authVisible: true,
      authMode: 'ask',
      splitHidden: true,
      crumbText: '此电脑'
    }, '+ -> Local Files with files.computer must open 此电脑 directly without pickFolder');

    // Click in-page 「允许访问本机磁盘」 -> transitions to allowed & renders C: / D: drive cards
    await cdp.eval(`window.__mockFileAccessApproveNext = true; document.getElementById('files-computer-allow-btn').click()`);
    await new Promise(r => setTimeout(r, 140));
    const pcDrivesCheck = await cdp.eval(`({
      authHidden: document.getElementById('files-computer-auth').hidden,
      drives: Array.from(document.querySelectorAll('#files-drives-grid .files-drive-card')).map(el => el.dataset.driveId)
    })`);
    assert.deepEqual(pcDrivesCheck, { authHidden: true, drives: ['C:', 'D:'] }, 'approving disk access inside 此电脑 must immediately list drives');
    await shot('22-files-this-pc.png');

    // Click C: drive -> calls files.openDrive({ id: 'C:' }), enters C: root with breadcrumbs 此电脑 / C:
    await cdp.eval(`document.querySelector('#files-drives-grid [data-drive-id="C:"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const driveOpenedCheck = await cdp.eval(`({
      computerHidden: document.getElementById('files-computer-view').hidden,
      splitVisible: !document.getElementById('files-split-body').hidden,
      crumbs: Array.from(document.querySelectorAll('#files-breadcrumbs .files-crumb-btn')).map(b => b.textContent.trim()),
      openDriveInput: window.__workspaceLog.toolCalls.filter(c => c.name === 'files.openDrive').at(-1)?.input || null,
      entryCount: document.querySelectorAll('#files-entries-list .files-entry-btn').length
    })`);
    assert.deepEqual(driveOpenedCheck, {
      computerHidden: true,
      splitVisible: true,
      crumbs: ['此电脑', 'C:'],
      openDriveInput: { id: 'C:' },
      entryCount: 8
    }, 'clicking C: drive must open drive root and display 此电脑 / C: breadcrumbs');

    // Click 此电脑 breadcrumb -> returns cleanly to drive overview
    await cdp.eval(`document.querySelector('#files-breadcrumbs [data-crumb-computer="true"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(await cdp.eval(`!document.getElementById('files-computer-view').hidden`), true, 'clicking 此电脑 breadcrumb must return to drive overview');

    // Markdown file link (files.reveal) jumps directly to file preview from 此电脑
    await cdp.eval(`window.__emitToolEvent({ type: 'ui.command', requestId: 'v-reveal-pc', name: 'files.reveal', input: { rootId: 'root-demo', label: 'ox-factory 文档库', path: 'README.md', entry: 'file', singleFile: false, line: 12 } })`);
    await new Promise(r => setTimeout(r, 140));
    assert.equal(await cdp.eval(`document.getElementById('files-computer-view').hidden && !document.getElementById('files-preview-md').hidden`), true, 'Markdown files.reveal must jump directly to preview even from 此电脑');

    // Expired scope on + -> 本地文件 falls back to 此电脑 (never auto-pops pickFolder)
    await cdp.eval(`window.__mockFileScopeValid = false; document.getElementById('tab-add-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelector('#tab-launcher-body [data-launcher-kind="files"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    assert.equal(await cdp.eval(`!document.getElementById('files-computer-view').hidden && window.__mockPickFolderCount === 0`), true, 'expired root on files.computer host must fall back cleanly to 此电脑 without pickFolder');

    // 12. Large tiled image (28 MiB 70000x4000 BMP: fit -> 1:1 visible-tiles-only + X/Y drag pan) & files.textPage (Prev / Next / Read All)
    tileRequests.length = 0;
    await loadScenario('files-large', 1100, 730);
    await cdp.eval(`document.getElementById('tab-add-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelector('#tab-launcher-body [data-launcher-kind="files"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="panorama.bmp"]').click()`);
    await new Promise(r => setTimeout(r, 180));

    const tiledFitReqs = tileRequests.slice();
    const tiledFitCheck = await cdp.eval(`({
      fitWrapVisible: !document.getElementById('files-preview-img-wrap').hidden,
      tiledWrapHidden: document.getElementById('files-tiled-wrap').hidden,
      fitLoaded: document.getElementById('files-preview-img').complete && document.getElementById('files-preview-img').naturalWidth > 0,
      metaChip: document.getElementById('files-img-meta-chip').textContent,
      zoomBtnText: document.getElementById('files-img-zoom-btn').textContent
    })`);
    assert.deepEqual(tiledFitCheck, {
      fitWrapVisible: true,
      tiledWrapHidden: true,
      fitLoaded: true,
      metaChip: '70,000 × 4,000 · 28.0 MB',
      zoomBtnText: '原寸 1:1'
    }, '28 MiB tiled BMP fit preview must render via local-tiles/<uuid>/fit with real full dimensions');
    assert.equal(tiledFitReqs.some(u => u.endsWith('/fit')), true, 'fit mode must request /fit');
    assert.equal(tiledFitReqs.some(u => /\/\d+\/\d+$/.test(u)), false, 'fit mode must NOT request any 1:1 tile coords');

    // Switch to 1:1 tiled viewport -> strictly requests ONLY visible tiles at (0,0)
    await cdp.eval(`document.getElementById('files-img-zoom-btn').click()`);
    await new Promise(r => setTimeout(r, 180));
    const tiled1x1ReqsBeforePan = tileRequests.slice();
    const tileCoordReqs1 = tiled1x1ReqsBeforePan.filter(u => /\/\d+\/\d+$/.test(u));
    const tiled1x1Check = await cdp.eval(`({
      tiledVisible: !document.getElementById('files-tiled-wrap').hidden,
      fitHidden: document.getElementById('files-preview-img-wrap').hidden,
      canvasW: document.getElementById('files-tiled-canvas').style.width,
      canvasH: document.getElementById('files-tiled-canvas').style.height,
      mountedKeys: Array.from(document.querySelectorAll('#files-tiled-canvas .files-tile-slot')).map(s => s.dataset.tileKey),
      allLoaded: Array.from(document.querySelectorAll('#files-tiled-canvas .files-tile-img')).every(i => i.complete && i.naturalWidth > 0)
    })`);
    assert.equal(tiled1x1Check.tiledVisible, true);
    assert.equal(tiled1x1Check.fitHidden, true);
    assert.equal(tiled1x1Check.canvasW, '70000px');
    assert.equal(tiled1x1Check.canvasH, '4000px');
    assert.equal(tiled1x1Check.allLoaded, true, 'mounted 1:1 tiles must load cleanly');
    assert(tileCoordReqs1.length >= 1 && tileCoordReqs1.length <= 6, '1:1 mode must request ONLY visible tiles, got ' + tileCoordReqs1.length);
    await shot('23-files-tiled-1x1.png');

    // Pan horizontally + vertically via pointer drag AND jump deep to far edge (69000, 3400) -> old (0:0) tiles unmount, only new edge tiles mount!
    await cdp.eval(`(() => {
      const vp = document.getElementById('files-tiled-viewport');
      vp.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: 300, clientY: 300, bubbles: true }));
      vp.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId: 1, clientX: 120, clientY: 160, bubbles: true }));
      vp.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 1, clientX: 120, clientY: 160, bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 80));
    const dragScrollCheck = await cdp.eval(`({
      sl: Math.round(document.getElementById('files-tiled-viewport').scrollLeft),
      st: Math.round(document.getElementById('files-tiled-viewport').scrollTop)
    })`);
    assert(dragScrollCheck.sl > 100 && dragScrollCheck.st > 100, 'pointer drag must pan both horizontally and vertically: ' + JSON.stringify(dragScrollCheck));

    await cdp.eval(`(() => {
      const vp = document.getElementById('files-tiled-viewport');
      vp.scrollLeft = 69000;
      vp.scrollTop = 3400;
      vp.dispatchEvent(new Event('scroll'));
    })()`);
    await new Promise(r => setTimeout(r, 180));
    const farPanCheck = await cdp.eval(`({
      mountedKeys: Array.from(document.querySelectorAll('#files-tiled-canvas .files-tile-slot')).map(s => s.dataset.tileKey),
      posText: document.getElementById('files-tiled-pos').textContent
    })`);
    assert.equal(farPanCheck.mountedKeys.includes('0:0'), false, 'offscreen (0:0) tile must be unmounted after panning to 69000px');
    assert.equal(farPanCheck.mountedKeys.some(k => k.startsWith('90:') || k.startsWith('91:')), true, 'far-right edge tiles must mount after panning to 69000px');
    assert.match(farPanCheck.posText, /70,000 × 4,000/);

    // Switch back to fit -> tiled viewport unmounts all tiles
    await cdp.eval(`document.getElementById('files-img-zoom-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await cdp.eval(`document.querySelectorAll('#files-tiled-canvas .files-tile-slot').length`), 0, 'switching back to fit must unmount all tile DOM nodes');

    // Text pagination (files.textPage): Page 1 -> Next -> Page 2 -> Next -> Page 3 -> Prev -> Page 2 -> Read All -> Full 3 pages
    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="huge.log"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const page1Check = await cdp.eval(`({
      pagerVisible: !document.getElementById('files-text-pager').hidden,
      info: document.getElementById('files-page-info').textContent,
      prevDisabled: document.getElementById('files-page-prev-btn').disabled,
      nextDisabled: document.getElementById('files-page-next-btn').disabled,
      allVisible: !document.getElementById('files-page-all-btn').hidden,
      text: document.getElementById('files-preview-text').textContent
    })`);
    assert.equal(page1Check.pagerVisible, true);
    assert.match(page1Check.info, /第 1 页/);
    assert.equal(page1Check.prevDisabled, true);
    assert.equal(page1Check.nextDisabled, false);
    assert.equal(page1Check.allVisible, true);
    assert.match(page1Check.text, /\[PAGE-1\]/);

    await cdp.eval(`document.getElementById('files-page-next-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.match(await cdp.eval(`document.getElementById('files-preview-text').textContent`), /\[PAGE-2\]/);
    assert.equal(await cdp.eval(`document.getElementById('files-page-prev-btn').disabled`), false);
    await shot('24-files-text-pager.png');

    await cdp.eval(`document.getElementById('files-page-next-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.match(await cdp.eval(`document.getElementById('files-preview-text').textContent`), /\[PAGE-3\]/);
    assert.equal(await cdp.eval(`document.getElementById('files-page-next-btn').disabled`), true);

    await cdp.eval(`document.getElementById('files-page-prev-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.match(await cdp.eval(`document.getElementById('files-preview-text').textContent`), /\[PAGE-2\]/);

    await cdp.eval(`document.getElementById('files-page-all-btn').click()`);
    await new Promise(r => setTimeout(r, 180));
    const readAllCheck = await cdp.eval(`({
      info: document.getElementById('files-page-info').textContent,
      truncHidden: document.getElementById('files-preview-truncated').hidden,
      text: document.getElementById('files-preview-text').textContent,
      firstBtnVisible: !document.getElementById('files-page-first-btn').hidden
    })`);
    assert.match(readAllCheck.info, /已读完全文/);
    assert.equal(readAllCheck.truncHidden, true);
    assert.equal(readAllCheck.firstBtnVisible, true);
    assert(readAllCheck.text.includes('[PAGE-1]') && readAllCheck.text.includes('[PAGE-2]') && readAllCheck.text.includes('[PAGE-3]'), 'Read All must contain complete 3-page text');

    // 13. Offline KaTeX TeX rendering across ordinary chat, employee messages, and Files Markdown preview (ink-visible, horizontal-scroll long formula, CJK mix, prices/code/incomplete guarded, strict CSP 0 errors)
    await loadScenario('katex-math', 1100, 730);
    await cdp.eval(`document.querySelectorAll('#sessions-list .session-item-btn')[0].click()`);
    await new Promise(r => setTimeout(r, 220));
    await cdp.eval(`document.fonts ? document.fonts.ready : Promise.resolve()`);
    await new Promise(r => setTimeout(r, 120));

    const chatKatexCheck = await cdp.eval(`(() => {
      const bubble = document.querySelector('#turns-list .turn-assistant-card');
      const mdEl = bubble?.querySelector('.message-markdown');
      const rendered = Array.from(mdEl?.querySelectorAll('.md-math[data-math-rendered="true"] .katex') || []);
      const fallbacks = Array.from(mdEl?.querySelectorAll('.md-math[data-math-rendered="false"] .md-math-fallback') || []);
      const blocks = Array.from(mdEl?.querySelectorAll('.md-math-block') || []);
      const longBlock = blocks[1] || null;
      const bubbleRect = bubble ? bubble.getBoundingClientRect() : { width: 0 };
      const longRect = longBlock ? longBlock.getBoundingClientRect() : { width: 0 };
      const katexFonts = document.fonts ? Array.from(document.fonts).filter(f => f.family.startsWith('KaTeX') && f.status === 'loaded').map(f => f.family) : [];
      const mdText = mdEl?.textContent || '';
      return {
        renderedCount: rendered.length,
        allInkVisible: rendered.length >= 4 && rendered.every(el => {
          const r = el.getBoundingClientRect();
          return r.width > 12 && r.height > 10;
        }),
        fallbackCount: fallbacks.length,
        longScrollsIndependently: Boolean(longBlock && longBlock.scrollWidth > longBlock.clientWidth + 20),
        longDoesNotSqueezeChat: Boolean(longBlock && longRect.width <= bubbleRect.width + 2),
        pricesPreserved: mdText.includes('原价 $99.9，现价 $79.9') && mdText.includes('$10 到 $20'),
        codePreserved: mdEl?.querySelector('.md-inline-code')?.textContent === '$E=mc^2$' && (mdEl?.querySelector('.md-code-block code')?.textContent || '').includes('\\\\frac{1}{2}'),
        incompletePreserved: mdText.includes('未闭合 $a+b'),
        noJsLinks: (mdEl?.querySelectorAll('a[href^="javascript:"]') || []).length === 0,
        noScripts: (mdEl?.querySelectorAll('script') || []).length === 0,
        loadedKatexFontsCount: new Set(katexFonts).size
      };
    })()`);
    assert.equal(chatKatexCheck.renderedCount >= 4, true, 'ordinary chat must render all 4 TeX delimiter forms via KaTeX: ' + JSON.stringify(chatKatexCheck));
    assert.equal(chatKatexCheck.allInkVisible, true, 'KaTeX formulas must have real visible bounding boxes');
    assert.equal(chatKatexCheck.fallbackCount >= 1, true, 'invalid TeX command must isolate into raw fallback without crashing: ' + JSON.stringify(chatKatexCheck));
    assert.equal(chatKatexCheck.longScrollsIndependently, true, 'long display formula must horizontally scroll inside .md-math-block');
    assert.equal(chatKatexCheck.longDoesNotSqueezeChat, true, 'long display formula must NOT overflow/squeeze chat bubble');
    assert.equal(chatKatexCheck.pricesPreserved, true, 'prices must remain plain text');
    assert.equal(chatKatexCheck.codePreserved, true, 'inline code and code fences must remain literal');
    assert.equal(chatKatexCheck.incompletePreserved, true, 'incomplete $a+b must remain literal');
    assert.equal(chatKatexCheck.noJsLinks, true, 'trust:false must block javascript: links in TeX');
    assert.equal(chatKatexCheck.noScripts, true);
    assert(chatKatexCheck.loadedKatexFontsCount >= 1, 'local woff2 KaTeX fonts must load offline: ' + JSON.stringify(chatKatexCheck));
    await shot('25-katex-math-render.png');

    // 13b. Verify Employee Chat renders TeX via same unified renderer
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn')[0].click()`);
    await new Promise(r => setTimeout(r, 180));
    const empKatexCount = await cdp.eval(`document.querySelectorAll('#library-messages-list .md-math[data-math-rendered="true"] .katex').length`);
    assert(empKatexCount >= 4, 'employee chat messages must render KaTeX formulas, got ' + empKatexCount);

    // 13c. Verify Files Markdown Preview renders TeX via same unified renderer
    await cdp.eval(`document.getElementById('tab-add-btn').click()`);
    await new Promise(r => setTimeout(r, 60));
    await cdp.eval(`document.querySelector('#tab-launcher-body [data-launcher-kind="files"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="README.md"]').click()`);
    await new Promise(r => setTimeout(r, 180));
    const fileMdKatexCount = await cdp.eval(`document.querySelectorAll('#files-preview-md .md-math[data-math-rendered="true"] .katex').length`);
    assert(fileMdKatexCount >= 4, 'Files Markdown preview must render KaTeX formulas, got ' + fileMdKatexCount);

    // 14. Per-message actionable exceptions (unknown -> 检查状态, failed -> 填回输入框) stay isolated from employee topbar status
    await loadScenario('full', 1000, 730);
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn')[0].click()`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`(() => {
      window.__mockNextTalkOutcome = 'unknown';
      const box = document.getElementById('library-talk-input');
      box.value = '网络抖动时的待确认消息';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('library-talk-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`(() => {
      window.__mockNextTalkOutcome = 'failed';
      const box = document.getElementById('library-talk-input');
      box.value = '执行失败后可填回的消息';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('library-talk-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 120));
    const excCheck = await cdp.eval(`(() => {
      const pill = document.getElementById('library-status-pill');
      const cards = [...document.querySelectorAll('#library-receipts-list .receipt-card')].map(li => ({
        kind: li.dataset.kind,
        status: li.dataset.status,
        badge: li.querySelector('.receipt-exception-bar .badge')?.textContent?.trim() || '',
        btn: li.querySelector('.receipt-exception-bar button')?.textContent?.trim() || ''
      }));
      return {
        topbarStatus: pill ? pill.textContent.trim() : '',
        topbarBusy: pill ? pill.getAttribute('data-busy') : '',
        cards
      };
    })()`);
    assert.deepEqual(excCheck, {
      topbarStatus: '在线',
      topbarBusy: 'false',
      cards: [
        { kind: 'exception', status: 'unknown', badge: '送达待确认', btn: '检查状态' },
        { kind: 'exception', status: 'failed', badge: '处理失败', btn: '填回输入框' }
      ]
    }, 'per-message unknown/failed exceptions must show explicit recovery controls without falsely marking topbar as 工作中');
    await shot('26-employee-status-and-exceptions.png');

    // Clicking 填回输入框 on failed message restores its exact text into draft input
    await cdp.eval(`document.querySelector('#library-receipts-list .receipt-card[data-status="failed"] .receipt-exception-bar button').click()`);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(await cdp.eval(`document.getElementById('library-talk-input').value`), '执行失败后可填回的消息', 'clicking 填回输入框 must restore failed message into draft');

    // 15. Chat images E2E: Ctrl+V image paste (PNG/JPEG), plain-text paste untouched, remove->discard, async cross-tab isolation, pure-image send (NO discard after accept), unsupported preserves draft, inline user + employee reply images + lightbox, zero external image loads
    await loadScenario('chat-images', 1100, 730);
    await cdp.eval(`document.querySelectorAll('#sessions-list .session-item-btn')[0].click()`);
    await new Promise(r => setTimeout(r, 120));

    // Plain-text paste must NOT be prevented
    const plainPastePrevented = await cdp.eval(`(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', '纯文本粘贴');
      const ev = new ClipboardEvent('paste', { clipboardData: dt, cancelable: true, bubbles: true });
      document.getElementById('composer-input').dispatchEvent(ev);
      return ev.defaultPrevented;
    })()`);
    assert.equal(plainPastePrevented, false, 'plain text paste must never be intercepted');

    // Paste 2 images (PNG + JPEG) onto ordinary session composer
    await cdp.eval(`(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 1, 2])], 'shot1.png', { type: 'image/png' }));
      dt.items.add(new File([new Uint8Array([255, 216, 255, 224, 3, 4])], 'shot2.jpg', { type: 'image/jpeg' }));
      const ev = new ClipboardEvent('paste', { clipboardData: dt, cancelable: true, bubbles: true });
      document.getElementById('composer-input').dispatchEvent(ev);
    })()`);
    await new Promise(r => setTimeout(r, 180));
    const pastedCheck = await cdp.eval(`({
      stripHidden: document.getElementById('composer-attachments').hidden,
      thumbCount: document.querySelectorAll('#composer-attachments .composer-att-item').length,
      thumbsLoaded: [...document.querySelectorAll('#composer-attachments img.composer-att-thumb')].every(i => i.complete && i.naturalWidth > 0),
      sendDisabled: document.getElementById('composer-send').disabled,
      scopes: window.__chatImageLog.stage.map(s => s.scope)
    })`);
    assert.deepEqual(pastedCheck, {
      stripHidden: false,
      thumbCount: 2,
      thumbsLoaded: true,
      sendDisabled: false,
      scopes: ['session:11111111-1111-4111-8111-111111111111', 'session:11111111-1111-4111-8111-111111111111']
    }, 'pasting 2 images must stage thumbnails with real loaded images and enable pure-image Send');

    // Remove 1st thumbnail -> discard called, 1 thumbnail remains
    await cdp.eval(`document.querySelector('#composer-attachments .composer-att-remove').click()`);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(await cdp.eval(`document.querySelectorAll('#composer-attachments .composer-att-item').length`), 1);
    assert.equal(await cdp.eval(`window.__chatImageLog.discard.length`), 1);

    // Async delayed paste on Session 1, immediately switch to Session 2 -> Session 2 must NOT get Session 1's image!
    await cdp.eval(`(() => {
      window.__mockChatImageDelayMs = 140;
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([1, 2, 3, 4])], 'async-s1.png', { type: 'image/png' }));
      const ev = new ClipboardEvent('paste', { clipboardData: dt, cancelable: true, bubbles: true });
      document.getElementById('composer-input').dispatchEvent(ev);
      document.querySelectorAll('#sessions-list .session-item-btn')[1].click();
    })()`);
    await new Promise(r => setTimeout(r, 240));
    assert.equal(await cdp.eval(`document.querySelectorAll('#composer-attachments .composer-att-item').length`), 0, 'Session 2 must have 0 thumbnails after switching during Session 1 async paste');
    await cdp.eval(`document.querySelectorAll('#sessions-list .session-item-btn')[0].click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(await cdp.eval(`document.querySelectorAll('#composer-attachments .composer-att-item').length`), 2, 'Session 1 must retain both of its own staged thumbnails');

    // Pure-image send on Session 1 -> clears thumbnails WITHOUT calling discard, renders inline images in history
    const discardBeforeSend = await cdp.eval(`window.__chatImageLog.discard.length`);
    await cdp.eval(`document.getElementById('composer-form').requestSubmit()`);
    await new Promise(r => setTimeout(r, 200));
    const sentImgCheck = await cdp.eval(`({
      stripHidden: document.getElementById('composer-attachments').hidden,
      discardCount: window.__chatImageLog.discard.length,
      lastSend: window.__sendPayloads.at(-1),
      inlineImgs: document.querySelectorAll('#turns-list .msg-attachments img.msg-att-img').length,
      allInlineLoaded: [...document.querySelectorAll('#turns-list .msg-attachments img.msg-att-img')].every(i => i.complete && i.naturalWidth > 0)
    })`);
    assert.equal(sentImgCheck.stripHidden, true);
    assert.equal(sentImgCheck.discardCount, discardBeforeSend, 'accepted send must NEVER call chatImages.discard');
    assert.equal(sentImgCheck.lastSend.text, '');
    assert.equal(sentImgCheck.lastSend.attachmentIds.length, 2);
    assert.equal(sentImgCheck.inlineImgs, 2);
    assert.equal(sentImgCheck.allInlineLoaded, true);

    // Employee chat: inspect history user + employee reply inline images (hostile external URL dropped!), paste + unsupported failure preserves draft, lightbox opens & toggles 1:1
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`document.querySelectorAll('#library-list .session-item-btn')[0].click()`);
    await new Promise(r => setTimeout(r, 180));

    // Paste image into employee chat and simulate unsupported rejection -> draft & thumbnail MUST stay!
    await cdp.eval(`(() => {
      const box = document.getElementById('library-talk-input');
      box.value = '帮我看下这张截图';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([7, 8, 9])], 'emp-shot.png', { type: 'image/png' }));
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, cancelable: true, bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 160));
    await cdp.eval(`(() => {
      window.__mockNextTalkOutcome = 'unsupported';
      document.getElementById('library-talk-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 140));

    const empImgCheck = await cdp.eval(`({
      historyUserImgs: document.querySelectorAll('#library-messages-list .turn-user-bubble .msg-att-img').length,
      historyReplyImgs: document.querySelectorAll('#library-messages-list .turn-assistant-card .msg-att-img').length,
      allHistoryLoaded: [...document.querySelectorAll('#library-messages-list .msg-att-img')].every(i => i.complete && i.naturalWidth > 0),
      anyExternalImg: [...document.querySelectorAll('#library-messages-list img')].some(i => (i.src || '').includes('evil.example')),
      draftKept: document.getElementById('library-talk-input').value,
      composerThumbKept: document.querySelectorAll('#library-attachments .composer-att-item').length,
      noticeText: document.getElementById('toast-text')?.textContent || ''
    })`);
    assert.deepEqual(empImgCheck, {
      historyUserImgs: 1,
      historyReplyImgs: 1,
      allHistoryLoaded: true,
      anyExternalImg: false,
      draftKept: '帮我看下这张截图',
      composerThumbKept: 1,
      noticeText: '当前员工暂不支持发送图片。'
    }, 'employee chat must show inline user & reply images, block external URLs, and preserve draft + thumbnail on unsupported rejection');
    await shot('27-chat-images-composer-and-messages.png');

    // Click inline employee reply image -> opens lightbox with real image, toggles 1:1, and closes cleanly
    await cdp.eval(`document.querySelector('#library-messages-list .turn-assistant-card .msg-att-btn').click()`);
    await new Promise(r => setTimeout(r, 100));
    const lbOpen = await cdp.eval(`({
      open: document.getElementById('chat-image-lightbox').open,
      title: document.getElementById('chat-image-lightbox-title').textContent,
      imgLoaded: document.getElementById('chat-image-lightbox-img').complete && document.getElementById('chat-image-lightbox-img').naturalWidth > 0,
      zoom: document.getElementById('chat-image-lightbox-stage').getAttribute('data-zoom')
    })`);
    assert.deepEqual(lbOpen, { open: true, title: 'result-chart.png', imgLoaded: true, zoom: 'fit' });
    await cdp.eval(`document.getElementById('chat-image-lightbox-zoom-btn').click()`);
    assert.equal(await cdp.eval(`document.getElementById('chat-image-lightbox-stage').getAttribute('data-zoom')`), 'actual');
    await cdp.eval(`document.getElementById('chat-image-lightbox-close-btn').click()`);
    assert.equal(await cdp.eval(`document.getElementById('chat-image-lightbox').open`), false);

    // 16. Employee search fast-path in real Chromium DOM: Chinese IME composition + continuous input (0ms local match, no flicker/DOM churn), late request ignored, instant clear
    const searchFastCheck = await cdp.eval(`(async () => {
      const inp = document.getElementById('library-search-input');
      const list = document.getElementById('library-list');
      const baolaRowBefore = list.querySelector('li[data-library-id="emp-baola"]');
      const initialCount = list.querySelectorAll('li').length;

      // Chinese IME composition: raw pinyin during compositionstart must NOT filter or disrupt input
      inp.focus();
      inp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      inp.value = 'baol';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const countDuringIme = list.querySelectorAll('li').length;

      // Commit '豹' with delayed host response (180ms) -> local fast-path MUST filter synchronously (0ms!) and reuse existing DOM row!
      window.__mockLibraryListDelayMs = 180;
      inp.value = '豹';
      inp.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '豹' }));
      const immediateBaoIds = [...list.querySelectorAll('li')].map(li => li.dataset.libraryId);
      const sameDomRow = list.querySelector('li[data-library-id="emp-baola"]') === baolaRowBefore;
      const loadingWhileHostPending = !document.getElementById('library-loading').hidden;

      // Immediately continue typing '豹拉' (fast 0ms host) while '豹' (180ms) is STILL in-flight!
      inp.value = '豹拉';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const immediateBaoLaIds = [...list.querySelectorAll('li')].map(li => li.dataset.libraryId);

      // Wait > 220ms so the older delayed '豹' response arrives LATE -> MUST BE IGNORED!
      await new Promise(r => setTimeout(r, 240));
      const afterLateIds = [...list.querySelectorAll('li')].map(li => li.dataset.libraryId);
      const inputStillIntact = inp.value === '豹拉';

      // Clear search -> synchronously restores full cached list in 0ms without loading flash!
      window.__mockLibraryListDelayMs = 120;
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const immediateClearCount = list.querySelectorAll('li').length;
      const loadingFlashOnClear = !document.getElementById('library-loading').hidden;
      await new Promise(r => setTimeout(r, 150));

      return {
        initialCount,
        countDuringIme,
        immediateBaoIds,
        sameDomRow,
        loadingWhileHostPending,
        immediateBaoLaIds,
        afterLateIds,
        inputStillIntact,
        immediateClearCount,
        loadingFlashOnClear
      };
    })()`);
    assert.equal(searchFastCheck.countDuringIme, searchFastCheck.initialCount, 'raw IME pinyin during composition must not jump employee list');
    assert.deepEqual(searchFastCheck.immediateBaoIds, ['emp-baola', 'emp-baochong'], 'committing Chinese char must match local list immediately in 0ms');
    assert.equal(searchFastCheck.sameDomRow, true, 'existing matched employee DOM node must be reused without flicker');
    assert.equal(searchFastCheck.loadingWhileHostPending, true, 'pending full-directory search indicator must show while host IPC is in-flight');
    assert.deepEqual(searchFastCheck.immediateBaoLaIds, ['emp-baola'], 'continuous Chinese input must immediately narrow list');
    assert.deepEqual(searchFastCheck.afterLateIds, ['emp-baola'], 'stale delayed response for 豹 must be ignored after typing 豹拉');
    assert.equal(searchFastCheck.inputStillIntact, true, 'search input value must never be overwritten or disrupted');
    assert.equal(searchFastCheck.immediateClearCount, searchFastCheck.initialCount, 'clearing search must synchronously restore full list');
    assert.equal(searchFastCheck.loadingFlashOnClear, false, 'clearing search with cached base list must not flash loading');

    // 17. In-app sandboxed PDF reader + ordinary session right-click archive / restore in real Chromium DOM
    // 17a. Open Files tab, pick folder, click spec.pdf -> native PDF stage shows & calls workspace.pdf(show) with real bounds, hides on overlay/tab switch, resizes cleanly, closes on file switch
    await cdp.eval(`(() => {
      const tab = document.querySelector('#tab-strip [data-tab-id="files"]');
      if (tab) { tab.click(); return; }
      document.getElementById('tab-add-btn').click();
    })()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`(() => {
      if (!document.querySelector('#tab-strip [data-tab-id="files"]')) {
        document.querySelector('#tab-launcher-body [data-launcher-kind="files"]')?.click();
      }
    })()`);
    await new Promise(r => setTimeout(r, 150));
    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="spec.pdf"]')?.click()`);
    await new Promise(r => setTimeout(r, 160));
    const pdfShowCheck = await cdp.eval(`(() => {
      const stage = document.getElementById('files-pdf-stage');
      const r = stage.getBoundingClientRect();
      const sysBtn = document.getElementById('files-open-system-btn');
      const unsup = document.getElementById('files-preview-unsupported');
      const log = window.__workspaceLog.pdf || [];
      return {
        stageHidden: stage.hidden,
        pdfId: stage.dataset.pdfId || '',
        rectW: Math.round(r.width),
        rectH: Math.round(r.height),
        sysBtnHidden: sysBtn.hidden,
        unsupHidden: unsup.hidden,
        lastCall: log.at(-1) || null
      };
    })()`);
    assert.equal(pdfShowCheck.stageHidden, false, 'PDF stage must be visible');
    assert.equal(pdfShowCheck.pdfId, '99999999-1111-4222-8333-444444444444');
    assert(pdfShowCheck.rectW > 200 && pdfShowCheck.rectH > 200, 'PDF stage must have real non-zero layout bounds');
    assert.equal(pdfShowCheck.sysBtnHidden, true, 'PDF preview must not substitute with system-open button');
    assert.equal(pdfShowCheck.unsupHidden, true);
    assert.equal(pdfShowCheck.lastCall.action, 'show');
    assert.equal(pdfShowCheck.lastCall.id, '99999999-1111-4222-8333-444444444444');
    assert(pdfShowCheck.lastCall.bounds.width > 200 && pdfShowCheck.lastCall.bounds.height > 200);

    // Overlay (service panel) hides PDF immediately; closing service panel re-shows PDF
    await cdp.eval(`document.getElementById('service-toggle-btn').click()`);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(await cdp.eval(`window.__workspaceLog.pdf.at(-1)?.action`), 'hide', 'opening overlay must hide native PDF view');
    await cdp.eval(`document.getElementById('service-close-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(await cdp.eval(`window.__workspaceLog.pdf.at(-1)?.action`), 'show', 'closing overlay must re-show native PDF view');

    // Window resize re-syncs PDF bounds
    const pdfCallsBeforeResize = await cdp.eval(`window.__workspaceLog.pdf.length`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1220, height: 820, deviceScaleFactor: 1, mobile: false });
    await new Promise(r => setTimeout(r, 140));
    const pdfResizeCheck = await cdp.eval(`({
      count: window.__workspaceLog.pdf.length,
      last: window.__workspaceLog.pdf.at(-1)
    })`);
    assert(pdfResizeCheck.count > pdfCallsBeforeResize, 'resizing window must re-sync PDF bounds');
    assert.equal(pdfResizeCheck.last.action, 'show');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
    await new Promise(r => setTimeout(r, 140));

    // Switching to another tab hides PDF; switching back to Files re-shows PDF
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="workbench"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(await cdp.eval(`window.__workspaceLog.pdf.at(-1)?.action`), 'hide', 'switching tab away from Files must hide PDF');
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="files"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(await cdp.eval(`window.__workspaceLog.pdf.at(-1)?.action`), 'show', 'returning to Files tab must re-show PDF');

    // 17b. Ordinary session right-click archive + low-distraction archived entry + draft & history preservation + restore
    await cdp.eval(`document.getElementById('nav-tab-sessions').click()`);
    await new Promise(r => setTimeout(r, 100));
    const targetSid = '11111111-1111-4111-8111-111111111111';
    await cdp.eval(`document.querySelector('#sessions-list [data-session-id="${targetSid}"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    await cdp.eval(`(() => {
      const inp = document.getElementById('composer-input');
      inp.value = '归档后仍保留的会话草稿';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 80));

    // Switch back to Files (PDF active), then right-click target session in sidebar -> context menu hides PDF and offers 归档会话
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="files"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    assert.equal(await cdp.eval(`window.__workspaceLog.pdf.at(-1)?.action`), 'show');

    const ctxOpenCheck = await cdp.eval(`(() => {
      const btn = document.querySelector('#sessions-list [data-session-id="${targetSid}"]');
      const r = btn.getBoundingClientRect();
      btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 12 }));
      const menu = document.getElementById('session-context-menu');
      const items = [...menu.querySelectorAll('[role="menuitem"]')].map(b => ({ action: b.dataset.menuAction, text: b.textContent }));
      return { menuHidden: menu.hidden, items, lastPdfAction: window.__workspaceLog.pdf.at(-1)?.action };
    })()`);
    assert.equal(ctxOpenCheck.menuHidden, false, 'right-click on session must open context menu');
    assert.deepEqual(ctxOpenCheck.items, [{ action: 'archive', text: '归档会话' }]);
    assert.equal(ctxOpenCheck.lastPdfAction, 'hide', 'opening context menu must hide native PDF view');

    // Click 归档会话 -> leaves default list, closes session tab, keeps PDF active on Files tab, expand 已归档 shows it with 草稿 chip
    await cdp.eval(`document.querySelector('#session-context-menu [data-menu-action="archive"]').click()`);
    await new Promise(r => setTimeout(r, 150));
    await cdp.eval(`document.getElementById('archived-toggle-btn').click()`);
    await new Promise(r => setTimeout(r, 150));
    const archivedUiCheck = await cdp.eval(`({
      inActiveList: Boolean(document.querySelector('#sessions-list [data-session-id="${targetSid}"]')),
      sessionTabOpen: Boolean(document.querySelector('#tab-strip [data-tab-id="session:${targetSid}"]')),
      archivedExpanded: document.getElementById('archived-toggle-btn').getAttribute('aria-expanded'),
      inArchivedList: Boolean(document.querySelector('#archived-sessions-list [data-session-id="${targetSid}"]')),
      hasDraftChipInArchived: Boolean(document.querySelector('#archived-sessions-list [data-session-id="${targetSid}"] .draft-chip')),
      pdfResumed: window.__workspaceLog.pdf.at(-1)?.action === 'show'
    })`);
    assert.deepEqual(archivedUiCheck, {
      inActiveList: false,
      sessionTabOpen: false,
      archivedExpanded: 'true',
      inArchivedList: true,
      hasDraftChipInArchived: true,
      pdfResumed: true
    }, 'archiving must move session to 已归档, close its tab, preserve draft badge, and resume PDF view');
    await shot('28-files-pdf-and-archived-sessions.png');

    // Switch file in Files tab from spec.pdf to README.md -> closes active PDF cleanly
    await cdp.eval(`document.querySelector('#files-entries-list [data-entry-name="README.md"]')?.click()`);
    await new Promise(r => setTimeout(r, 140));
    const pdfCloseCheck = await cdp.eval(`({
      stageHidden: document.getElementById('files-pdf-stage').hidden,
      closed: window.__workspaceLog.pdf.some(c => c.action === 'close' && c.id === '99999999-1111-4222-8333-444444444444')
    })`);
    assert.deepEqual(pdfCloseCheck, { stageHidden: true, closed: true }, 'switching from PDF to another file must close PDF handle');

    // Click archived session -> reopens exact same id with undeleted history, intact draft, 已归档 badge & 还原会话 button, still NOT in active list
    await cdp.eval(`document.querySelector('#archived-sessions-list [data-session-id="${targetSid}"]').click()`);
    await new Promise(r => setTimeout(r, 160));
    const reopenArchivedCheck = await cdp.eval(`({
      inActiveList: Boolean(document.querySelector('#sessions-list [data-session-id="${targetSid}"]')),
      turnsCount: document.querySelectorAll('#turns-list .turn-item').length,
      draftValue: document.getElementById('composer-input').value,
      archivedPillHidden: document.getElementById('session-archived-pill').hidden,
      unarchiveBtnHidden: document.getElementById('session-unarchive-btn').hidden
    })`);
    assert.deepEqual(reopenArchivedCheck, {
      inActiveList: false,
      turnsCount: 2,
      draftValue: '归档后仍保留的会话草稿',
      archivedPillHidden: false,
      unarchiveBtnHidden: false
    }, 'opening archived session must preserve same id, full history, draft, and show restore action');

    // Click 还原会话 -> moves session back to active list, hides archived pill/button, keeps history & draft
    await cdp.eval(`document.getElementById('session-unarchive-btn').click()`);
    await new Promise(r => setTimeout(r, 160));
    const restoredUiCheck = await cdp.eval(`({
      inActiveList: Boolean(document.querySelector('#sessions-list [data-session-id="${targetSid}"]')),
      inArchivedList: Boolean(document.querySelector('#archived-sessions-list [data-session-id="${targetSid}"]')),
      archivedPillHidden: document.getElementById('session-archived-pill').hidden,
      unarchiveBtnHidden: document.getElementById('session-unarchive-btn').hidden,
      draftValue: document.getElementById('composer-input').value,
      turnsCount: document.querySelectorAll('#turns-list .turn-item').length
    })`);
    assert.deepEqual(restoredUiCheck, {
      inActiveList: true,
      inArchivedList: false,
      archivedPillHidden: true,
      unarchiveBtnHidden: true,
      draftValue: '归档后仍保留的会话草稿',
      turnsCount: 2
    }, 'restoring session must return it to default list with history and draft intact');

    // 18. Pi provider states & model dropdown + formal employee list hides legacy Web/Pi routing details while keeping honest undeliverable status
    await cdp.eval(`document.getElementById('providers-nav-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    const piBeforeCheck = await cdp.eval(`({
      badge: document.querySelector('#providers-grid [data-provider-id="pi"] .badge')?.textContent || '',
      canChat: document.querySelector('#providers-grid [data-provider-id="pi"]')?.getAttribute('data-chat') || ''
    })`);
    assert.deepEqual(piBeforeCheck, { badge: '已发现', canChat: 'true' }, 'discovered Pi card must display 已发现 before check');

    await cdp.eval(`document.querySelector('#providers-grid [data-provider-id="pi"] .subtle-btn').click()`);
    await new Promise(r => setTimeout(r, 120));
    const piAfterCheck = await cdp.eval(`document.querySelector('#providers-grid [data-provider-id="pi"] .badge')?.textContent || ''`);
    assert.equal(piAfterCheck, 'CLI 可调用 · v0.85.1', 'checked Pi must display honest CLI 可调用 version without faking verified login');

    await cdp.eval(`document.querySelector('#providers-grid [data-provider-id="pi"] .ghost-btn').click()`);
    await new Promise(r => setTimeout(r, 140));
    const piCreateCheck = await cdp.eval(`({
      open: document.getElementById('create-dialog').open,
      provider: document.getElementById('create-provider-select').value,
      models: [...document.getElementById('create-model-select').options].map(o => ({ v: o.value, t: o.textContent }))
    })`);
    assert.equal(piCreateCheck.open, true);
    assert.equal(piCreateCheck.provider, 'pi');
    assert.equal(piCreateCheck.models.some(o => o.v === 'openai-codex/gpt-5.4' && o.t.includes('gpt-5.4')), true, 'Pi model dropdown must list Pi models');
    assert.equal(piCreateCheck.models.some(o => o.v === '__custom__'), true, 'Pi model dropdown must allow custom model');
    await cdp.eval(`document.getElementById('create-cancel-btn').click()`);
    await new Promise(r => setTimeout(r, 80));

    // Formal employee list (sidebar + workbench) & employee detail hide legacy Web/Pi routing details while preserving real offline/undeliverable status
    await cdp.eval(`document.getElementById('nav-tab-library').click()`);
    await new Promise(r => setTimeout(r, 100));
    const empPrivacyCheck = await cdp.eval(`(() => {
      const listText = document.getElementById('library-list').textContent;
      const listTitles = [...document.querySelectorAll('#library-list .session-item-btn')].map(b => b.title).join('\\n');
      const branchTitle = document.getElementById('library-branch-btn').title;
      return {
        listLeaksPi: /\\bPi\\b|\\bCodex\\b|\\bunknown\\b|原 Web|旧 Web/.test(listText),
        titleLeaksPi: /\\bPi\\b|\\bCodex\\b|\\bunknown\\b|原 Web|旧 Web/.test(listTitles),
        branchLeaksWeb: /原 Web|旧 Web/.test(branchTitle)
      };
    })()`);
    assert.deepEqual(empPrivacyCheck, { listLeaksPi: false, titleLeaksPi: false, branchLeaksWeb: false }, 'formal employee list must hide legacy Web/Pi routing implementation details');

    await cdp.eval(`document.querySelector('#library-list .session-item-btn[data-library-id="emp-offline"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const empOfflineHonesty = await cdp.eval(`({
      pill: document.getElementById('library-status-pill').textContent,
      bannerHidden: document.getElementById('library-context-banner').hidden,
      bannerText: document.getElementById('library-context-text').textContent,
      metaText: document.getElementById('library-meta').textContent,
      sendDisabled: document.getElementById('library-talk-send').disabled
    })`);
    assert.equal(empOfflineHonesty.pill, '离线 · 历史可读', 'hiding routing details must never hide real offline status');
    assert.equal(empOfflineHonesty.bannerHidden, false);
    assert.match(empOfflineHonesty.bannerText, /离线/);
    assert.equal(/\bPi\b|\bCodex\b|\bunknown\b/.test(empOfflineHonesty.metaText), false, 'employee header meta must not leak internal routing provider');
    assert.equal(empOfflineHonesty.sendDisabled, true);

    // 19. Closing active tab returns to MRU/source tab & remembers bounded recentTabIds (oldest -> newest)
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="workbench"]').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`document.getElementById('providers-nav-btn').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`document.getElementById('nav-settings-btn').click()`);
    await new Promise(r => setTimeout(r, 100));
    // Jump non-adjacently: workbench -> settings (so MRU tail is [..., providers, workbench, settings])
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="workbench"]').click()`);
    await new Promise(r => setTimeout(r, 80));
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="settings"]').click()`);
    await new Promise(r => setTimeout(r, 80));
    // Close active 'settings' -> MUST return to source MRU 'workbench' (not adjacent tab!)
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-id="settings"] .tab-close-btn').click()`);
    await new Promise(r => setTimeout(r, 100));
    const mruCloseCheck = await cdp.eval(`({
      activeTabId: document.querySelector('#tab-strip [aria-selected="true"]')?.dataset?.tabId || '',
      recentTabIds: window.__workspaceLog.rememberLayout.at(-1)?.recentTabIds || []
    })`);
    assert.equal(mruCloseCheck.activeTabId, 'workbench', 'closing active tab must return to MRU source tab');
    assert.equal(mruCloseCheck.recentTabIds.includes('settings'), false, 'closed tab must be removed from recentTabIds');
    assert.equal(mruCloseCheck.recentTabIds.at(-1), 'workbench', 'activeTabId must be at tail of recentTabIds');

    // 20. Human input >16,000 Hanzi + emoji + newlines in real Chromium DOM (no maxlength, no count hint, no paste truncation, both ordinary & employee composers)
    await cdp.eval(`document.querySelector('#tab-strip [data-tab-kind="session"]').click()`);
    await new Promise(r => setTimeout(r, 100));
    const longInputDomCheck = await cdp.eval(`(() => {
      const sInp = document.getElementById('composer-input');
      const lInp = document.getElementById('library-talk-input');
      const sHasMax = sInp.hasAttribute('maxlength');
      const lHasMax = lInp.hasAttribute('maxlength');
      const hasComposerCount = Boolean(document.getElementById('composer-count'));
      const hasLibraryCount = Boolean(document.getElementById('library-talk-count'));
      const payload = '汉字长文测试🙂\\n'.repeat(2800); // 16,800 Hanzi + emoji + newlines (25,200 UTF-16 code units)
      sInp.value = payload;
      sInp.dispatchEvent(new Event('input', { bubbles: true }));
      const sendDisabled = document.getElementById('composer-send').disabled;
      const hintText = document.getElementById('composer-hint').textContent;
      return {
        sHasMax,
        lHasMax,
        hasComposerCount,
        hasLibraryCount,
        exactMatch: sInp.value === payload,
        hanziCount: (sInp.value.match(/[\\u4e00-\\u9fff]/g) || []).length,
        hasEmojiAndNewline: sInp.value.includes('🙂') && sInp.value.includes('\\n'),
        has16kText: hintText.includes('16000'),
        sendDisabled
      };
    })()`);
    assert.deepEqual(longInputDomCheck, {
      sHasMax: false,
      lHasMax: false,
      hasComposerCount: false,
      hasLibraryCount: false,
      exactMatch: true,
      hanziCount: 16800,
      hasEmojiAndNewline: true,
      has16kText: false,
      sendDisabled: false
    }, 'ordinary & employee composers must remove maxlength, MESSAGE_MAX, and count hints, and accept >16000 Hanzi with emoji/newlines untruncated');

    // Verify employee composer also accepts >16,000 Hanzi + emoji + newlines untruncated & enables Send when online
    await cdp.eval(`document.querySelector('#library-list .session-item-btn[data-library-id="emp-baola"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const empLongInputCheck = await cdp.eval(`(() => {
      const lInp = document.getElementById('library-talk-input');
      const payload = '员工长文测试🙂\\n'.repeat(2800);
      lInp.value = payload;
      lInp.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        exactMatch: lInp.value === payload,
        hanziCount: (lInp.value.match(/[\\u4e00-\\u9fff]/g) || []).length,
        sendDisabled: document.getElementById('library-talk-send').disabled
      };
    })()`);
    assert.deepEqual(empLongInputCheck, {
      exactMatch: true,
      hanziCount: 16800,
      sendDisabled: false
    }, 'employee composer must accept >16000 Hanzi + emoji + newlines untruncated');

    // 21. Employee list preview/date fallback, detail model+modelSource pill, directoryChanged silent merge, and unread badges + explicit markRead
    await cdp.eval(`(() => {
      const inp = document.getElementById('library-talk-input');
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 80));

    // Verify detail model display for configured (emp-baola), recent (emp-longname), and unknown/blank (emp-offline)
    const baolaModelCheck = await cdp.eval(`(() => {
      const pill = document.getElementById('library-model-pill');
      const viewText = document.getElementById('view-library').textContent;
      return {
        hidden: pill.hidden,
        text: pill.textContent,
        model: pill.dataset.model || '',
        source: pill.dataset.modelSource || '',
        hasUnreadSyncCopy: /未读同步|正在同步未读|已同步未读/.test(viewText)
      };
    })()`);
    assert.deepEqual(baolaModelCheck, {
      hidden: false,
      text: 'gpt-5.4·当前配置',
      model: 'gpt-5.4',
      source: 'configured',
      hasUnreadSyncCopy: false
    }, 'employee detail must show configured model honestly without unread sync copy');

    await cdp.eval(`document.querySelector('#library-list .session-item-btn[data-library-id="emp-longname"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    const longnameModelCheck = await cdp.eval(`(() => {
      const pill = document.getElementById('library-model-pill');
      return { hidden: pill.hidden, text: pill.textContent, model: pill.dataset.model || '', source: pill.dataset.modelSource || '' };
    })()`);
    assert.deepEqual(longnameModelCheck, {
      hidden: false,
      text: 'claude-sonnet-4-6·最近任务',
      model: 'claude-sonnet-4-6',
      source: 'recent'
    }, 'employee detail must show recent modelSource as 最近任务');

    await cdp.eval(`document.querySelector('#library-list .session-item-btn[data-library-id="emp-offline"]').click()`);
    await new Promise(r => setTimeout(r, 120));
    const offlineModelHidden = await cdp.eval(`document.getElementById('library-model-pill').hidden`);
    assert.equal(offlineModelHidden, true, 'unknown employee model must stay hidden and never substitute providerId');

    // Verify list previews, zero 1970/placeholder, unread badges, and never-implicitly-read emp-baochong & emp-05
    const listPreviewUnreadCheck = await cdp.eval(`(() => {
      const rowOf = id => document.querySelector('#library-list .session-item-btn[data-library-id="' + id + '"]');
      const baolaRow = rowOf('emp-baola');
      const baochongRow = rowOf('emp-baochong');
      const emp05Row = rowOf('emp-05');
      const allText = document.getElementById('library-list').textContent;
      return {
        baolaPreview: baolaRow.querySelector('.employee-preview-text')?.textContent || '',
        baolaKind: baolaRow.querySelector('.employee-preview-text')?.dataset?.previewKind || '',
        baolaUnread: baolaRow.querySelector('.unread-badge')?.textContent || '',
        baochongSub: baochongRow.querySelector('.employee-preview-text')?.textContent || '',
        baochongUnread: baochongRow.querySelector('.unread-badge')?.textContent || '',
        emp05Kind: emp05Row.querySelector('.employee-preview-text')?.dataset?.previewKind || '',
        emp05Unread: emp05Row.querySelector('.unread-badge')?.textContent || '',
        has1970: allText.includes('1970'),
        baochongMarked: window.__libraryUnreadLog.markRead.some(c => c.id === 'emp-baochong'),
        emp05Marked: window.__libraryUnreadLog.markRead.some(c => c.id === 'emp-05'),
        baolaMarkCount: window.__libraryUnreadLog.markRead.filter(c => c.id === 'emp-baola').length,
        refreshUnreadCount: window.__libraryUnreadLog.refreshUnread.length
      };
    })()`);
    assert.deepEqual(listPreviewUnreadCheck, {
      baolaPreview: '已完成构建校验，请查看最新报告',
      baolaKind: 'preview',
      baolaUnread: '',
      baochongSub: '',
      baochongUnread: '99+',
      emp05Kind: 'date',
      emp05Unread: '4',
      has1970: false,
      baochongMarked: false,
      emp05Marked: false,
      baolaMarkCount: 1,
      refreshUnreadCount: listPreviewUnreadCheck.refreshUnreadCount
    }, 'employee list must show plain-text preview, real date fallback only when >0, zero 1970, and honest unread badges');
    assert.equal(listPreviewUnreadCheck.refreshUnreadCount >= 1, true, 'entering directory/startup must trigger refreshUnread({})');

    // Search + silent directoryChanged merge preserves focus/input and updates preview without marking read
    await cdp.eval(`(() => {
      const inp = document.getElementById('library-search-input');
      inp.focus();
      inp.value = '豹';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`(() => {
      window.__mockEmployees[0].lastMessagePreview = '已推送最新目录静默摘要';
      window.__emitToolEvent({ type: 'library.directoryChanged', sourceId: 'src-ox-local' });
    })()`);
    await new Promise(r => setTimeout(r, 140));
    const silentMergeDomCheck = await cdp.eval(`(() => {
      const inp = document.getElementById('library-search-input');
      const baolaPreview = document.querySelector('#library-list .session-item-btn[data-library-id="emp-baola"] .employee-preview-text')?.textContent || '';
      const baochongUnread = document.querySelector('#library-list .session-item-btn[data-library-id="emp-baochong"] .unread-badge')?.textContent || '';
      return {
        focused: document.activeElement === inp,
        value: inp.value,
        baolaPreview,
        baochongUnread,
        baochongMarked: window.__libraryUnreadLog.markRead.some(c => c.id === 'emp-baochong')
      };
    })()`);
    assert.deepEqual(silentMergeDomCheck, {
      focused: true,
      value: '豹',
      baolaPreview: '已推送最新目录静默摘要',
      baochongUnread: '99+',
      baochongMarked: false
    }, 'library.directoryChanged must silently merge current query without losing search focus/value or implicitly reading');

    // Clear search, click emp-05 -> marks emp-05 read ONCE & clears badge; then switch back to emp-baola for clean visual screenshot
    await cdp.eval(`(() => {
      const inp = document.getElementById('library-search-input');
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await new Promise(r => setTimeout(r, 120));
    await cdp.eval(`document.querySelector('#library-list .session-item-btn[data-library-id="emp-05"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    const emp05AfterClick = await cdp.eval(`({
      emp05MarkCalls: window.__libraryUnreadLog.markRead.filter(c => c.id === 'emp-05').length,
      emp05UnreadBadge: document.querySelector('#library-list .session-item-btn[data-library-id="emp-05"] .unread-badge')?.textContent || ''
    })`);
    assert.deepEqual(emp05AfterClick, { emp05MarkCalls: 1, emp05UnreadBadge: '' }, 'opening unread employee detail must markRead once and clear sidebar badge');

    await cdp.eval(`document.querySelector('#library-list .session-item-btn[data-library-id="emp-baola"]').click()`);
    await new Promise(r => setTimeout(r, 140));
    await shot('29-employee-preview-model-unread.png');

    // ---- 30 & 31: Collaboration Flows Full-Bleed Canvas Editor & Illuminated Live Run View ----
    await cdp.eval(`(() => { const tc = document.getElementById('toast-close'); if (tc && !document.getElementById('toast-bar')?.hidden) tc.click(); })()`);
    await cdp.eval(`document.getElementById('nav-flows-btn').click()`);
    await new Promise(r => setTimeout(r, 260));
    const flowsEditCheck = await cdp.eval(`(() => {
      const view = document.getElementById('view-flows');
      const nodes = [...document.querySelectorAll('#flows-nodes-layer .flows-node-card')];
      const edges = [...document.querySelectorAll('#flows-edges-layer .flows-edge-group')];
      const groups = [...document.querySelectorAll('#flows-groups-layer .flows-group-box')];
      const execTags = [...document.querySelectorAll('#flows-nodes-layer .flows-exec-kind-tag')].map(el => el.textContent.trim());
      return {
        visible: Boolean(view && !view.hidden),
        title: document.getElementById('flows-topbar-title')?.textContent?.trim() || '',
        ownerChip: document.getElementById('flows-frame-owner-chip')?.textContent?.trim() || '',
        nodeCount: nodes.length,
        edgeCount: edges.length,
        groupCount: groups.length,
        execTags,
        inspectorHiddenByDefault: Boolean(document.getElementById('flows-inspector')?.hidden)
      };
    })()`);
    assert.equal(flowsEditCheck.visible, true, 'collaboration flows view must be visible');
    assert.equal(flowsEditCheck.title, '强 Review 开发流程');
    assert.ok(flowsEditCheck.ownerChip.includes('豹冲'), 'outer flow frame header must display flow owner chip');
    assert.equal(flowsEditCheck.nodeCount, 4, 'must render 4 flow nodes on canvas');
    assert.equal(flowsEditCheck.edgeCount, 4, 'must render 4 Bezier edges including loop back-edge');
    assert.equal(flowsEditCheck.groupCount, 1, 'must render nested group box');
    assert.equal(flowsEditCheck.inspectorHiddenByDefault, true, 'floating inspector must stay hidden until user selects an item');
    assert.deepEqual(flowsEditCheck.execTags, ['会话', '动态', '临时'], 'nodes must render direct executor kind tags');
    await shot('30-flows-v2-canvas-editor.png');

    // Switch to illuminated live run view -> verify glowing working node, flowing edge, parallel seat statuses, and coordinator chat intervention
    await cdp.eval(`document.getElementById('flows-mode-run-btn').click()`);
    await new Promise(r => setTimeout(r, 220));
    await cdp.eval(`(() => {
      const inp = document.getElementById('flows-intervene-input');
      inp.value = '请重点核对暗色主题下的连线和亮灯对比度';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('flows-intervene-form').requestSubmit();
    })()`);
    await new Promise(r => setTimeout(r, 180));
    const flowsRunCheck = await cdp.eval(`(() => {
      const devCard = document.querySelector('#flows-nodes-layer .flows-node-card[data-node-id="n_dev"]');
      const revCard = document.querySelector('#flows-nodes-layer .flows-node-card[data-node-id="n_rev"]');
      const activeFlows = document.querySelectorAll('#flows-edges-layer .flows-edge-path-flow').length;
      const runChips = [...document.querySelectorAll('#flows-run-tabs-row .flows-run-chip')].map(b => b.textContent.trim());
      const reports = document.querySelectorAll('#flows-report-feed .flows-msg-report').length;
      const interventions = document.querySelectorAll('#flows-report-feed .flows-msg-intervene').length;
      const jumpLinks = document.querySelectorAll('#flows-nodes-layer .flows-exec-link-btn').length;
      return {
        panelVisible: !document.getElementById('flows-run-panel')?.hidden,
        devRunState: devCard?.dataset?.runState || '',
        revRunState: revCard?.dataset?.runState || '',
        activeFlows,
        runChips,
        reports,
        interventions,
        jumpLinks
      };
    })()`);
    assert.equal(flowsRunCheck.panelVisible, true, 'coordinator chat panel must be visible in run mode');
    assert.equal(flowsRunCheck.devRunState, 'working', 'working node must light up with working state');
    assert.equal(flowsRunCheck.revRunState, 'idle', 'unvisited node must stay calm/idle');
    assert.ok(flowsRunCheck.activeFlows >= 1, 'active edge must render animated flowing overlay');
    assert.equal(flowsRunCheck.runChips.length, 2, 'run switcher must show both running #1 and queued #2');
    assert.equal(flowsRunCheck.reports, 2, 'coordinator chat feed must render coordinator-only reports');
    assert.equal(flowsRunCheck.interventions, 1, 'user intervention must appear as a separate bubble in chat feed');
    assert.equal(flowsRunCheck.jumpLinks, 2, 'parallel seats must expose clickable conversation jump links');
    await shot('31-flows-v2-live-run.png');

    // ---- Drag-to-reorder tabs in #tab-strip via real pointer events ----
    const tabReorderCheck = await cdp.eval(`(() => {
      const strip = document.getElementById('tab-strip');
      const before = [...strip.querySelectorAll('.tab-item')].map(el => el.dataset.tabId);
      const first = strip.querySelectorAll('.tab-item')[0];
      const third = strip.querySelectorAll('.tab-item')[2];
      if (!first || !third) return { ok: false, before, after: before };
      const r1 = first.getBoundingClientRect();
      const r3 = third.getBoundingClientRect();
      first.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r1.left + r1.width / 2, clientY: r1.top + r1.height / 2 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 0, clientX: r3.right - 2, clientY: r3.top + r3.height / 2 }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: r3.right - 2, clientY: r3.top + r3.height / 2 }));
      const after = [...strip.querySelectorAll('.tab-item')].map(el => el.dataset.tabId);
      return { ok: before[0] !== after[0] && after.includes(before[0]) && after.length === before.length, before: before.slice(0, 4), after: after.slice(0, 4) };
    })()`);
    assert.equal(tabReorderCheck.ok, true, 'dragging a tab horizontally must reorder #tab-strip cleanly: ' + JSON.stringify(tabReorderCheck));

    // ---- Single pointerdown activates top tab immediately (never requires a second click) ----
    const singlePressTabCheck = await cdp.eval(`(() => {
      const strip = document.getElementById('tab-strip');
      const inactive = [...strip.querySelectorAll('.tab-item')].find(el => el.getAttribute('aria-selected') !== 'true');
      if (!inactive) return { ok: false, reason: 'no inactive tab' };
      const targetId = inactive.dataset.tabId;
      const r = inactive.getBoundingClientRect();
      inactive.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
      const selected = strip.querySelector('.tab-item[aria-selected="true"]')?.dataset?.tabId || '';
      return { ok: selected === targetId, targetId, selected };
    })()`);
    assert.equal(singlePressTabCheck.ok, true, 'first pointerdown on an inactive tab must activate it immediately: ' + JSON.stringify(singlePressTabCheck));

    assert.equal(errors.length, 0, 'Zero runtime/CSP errors expected, got:\n' + errors.join('\n'));
    cdp.close();
    console.log('VISUAL_VERIFY_OK', JSON.stringify({ screenshots: await fs.readdir(shotsDir), errors: 0 }));
  } finally {
    chrome.kill();
    server.close();
    await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
