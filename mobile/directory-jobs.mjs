import { setImmediate as yieldTurn } from 'node:timers/promises';
export { createDirectoryJobs } from '../directory-jobs.mjs';
import { jobEventCursor } from '../web-job-read.mjs';

// Prime the same cache used by captureHistory/unread without a long synchronous
// scan. Never issue a read receipt here; that belongs to the displayed view.
export async function warmCursors(jobs, seen, cursor=jobEventCursor) {
  let slice = performance.now();
  for (const job of jobs) {
    const readAt = seen?.get(job.id)?.readAt;
    const updated = job.updatedAt || job.finishedAt || job.createdAt;
    if (readAt && updated && String(updated).localeCompare(String(readAt)) < 0) continue;
    cursor(job);
    if (performance.now() - slice >= 12) { await yieldTurn(); slice = performance.now(); }
  }
}
