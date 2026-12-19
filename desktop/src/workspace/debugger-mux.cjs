'use strict';
const { fail } = require('../core/errors.cjs');

class DebuggerMux {
  constructor() {
    this.entries = new WeakMap(); // wc -> Entry
    this.telemetry = new Map();   // tabId -> Map<listenerKey, fn>
  }

  _entry(wc) {
    let e = this.entries.get(wc);
    if (!e) {
      e = {
        owners: new Set(),
        domains: new Map(), // domain -> Set<ownerKey>
        listeners: new Map(), // listenerKey -> fn(method, params)
        detachListeners: new Map(), // listenerKey -> fn(reason)
        queue: Promise.resolve(),
        emulationOwner: null,
        wired: false,
        onMsg: null,
        onDetach: null
      };
      this.entries.set(wc, e);
    }
    return e;
  }

  _wire(wc, e) {
    if (e.wired) return;
    const dbg = wc.debugger;
    if (!dbg || typeof dbg.on !== 'function') {
      e.wired = true;
      return;
    }
    e.onMsg = (_ev, method, params) => {
      for (const fn of e.listeners.values()) {
        try { fn(method, params || {}); } catch {}
      }
    };
    e.onDetach = (_ev, reason) => {
      this._unwire(wc, e);
      e.emulationOwner = null;
      e.domains.clear();
      for (const fn of e.detachListeners.values()) {
        try { fn(reason || 'detached'); } catch {}
      }
    };
    dbg.on('message', e.onMsg);
    dbg.on('detach', e.onDetach);
    e.wired = true;
  }

  _unwire(wc, e) {
    if (!e.wired) return;
    const dbg = wc?.debugger;
    if (dbg && typeof dbg.removeListener === 'function') {
      try { if (e.onMsg) dbg.removeListener('message', e.onMsg); } catch {}
      try { if (e.onDetach) dbg.removeListener('detach', e.onDetach); } catch {}
    }
    e.onMsg = null;
    e.onDetach = null;
    e.wired = false;
  }

