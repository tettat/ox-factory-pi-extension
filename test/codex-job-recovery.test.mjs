import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planActiveCodexJobRecovery, takeReadyCodexSteers } from '../codex-job-recovery.mjs';
import { CodexAppServerClient, runCodexWorkerStreaming } from '../codex-backend.mjs';
import { createJob, readJob, updateJob, recoverOpenJobsOnStartup } from '../jobs.mjs';

const firstId = '01a11c0e-865d-7f43-ade7-ae65b9e63d8d';
const steerId = '01a11c46-64f7-7562-acfb-304cbef3b64b';
const time = id => new Date(Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16)).toISOString();
const worker = { id: 'Worker', backend: 'codex', codexThreadId: 'thread-1' };
const input = (id, text) => ({ type: 'userMessage', id, content: [{ type: 'text', text }] });
const primary = { id: 'primary', worker: worker.id, task: 'Original task', createdAt: time(firstId),
  deliveryMode: 'message', status: 'stale', error: 'previous Pi process exited before this in-process job completed' };
const delivered = { id: 'delivered', worker: worker.id, task: 'First steer', createdAt: new Date(Date.parse(time(steerId)) - 240000).toISOString(), deliveryMode: 'steer', status: 'running' };
const queued = { id: 'queued', worker: worker.id, task: 'Second steer', createdAt: time(steerId), deliveryMode: 'steer', status: 'queued' };
const thread = { id: worker.codexThreadId, status: { type: 'active' }, turns: [{ id: 'active-turn', status: 'inProgress', items: [input(firstId, 'Task: Original task'), input(steerId, 'First steer')] }] };

test('restart reattaches the original run and separates accepted input from an undelivered steer', () => {
  const plan = planActiveCodexJobRecovery(worker, thread, [primary, delivered, queued]);
  assert.equal(plan.job.id, 'primary');
  assert.deepEqual(plan.deliveredSteers.map(j => j.id), ['delivered']);
  assert.deepEqual(plan.queued.map(j => j.id), ['queued']);
  assert.equal(planActiveCodexJobRecovery(worker, { ...thread, status: { type: 'idle' } }, [primary]), null);
  assert.equal(planActiveCodexJobRecovery(worker, thread, [{ ...primary, status: 'aborted' }]), null);
  assert.equal(planActiveCodexJobRecovery(worker, thread, [primary, { ...primary, id: 'ambiguous' }]), null);
  assert.equal(planActiveCodexJobRecovery(worker, thread, [{ ...primary, createdAt: '2026-10-01T00:00:00Z' }]), null);
});

test('a steer waiting during connection setup is drained when the active turn becomes known; normal queue stays ordered', () => {
  const queue = [{ job: { id: 'q1', deliveryMode: 'queue' } }, { job: { id: 's1', deliveryMode: 'steer' } }, { job: { id: 's2', deliveryMode: 'steer' } }, { job: { id: 'q2', deliveryMode: 'queue' } }];
  assert.deepEqual(takeReadyCodexSteers(queue, false), []);
  assert.equal(queue.length, 4);
  assert.deepEqual(takeReadyCodexSteers(queue, true).map(i => i.job.id), ['s1', 's2']);
  assert.deepEqual(queue.map(i => i.job.id), ['q1', 'q2']);
});

test('startup does not mark verified active or recoverable queued jobs stale', t => {
  const root = mkdtempSync(join(tmpdir(), 'ox-codex-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const active = createJob(root, { worker: 'Worker', task: 'Active' });
  const pending = createJob(root, { worker: 'Worker', task: 'Pending' });
  const orphan = createJob(root, { worker: 'Other', task: 'Abandoned' });
  updateJob(active, { status: 'running', ownerPid: 99999999 });
  recoverOpenJobsOnStartup(root, 'old process exited', { preserveJobIds: [active.id, pending.id] });
  assert.equal(readJob(active).status, 'running');
  assert.equal(readJob(pending).status, 'queued');
  assert.equal(readJob(orphan).status, 'stale');
});

test('reattachment subscribes without turn/start or repeated input and observes completion even during resume', async t => {
  const originalSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.WebSocket = originalSocket; globalThis.fetch = originalFetch; });
  const requests = [];
  class Socket {
    static OPEN = 1;
    constructor() { this.readyState = 1; queueMicrotask(() => this.onopen?.()); }
    send(raw) {
      const message = JSON.parse(raw);
      if (!message.id) return;
      requests.push(message);
      const result = message.method === 'thread/resume'
        ? { thread: { id: 'thread-1', turns: [{ id: 'active-turn', status: 'completed', items: [{ type: 'agentMessage', text: 'Already produced output' }, { type: 'agentMessage', text: '\nFinal result produced during reconnection' }] }] } } : {};
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: message.id, result }) }));
    }
    close() { this.readyState = 3; }
  }
  globalThis.WebSocket = Socket;
  globalThis.fetch = async () => ({ ok: true });
  const events = [];
  const deadline = new AbortController();
  const result = await runCodexWorkerStreaming({ worker: { ...worker, codexServerUrl: 'ws://127.0.0.1:48179' }, task: 'DO NOT RESEND', project: 'talk', resumeActiveTurnId: 'active-turn', recoveredOutput: 'Already produced output', signal:deadline.signal }, e => events.push(e));
  assert.equal(result.exitCode, 0);
  assert.equal(result.codexTurnId, 'active-turn');
  assert.equal(result.output, 'Already produced output\nFinal result produced during reconnection');
  assert.deepEqual(requests.map(r => r.method), ['initialize', 'thread/resume']);
  assert.deepEqual(requests[1].params, { threadId: 'thread-1' });
  assert.ok(events.some(e => e.type === 'codex_turn' && e.turnId === 'active-turn'));
  // A delayed handoff deadline can fire after the old turn has completed
  // and its socket has already been cleared.
  assert.equal(getEventListeners(deadline.signal,'abort').length,0);
  deadline.abort();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests.map(r => r.method), ['initialize', 'thread/resume']);
});

test('closed socket and synchronous send failures are rejected, not thrown out of abort callbacks', async () => {
  const client = new CodexAppServerClient('ws://127.0.0.1:48179');
  await assert.rejects(client.request('turn/interrupt', {}), /connection is not open/);
  client.ws = {readyState:WebSocket.OPEN,send(){throw Error('socket disconnected during send');}};
  await assert.rejects(client.request('turn/interrupt', {}), /disconnected during send/);
  assert.equal(client.pending.size,0);
});
