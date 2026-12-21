#!/usr/bin/env node
// Secret-free, allowlisted release builder. Never publish the workspace root.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareNetlify } from './netlify.mjs';
const here = dirname(fileURLToPath(import.meta.url));
export function prepareCloudflare({ output, origin, name, accountId }) {
  if (!/^[a-z][a-z0-9-]{2,62}$/.test(name) || !/^[a-f0-9]{32}$/.test(accountId)) throw Error('Invalid deployment identity');
  const result = prepareNetlify({ output, hubOrigin: origin, browserRelay: origin }), dir = result.output;
  const index = join(dir, 'public/index.html');
  writeFileSync(index, readFileSync(index, 'utf8').replace('<head>', '<head><meta name="ox-realtime" content="smart-v1"><meta name="ox-login" content="password"><meta name="ox-max-image-mib" content="50"><meta name="ox-inline-image-mib" content="2">'));
  mkdirSync(join(dir, 'runtime/cloudflare'), { recursive: true }); mkdirSync(join(dir, 'runtime/web'), { recursive: true });
  const files = ['cloudflare/worker.mjs', 'cloudflare/smart-socket.mjs','snapshot-wire.mjs', 'cloudflare/push-unavailable.mjs', 'cloudflare-runtime.mjs', 'cloudflare-storage.mjs', 'image-retention.mjs', 'hub.mjs', 'web-assets.mjs', 'protocol.mjs', 'store.mjs', 'push.mjs', 'password.mjs', 'netlify-proxy.mjs', 'device-directory.mjs','device-tools.mjs','phone-control.mjs','embedded-mirror.mjs','mobile-diagnostics-wire.mjs', 'device-trust.mjs', 'browser-auth.mjs', 'desktop-auth.mjs', 'browser-relay-core.mjs', 'browser-protocol.mjs', 'desktop-relay-core.mjs', 'web/attention.js', 'web/image-limits.js'];
  for (const file of files) copyFileSync(join(here, file), join(dir, 'runtime', file));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  const config = { name, account_id: accountId, main: 'runtime/cloudflare/worker.mjs', compatibility_date: '2026-10-01', compatibility_flags: ['nodejs_compat', 'enable_nodejs_http_server_modules'],
    workers_dev: true, preview_urls: false, vars: { ORIGIN: origin }, assets: { directory: './public', binding: 'ASSETS', run_worker_first: true }, alias: { 'web-push': './runtime/cloudflare/push-unavailable.mjs' },
    // Workers does not expose Node's import.meta.url. The Hub's filesystem UI
    // path is unreachable here: static requests are served by ASSETS instead.
    define: { 'import.meta.url': JSON.stringify('file:///runtime/worker.mjs') },
    durable_objects: { bindings: [{ name: 'HUB', class_name: 'MobileHub' }, { name: 'BROWSER_ROOMS', class_name: 'MobileBrowserRelay' }, { name: 'DESKTOP_ROOMS', class_name: 'MobileDesktopRelay' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['MobileHub', 'MobileBrowserRelay', 'MobileDesktopRelay'] }], observability: { enabled: false } };
  writeFileSync(join(dir, 'wrangler.json'), JSON.stringify(config, null, 2));
  const manifest = { mode: 'cloudflare-durable-hub', origin, name, runtimeFiles: files, publicFiles: result.publicFiles, credentialsIncluded: false, stateIncluded: false, createdAt: new Date().toISOString() };
  writeFileSync(join(dir, 'deployment.json'), JSON.stringify(manifest, null, 2)); return manifest;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [output, origin, name, accountId] = process.argv.slice(2);
  console.log(JSON.stringify(prepareCloudflare({ output, origin, name, accountId })));
}
