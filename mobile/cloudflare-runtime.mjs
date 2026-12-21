// Reuse the complete Hub authorization/command implementation. This adapter
// never opens a socket or reads filesystem state; the DO owns persistence.
import { expandSnapshot } from './snapshot-wire.mjs';
import { Readable } from 'node:stream';
import { createMobileHub } from './hub.mjs';
import { httpsOrigin } from './netlify-proxy.mjs';

export const CF_MAX_BODY = 15 * 1024 * 1024;
export const CF_MAX_STATE = 24 * 1024 * 1024;
export const cloudflareError = (status, error) => Response.json({ error }, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

export async function captureHubRequest(hub, request, bytes, ip, actor) {
  const req = Readable.from(bytes.length ? [bytes] : []), url = new URL(request.url);
  if (actor) req.oxActor = actor;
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

// Count actual committed chunk writes, not request weight. Keep only fixed
// categories. Fold into the next connector sync, never touch the device row
// on a command-only write. Eviction can lose samples since the last sync.
const groups=['heartbeat','snapshot','receipt','lease','offline','deviceTools','relay','command','other'];
function category(path,reason){
  if(path==='/connector/sync' && groups.includes(reason))return reason;
  if(path.includes('/device-tools/'))return 'deviceTools';
  if(/\/(browser|desktop)-(ticket|authorize)$/.test(path))return 'relay';
  if(path.startsWith('/api/commands')||path==='/connector/peer-command')return 'command';
  return 'other';
}
function writeReport(meter,day){
  const counts={};let rows=0;
  for(const name of groups){
    const base=meter?.day===day?meter.sql?.counts?.[name]:null;
    const commits=Number.isSafeInteger(base?.commits)?base.commits:0;
    const n=Number.isSafeInteger(base?.rows)?base.rows:0;
    if(commits>0)counts[name]={commits,rows:n};
    rows+=n;
  }
  return {rows,counts};
}
export function createCloudflareHubHandler({ origin, browserRelay = origin, storage, exclusive, initialize, now = Date.now, onPersist, sockets }) {
  httpsOrigin(origin);
  let previous;
  return async (request, clientIp, peer = null) => {
    const url = new URL(request.url);
    if (url.origin !== origin) return cloudflareError(403, 'CANONICAL_ORIGIN_REQUIRED');
    if (url.pathname !== '/health' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/connector/')) return cloudflareError(404, 'NOT_FOUND');
    if (!['GET', 'POST'].includes(request.method)) return cloudflareError(405, 'METHOD_NOT_ALLOWED');
    if (!clientIp || typeof clientIp !== 'string' || clientIp.length > 128) return cloudflareError(503, 'CLIENT_CONTEXT_UNAVAILABLE');
    if (Number(request.headers.get('content-length') || 0) > CF_MAX_BODY) return cloudflareError(413, 'PAYLOAD_TOO_LARGE');
    try {
      let size = 0; const chunks = [];
      if (request.body) for await (const part of request.body) { size += part.byteLength; if (size > CF_MAX_BODY) return cloudflareError(413, 'PAYLOAD_TOO_LARGE'); chunks.push(Buffer.from(part)); }
      let bytes = Buffer.concat(chunks);
      return await exclusive(async () => {
        const view=storage.exclusiveView?.()??storage;
        let state = await view.load();
        if (!state) {
          state = await initialize();
          if (!state) return cloudflareError(503, 'HUB_NOT_CONFIGURED');
          if (state.version !== 1 || !state.ownerPrincipalId || !state.devices || !state.sharedLogin) return cloudflareError(503, 'HUB_STATE_INVALID');
          await view.save(state); // Initialize once; never overwrite persisted state on deploy.
        }
        const meter = sockets?.meter(state, url.pathname, !!peer);
        let dirty = false,reason;
        let sql=meter && writeReport(previous?.day===meter.day?previous:state.linkMeter,meter.day);
        const hub = createMobileHub({ origin, now, browserRelay, nextPollMs: 3000, maxLeasedCommands: 2,
          stateStore: { read: () => structuredClone(state), write: (_,kind) => { dirty = true; if(kind)reason=kind; } } });
        try {
          if (!peer && ['/connector/realtime','/api/realtime'].includes(url.pathname)) {
            return sockets ? sockets.open(hub, request, clientIp) : cloudflareError(404, 'NOT_FOUND');
          }
          const changes = [];
          if (sockets) hub.realtime.events.on('change', e => changes.push(e));
          if (peer) {
            let actor;
            try { actor=hub.realtime.authorize(peer.req, peer.kind); }
            catch { return cloudflareError(401, 'AUTH_REVOKED'); }
            if(peer.patch) {
              // Reject a missing/stale base BEFORE dispatch, leasing or ACKs.
              if(peer.kind!=='connector' || !actor.snapshotKey || actor.snapshotKey!==peer.patch.key)
                return cloudflareError(409,'SYNC_REBASE');
              const payload=JSON.parse(bytes.toString('utf8'));
              payload.snapshot=expandSnapshot(payload.snapshot,peer.patch.reuse,actor.snapshot);
              if(!payload.snapshot)return cloudflareError(409,'SYNC_REBASE');
              bytes=Buffer.from(JSON.stringify(payload));
              if(bytes.length>CF_MAX_BODY)return cloudflareError(413,'PAYLOAD_TOO_LARGE');
            }
          }
          const response = await captureHubRequest(hub, request, bytes, clientIp, peer?.req.oxActor);
          if (response.body.length > CF_MAX_BODY) return cloudflareError(413, 'RESPONSE_TOO_LARGE');
          const checkpoint=!!meter && dirty && url.pathname==='/connector/sync';
          if (dirty) {
            if (checkpoint) hub.state.linkMeter = {day:meter.day, count:meter.count,sql};
            const result=await view.save(hub.state); // Commit before cookies, command leases or receipts.
            if(meter && Number.isSafeInteger(result?.written)){
              const name=category(url.pathname,reason), c=sql.counts[name]??{commits:0,rows:0};
              sql={rows:sql.rows+result.written,counts:{...sql.counts,[name]:{commits:c.commits+1,rows:c.rows+result.written}}};
              previous={day:meter.day,sql};
            }
            if(checkpoint)sockets.checkpoint?.();
            if (onPersist) await onPersist(hub.state);
          }
          if (sockets) sockets.committed(hub, changes, dirty);
          if (meter && response.status===200 && ['/api/state','/connector/sync'].includes(url.pathname)) {
            const data=JSON.parse(response.body.toString('utf8'));
            data.linkBudget=Math.max(meter.level,sql.rows>=85000?2:sql.rows>=70000?1:0);
            if (url.pathname==='/api/state') {
              if (data.devices.some(d=>d.role==='owner')) data.linkUnits=meter.units;
              sockets.interest(hub,data,peer?.mode);
            } else {
              data.linkEstimate={day:meter.day,units:meter.units};
              const d=hub.state.devices[data.directory?.localDeviceId];
              if(d?.ownerPrincipalId && d.ownerPrincipalId===hub.state.ownerPrincipalId)data.linkEstimate.sql=sql;
            }
            response.body=Buffer.from(JSON.stringify(data));
            response.headers['content-length']=String(response.body.length);
          }
          return new Response(response.body, { status: response.status, headers: response.headers });
        } finally { hub.server.removeAllListeners(); }
      });
    } catch { return cloudflareError(503, 'HUB_STORAGE_UNAVAILABLE'); }
  };
}
