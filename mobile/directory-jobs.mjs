import { readdir } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { readJob } from '../jobs.mjs';
import { jobEventCursor } from '../web-job-read.mjs';

// Prime the same cache used by captureHistory/unread without a long synchronous
// scan. Never issue a read receipt here; that belongs to the displayed view.
export async function warmCursors(jobs, seen) {
  let slice = performance.now();
  for (const job of jobs) {
    const readAt = seen?.get(job.id)?.readAt;
    const updated = job.updatedAt || job.finishedAt || job.createdAt;
    if (readAt && updated && String(updated).localeCompare(String(readAt)) < 0) continue;
    jobEventCursor(job);
    if (performance.now() - slice >= 12) { await yieldTurn(); slice = performance.now(); }
  }
}

// Display only. The full history, commands and permissions use the factory's
// normal readers. One changed job must not reparse thousands of old jobs in a
// single turn on the same event loop that services the phone heartbeat.
export function createDirectoryJobs(workersDir) {
  const dir = join(workersDir, 'jobs');
  let index = new Map();
  async function scan() {
    const next = new Map(), rows = [];
    let slice = performance.now();
    const names = await readdir(dir).catch(e => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      if (performance.now() - slice >= 12) { await yieldTurn(); slice = performance.now(); }
      const file = join(dir, name);
      const s = lstatSync(file, { throwIfNoEntry: false, bigint: true });
      if (!s?.isFile()) continue;
      const stamp = [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
      let entry = index.get(name);
      if (entry?.stamp !== stamp) {
        let job;
        try { job = readJob(file); }
        catch (e) { if (e.code === 'ERR_JOB_CORRUPT' || e.code === 'ENOENT') continue; throw e; }
        entry = { file, stamp, date: String(job.createdAt || ''), job };
      }
      rows.push(entry);
      next.set(name, entry);
    }
    rows.sort((a, b) => a.date.localeCompare(b.date));
    // Only retain bodies for the 1,000 entries used by the unread projection.
    const jobs = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (jobs.length >= 1000) { row.job = undefined; continue; }
      // An older record may have entered the window after a deletion.
      if (!row.job) {
        if (performance.now() - slice >= 12) { await yieldTurn(); slice = performance.now(); }
        try { row.job = readJob(row.file); }
        catch (e) { if (e.code === 'ERR_JOB_CORRUPT' || e.code === 'ENOENT') continue; throw e; }
      }
      jobs.push(row.job);
    }
    index = next;
    return jobs.reverse();
  }
  return scan;
}
