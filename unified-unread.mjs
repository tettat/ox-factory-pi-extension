import { listHealthyJobs } from './jobs.mjs';
import { buildWorkerJobUnreadSummary, markJobSnapshotRead } from './web-job-read.mjs';
import { readWorkerAttention, workerAttention } from './worker-attention.mjs';

// Same history window as the Web roster. Share the read ledger, never touch
// employee inbox receipts when a human reads a conversation.
function snapshot(dir, jobs = listHealthyJobs(dir, { limit: 1000 })) {
  return { jobs, byWorker: buildWorkerJobUnreadSummary(dir, jobs).byWorker, attention: readWorkerAttention(dir) };
}

function visibleUnread(view, name) {
  return workerAttention(view.attention, name).effectiveAttention === 'follow'
    ? view.byWorker.get(name) : undefined;
}

export function projectUnifiedUnread(dir, jobs) {
  const view = snapshot(dir, jobs);
  return name => {
    const unread = visibleUnread(view, name);
    return { humanUnreadCount: unread?.unreadJobs || 0, lastUnreadAt: unread?.lastUnreadAt || null };
  };
}

export function markUnifiedWorkerRead(dir, worker, observedAt) {
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0) return false;
  const view = snapshot(dir);
  const unread = visibleUnread(view, worker);
  if (!unread?.unreadJobs || Date.parse(unread.lastUnreadAt) !== observedAt) return false;
  const jobs = new Map(view.jobs.map(job => [job.id, job]));
  for (const item of unread.jobs) {
    const job = jobs.get(item.jobId);
    // Preserve the observed offset even if another process appends an event
    // while we are writing. Keep readAt <= job.updatedAt to defeat the legacy
    // reader's unchanged-job shortcut until any newer events are indexed.
    const at = Math.min(Date.now(), Date.parse(job.updatedAt || job.createdAt) || 0);
    markJobSnapshotRead(dir, job, { eventOffset: item.eventOffset, lastEventAt: item.lastUnreadAt },
      { readBy: 'desktop', readAt: new Date(at).toISOString() });
  }
  return true;
}
