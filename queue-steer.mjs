// Runs synchronously inside the Pi queue owner: never cancel/recreate the job.
export function cancelOnlyQueuedJob({ jobId, workerId, queues, readJob, markAborted, resolveAborted, refresh, actor }) {
  const queue = queues.get(workerId);
  const index = queue?.findIndex(item => item.job.id === jobId) ?? -1;
  if (index < 0 || readJob(queue[index].job).status !== 'queued') throw Error('消息已离开排队状态，未取消。');
  const item = queue[index], reason = '用户取消排队消息';
  const job = markAborted(item.job, reason, actor);
  queue.splice(index, 1);
  if (!queue.length) queues.delete(workerId);
  item.controller.abort();
  item.resolve(resolveAborted(job, reason));
  refresh(workerId);
  return { status: 'aborted', message: '已取消排队消息' };
}
export function promoteQueuedJobToSteer({ jobId, workerId, queues, readJob, updateJob, appendJobEvent, refresh, flush, drain, actor = 'web' }) {
  const queue = queues.get(workerId);
  const index = queue?.findIndex(item => item.job.id === jobId) ?? -1;
  if (index < 0) throw Error('消息已开始执行或已离开当前队列，未转换，也没有重复发送。');
  const item = queue[index];
  if (readJob(item.job).status !== 'queued') throw Error('消息已不在排队中，未转换。');
  if (item.job.deliveryMode === 'steer') return { status: 'already-steer', message: '这条消息已经是 steer。' };
  // Persist first. A failed write must leave the in-memory scheduling untouched.
  const updated = updateJob(item.job, { deliveryMode: 'steer', editedAt: new Date().toISOString(), editedBy: actor });
  Object.assign(item.job, updated);
  item.options.deliveryMode = 'steer';
  queue.splice(index, 1);
  const firstPlain = queue.findIndex(other => other.job.deliveryMode !== 'steer');
  queue.splice(firstPlain < 0 ? queue.length : firstPlain, 0, item);
  // Scheduling is complete even if the optional audit append fails.
  try { appendJobEvent(item.job, { type: 'delivery_changed', actor, text: '排队消息转为 steer；是否注入当前轮以实际投递回执为准' }); } catch {}
  refresh(workerId);
  flush(workerId);
  drain(workerId);
  return { status: 'steer-requested', message: '已转为 steer；支持时插入当前轮，否则优先排队。' };
}
