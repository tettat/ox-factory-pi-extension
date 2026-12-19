import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { promoteQueuedJobToSteer } from '../queue-steer.mjs';
import { buildRouter } from '../web-server.mjs';
import { createJob, updateJob } from '../jobs.mjs';
import { createWebTalkRequest, editWebTalkRequest, claimWebTalkRequest, listWebTalkRequests, listWebTalkJobControlRequests } from '../web-talk.mjs';

function fixture() {
  const item = id => ({ job: { id, status: 'queued', task: '原消息', attachments: [{ id: 'image' }] }, options: { task: '原消息', attachments: [{ id: 'image' }] }, resolve() {} });
  const a = item('a'), b = item('b'), c = item('c'); a.job.deliveryMode = 'steer';
  const queue = [a, b, c], queues = new Map([['worker', queue]]), calls = [];
  const input = { jobId: 'c', workerId: 'worker', queues,
    readJob: j => j, updateJob: (j, patch) => ({ ...j, ...patch }),
    appendJobEvent: () => calls.push('event'), refresh: () => calls.push('refresh'),
    flush: () => calls.push('flush'), drain: () => calls.push('drain') };
  return { input, queue, c, calls };
}

test('conversion preserves job identity, original content, attachments and existing steer FIFO', () => {
  const { input, queue, c, calls } = fixture();
  const originalOptions = c.options, resolve = c.resolve;
  assert.equal(promoteQueuedJobToSteer(input).status, 'steer-requested');
  assert.deepEqual(queue.map(x => x.job.id), ['a', 'c', 'b']);
  assert.strictEqual(queue[1], c); assert.strictEqual(c.options, originalOptions); assert.strictEqual(c.resolve, resolve);
  assert.equal(c.options.task, '原消息'); assert.deepEqual(c.options.attachments, [{ id: 'image' }]);
  assert.equal(c.options.deliveryMode, 'steer'); assert.equal(c.job.deliveryMode, 'steer');
  assert.deepEqual(calls, ['event', 'refresh', 'flush', 'drain']);
});
test('duplicate conversion does not schedule a second delivery', () => {
  const { input, calls } = fixture(); promoteQueuedJobToSteer(input); calls.length = 0;
  assert.equal(promoteQueuedJobToSteer(input).status, 'already-steer'); assert.deepEqual(calls, []);
});
test('running, cancelled or removed jobs cannot be converted or cancelled by this operation', () => {
  for (const status of ['running', 'aborted', 'done']) {
    const { input, c, calls } = fixture(); c.job.status = status;
    assert.throws(() => promoteQueuedJobToSteer(input), /不在排队/); assert.deepEqual(calls, []);
  }
  const { input, queue } = fixture(); queue.pop();
  assert.throws(() => promoteQueuedJobToSteer(input), /没有重复发送/);
});
test('failed persistence leaves queue order and options untouched', () => {
  const { input, queue, c, calls } = fixture(); input.updateJob = () => { throw Error('disk full'); };
  assert.throws(() => promoteQueuedJobToSteer(input), /disk full/);
  assert.deepEqual(queue.map(x => x.job.id), ['a', 'b', 'c']); assert.equal(c.options.deliveryMode, undefined); assert.deepEqual(calls, []);
});
test('a flush that immediately consumes the converted job keeps its existing resolver', () => {
  const { input, queue, c } = fixture(); const resolve = c.resolve; let consumed;
  input.flush = () => { consumed = queue.splice(queue.indexOf(c), 1)[0]; };
  promoteQueuedJobToSteer(input); assert.strictEqual(consumed, c); assert.strictEqual(consumed.resolve, resolve);
  assert.equal(queue.includes(c), false);
});
test('pending mode-only edits preserve text/images and the claim sees the latest mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-steer-pending-'));
  try {
    const request = createWebTalkRequest(dir, { worker: 'worker', message: '原文', attachments: [{ id: 'image' }], mode: 'queue' });
    const edited = editWebTalkRequest(dir, { requestId: request.id, mode: 'steer' });
    assert.equal(edited.message, '原文'); assert.deepEqual(edited.attachments, [{ id: 'image' }]);
    assert.equal(claimWebTalkRequest(dir, { requestId: request.id }).mode, 'steer');
    assert.throws(() => editWebTalkRequest(dir, { requestId: request.id, mode: 'queue' }), /not pending/);
    assert.equal(listWebTalkRequests(dir).length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('HTTP conversion is gated on loaded queue owner; queues one control without resending task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-steer-http-'));
  const server = createServer(buildRouter({ workersDir: dir }));
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const job = createJob(dir, { worker: 'worker', kind: 'talk', task: '原文' }); updateJob(job, { status: 'queued' });
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = () => fetch(`${base}/api/jobs/${job.id}/steer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal((await post()).status, 503); assert.equal(listWebTalkJobControlRequests(dir).length, 0);
    writeFileSync(join(dir, 'queue-steer-runtime.json'), JSON.stringify({ pid: process.pid, supported: true }));
    const response = await post(); assert.equal(response.status, 202);
    assert.equal((await response.json()).control.action, 'steer'); assert.equal(listWebTalkJobControlRequests(dir).length, 1);
    assert.equal(listWebTalkRequests(dir).length, 0);
    updateJob(job, { status: 'running' }); assert.equal((await post()).status, 409);
  } finally { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); }
});
