import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Fault } from './protocol.mjs';

export class RealtimeClient {
  constructor({ hub, credential, onEvent = () => {}, connectTimeout = 1800 }) {
    this.url = hub.replace(/^http/, 'ws') + '/connector/realtime'; this.credential = credential;
    this.onEvent = onEvent; this.connectTimeout = connectTimeout;
    this.pending = new Map(); this.events = new EventEmitter(); this.events.setMaxListeners(0);
    this.revision = 0; this.ready = false; this.retryAt = 0; this.closed = false;
  }
  wake(event) { this.revision++; this.events.emit('wake'); this.onEvent(event); }
  async connect() {
    if (this.ready) return true;
    if (this.closed || Date.now() < this.retryAt) return false;
    if (this.connecting) return this.connecting;
    this.connecting = new Promise(resolve => {
      const ws = this.ws = new WebSocket(this.url, { headers: { authorization: `Bearer ${this.credential}` }, followRedirects: false, handshakeTimeout: this.connectTimeout, maxPayload: 16 * 1024 * 1024, perMessageDeflate: false });
      let settled = false;
      const finish = ok => { if (!settled) { settled = true; clearTimeout(timer); resolve(ok); } };
      const timer = setTimeout(() => { finish(false); ws.terminate(); }, this.connectTimeout);
      ws.on('message', raw => {
        let v; try { v = JSON.parse(raw.toString()); } catch { ws.close(1008); return; }
        if (v.type === 'ready' && v.version === 1) { this.ready = true; this.retryAt = 0; finish(true); this.wake({topic:'connected'}); }
        else if (v.type === 'event' && this.ready) this.wake(v);
        else if (v.type === 'response') { const p = this.pending.get(v.id); if (p) { this.pending.delete(v.id); clearTimeout(p.timer); p.resolve(v); } }
      });
      ws.on('error', () => {});
      ws.on('close', () => {
        this.ready = false; this.retryAt = Date.now() + 5000; finish(false);
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Fault('REALTIME_DISCONNECTED', 503)); }
        this.pending.clear(); this.wake({topic:'disconnected'});
      });
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }
  async request(path, body) {
    if (!await this.connect()) return null; // No RPC was sent; HTTP fallback is safe.
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Fault('REALTIME_TIMEOUT', 504)); }, 25000);
      this.pending.set(id, { resolve, reject, timer });
      // Once attempted, never silently replay a write over another transport.
      this.ws.send(JSON.stringify({ id, path, method: 'POST', body }), error => {
        if (error) { const p = this.pending.get(id); if (p) { this.pending.delete(id); clearTimeout(timer); reject(new Fault('REALTIME_DISCONNECTED',503)); } }
      });
    });
  }
  async wait(since, ms, signal) {
    if (this.revision !== since || signal?.aborted || this.closed) return;
    await new Promise(resolve => {
      const done = () => { clearTimeout(timer); this.events.off('wake',done); signal?.removeEventListener('abort',done); resolve(); };
      const timer = setTimeout(done,ms); this.events.on('wake',done); signal?.addEventListener('abort',done,{once:true});
      if (this.revision !== since || signal?.aborted) done();
    });
  }
  close() { this.closed = true; this.ws?.terminate(); this.wake({topic:'closed'}); }
}
