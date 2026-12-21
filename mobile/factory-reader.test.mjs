import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFactoryReader } from './factory-reader.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ox-factory-reader-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = { version: 2, pid: process.pid, ownerInstanceId: 'uk_' + process.pid + '_decafbad', port: 39999 };
  const file = join(dir, 'unified-kernel-endpoint.json');
  const save = patch => writeFileSync(file, JSON.stringify({ ...marker, ...patch }));
  const calls = [], state = { proof: marker.ownerInstanceId, denied: false };
  const reader = createFactoryReader({ workersDir: dir, factoryFetch: async (url, options) => {
    assert.equal(options.redirect, 'error'); assert.deepEqual(options.headers,
      url.port===String(marker.port) && url.pathname==='/api/workers' ? {'x-ox-roster':'live-only'} : undefined);
    calls.push(url.port + url.pathname);
    const kernel = url.port === String(marker.port);
    return { ok: !(kernel && state.denied && url.pathname !== '/api/health'), json: async () =>
      url.pathname === '/api/health' ? { service: kernel ? 'ox-factory-unified-kernel' : 'ox-factory-web-dashboard', ownerInstanceId: state.proof }
      : { workers: [kernel ? 'new' : 'legacy'] } };
  } });
  return { reader, calls, save, state, marker, file };
}
test('both endpoints healthy: same Connector upgrades on registration, checks the owner and only uses the kernel', async t => {
  const { reader, calls, save, state, marker, file } = fixture(t);
  assert.equal((await reader.read('/api/workers')).source, 'legacy-web');
  save({}); calls.length = 0;
  const r = await reader.read('/api/workers');
  assert.deepEqual(r, { source: 'unified-kernel', value: { workers: ['new'] } });
  assert.deepEqual(calls, ['39999/api/health', '39999/api/workers']);
  calls.length = 0; state.denied = true;
  await assert.rejects(reader.read('/api/projects/private'), { code: 'FACTORY_UNAVAILABLE' });
  assert.deepEqual(calls, ['39999/api/health', '39999/api/projects/private']);
  calls.length = 0; state.denied = false; state.proof = marker.ownerInstanceId.replace('decafbad', '00000000');
  assert.equal((await reader.read('/api/project-doc?project=p')).source, 'legacy-web');
  assert.deepEqual(calls, ['39999/api/health', '8787/api/project-doc']);
  rmSync(file);
  assert.equal((await reader.read('/api/workers')).source, 'legacy-web');
});
test('invalid marker is not contacted; no remote paths, credentials or unlisted endpoints', async t => {
  const { reader, calls, save } = fixture(t);
  save({ pid: -1 });
  assert.equal((await reader.read('/api/workers')).source, 'legacy-web');
  assert.deepEqual(calls.splice(0), ['8787/api/workers']);
  for (const path of ['//example.invalid/api/workers', '/talk', '/api/private', 'http://127.0.0.1:8787/api/workers']) {
    await assert.rejects(reader.read(path), { code: 'FACTORY_UNAVAILABLE' });
  }
  assert.deepEqual(calls, []);
});
