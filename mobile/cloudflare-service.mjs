#!/usr/bin/env node
// Additive, independently supervised Cloudflare connection. Never restarts the
// factory, old connector, VNC server or employee processes.
import { spawn } from 'node:child_process';
import { constants as osConstants, setPriority } from "node:os";
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, appendFileSync } from 'node:fs';
import { lockProcess, readJson, writeJson } from './store.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const [mode = 'supervise', configArg] = process.argv.slice(2), file = resolve(configArg || '.pi/mobile-cloudflare/service-config.json');
const c = readJson(file, null); if (!c) throw Error('Cloudflare service config missing');
if (process.platform === "win32") { try { setPriority(0, osConstants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* scheduling hint, not startup requirement */ } }
const abort = new AbortController();
process.once('SIGINT', () => abort.abort()); process.once('SIGTERM', () => abort.abort());
if (mode === 'browser') {
  const { runBrowserAgent } = await import('./browser-agent.mjs');
  await runBrowserAgent({ configFile: join(c.browserState, 'config.json'), stateDir: c.browserState, instanceStateDir: c.browserInstances, connectorDir:c.connectorState, signal: abort.signal });
} else if (mode === 'desktop') {
  const { runDesktopAgent } = await import('./desktop-agent.mjs');
  await runDesktopAgent({ configFile: join(c.desktopState, 'config.json'), stateDir: c.desktopState, connectorDir:c.connectorState, signal: abort.signal });
} else if (mode === 'supervise') {
  mkdirSync(c.stateDir, { recursive: true }); const unlock = lockProcess(join(c.stateDir, 'supervisor.lock'));
  process.once('exit', unlock);
  const children = new Map(), log = (component, text) => appendFileSync(join(c.stateDir, `${component}.log`), text);
  function start(component) {
    if (abort.signal.aborted) return;
    const args = component === 'connector' ? [join(here, 'cli.mjs'), 'connector', '--config', c.connectorConfig, '--runtime-state', c.connectorState] : [fileURLToPath(import.meta.url), component, file];
    const child = spawn(process.execPath, args, { cwd: resolve(here, '..'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: component === 'connector' ? { ...process.env, OX_FACTORY_CONNECTION_PRIORITY: 'high' } : process.env });
    children.set(component, child);
    child.stdout.on('data', data => log(component, data)); child.stderr.on('data', () => log(component, 'Component reported an error; inspect health.json.\n'));
    child.on('error', () => log(component, 'Unable to launch component.\n'));
    child.once('exit', () => { if (children.get(component) === child) children.delete(component); if (!abort.signal.aborted) setTimeout(() => start(component), 10000); });
  }
  start('connector');
  if (readJson(join(c.browserState, 'config.json'), null)?.enabled) start('browser');
  if (readJson(join(c.desktopState, 'config.json'), null)?.enabled) start('desktop');
  const health = setInterval(() => {
    writeJson(join(c.stateDir, 'supervisor-health.json'), { pid: process.pid, observedAt: Date.now(), children: Object.fromEntries([...children].map(([key, child]) => [key, child.pid])) });
  }, 5000);
  await new Promise(resolve => abort.signal.addEventListener('abort', resolve, { once: true }));
  clearInterval(health); for (const child of children.values()) child.kill(); unlock();
} else throw Error('Unknown Cloudflare service mode');
