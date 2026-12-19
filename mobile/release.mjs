#!/usr/bin/env node
// Explicit source allowlist: no .pi, credentials, logs, screenshots or user files.
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, realpathSync, readdirSync } from 'node:fs';
import { resolve, dirname, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { WEB_ASSETS } from './web-assets.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, process.argv[2] || 'output/mobile-release');
if (!output.startsWith(join(root, 'output') + '\\') && !output.startsWith(join(root, 'output') + '/')) throw new Error('Release destination must be a new directory under workspace/output');
if (existsSync(output)) throw new Error('Release directory already exists; choose a fresh versioned path');
const files = new Set();
function add(path) {
  const absolute = resolve(root, path), canonical = realpathSync(absolute);
  if (!canonical.startsWith(root + '\\') && !canonical.startsWith(root + '/')) throw new Error('Source escapes workspace');
  if (files.has(path)) return; files.add(path);
  if (!path.endsWith('.mjs')) return;
  const source = readFileSync(absolute, 'utf8');
  for (const [, specifier] of source.matchAll(/\b(?:from\s*|import\s*)['"](\.[^'"]+)['"]/g)) {
    const dep = relative(root, resolve(dirname(absolute), specifier)).replaceAll('\\', '/');
    if (!['mobile/web/attention.js', 'mobile/web/image-limits.js'].includes(dep) && (!dep.endsWith('.mjs') || !/^mobile\//.test(dep) && !/^[a-z][a-z0-9-]*\.mjs$/.test(dep))) throw new Error('Unexpected runtime dependency');
    add(dep);
  }
}
for (const name of ['browser-cli.mjs', 'browser-relay-node.mjs', 'browser-relay/worker.mjs', 'browser-relay/wrangler.toml', 'cli.mjs', 'factory-adapter.mjs', 'release.mjs', 'netlify.mjs', 'netlify-hub.mjs', 'netlify-runtime.mjs', 'package.json', 'package-lock.json', 'README.md', 'ATTENTION.md', 'IMAGES.md', 'SECURITY.md', 'NETLIFY.md']) add('mobile/' + name);
for (const asset of WEB_ASSETS) add('mobile/web/' + asset);
for (const directory of ['deploy']) for (const entry of readdirSync(join(root, 'mobile', directory), { withFileTypes: true })) {
  if (!entry.isFile()) throw new Error('Unexpected asset directory or symlink');
  add(`mobile/${directory}/${entry.name}`);
}
const manifest = [];
for (const path of [...files].sort()) {
  const destination = join(output, path); mkdirSync(dirname(destination), { recursive: true }); copyFileSync(join(root, path), destination);
  const bytes = readFileSync(destination); manifest.push({ path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
}
writeFileSync(join(output, 'MANIFEST.json'), JSON.stringify({ version: JSON.parse(readFileSync(join(root, 'mobile/package.json'), 'utf8')).version, createdAt: new Date().toISOString(), factoryInstalledSeparately: true, files: manifest }, null, 2));
console.log(JSON.stringify({ output, files: manifest.length, bytes: manifest.reduce((sum, f) => sum + f.size, 0), runtimeDirectoriesIncluded: false }));
