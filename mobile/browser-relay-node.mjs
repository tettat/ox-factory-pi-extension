// Optional self-hosted relay behind an HTTPS/WebSocket reverse proxy.
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { relayOrigin } from './browser-auth.mjs';
import { authorizeChannel, BrowserRoom, BROWSER_PROTOCOL, ticketFromProtocols } from './browser-relay-core.mjs';
import { MAX_WIRE } from './browser-protocol.mjs';
import { authorizeDesktop, DesktopRoom, DESKTOP_PROTOCOL, desktopTicket } from './desktop-relay-core.mjs';
export function createBrowserRelay({ hub, phoneOrigin, allowLoopback = false, allowInsecureLanOrigin = '', fetchImpl = fetch }) {
  relayOrigin(hub, allowLoopback, allowInsecureLanOrigin); relayOrigin(phoneOrigin, allowLoopback, allowInsecureLanOrigin);
  const browserAuthorize = (h, t, id) => authorizeChannel(h, t, id, fetchImpl);
  const desktopAuthorize = (h, t, id, _fetch, timeout) => authorizeDesktop(h, t, id, fetchImpl, timeout);
  const rooms = new Map(), server = createServer((req, res) => {
    res.writeHead(req.url === '/health' ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(req.url === '/health' ? { ok: true, service: 'ox-browser-relay' } : { error: 'NOT_FOUND' }));
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WIRE, perMessageDeflate: false, handleProtocols: p => p.has(DESKTOP_PROTOCOL) ? DESKTOP_PROTOCOL : BROWSER_PROTOCOL });
  server.on('upgrade', async (req, socket, head) => {
    try {
      const desktop = req.url === '/desktop';
      if (!['/connect', '/desktop'].includes(req.url) || (req.headers.origin && req.headers.origin !== phoneOrigin)) throw Error();
      const ticket = (desktop ? desktopTicket : ticketFromProtocols)(req.headers['sec-websocket-protocol']), connectionId = randomUUID();
      const claims = await (desktop ? desktopAuthorize : browserAuthorize)(hub, ticket, connectionId);
      if (claims.kind === 'phone' && req.headers.origin !== phoneOrigin) throw Error();
      const key = (desktop ? 'desktop:' : 'browser:') + claims.deviceId;
      if (!rooms.has(key)) {
        const peers = new Set(), room = new (desktop ? DesktopRoom : BrowserRoom)({ hub, peers: () => [...peers], save() {}, authorize: desktop ? desktopAuthorize : browserAuthorize });
        rooms.set(key, { peers, room });
      }
      const { room, peers } = rooms.get(key);
      wss.handleUpgrade(req, socket, head, ws => {
        const p = { ws, meta: { ...claims, ticket } }; peers.add(p); room.connect(p);
        ws.on('message', (b, binary) => room.receive(p, binary ? b : b.toString()));
        ws.on('close', () => { peers.delete(p); room.disconnected(p); if (!peers.size) rooms.delete(key); });
        ws.on('error', () => ws.close());
      });
    } catch { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); }
  });
  const timer = setInterval(() => { for (const { room } of rooms.values()) void room.maintain(); }, 10000); timer.unref();
  return { server, close: async () => { clearInterval(timer); for (const { peers } of rooms.values()) for (const p of peers) p.ws.terminate(); await new Promise(r => server.close(r)); } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hub = process.env.OX_BROWSER_HUB, phoneOrigin = process.env.OX_BROWSER_PHONE_ORIGIN || hub;
  const port = Number(process.env.PORT || 8793), host = process.env.HOST || '127.0.0.1';
  const relay = createBrowserRelay({ hub, phoneOrigin });
  relay.server.listen(port, host, () => console.log('Browser relay listening (no CDP endpoint exposed)'));
}
