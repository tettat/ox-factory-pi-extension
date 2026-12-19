import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import { createJob, getJobListReadWarnings, listJobs, readJob, withJobListReadTolerance, writeJob } from '../jobs.mjs';
import { buildRouter } from '../web-server.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ox-web-corrupt-jobs-'));
  t.after(() => {
    // Remove only this test's freshly created, validated temporary directory.
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    assert.ok(root.includes('ox-web-corrupt-jobs-'));
    rmSync(root, { recursive: true, force: true });
  });
  const workersDir = join(root, '.pi', 'workers');
  const valid = createJob(workersDir, { worker: 'FixtureWorker', task: 'Valid task', project: 'fixture' });
  const empty = createJob(workersDir, { worker: 'FixtureWorker', task: 'Damaged fixture', project: 'fixture' });
  const malformed = createJob(workersDir, { worker: 'FixtureWorker', task: 'Malformed fixture', project: 'fixture' });
  writeFileSync(empty.jobFile, '');
  writeFileSync(malformed.jobFile, '{"unfinished":');
  return { root, workersDir, valid, empty, malformed };
}

test('Web read tolerance preserves damaged bytes and never warms execution caches', async t => {
  const f = fixture(t);
  assert.throws(() => listJobs(f.workersDir), { code: 'ERR_JOB_CORRUPT' });
  await withJobListReadTolerance(async () => {
    await Promise.resolve();
    assert.deepEqual(listJobs(f.workersDir).map(j => j.id), [f.valid.id]);
    assert.equal(getJobListReadWarnings().length, 2);
    assert.throws(() => readJob(f.empty.jobFile), { code: 'ERR_JOB_CORRUPT' });
  });
  assert.equal(getJobListReadWarnings(), undefined);
  assert.throws(() => listJobs(f.workersDir), { code: 'ERR_JOB_CORRUPT' });
  assert.equal(readFileSync(f.empty.jobFile, 'utf8'), '');
  assert.equal(readFileSync(f.malformed.jobFile, 'utf8'), '{"unfinished":');
});

test('Cached warning details survive subsequent Web requests and clear after explicit repair', t => {
  const f = fixture(t);
  for (let i = 0; i < 2; i++) withJobListReadTolerance(() => {
    listJobs(f.workersDir);
    assert.equal(getJobListReadWarnings().length, 2);
  });
  // Repair only the synthetic fixtures, using the existing atomic write path.
  writeJob(f.empty);
  writeJob(f.malformed);
  withJobListReadTolerance(() => {
    assert.equal(listJobs(f.workersDir).length, 3);
    assert.equal(getJobListReadWarnings().length, 0);
  });
  assert.equal(listJobs(f.workersDir).length, 3);
});

test('Web workers, jobs and overview remain readable with explicit corruption warnings', async t => {
  const f = fixture(t);
  const server = createServer(buildRouter({ workersDir: f.workersDir }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const endpoint of ['/api/workers', '/api/jobs', '/api/overview', '/api/workers/FixtureWorker']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${endpoint}`);
    const body = await response.json();
    assert.equal(response.status, 200, `${endpoint}: ${JSON.stringify(body.error)}`);
    assert.equal(body.dataWarnings?.corruptJobs.length, 2, endpoint);
    if (endpoint === '/api/jobs') assert.deepEqual(body.jobs.map(j => j.id), [f.valid.id]);
    if (endpoint === '/api/workers') assert.ok(body.workers.some(w => w.name === 'FixtureWorker'));
  }
  assert.equal(readFileSync(f.empty.jobFile, 'utf8'), '');
  assert.equal(readFileSync(f.malformed.jobFile, 'utf8'), '{"unfinished":');
  assert.throws(() => listJobs(f.workersDir), { code: 'ERR_JOB_CORRUPT' });
});
