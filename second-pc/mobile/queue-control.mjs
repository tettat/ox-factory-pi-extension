// Only the paired principal that submitted the original talk may alter it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getWebTalkRequest, getWebTalkJobControlRequest, editWebTalkRequest,
  cancelWebTalkRequest, createWebTalkJobControlRequest,
} from '../factory-extension/web-talk.mjs';
import { Fault, hash } from './protocol.mjs';

export function queueRuntimeReady(dir) {
  try {
    const marker = JSON.parse(readFileSync(join(dir, 'queue-steer-runtime.json'), 'utf8'));
    if (!marker.supported || marker.queueControlV1 !== true || !Number.isInteger(marker.pid) || marker.pid < 1) return false;
    process.kill(marker.pid, 0); // Probe only; no signal is delivered.
    return true;
  } catch { return false; }
}

// An accepted talk request is NOT proof that its job is still waiting.
export function queueProjection(request, job) {
  if (request.status === 'cancelled') return 'cancelled';
  if (request.status === 'pending') return request.mode === 'steer' ? 'steer' : 'queue';
  if (request.status !== 'accepted' || !job || job.worker !== request.worker || job.id !== request.jobId) return '';
  if (['aborted', 'cancelled', 'canceled'].includes(job.status)) return 'cancelled';
  if (job.status === 'queued') return job.deliveryMode === 'steer' ? 'steer' : 'queue';
  return '';
}

function ownedRequest(dir, body, principalId) {
  const request = getWebTalkRequest(dir, body.requestId);
  if (!request || request.worker !== body.worker || request.idempotencyKey !== 'mobile:' + hash(principalId + ':' + body.originalId)) {
    throw new Fault('QUEUE_CONTROL_DENIED', 403);
  }
  return request;
}

export function queueControlStatus(dir, body, principalId, actor) {
  const request = ownedRequest(dir, body, principalId);
  const control = getWebTalkJobControlRequest(dir, body.controlId);
  if (!request.jobId || !control || control.worker !== request.worker || control.jobId !== request.jobId ||
      control.from !== actor || !['steer', 'cancel-queued'].includes(control.action)) {
    throw new Fault('QUEUE_CONTROL_DENIED', 403);
  }
  if (control.status === 'pending') return { state: 'submitted' };
  if (control.status === 'accepted') {
    if (control.action === 'cancel-queued' && control.resultStatus === 'aborted') return { state: 'cancelled' };
    if (control.action === 'steer' && ['steer-requested', 'already-steer'].includes(control.resultStatus)) return { state: 'steer-requested' };
  }
  return { state: 'not-applied' };
}

export function controlQueuedRequest(dir, body, principalId, actor) {
  if (!queueRuntimeReady(dir)) throw new Fault('QUEUE_CONTROL_UNAVAILABLE', 409);
  const request = ownedRequest(dir, body, principalId);
  const cancel = body.intent === 'cancel';
  if (request.status === 'pending') {
    // These operations re-check pending state under the same lock used by claim.
    try {
      if (cancel) cancelWebTalkRequest(dir, { requestId: request.id, from: actor, reason: '手机取消排队消息' });
      else editWebTalkRequest(dir, { requestId: request.id, from: actor, mode: 'steer' });
    } catch { throw new Fault('QUEUE_MESSAGE_MOVED', 409); }
    return { state: cancel ? 'cancelled' : 'steer-requested' };
  }
  if (request.status !== 'accepted' || typeof request.jobId !== 'string' || !/^[\p{L}\p{N}_-]{1,160}$/u.test(request.jobId)) {
    throw new Fault('QUEUE_MESSAGE_MOVED', 409);
  }
  let job;
  try { job = JSON.parse(readFileSync(join(dir, 'jobs', request.jobId + '.json'), 'utf8')); }
  catch { throw new Fault('QUEUE_MESSAGE_MOVED', 409); }
  if (job.id !== request.jobId || job.worker !== request.worker || job.status !== 'queued') throw new Fault('QUEUE_MESSAGE_MOVED', 409);
  // Only the process owning the in-memory queue can commit this operation.
  const control = createWebTalkJobControlRequest(dir, {
    worker: request.worker, jobId: job.id, action: cancel ? 'cancel-queued' : 'steer', from: actor,
  });
  return { state: 'submitted', controlId: control.id };
}
