import { WebSocketServer } from 'ws';
import { Readable } from 'node:stream';

// One additional transport, not another Hub or credential store. Every RPC goes
// through the original HTTP handler, including CSRF, grants and deduplication.
export function createRealtimeServer({ hub, heartbeatMs = 15000, maxConnections = 64 }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024, perMessageDeflate: false });
  function upgrade(req, socket, head) {
    const kind = req.url === '/api/realtime' ? 'phone' : req.url === '/connector/realtime' ? 'connector' : '';
    try {
      if (!kind || wss.clients.size >= maxConnections) throw Error('denied');
      hub.realtime.authorize(req, kind);
    } catch { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    wss.handleUpgrade(req, socket, head, ws => {
      const active = new Set(); let alive = true;
      function send(value) {
        if (ws.readyState !== 1) return;
        if (ws.bufferedAmount > 24 * 1024 * 1024) { ws.close(1013, 'BACKPRESSURE'); return; }
        ws.send(JSON.stringify(value));
      }
      const valid = () => { try { hub.realtime.authorize(req, kind); return true; } catch { ws.close(4001, 'AUTH_REVOKED'); return false; } };
      const changed = event => {
        if (!valid()) return;
        if (hub.realtime.visible(req, kind, event)) send({ type: 'event', topic: event.topic, ...(event.id ? { id: event.id } : {}) });
      };
      hub.realtime.events.on('change', changed);
      hub.realtime.events.on('revalidate', valid);
      ws.on('pong', () => { alive = true; });
      const timer = setInterval(() => {
        if (!alive) { ws.terminate(); return; }
        if (valid()) { alive = false; ws.ping(); }
      }, heartbeatMs); timer.unref();
      ws.on('error', () => {});
      ws.on('close', () => { clearInterval(timer); hub.realtime.events.off('change', changed); hub.realtime.events.off('revalidate', valid); });
      ws.on('message', async (raw, binary) => {
        if (!valid()) return;
        let value;
        try { if (binary) throw Error(); value = JSON.parse(raw.toString()); } catch { ws.close(1008, 'INVALID_FRAME'); return; }
        const { id, method, path, body, csrf } = value || {};
        const allowed = typeof path === 'string' && path.length <= 400 &&
          (kind === 'phone' ? /^\/api\/(?!login$|logout$|realtime$)[a-zA-Z0-9_/-]+$/ : /^\/connector\/(?!enroll$|realtime$)[a-zA-Z0-9_/-]+$/).test(path);
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id || '') || !['GET', 'POST'].includes(method) || !allowed ||
          (method === 'GET' && body !== undefined) || (method === 'POST' && (!body || typeof body !== 'object' || Array.isArray(body)))) {
          send({ type: 'response', id: typeof id === 'string' ? id.slice(0,80) : '', status: 400, body: { error: 'INVALID_RPC' } }); return;
        }
        if (active.has(id) || active.size >= 32) { send({ type: 'response', id, status: 429, body: { error: 'RPC_BUSY' } }); return; }
        active.add(id);
        // No arbitrary headers, cookies, host, forwarding address or auth in RPC.
        const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
        Object.assign(request, { method, url: path, socket: { remoteAddress: req.socket.remoteAddress }, headers: {
          host: req.headers.host, origin: req.headers.origin,
          ...(kind === 'phone' ? { cookie: req.headers.cookie, 'x-ox-csrf': typeof csrf === 'string' ? csrf : '' } : { authorization: req.headers.authorization }),
          'content-type': 'application/json',
        } });
        let status = 500;
        const response = { headersSent: false, writeHead(code) { status = code; this.headersSent = true; }, end(bytes) {
          let data; try { data = JSON.parse(Buffer.from(bytes || '').toString()); } catch { data = { error: 'INVALID_RESPONSE' }; status = 502; }
          send({ type: 'response', id, status, body: data });
        } };
        try { await hub.handle(request, response); }
        catch { send({ type: 'response', id, status: 500, body: { error: 'RPC_FAILED' } }); }
        finally { active.delete(id); }
      });
      send({ type: 'ready', version: 1 });
    });
  }
  async function close() { for (const ws of wss.clients) ws.terminate(); await new Promise(r => wss.close(r)); }
  return { upgrade, close, clients: wss.clients };
}
