import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { X509Certificate } from 'node:crypto';
import { createMobileHub } from './hub.mjs';
import { createBrowserRelay } from './browser-relay-node.mjs';
import { lanNetwork, validateLanConfig } from './lan-config.mjs';
import { LAN_CSS, entryPage, setupPage, certificateProfile } from './lan-pages.mjs';
import { createRealtimeServer } from './realtime-server.mjs';

export function createLanServers({ config, key, cert, ca, stateFile, stateStore, authorizeFetch = fetch }) {
  const c = validateLanConfig(config), network = lanNetwork(c.address, c.prefixLength);
  const plainLan = c.transport === 'http';
  const hub = createMobileHub({ origin: c.origin, browserRelay: c.origin, stateFile, stateStore, allowInsecureLanOrigin: plainLan ? c.origin : '' });
  const relay = createBrowserRelay({ hub: c.origin, phoneOrigin: c.origin, allowInsecureLanOrigin: plainLan ? c.origin : '', fetchImpl: authorizeFetch });
  const realtime = createRealtimeServer({ hub });
  const publicHeaders = { 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' };
  function send(res, status, value, type = 'text/plain; charset=utf-8', extra = {}) {
    res.writeHead(status, { ...publicHeaders, 'content-type': type, ...extra }); res.end(value);
  }
  function allowed(req, host) {
    return network.contains(req.socket.remoteAddress) && req.headers.host === host && req.url?.startsWith('/') && !req.url.startsWith('//') && (!req.headers.origin || req.headers.origin === c.origin);
  }
  const pages = { '/setup': [plainLan ? entryPage(c) : setupPage(c, ca), 'text/html; charset=utf-8'], '/entrances': [entryPage(c), 'text/html; charset=utf-8'], '/lan.css': [LAN_CSS, 'text/css; charset=utf-8'] };
  if (!plainLan) {
    pages['/factory-lan.cer'] = [new X509Certificate(ca).raw, 'application/pkix-cert'];
    pages['/factory-lan.mobileconfig'] = [certificateProfile(ca), 'application/x-apple-aspen-config'];
  }
  const handle = (req, res) => {
    if (!allowed(req, new URL(c.origin).host)) return send(res, 403, 'LAN_ACCESS_DENIED');
    // No management route, filesystem proxy, forwarded Host or raw factory API.
    if (req.url.startsWith('/management')) return send(res, 404, 'NOT_FOUND');
    if (plainLan && ['/factory-lan.cer', '/factory-lan.mobileconfig'].includes(req.url)) return send(res, 404, 'NOT_FOUND');
    if (Object.hasOwn(pages, req.url)) return req.method === 'GET' ? send(res, 200, ...pages[req.url]) : send(res, 405, 'METHOD_NOT_ALLOWED');
    if (req.method === 'GET' && req.url === '/') {
      let html = readFileSync(fileURLToPath(new URL('./web/index.html', import.meta.url)), 'utf8').replace('</header>', '<a class="text-button" href="/entrances" aria-label="切换连接入口">切换入口</a></header>');
      // Match Hub's real login mode; otherwise this custom LAN index exposes the
      // fixed password as an unmasked one-time code field.
      if (hub.state.sharedLogin) html = html.replace('</head>', '<meta name="ox-login" content="password"></head>');
      if (plainLan) html = html.replace('加密连接 · 不暴露本机端口', '家中局域网 · 仅限同一网络');
      return send(res, 200, html, 'text/html; charset=utf-8', { 'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; img-src 'self' blob: data:; connect-src 'self' ${c.origin.replace(/^http/, "ws")}; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` });
    }
    hub.server.emit('request', req, res);
  };
  const server = plainLan ? httpServer(handle) : httpsServer({ key, cert, minVersion: 'TLSv1.2' }, handle);
  server.on('upgrade', (req, socket, head) => {
    if (!allowed(req, new URL(c.origin).host)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    if (['/api/realtime', '/connector/realtime'].includes(req.url)) return realtime.upgrade(req, socket, head);
    if (!['/connect', '/desktop'].includes(req.url)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    relay.server.emit('upgrade', req, socket, head);
  });
  const setup = httpServer((req, res) => {
    if (!allowed(req, `${c.address}:${c.setupPort}`)) return send(res, 403, 'LAN_ACCESS_DENIED');
    if (req.method !== 'GET') return send(res, 405, 'METHOD_NOT_ALLOWED');
    const route = req.url === '/' ? '/setup' : req.url;
    if (!Object.hasOwn(pages, route)) return send(res, 404, 'NOT_FOUND');
    send(res, 200, ...pages[route]);
  });
  setup.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
  for (const s of [server, setup]) { s.requestTimeout = 30000; s.headersTimeout = 10000; s.keepAliveTimeout = 5000; }
  async function close() {
    await realtime.close();
    await relay.close();
    await Promise.all([server, setup].map(s => new Promise(r => { s.close(r); s.closeAllConnections(); })));
    hub.server.removeAllListeners();
  }
  return { server, setup, hub, close };
}
