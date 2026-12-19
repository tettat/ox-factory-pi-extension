import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import {
  createJob, getJobListReadWarnings, listHealthyJobs, listJobs, readJob,
  recordJobHeartbeat, recoverOpenJobsOnStartup, updateJob, withJobListReadTolerance,
} from '../jobs.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ox-dispatch-corrupt-jobs-'));
  t.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    assert.ok(root.includes('ox-dispatch-corrupt-jobs-'));
    rmSync(root, { recursive: true, force: true });
  });
  const workersDir = join(root, 'workers');
  const empty = createJob(workersDir, { worker: 'OtherWorker', task: 'Damaged fixture' });
  const malformed = createJob(workersDir, { worker: 'OtherWorker', task: 'Malformed fixture' });
  writeFileSync(empty.jobFile, '');
  writeFileSync(malformed.jobFile, '{"unfinished":');
  return { workersDir, empty, malformed };
}

test('healthy job enumeration permits unrelated worker messages without concealing damaged selected jobs', t => {
  const f = fixture(t);
  const prior = createJob(f.workersDir, { worker: 'TargetWorker', task: 'Prior interrupted work' });
  updateJob(prior, { status: 'failed', error: 'interrupted' });
  assert.deepEqual(listHealthyJobs(f.workersDir, { worker: 'TargetWorker' }).map(j => j.id), [prior.id]);
  assert.equal(listHealthyJobs(f.workersDir, { worker: 'TargetWorker', status: 'running' }).length, 0);
  const next = createJob(f.workersDir, { worker: 'TargetWorker', task: 'Continue work' });
  updateJob(next, { status: 'running' });
  assert.deepEqual(listHealthyJobs(f.workersDir, { worker: 'TargetWorker', status: 'running' }).map(j => j.id), [next.id]);
  withJobListReadTolerance(() => {
    listHealthyJobs(f.workersDir);
    assert.equal(getJobListReadWarnings().length, 2);
  });
  assert.throws(() => listJobs(f.workersDir), { code: 'ERR_JOB_CORRUPT' });
  assert.throws(() => readJob(f.empty.jobFile), { code: 'ERR_JOB_CORRUPT' });
  assert.throws(() => updateJob(f.malformed.jobFile, { status: 'done' }), { code: 'ERR_JOB_CORRUPT' });
  assert.equal(readFileSync(f.empty.jobFile, 'utf8'), '');
  assert.equal(readFileSync(f.malformed.jobFile, 'utf8'), '{"unfinished":');
});

test('startup recovers healthy jobs and reports corrupt records without changing their bytes', t => {
  const f = fixture(t);
  const fresh = createJob(f.workersDir, { worker: 'FreshWorker', task: 'Still active' });
  const expired = createJob(f.workersDir, { worker: 'OldWorker', task: 'Old abandoned work' });
  updateJob(fresh, { status: 'running' });
  recordJobHeartbeat(fresh, { now: new Date('2026-10-08T10:00:00Z'), ownerPid: process.pid });
  const recovery = recoverOpenJobsOnStartup(f.workersDir, 'Previous process exited', {
    now: new Date('2026-10-08T10:00:10Z'), heartbeatTimeoutMs: 30000,
  });
  assert.equal(recovery.recovered, 1);
  assert.equal(recovery.stale, 1);
  assert.deepEqual(recovery.corruptJobs.map(w => w.jobId).sort(), [f.empty.id, f.malformed.id].sort());
  assert.equal(readJob(fresh.jobFile).status, 'orphan-running');
  assert.equal(readJob(expired.jobFile).status, 'stale');
  assert.equal(readFileSync(f.empty.jobFile, 'utf8'), '');
  assert.equal(readFileSync(f.malformed.jobFile, 'utf8'), '{"unfinished":');
});
