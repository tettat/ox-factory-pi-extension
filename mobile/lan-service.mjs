#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync, appendFileSync, existsSync, statSync, renameSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces, constants as osConstants, setPriority } from 'node:os';
import { readJson, writeJson, lockProcess } from './store.mjs';
import { validateLanConfig } from './lan-config.mjs';
const here = dirname(fileURLToPath(import.meta.url));
async function main() {
  const [mode, fileArg] = process.argv.slice(2), file = resolve(fileArg || '.pi/mobile-lan/lan-config.json');
  const c = validateLanConfig(readJson(file, null)), abort = new AbortController();
  if (!c.stateDir || !c.connectorConfig) throw Error('LAN runtime paths missing');
  if (process.platform === "win32") { try { setPriority(0, mode === 'hub' ? osConstants.priority.PRIORITY_HIGH : osConstants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* scheduling hint, not startup requirement */ } }
  process.once('SIGINT', () => abort.abort()); process.once('SIGTERM', () => abort.abort());
  const untilAbort = () => abort.signal.aborted ? Promise.resolve() : new Promise(r => abort.signal.addEventListener('abort', r, { once: true }));
  if (mode === 'hub') {
    if (!Object.values(networkInterfaces()).flat().some(n => n?.address === c.address && !n.internal)) throw Error('LAN_ADDRESS_CHANGED');
    const unlock = lockProcess(join(c.stateDir, 'hub.lock')); process.once('exit', unlock);
    const { createLanServers } = await import('./lan-server.mjs');
    const tls = c.transport === 'http' ? {} : { key: readFileSync(join(c.stateDir, 'tls/server-key.pem')), cert: readFileSync(join(c.stateDir, 'tls/server.pem')), ca: readFileSync(join(c.stateDir, 'tls/root-ca.pem')) };
    const servers = createLanServers({ config: c, stateFile: join(c.stateDir, 'hub-state.json'), ...tls });
    const health = status => writeJson(join(c.stateDir, 'hub-health.json'), { pid: process.pid, status, observedAt: Date.now() });
    let timer;
    try {
      for (const [server, port] of [[servers.server, c.port], [servers.setup, c.setupPort]]) {
        await new Promise((r, fail) => { server.once('error', fail); server.listen(port, c.address, r); });
        server.on('error', () => abort.abort());
      }
      health('listening'); timer = setInterval(() => health('listening'), 5000);
      await untilAbort();
    } finally { clearInterval(timer); health('stopped'); await servers.close(); unlock(); }
  } else if (mode === 'browser') {
    const { runBrowserAgent } = await import('./browser-agent.mjs');
    await runBrowserAgent({ configFile: join(c.stateDir, 'browser/config.json'), stateDir: join(c.stateDir, 'browser'), instanceStateDir: c.browserInstances, signal: abort.signal });
  } else if (mode === 'desktop') {
    const { runDesktopAgent } = await import('./desktop-agent.mjs');
    await runDesktopAgent({ configFile: join(c.stateDir, 'desktop/config.json'), stateDir: join(c.stateDir, 'desktop'), signal: abort.signal });
  } else if (mode === 'supervise') {
    const unlock = lockProcess(join(c.stateDir, 'supervisor.lock')); process.once('exit', unlock);
    const children = new Map(), retries = new Set();
    const log = (component, data) => {
      const path = join(c.stateDir, component + '.log');
      if (existsSync(path) && statSync(path).size > 1024 * 1024) renameSync(path, path + '.previous');
      appendFileSync(path, data, { mode: 0o600 });
    };
    function start(component) {
      if (abort.signal.aborted) return;
      const args = component === 'connector' ? [join(here, 'cli.mjs'), 'connector', '--config', c.connectorConfig] : [fileURLToPath(import.meta.url), component, file];
      // This service alone trusts its own private CA. Never disable verification
      // or alter a process/global machine trust setting belonging to the factory.
      const child = spawn(process.execPath, args, { cwd: resolve(here, '..'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(component === 'connector' ? { OX_FACTORY_CONNECTION_PRIORITY: 'high' } : {}), ...(c.transport === 'http' ? {} : { NODE_EXTRA_CA_CERTS: join(c.stateDir, 'tls/root-ca.pem') }) } });
      children.set(component, child);
      child.stdout.on('data', data => log(component, data));
      child.stderr.on('data', () => log(component, 'Component reported an error; check configuration and health.\n'));
      let ended = false;
      function restart() {
        if (ended) return; ended = true;
        if (children.get(component) === child) children.delete(component);
        if (!abort.signal.aborted) { const timer = setTimeout(() => { retries.delete(timer); start(component); }, 10000); retries.add(timer); }
      }
      child.once('error', restart); child.once('exit', restart);
    }
    start('hub'); start('connector');
    for (const component of ['browser', 'desktop']) if (readJson(join(c.stateDir, component, 'config.json'), null)?.enabled) start(component);
    const timer = setInterval(() => writeJson(join(c.stateDir, 'supervisor-health.json'), { pid: process.pid, observedAt: Date.now(), children: Object.fromEntries([...children].map(([k, v]) => [k, v.pid])) }), 5000);
    await untilAbort(); clearInterval(timer); for (const t of retries) clearTimeout(t);
    for (const child of children.values()) child.kill(); unlock();
  } else throw Error('Use supervise, hub, browser or desktop');
}
main().catch(e => { console.error(/^[A-Z_]+$/.test(e.message) ? e.message : 'LAN_SERVICE_FAILED'); process.exitCode = 1; });
