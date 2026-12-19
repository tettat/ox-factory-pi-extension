import { StringDecoder } from 'node:string_decoder';
import { BudgetCache } from './budget-cache.mjs';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, openSync, closeSync, readSync } from "node:fs";
import { dirname, join } from "node:path";

function nowIso() {
  return new Date().toISOString();
}

export function webJobReadFile(workersDir) {
  return join(workersDir, "web-job-read.jsonl");
}

function appendJsonl(file, entry) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");
}

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

const NON_NOTIFY_EVENT_TYPES = new Set([
  "queued",
  "delivery",
  "started",
  "message_wake",
  "edited",
  "recovery_check",
  "recovered",
]);

const jobEventCursorCache = new BudgetCache({ maxEntries: 8192, maxBytes: 2 * 1024 * 1024, weight: () => 256 });

function isNotifiableJobEvent(event) {
  if (!event?.type) return false;
  return !NON_NOTIFY_EVENT_TYPES.has(event.type);
}

export function jobEventCursor(job) {
  const fallback = { eventOffset: 0, lastEventAt: job?.updatedAt || job?.createdAt || null };
  if (!job?.eventFile || !existsSync(job.eventFile)) return fallback;
  let stat; try { stat = statSync(job.eventFile); } catch { return fallback; }
  let state = jobEventCursorCache.get(job.eventFile);
  if (state && state.size === stat.size && state.mtimeMs === stat.mtimeMs) return state.cursor;
  if (!state || state.ino !== stat.ino || stat.size < state.byte || (stat.size === state.size && stat.mtimeMs !== state.mtimeMs))
    state = { ino: stat.ino, byte: 0, eventOffset: 0, lastEventAt: null };
  const consume = (line, target) => {
    try { const event = JSON.parse(line); if (isNotifiableJobEvent(event)) { target.eventOffset++; target.lastEventAt = event.time || target.lastEventAt; } } catch {}
  };
  const fd = openSync(job.eventFile,'r'), chunk = Buffer.allocUnsafe(64 * 1024), decoder = new StringDecoder('utf8');
  let position = state.byte, pending = '';
  try {
    while (position < stat.size) {
      const n = readSync(fd, chunk, 0, Math.min(chunk.length, stat.size-position), position); if (!n) break;
      position += n; pending += decoder.write(chunk.subarray(0,n));
      let end, start = 0;
      while ((end = pending.indexOf('\n',start)) >= 0) {
        const line = pending.slice(start,end); start = end+1; state.byte += Buffer.byteLength(line,'utf8')+1;
        consume(line,state);
      }
      pending = pending.slice(start);
    }
  } finally { closeSync(fd); }
  // A valid non-LF legacy tail is an overlay, not a committed checkpoint.
  const overlay = { eventOffset: state.eventOffset, lastEventAt: state.lastEventAt };
  if (pending.trim()) consume(pending,overlay);
  state.size = stat.size; state.mtimeMs = stat.mtimeMs;
  state.cursor = { eventOffset: overlay.eventOffset, lastEventAt: overlay.lastEventAt || fallback.lastEventAt };
  jobEventCursorCache.set(job.eventFile,state); return state.cursor;
}

export function readWebJobReadState(workersDir) {
  const state = new Map();
  for (const event of readJsonl(webJobReadFile(workersDir))) {
    if (event.type !== "read" || !event.jobId) continue;
    const previous = state.get(event.jobId);
    if (!previous || Number(event.eventOffset || 0) >= Number(previous.eventOffset || 0)) {
      state.set(event.jobId, event);
    }
  }
  return state;
}

export function markWebJobRead(workersDir, job, { readBy = "web" } = {}) {
  return markJobSnapshotRead(workersDir, job, jobEventCursor(job), { readBy });
}

export function markJobSnapshotRead(workersDir, job, cursor, { readBy = "web", readAt = nowIso() } = {}) {
  const event = {
    type: "read",
    jobId: job.id,
    worker: job.worker || null,
    eventOffset: cursor.eventOffset,
    lastEventAt: cursor.lastEventAt,
    readAt,
    readBy,
  };
  appendJsonl(webJobReadFile(workersDir), event);
  return event;
}

export function buildWorkerJobUnreadSummary(workersDir, jobs = []) {
  const reads = readWebJobReadState(workersDir);
  const byWorker = new Map();
  const byJob = new Map();

  function ensureWorker(worker) {
    const name = worker || "";
    if (!byWorker.has(name)) {
      byWorker.set(name, {
        worker: name,
        unreadJobs: 0,
        unreadEvents: 0,
        lastUnreadAt: null,
        jobs: [],
      });
    }
    return byWorker.get(name);
  }

  for (const job of jobs || []) {
    if (!job?.id) continue;
    const read = reads.get(job.id);
    const readAt = String(read?.readAt || "");
    const jobUpdatedAt = String(job.updatedAt || job.finishedAt || job.createdAt || "");
    // Use a strict timestamp comparison: append/update/read can share the same
    // millisecond in tests and in fast local runs. Equal timestamps are not a
    // safe proof that the read marker is newer than the job events.
    const canTrustReadMarker = Boolean(read && readAt && jobUpdatedAt && jobUpdatedAt.localeCompare(readAt) < 0);
    const cursor = canTrustReadMarker
      ? {
          eventOffset: Number(read.eventOffset || 0),
          lastEventAt: read.lastEventAt || job.updatedAt || job.createdAt || null,
        }
      : jobEventCursor(job);
    const readOffset = Number(read?.eventOffset || 0);
    const unreadEvents = Math.max(0, Number(cursor.eventOffset || 0) - readOffset);
    const unread = unreadEvents > 0;
    const item = {
      jobId: job.id,
      worker: job.worker || "",
      unread,
      unreadEvents,
      eventOffset: cursor.eventOffset,
      readOffset,
      lastUnreadAt: unread ? cursor.lastEventAt : null,
      status: job.status || "",
      task: job.task || "",
    };
    byJob.set(job.id, item);
    const workerState = ensureWorker(job.worker || "");
    if (unread) {
      workerState.unreadJobs += 1;
      workerState.unreadEvents += unreadEvents;
      workerState.jobs.push(item);
      if (!workerState.lastUnreadAt || String(cursor.lastEventAt || "").localeCompare(String(workerState.lastUnreadAt || "")) > 0) {
        workerState.lastUnreadAt = cursor.lastEventAt;
      }
    }
  }

  return { byWorker, byJob };
}

export function markWorkerJobsRead(workersDir, jobs = [], { readBy = "web" } = {}) {
  const summary = buildWorkerJobUnreadSummary(workersDir, jobs);
  const reads = [];
  let unreadEvents = 0;
  for (const job of jobs || []) {
    if (!job?.id) continue;
    const unread = summary.byJob.get(job.id);
    if (!unread?.unread) continue;
    unreadEvents += Number(unread.unreadEvents || 0);
    reads.push(markWebJobRead(workersDir, job, { readBy }));
  }
  return {
    count: reads.length,
    unreadEvents,
    reads,
  };
}
