'use strict';
// Standalone local CJS SDK entry for trusted Connector / mobile browser-agent.
// Connects ONLY to the dedicated DPAPI-protected `connector` IPC pipe — never uses
// the employee `agent` pipe or the desktop shell `core` pipe, and never opens a TCP port.
const path = require('node:path');
const fs = require('node:fs');

const src = fs.existsSync(path.join(__dirname, 'src', 'service', 'channel.cjs'))
  ? path.join(__dirname, 'src')
  : path.join(__dirname, '..', 'src');

const { keyFor, address, connect } = require(path.join(src, 'service', 'channel.cjs'));
const profileKeyVault = require(path.join(src, 'service', 'profile-key.cjs'));

const ERROR_MAP = Object.freeze({
  mirrorBusy: 'BROWSER_BUSY',
  mirrorViewChanged: 'BROWSER_VIEW_CHANGED',
  mirrorStaleEpoch: 'STALE_PAGE_EPOCH',
  mirrorOffline: 'EMBEDDED_BROWSER_OFFLINE',
  mirrorDenied: 'BROWSER_LOCAL_GRANT_DENIED',
  noWindow: 'EMBEDDED_BROWSER_OFFLINE',
  notFound: 'BROWSER_TARGET_NOT_FOUND',
  invalid: 'INVALID_MIRROR_MESSAGE',
  denied: 'BROWSER_LOCAL_GRANT_DENIED',
  timedOut: 'BROWSER_TIMEOUT',
  busy: 'BROWSER_QUEUE_FULL'
});

function toProtocolError(err) {
  if (!err) return new Error('EMBEDDED_BROWSER_OFFLINE');
  const code = err.code || err.message;
  if (typeof code === 'string' && Object.hasOwn(ERROR_MAP, code)) {
    return new Error(ERROR_MAP[code]);
  }
  if (['ENOENT', 'ECONNREFUSED', 'EPIPE', 'ECONNRESET'].includes(err.code)) {
    return new Error('EMBEDDED_BROWSER_OFFLINE');
  }
  if (typeof err.message === 'string' && /^[A-Z_]+$/.test(err.message)) {
    return err;
  }
  return new Error('BROWSER_OPERATION_FAILED');
}

function defaultProfileDir() {
  if (!process.env.APPDATA || process.platform !== 'win32') {
    throw new Error('EMBEDDED_BROWSER_OFFLINE');
  }
  return path.join(process.env.APPDATA, 'OxFactoryDesktopPreview');
}

function createConnectorMirrorBridge(options = {}) {
  const profileDir = typeof options.profileDir === 'string' && options.profileDir
    ? path.resolve(options.profileDir)
    : null;
  const vault = options.vault || profileKeyVault;
  const reconnectMs = Number.isInteger(options.reconnectMs) && options.reconnectMs >= 200
    ? options.reconnectMs
    : 2000;

  let conn = null;
  let connecting = null;
  let reconnectTimer = null;
  let closed = false;
  const subscribers = new Set();

  function resolveProfile() {
    return profileDir || defaultProfileDir();
  }

  function scheduleReconnect() {
    if (closed || subscribers.size === 0 || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (closed || subscribers.size === 0 || conn || connecting) return;
      void ensureConnected().catch(() => scheduleReconnect());
    }, reconnectMs);
    reconnectTimer.unref?.();
  }

  async function ensureConnected() {
    if (closed) throw new Error('EMBEDDED_BROWSER_OFFLINE');
    if (conn) return conn;
    if (connecting) return connecting;
    connecting = (async () => {
      let key;
      const prof = resolveProfile();
      try {
        key = keyFor(prof, vault, 'connector', false);
      } catch (e) {
        scheduleReconnect();
        throw toProtocolError(e);
      }
      const pipeFile = address(prof, key);
      let c;
      try {
        c = await connect({
          file: pipeFile,
          key,
          onChange: msg => {
            if (msg?.type === 'mirrorDirty' && typeof msg.peer === 'string' && typeof msg.view === 'string') {
              for (const fn of subscribers) {
                try { fn({ peer: msg.peer, view: msg.view }); } catch {}
              }
            }
          },
          onClose: () => {
            if (conn === c) conn = null;
            scheduleReconnect();
          }
        });
      } catch (e) {
        scheduleReconnect();
        throw toProtocolError(e);
      }
      if (closed) {
        c.close();
        throw new Error('EMBEDDED_BROWSER_OFFLINE');
      }
      conn = c;
      return c;
    })().finally(() => {
      connecting = null;
    });
    return connecting;
  }

  return {
    async call(trustedContext, request) {
      let c;
      try {
        c = await ensureConnected();
      } catch (e) {
        throw toProtocolError(e);
      }
      try {
        return await c.call('mirror.call', { trusted: trustedContext, request });
      } catch (e) {
        throw toProtocolError(e);
      }
    },

    async release(peer, view) {
      if (closed) return { released: false };
      let c = conn;
      if (!c) {
        try { c = await ensureConnected(); } catch { return { released: false }; }
      }
      try {
        return await c.call('mirror.release', { peer, view });
      } catch {
        return { released: false };
      }
    },

    subscribe(handler) {
      if (typeof handler !== 'function') return () => {};
      subscribers.add(handler);
      if (!conn && !connecting && !closed) {
        void ensureConnected().catch(() => scheduleReconnect());
      }
      return () => {
        subscribers.delete(handler);
        if (subscribers.size === 0 && reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
      };
    },

    close() {
      closed = true;
      subscribers.clear();
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (conn) {
        try { conn.close(); } catch {}
        conn = null;
      }
    }
  };
}

module.exports = { createConnectorMirrorBridge, toProtocolError, ERROR_MAP };
