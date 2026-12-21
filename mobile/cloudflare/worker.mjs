import { SmartSockets } from './smart-socket.mjs';
import { DurableObject } from 'cloudflare:workers';
import { createCloudflareHubHandler, cloudflareError, CF_MAX_STATE } from '../cloudflare-runtime.mjs';
import { createCloudflareStateStorage } from '../cloudflare-storage.mjs';
import { nextImageSweep, expireImagePayloads } from '../image-retention.mjs';
import { nextDeviceToolSweep, expireDeviceToolPayloads } from '../device-tools.mjs';
import { authorizeChannel, BrowserRoom, BROWSER_PROTOCOL, ticketFromProtocols } from '../browser-relay-core.mjs';
import { authorizeDesktop, DesktopRoom, DESKTOP_PROTOCOL, desktopTicket } from '../desktop-relay-core.mjs';

const viaHub = env => (url, init) => {
  const request = new Request(url, init), headers = new Headers(request.headers);
  headers.set('x-ox-internal-ip', 'cloudflare-relay');
  return env.HUB.getByName('primary').fetch(new Request(request, { headers }));
};
const authBrowser = env => (hub, ticket, connection) => authorizeChannel(hub, ticket, connection, viaHub(env));
const authDesktop = env => (hub, ticket, connection) => authorizeDesktop(hub, ticket, connection, viaHub(env));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.origin !== env.ORIGIN) return cloudflareError(403, 'CANONICAL_ORIGIN_REQUIRED');
    if (['/connect', '/desktop'].includes(url.pathname)) {
      if (request.method !== 'GET' || url.search || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return cloudflareError(404, 'NOT_FOUND');
      try {
        const desktop = url.pathname === '/desktop', origin = request.headers.get('origin');
        if (origin && origin !== env.ORIGIN) throw Error();
        const ticket = (desktop ? desktopTicket : ticketFromProtocols)(request.headers.get('sec-websocket-protocol') || ''), connectionId = crypto.randomUUID();
        const claims = await (desktop ? authDesktop(env) : authBrowser(env))(env.ORIGIN, ticket, connectionId);
        if (claims.kind === 'phone' && origin !== env.ORIGIN) throw Error();
        const headers = { upgrade: 'websocket', 'x-ox-channel': JSON.stringify({ ...claims, ticket }) };
        return (desktop ? env.DESKTOP_ROOMS : env.BROWSER_ROOMS).getByName(claims.deviceId).fetch(new Request('https://room/connect', { headers }));
      } catch { return cloudflareError(401, 'CHANNEL_AUTH_FAILED'); }
    }
    if (url.pathname === '/health' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/connector/')) {
      const headers = new Headers(request.headers);
      // Never trust a client-supplied internal IP header or forwarded-for.
      headers.set('x-ox-internal-ip', request.headers.get('cf-connecting-ip') || 'unknown');
      return env.HUB.getByName('primary').fetch(new Request(request, { headers }));
    }
    if (!['GET', 'HEAD'].includes(request.method) || url.pathname.startsWith('/management')) return cloudflareError(404, 'NOT_FOUND');
    return env.ASSETS.fetch(request);
  },
};

export class MobileHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const storage = createCloudflareStateStorage({ sql: ctx.storage.sql, transactionSync: fn => ctx.storage.transactionSync(fn) }, CF_MAX_STATE);
    this.ctx = ctx; this.storage = storage;
    this.sockets = new SmartSockets(ctx,env.ORIGIN);
    this.handler = createCloudflareHubHandler({ origin: env.ORIGIN, storage, sockets:this.sockets,
      onPersist: state => this.scheduleImages(state),
      exclusive: fn => ctx.blockConcurrencyWhile(fn), initialize: () => env.HUB_BOOTSTRAP_JSON ? JSON.parse(env.HUB_BOOTSTRAP_JSON) : null });
  }
  fetch(request) { return this.handler(request, request.headers.get('x-ox-internal-ip')); }
  webSocketMessage(ws,raw) { return this.sockets.message(ws,raw,this.handler); }
  webSocketClose(ws,code) { this.sockets.closed(ws); try { ws.close(code===1000?1000:1001); } catch {} }
  webSocketError(ws) { this.sockets.closed(ws); try { ws.close(1011); } catch {} }
  async scheduleImages(state) {
    const times = [nextImageSweep(state), nextDeviceToolSweep(state)].filter(x => x !== null);
    const next = times.length ? Math.min(...times) : null;
    if (next === null) return;
    const previous = await this.ctx.storage.getAlarm();
    if (previous === null || next < previous) await this.ctx.storage.setAlarm(Math.max(Date.now() + 1, next));
  }
  async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      const state = this.storage.load(); if (!state) return;
      const imagesChanged = expireImagePayloads(state), toolsChanged = expireDeviceToolPayloads(state);
      if (imagesChanged || toolsChanged) this.storage.save(state);
      await this.scheduleImages(state);
    });
  }
}

export class MobileBrowserRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.ctx = ctx;
    this.room = new BrowserRoom({ deferReady:true, hub: env.ORIGIN, authorize: authBrowser(env), peers: () => ctx.getWebSockets().map(ws => ({ ws, meta: ws.deserializeAttachment() })), save: p => p.ws.serializeAttachment(p.meta) });
  }
  async fetch(request) {
    const meta = JSON.parse(request.headers.get('x-ox-channel')), [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server); server.serializeAttachment(meta); this.room.connect({ ws: server, meta });
    await this.ctx.storage.setAlarm(Date.now() + 10000);
    return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': BROWSER_PROTOCOL } });
  }
  webSocketMessage(ws, message) { this.room.receive({ ws, meta: ws.deserializeAttachment() }, message); }
  webSocketClose(ws, code, reason) { this.room.disconnected({ ws, meta: ws.deserializeAttachment() }); try { ws.close(code, reason); } catch {} }
  webSocketError(ws) { try { ws.close(1011, '连接中断'); } catch {} }
  async alarm() { await this.room.maintain(); if (this.ctx.getWebSockets().some(ws => ws.readyState === 1)) await this.ctx.storage.setAlarm(Date.now() + 10000); }
}

export class MobileDesktopRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.ctx = ctx;
    this.room = new DesktopRoom({ deferReady:true, hub: env.ORIGIN, authorize: authDesktop(env), peers: () => ctx.getWebSockets().map(ws => ({ ws, meta: ws.deserializeAttachment() })), save: p => p.ws.serializeAttachment(p.meta) });
  }
  async fetch(request) {
    const meta = JSON.parse(request.headers.get('x-ox-channel')), [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server); server.serializeAttachment(meta); this.room.connect({ ws: server, meta });
    await this.ctx.storage.setAlarm(Date.now() + 5000);
    return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': DESKTOP_PROTOCOL } });
  }
  webSocketMessage(ws, message) { this.room.receive({ ws, meta: ws.deserializeAttachment() }, message); }
  webSocketClose(ws, code, reason) { this.room.disconnected({ ws, meta: ws.deserializeAttachment() }); try { ws.close(code, reason); } catch {} }
  webSocketError(ws) { try { ws.close(1011, '连接中断'); } catch {} }
  async alarm() { await this.room.maintain(); if (this.ctx.getWebSockets().some(ws => ws.readyState === 1)) await this.ctx.storage.setAlarm(Date.now() + 5000); }
}
