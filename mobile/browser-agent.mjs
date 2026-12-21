import {relayGate} from './smart-link.mjs';
import WebSocket from 'ws';
import { readJson, writeJson, lockProcess } from './store.mjs';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { validateHubUrl } from './connector.mjs';
import { createBrowserDriver } from './browser-cdp.mjs';
import { BROWSER_PROTOCOL } from './browser-protocol.mjs';
import {MIRROR, mirrorDriver} from './embedded-mirror.mjs';
import {companionBridge} from './embedded-sdk.mjs';
export function readInstances(dir) {
  let files; try { files = readdirSync(join(dir, 'instances')); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return files.filter(f => /^[A-Za-z0-9_-]{1,100}\.json$/.test(f)).slice(0, 20).map(f => readJson(join(dir, 'instances', f))).filter(i => i?.id && i?.endpoint && i?.name);
}
export async function runBrowserAgent({ configFile, stateDir, instanceStateDir = stateDir, connectorDir, signal, onStatus = () => {}, mirrorBridge = companionBridge() }) {
  const gate=relayGate(connectorDir,'browser');
  const unlock = lockProcess(join(stateDir, 'agent.lock'));
  const status = value => { writeJson(join(stateDir, 'health.json'), { pid: process.pid, status: value, observedAt: Date.now() }); onStatus(value); };
  const config = () => readJson(configFile, null);
  let socket, driver, delay = 1000;
  try {
    while (!signal?.aborted) {
      if(!await gate.wait(signal,status))break;
      try {
        const local = config(); if (!local?.enabled || !local.connectorConfig) throw Error('BROWSER_NOT_ENABLED');
        const c = readJson(local.connectorConfig, null); validateHubUrl(c.hub, c.allowInsecureLoopback, c.allowInsecureLanOrigin);
        const response = await fetch(c.hub + '/connector/browser-ticket', { method: 'POST', headers: { authorization: 'Bearer ' + c.credential, 'content-type': 'application/json' }, body: '{}', redirect: 'error', signal: AbortSignal.timeout(12000) });
        if (!response.ok) throw Error('BROWSER_HUB_AUTH_FAILED');
        const ticket = await response.json(), relay = new URL(ticket.relay);
        validateHubUrl(relay.origin, c.allowInsecureLoopback, c.allowInsecureLanOrigin);
        relay.protocol = relay.protocol === 'https:' ? 'wss:' : 'ws:'; relay.pathname = '/connect';
        const grant = principal => {
          const l = config(), cc = readJson(l.connectorConfig, null);
          if (!l.enabled || !cc?.grants?.[principal] || cc.grants[principal].revoked) return null;
          return cc.grants[principal].role === 'viewer' && l.grants?.[principal] === 'control' ? 'view' : l.grants?.[principal];
        };
        const chrome=createBrowserDriver({instances:()=>readInstances(instanceStateDir),grant});
        const mirror=mirrorDriver({bridge:mirrorBridge,grant});
        driver={
          execute:(peer,p,r,m)=>(MIRROR.has(m?.action)?mirror:chrome).execute(peer,p,r,m),
          release:peer=>Promise.allSettled([chrome.release(peer),mirror.release(peer)]),
          close:()=>Promise.allSettled([chrome.close(),mirror.close()])
        };
        const seen = new Set(), peers = new Set(); let queue = Promise.resolve(), count = 0, lastMessage = Date.now(), ready = false;
        socket = new WebSocket(relay, [BROWSER_PROTOCOL, 't.' + ticket.ticket], { maxPayload: 64000, handshakeTimeout: 15000 });
        const currentSocket = socket, currentDriver = driver;
        await new Promise(resolve => {
          const unsub=mirrorBridge?.subscribe?.(({peer,view})=>{
            if(peers.has(peer)&&typeof view==='string'&&currentSocket.readyState===1)currentSocket.send(JSON.stringify({type:'mirrorDirty',peer,view}));
          });
          const end = () => { unsub?.(); clearInterval(heartbeat); signal?.removeEventListener('abort', abort); resolve(); };
          const abort = () => socket.close(1000, '本机已停用'); signal?.addEventListener('abort', abort, { once: true });
          const heartbeat = setInterval(() => {
            if(peers.size)gate.touch();else if(!gate.awake()){currentSocket.close(1000,'idle');return;}
            if (Date.now() - lastMessage > 30000) { status('reconnecting'); currentSocket.terminate(); return; }
            if (currentSocket.readyState === 1) { currentSocket.send('{"type":"ping"}'); if (ready) status('connected'); }
          }, 10000);
          socket.on('open', () => { delay = 1000; status('authorizing'); });
          socket.on('error', () => { status('reconnecting'); }); socket.once('close', end);
          socket.on('message', bytes => {
            let m; try { m = JSON.parse(bytes); } catch { return; }
            lastMessage = Date.now();
            if (m.type === 'ready') { ready = true; status('connected'); console.log('[browser-agent] ready'); return; }
            if (m.type === 'peer') { gate.touch();peers.add(m.peer); console.log('[browser-agent] peer', m.role, m.principalId); return; }
            if (m.type === 'leave') { gate.touch();peers.delete(m.peer); void currentDriver.release(m.peer); return; }
            if (m.type !== 'command') return;
            const respond = result => { if (currentSocket.readyState === 1) currentSocket.send(JSON.stringify({ type: 'reply', peer: m.peer, id: m.request?.id, ...result })); };
            const id = m.peer + ':' + m.request?.id;
            if (seen.has(id) || count >= 4) { respond({ ok: false, error: 'BROWSER_BUSY' }); return; }
            seen.add(id); if (seen.size > 400) seen.delete(seen.values().next().value); count++;
            queue = queue.then(async () => {
              try {
                if (!peers.has(m.peer) || currentSocket.readyState !== 1) return;
                const data = await currentDriver.execute(m.peer, m.principalId, m.role, m.request);
                console.log('[browser-agent] ok', m.request?.action);
                respond({ ok: true, data });
              } catch (e) {
                const code = /^[A-Z_]+$/.test(e?.message || '') ? e.message : 'BROWSER_OPERATION_FAILED';
                console.log('[browser-agent] err', m.request?.action, code, e?.message || '');
                respond({ ok: false, error: code });
              } finally { count--; }
            });
          });
        });
      } catch { status('reconnecting'); }
      finally { await driver?.close(); socket?.close(); }
      if (signal?.aborted) break;
      if(!gate.awake()){delay=1000;continue;}
      await new Promise(resolve => { const timer = setTimeout(done, delay); function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); } signal?.addEventListener('abort', done, { once: true }); });
      delay = Math.min(delay * 2, 30000);
    }
  } finally { try{await mirrorBridge?.close?.()}finally{status('stopped'); unlock();} }
}
