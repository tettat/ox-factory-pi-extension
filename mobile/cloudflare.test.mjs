import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareCloudflare } from './cloudflare.mjs';
import { WEB_ASSETS } from './web-assets.mjs';

const allowed = resolve(dirname(fileURLToPath(import.meta.url)), '../output');
function fixture(t) {
  mkdirSync(allowed, { recursive: true });
  const root = mkdtempSync(join(allowed, 'cloudflare-package-test-'));
  t.after(() => { assert.ok(resolve(root).startsWith(allowed + sep + 'cloudflare-package-test-')); rmSync(root, { recursive: true, force: true }); });
  return { output: join(root, 'release'), origin: 'https://factory.example.com', name: 'factory-test', accountId: 'a'.repeat(32) };
}
test('CF release has a static allowlist, same-origin Hub and separate relay DOs', t => {
  const opts = fixture(t), report = prepareCloudflare(opts);
  assert.equal(report.credentialsIncluded, false); assert.equal(report.stateIncluded, false);
  const walk = root => readdirSync(root, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(root, e.name)).map(f => e.name + '/' + f) : [e.name]);
  assert.deepEqual(walk(join(opts.output, 'public')).sort(), [...WEB_ASSETS, '_headers'].sort());
  assert.deepEqual(walk(join(opts.output, 'runtime')).sort(), [...report.runtimeFiles].sort());
  assert.equal(existsSync(join(opts.output, '.pi')), false);
  const cfg = JSON.parse(readFileSync(join(opts.output, 'wrangler.json'), 'utf8'));
  assert.equal(cfg.assets.directory, './public'); assert.equal(cfg.assets.run_worker_first, true);
  assert.deepEqual(cfg.vars, { ORIGIN: opts.origin }); assert.equal(cfg.preview_urls, false);
  assert.equal(cfg.durable_objects.bindings.length, 3); assert.equal(cfg.migrations[0].new_sqlite_classes.length, 3);
  assert.ok(cfg.compatibility_flags.includes('nodejs_compat')); assert.ok(cfg.compatibility_flags.includes('enable_nodejs_http_server_modules'));
  assert.equal(cfg.define['import.meta.url'], '"file:///runtime/worker.mjs"');
  assert.equal(cfg.alias['web-push'], './runtime/cloudflare/push-unavailable.mjs');
  const html = readFileSync(join(opts.output, 'public/index.html'), 'utf8');
  assert.match(html, /name="ox-login" content="password"/); assert.match(html, /name="ox-max-image-mib" content="50"/);
  assert.doesNotMatch(html, /name="ox-backend" content="pending"/);
  assert.match(readFileSync(join(opts.output, 'public/_headers'), 'utf8'), /wss:\/\/factory.example.com/);
  assert.throws(() => prepareCloudflare(opts), /already exists/);
});
test('CF builder refuses invalid identity/origin without producing a release', t => {
  const opts = fixture(t);
  for (const invalid of [{ name: '../bad' }, { accountId: 'secret' }, { origin: 'http://factory.example.com' }, { origin: 'https://secret@factory.example.com' }]) {
    assert.throws(() => prepareCloudflare({ ...opts, ...invalid })); assert.equal(existsSync(opts.output), false);
  }
});
