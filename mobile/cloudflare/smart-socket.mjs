// One authenticated control lane per connector/phone, terminating in the Hub DO.
// Do not forward frames to another Object: that would incur a full RPC per frame.
import {thinSnapshot} from '../snapshot-wire.mjs';
import { CF_MAX_BODY, cloudflareError } from '../cloudflare-runtime.mjs';
const phonePath = /^\/api\/(?!login$|auth-info$|logout$|realtime$)[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/;
const connectorPath = /^\/connector\/(?:sync|authorize)$/;
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const json = JSON.stringify;
function close(ws, code) { try { ws.close(code); } catch {} }
function send(ws, value) {
  try { if (ws.readyState === 1) ws.send(json(value)); } catch { close(ws, 1011); }
}
// Each patch carries a complete device list and complete scalar fields. Only
// identical array rows may be reused; a missing/evicted base gets a full view.
export function packState(data, base) {
  const devices = data.devices.map(d => {
    const old = base.devices.find(x => x.id === d.id)?.snapshot;
    if (!old || !d.snapshot) return d;
    return {...d,...thinSnapshot(d.snapshot,old)};
  });
  return {...data, devices};
}
export function decodeRpc(raw, kind) {
  if (typeof raw !== 'string' || raw.length > CF_MAX_BODY) return;
  const f = JSON.parse(raw);
  if (!f || typeof f.id !== 'string' || !idPattern.test(f.id) || typeof f.path !== 'string' ||
      f.path.length > 400 || !(kind === 'phone' ? phonePath : connectorPath).test(f.path) ||
      !((f.method === 'GET' && f.body === undefined && kind === 'phone') ||
        (f.method === 'POST' && f.body && typeof f.body === 'object' && !Array.isArray(f.body)))) return;
  return f;
}
export function budgetLevel(n) { return n >= 85000 ? 2 : n >= 70000 ? 1 : 0; }

// A local estimate, NOT an account balance. Merge with the next existing
// write, never persist a row for every websocket message or start a timer.
export class SmartSockets {
  constructor(ctx, origin, pair = () => new WebSocketPair()) {
    this.ctx = ctx; this.origin = origin; this.host = new URL(origin).host; this.pair = pair;
    this.bases = new Map(); this.day = ''; this.pending = 0; this.active = new Map();
  }
  meter(state, path, rpc) {
    const day = new Date().toISOString().slice(0,10);
    if (this.day !== day) { this.day=day; this.pending=0; }
    // Unit = 1/20 request. Relay reauthorizations approximate the associated
    // alarm work. Bulk video and unrelated account traffic are not measured.
    this.pending += rpc ? 1 : path === '/connector/desktop-authorize' || path === '/connector/browser-authorize' ? 60 : 20;
    const count = (state.linkMeter?.day===day ? state.linkMeter.count : 0) + this.pending;
    const units = Math.ceil(count / 20);
    return {day, count, units, level:budgetLevel(units)};
  }
  peer(meta) {
    const {kind,key,ip,link} = meta;
    if (!['connector','phone'].includes(kind) || !key || !ip || !link) throw Error('Invalid attachment');
    const headers = {host:this.host, origin:this.origin};
    return {kind,ip,link,req:{headers,oxActor:{kind,key}}};
  }
  open(hub, request, ip) {
    const url = new URL(request.url);
    if (url.search || request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
      return cloudflareError(404,'NOT_FOUND');
    const kind = url.pathname === '/connector/realtime' ? 'connector' : 'phone';
    let actor;
    try {
      actor = hub.realtime.bind({headers:{...Object.fromEntries(request.headers), host:this.host}},kind);
    } catch { return cloudflareError(403,'AUTH_REQUIRED'); }
    if (this.ctx.getWebSockets().length >= 64) return cloudflareError(429,'SOCKET_BUSY');
    const [client,ws] = Object.values(this.pair());
    this.ctx.acceptWebSocket(ws,[kind]);
    ws.serializeAttachment({...actor,ip,link:crypto.randomUUID()});
    send(ws,{type:'ready',version:1,smart:1});
    return new Response(null,{status:101,webSocket:client});
  }
  checkpoint() { this.pending=0; }
  committed(hub, changes, dirty) {
    if (!dirty && !changes.length) return;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== 1) continue;
      try {
        const p=this.peer(ws.deserializeAttachment());
        hub.realtime.authorize(p.req,p.kind);
        for (const e of changes) {
          if (!hub.realtime.visible(p.req,p.kind,e)) continue;
          send(ws,{type:'event',topic:e.topic,...(e.id ? {id:e.id} : {})});
        }
      } catch { close(ws,4001); }
    }
  }
  interest(hub, data, mode) {
    if (mode === 'sleep') return;
    for (const d of data.devices || []) {
      const now=Date.now();
      if (now - (this.active.get(d.id)||0) < 20000) continue;
      this.active.set(d.id,now);
      for (const ws of this.ctx.getWebSockets('connector')) {
        try {
          const p=this.peer(ws.deserializeAttachment());
          if (hub.realtime.authorize(p.req,p.kind).id === d.id) send(ws,{type:'event',topic:'interest'});
        } catch { close(ws,4001); }
      }
    }
  }
  async message(ws, raw, handler) {
    let f,p;
    try {
      p=this.peer(ws.deserializeAttachment()); f=decodeRpc(raw,p.kind);
      if (!f) throw Error();
    } catch { return close(ws,1008); }
    try {
      const headers={'content-type':'application/json',origin:this.origin};
      if (typeof f.csrf === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(f.csrf)) headers['x-ox-csrf']=f.csrf;
      p.mode = f.mode;
      if(p.kind==='connector' && f.path==='/connector/sync' && f.patch) p.patch=f.patch;
      const req = new Request(this.origin+f.path,{method:f.method,headers,body:f.method==='POST'?json(f.body):undefined});
      const r=await handler(req,p.ip,p);
      const data=await r.json(), reply={type:'response',id:f.id,status:r.status,body:data};
      if (r.status===200 && f.path==='/api/state' && f.delta===1 && Array.isArray(data.devices)) {
        const base=this.bases.get(p.link);
        this.bases.delete(p.link);
        // Retain the same total budget as four small views. A real factory
        // with 200 tasks and 100 requests can exceed a single 550k slot.
        const size = json(data).length;
        if (size <= 2200000) {
          if (base && base.token===f.base) { reply.body=packState(data,base.data); reply.base=f.base; }
          reply.token=crypto.randomUUID();
          let total=size;
          for (const b of this.bases.values()) total+=b.size;
          while (this.bases.size>=4 || total>2200000) {
            const [id,b]=this.bases.entries().next().value;
            total-=b.size;
            this.bases.delete(id);
          }
          this.bases.set(p.link,{token:reply.token,data,size});
        }
      }
      send(ws,reply);
      if (r.status===401) close(ws,4001);
    } catch { close(ws,1011); } // ambiguous write: client reconciles by id
  }
  closed(ws) { try { this.bases.delete(ws.deserializeAttachment()?.link); } catch {} }
}
