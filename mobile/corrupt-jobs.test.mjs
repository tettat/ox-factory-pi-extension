import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactoryAdapter } from './factory-adapter.mjs';
import { createJob, listJobs } from '../jobs.mjs';

test('corrupt historical jobs do not disconnect the mobile snapshot and remain untouched', async t => {
  const root = mkdtempSync(join(tmpdir(), 'mobile-corrupt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workersDir = join(root, 'workers'); mkdirSync(join(workersDir, 'jobs'), { recursive: true });
  const good = createJob(workersDir, { worker: 'employee', task: 'healthy', project: 'test' });
  const bad = join(workersDir, 'jobs', 'corrupt-history.json'); writeFileSync(bad, '');
  const adapter = createFactoryAdapter({ workersDir, stateDir: join(root, 'connector'),
    registry: () => [{ name: 'employee', backend: 'codex', status: 'idle' }],
    grants: { owner_fixture: { actor: 'Codex', role: 'owner' } } });
  const snapshot = await adapter.snapshot();
  assert.equal(snapshot.reachable, true);
  assert.equal(snapshot.workers.length, 1);
  assert.deepEqual(snapshot.jobs.map(j => j.id), [good.id]);
  assert.equal(readFileSync(bad, 'utf8'), '');
  assert.throws(() => listJobs(workersDir), e => e.code === 'ERR_JOB_CORRUPT');
});