  acquire(wc, ownerKey) {
    if (!wc || wc.isDestroyed()) fail('notFound');
    const e = this._entry(wc);
    const dbg = wc.debugger;
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
    }
    this._wire(wc, e);
    e.owners.add(ownerKey);
    return dbg;
  }

  async send(wc, method, params = {}, { ownerKey = null, timeoutMs = 15000 } = {}) {
    if (!wc || wc.isDestroyed()) fail('notFound');
    const e = this._entry(wc);
    const transient = !ownerKey || !e.owners.has(ownerKey);
    const key = ownerKey || ('tmp:' + Math.random().toString(36).slice(2));
    const run = e.queue.catch(() => {}).then(async () => {
      if (wc.isDestroyed()) fail('notFound');
      const dbg = this.acquire(wc, key);
      let timer = null;
      try {
        const callPromise = dbg.sendCommand(method, params || {});
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
          return await callPromise;
        }
        return await Promise.race([
          callPromise,
          new Promise((_, rej) => {
            timer = setTimeout(() => rej(new Error('CDP_TIMEOUT:' + method)), timeoutMs);
          })
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        if (transient) {
          e.owners.delete(key);
          if (e.owners.size === 0 && e.listeners.size === 0 && !e.emulationOwner) {
            this._detachNow(wc, e);
          }
        }
      }
    });
    e.queue = run.catch(() => {});
    return await run;
  }

  async enableDomain(wc, ownerKey, domain) {
    if (!wc || wc.isDestroyed()) fail('notFound');
    const e = this._entry(wc);
    this.acquire(wc, ownerKey);
    let set = e.domains.get(domain);
    if (!set) {
      set = new Set();
      e.domains.set(domain, set);
    }
    const needEnable = set.size === 0;
    set.add(ownerKey);
    if (needEnable) {
      try {
        await this.send(wc, `${domain}.enable`, {}, { ownerKey, timeoutMs: 8000 });
      } catch (err) {
        set.delete(ownerKey);
        if (set.size === 0) e.domains.delete(domain);
        throw err;
      }
    }
  }

  async disableDomain(wc, ownerKey, domain) {
    const e = this.entries.get(wc);
    if (!e) return;
    const set = e.domains.get(domain);
    if (!set || !set.delete(ownerKey)) return;
    if (set.size === 0) {
      e.domains.delete(domain);
      if (wc && !wc.isDestroyed() && wc.debugger?.isAttached()) {
        try { await this.send(wc, `${domain}.disable`, {}, { ownerKey, timeoutMs: 3000 }); } catch {}
      }
    }
  }

  onMessage(wc, listenerKey, fn, onDetach = null) {
    if (!wc || wc.isDestroyed()) fail('notFound');
    const e = this._entry(wc);
    this.acquire(wc, listenerKey);
    e.listeners.set(listenerKey, fn);
    if (typeof onDetach === 'function') e.detachListeners.set(listenerKey, onDetach);
    return () => {
      e.listeners.delete(listenerKey);
      e.detachListeners.delete(listenerKey);
    };
  }

  async setEmulation(wc, ownerKey, metrics) {
    if (!wc || wc.isDestroyed()) fail('notFound');
    const e = this._entry(wc);
    this.acquire(wc, ownerKey);
    await this.send(wc, 'Emulation.setDeviceMetricsOverride', metrics, { ownerKey, timeoutMs: 8000 });
    e.emulationOwner = ownerKey;
  }

  emulationOwner(wc) {
    return this.entries.get(wc)?.emulationOwner || null;
  }

  async clearEmulationIfOwned(wc, ownerKey) {
    const e = this.entries.get(wc);
    if (!e || e.emulationOwner !== ownerKey) return false;
    e.emulationOwner = null;
    if (wc && !wc.isDestroyed() && wc.debugger?.isAttached()) {
      try {
        await this.send(wc, 'Emulation.clearDeviceMetricsOverride', {}, { ownerKey, timeoutMs: 5000 });
      } catch {}
    }
    return true;
  }

  async release(wc, ownerKey) {
    if (!wc) return;
    const e = this.entries.get(wc);
    if (!e) return;
    e.listeners.delete(ownerKey);
    e.detachListeners.delete(ownerKey);
    await this.clearEmulationIfOwned(wc, ownerKey);
    const ownedDomains = [];
    for (const [domain, set] of e.domains) {
      if (set.has(ownerKey)) ownedDomains.push(domain);
    }
    for (const domain of ownedDomains) {
      await this.disableDomain(wc, ownerKey, domain);
    }
    e.owners.delete(ownerKey);
    if (e.owners.size === 0 && e.listeners.size === 0) {
      this._detachNow(wc, e);
    }
  }

  _detachNow(wc, e) {
    this._unwire(wc, e);
    e.domains.clear();
    e.emulationOwner = null;
    try {
      if (wc && !wc.isDestroyed() && wc.debugger?.isAttached()) {
        wc.debugger.detach();
      }
    } catch {}
  }

  onClose(tabId, wc) {
    this.telemetry.delete(tabId);
    if (!wc) return;
    const e = this.entries.get(wc);
    if (!e) return;
    e.owners.clear();
    e.listeners.clear();
    e.detachListeners.clear();
    this._detachNow(wc, e);
  }

  onTelemetry(tabId, listenerKey, fn) {
    let map = this.telemetry.get(tabId);
    if (!map) {
      map = new Map();
      this.telemetry.set(tabId, map);
    }
    map.set(listenerKey, fn);
    return () => {
      const m = this.telemetry.get(tabId);
      if (!m) return;
      m.delete(listenerKey);
      if (m.size === 0) this.telemetry.delete(tabId);
    };
  }

  emitTelemetry(tabId, method, params = {}) {
    const map = this.telemetry.get(tabId);
    if (!map || map.size === 0) return;
    for (const fn of map.values()) {
      try { fn(method, params); } catch {}
    }
  }
}

module.exports = { DebuggerMux };
