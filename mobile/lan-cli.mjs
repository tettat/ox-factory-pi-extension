#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { initializeLan } from './lan-init.mjs';
import { validateLanConfig } from './lan-config.mjs';
import { readJson } from './store.mjs';
import { inspectProcessLock, inspectConnectorHealth } from './runtime-health.mjs';
async function main() {
  const [command, ...args] = process.argv.slice(2), o = {};
  const allowed = command === 'init' ? ['state', 'address', 'prefix', 'port', 'setup-port', 'transport', 'workers', 'factory', 'actor', 'name', 'password-file', 'cloudflare', 'netlify', 'openssl', 'browser-config', 'desktop-config', 'browser-instances'] : ['state'];
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || !allowed.includes(key) || !args[i + 1] || args[i + 1].startsWith('--') || Object.hasOwn(o, key)) throw Error('Expected documented --option value pairs');
    o[key] = args[i + 1];
  }
  const dir = resolve(o.state || '.pi/mobile-lan');
  if (command === 'init') {
    if (!o.address || !o.actor || !o['password-file']) throw Error('init requires --address, --actor and a private --password-file (never put passwords in arguments)');
    const raw = readFileSync(resolve(o['password-file']), 'utf8').trim();
    const password = raw.startsWith('{') ? JSON.parse(raw).password : raw;
    const result = initializeLan({ stateDir: dir, address: o.address, prefixLength: Number(o.prefix || 24), port: Number(o.port || 8443), setupPort: Number(o['setup-port'] || 8795), transport: o.transport, workersDir: resolve(o.workers || '.pi/workers'), factoryUrl: o.factory, actor: o.actor, name: o.name, password,
      entries: [['Cloudflare', o.cloudflare], ['Netlify', o.netlify]].filter(([, url]) => url).map(([name, url]) => ({ name, url })), openssl: o.openssl, browserConfig: o['browser-config'], desktopConfig: o['desktop-config'], browserInstances: o['browser-instances'] });
    console.log(JSON.stringify(result, null, 2)); return;
  }
  if (command === 'status') {
    const c = validateLanConfig(readJson(join(dir, 'lan-config.json'), null)), connector = readJson(c.connectorConfig, null);
    const health = inspectConnectorHealth(connector, inspectProcessLock(join(connector.stateDir, 'connector.lock')));
    const hub = readJson(join(dir, 'hub-health.json'), null), lock = inspectProcessLock(join(dir, 'hub.lock'));
    const listening = hub?.status === 'listening' && lock.state === 'pid-present' && lock.pid === hub.pid && Date.now() - hub.observedAt >= 0 && Date.now() - hub.observedAt < 20000;
    console.log(JSON.stringify({ origin: c.origin, setup: `http://${c.address}:${c.setupPort}`, hubListening: listening, connector: health, readyOnComputer: listening && health.healthy, phoneVerified: false }, null, 2));
    process.exitCode = listening && health.healthy ? 0 : 2; return;
  }
  throw Error('Commands: init, status. See mobile/deploy/LAN.md. No existing services are restarted.');
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
