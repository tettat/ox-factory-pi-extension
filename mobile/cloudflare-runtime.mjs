// Reuse the complete Hub authorization/command implementation. This adapter
// never opens a socket or reads filesystem state; the DO owns persistence.
import { Readable } from 'node:stream';
import { createMobileHub } from './hub.mjs';
import { httpsOrigin } from './netlify-proxy.mjs';

export const CF_MAX_BODY = 15 * 1024 * 1024;
export const CF_MAX_STATE = 24 * 1024 * 1024;
export const cloudflareError = (status, error) => Response.json({ error }, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

export async function captureHubRequest(hub, request, bytes, ip) {
  const req = Readable.from(bytes.length ? [bytes] : []), url = new URL(request.url);
  req.method = request.method; req.url = url.pathname + url.search;
  req.headers = { ...Object.fromEntries(request.headers), host: url.host, 'content-length': String(bytes.length) };
  req.socket = { remoteAddress: ip };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('HUB_TIMEOUT')), 20000);
    const res = { headersSent: false, status: 200, headers: {},
      writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; return this; },
      end(value = '') { clearTimeout(timer); resolve({ status: this.status, headers: this.headers, body: Buffer.from(value) }); },
    };
    try { hub.server.emit('request', req, res); } catch(e) { clearTimeout(timer); reject(e); }
  });
}

export function createCloudflareHubHandler({ origin, browserRelay = origin, storage, exclusive, initialize, now = Date.now, onPersist }) {
  httpsOrigin(origin);
  return async (request, clientIp) => {
    const url = new URL(request.url);
    if (url.origin !== origin) return cloudflareError(403, 'CANONICAL_ORIGIN_REQUIRED');
    if (url.pathname !== '/health' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/connector/')) return cloudflareError(404, 'NOT_FOUND');
    if (!['GET', 'POST'].includes(request.method)) return cloudflareError(405, 'METHOD_NOT_ALLOWED');
    if (!clientIp || typeof clientIp !== 'string' || clientIp.length > 128) return cloudflareError(503, 'CLIENT_CONTEXT_UNAVAILABLE');
    if (Number(request.headers.get('content-length') || 0) > CF_MAX_BODY) return cloudflareError(413, 'PAYLOAD_TOO_LARGE');
    try {
      let size = 0; const chunks = [];
      if (request.body) for await (const part of request.body) { size += part.byteLength; if (size > CF_MAX_BODY) return cloudflareError(413, 'PAYLOAD_TOO_LARGE'); chunks.push(Buffer.from(part)); }
      const bytes = Buffer.concat(chunks);
      return await exclusive(async () => {
        let state = await storage.load();
        if (!state) {
          state = await initialize();
          if (!state) return cloudflareError(503, 'HUB_NOT_CONFIGURED');
          if (state.version !== 1 || !state.ownerPrincipalId || !state.devices || !state.sharedLogin) return cloudflareError(503, 'HUB_STATE_INVALID');
          await storage.save(state); // Initialize once; never overwrite persisted state on deploy.
        }
        let dirty = false;
        const hub = createMobileHub({ origin, now, browserRelay, nextPollMs: 3000, maxLeasedCommands: 2,
          stateStore: { read: () => structuredClone(state), write: () => { dirty = true; } } });
        try {
          const response = await captureHubRequest(hub, request, bytes, clientIp);
          if (response.body.length > CF_MAX_BODY) return cloudflareError(413, 'RESPONSE_TOO_LARGE');
          if (dirty) {
            await storage.save(hub.state); // Commit before cookies, command leases or receipts.
            if (onPersist) await onPersist(hub.state);
          }
          return new Response(response.body, { status: response.status, headers: response.headers });
        } finally { hub.server.removeAllListeners(); }
      });
    } catch { return cloudflareError(503, 'HUB_STORAGE_UNAVAILABLE'); }
  };
}
