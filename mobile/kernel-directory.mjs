import { statSync } from 'node:fs';
import { createDirectoryJobs, warmCursors } from './directory-jobs.mjs';
import { buildWorkerJobUnreadSummary, webJobReadFile, readWebJobReadState } from '../web-job-read.mjs';
import { listWebTalkRequests, webTalkRequestsFile } from '../web-talk.mjs';
import { readWorkerAttention, decorateWorkerAttention } from '../worker-attention.mjs';
import { markdownPreviewText } from '../markdown-preview.mjs';

const stamp = file => {
  const s = statSync(file, { throwIfNoEntry: false });
  return s ? s.mtimeMs + ':' + s.size : '-';
};
const later = (...times) => times.filter(Boolean).sort().at(-1) || null;

// The kernel supplies live roster/status/model. Older unified kernels omit
// the phone's read receipts and last conversation preview from their roster.
// Enrich only display reads, using the same journals/cursors as desktop.
export function createKernelDirectoryView(workersDir, now = Date.now) {
  const scan = createDirectoryJobs(workersDir);
  let jobView, requests, flight;
  async function jobsView() {
    const time = now(), reads = stamp(webJobReadFile(workersDir));
    if (jobView?.reads === reads && time >= jobView.at && time - jobView.at < 5000) return jobView;
    const jobs = await scan();
    // Warm the existing cursor cache incrementally, especially after a restart.
    // The factory still computes the authoritative unread count below.
    await warmCursors(jobs, readWebJobReadState(workersDir));
    const unread = buildWorkerJobUnreadSummary(workersDir, jobs).byWorker, last = new Map(), reply = new Map();
    for (const j of jobs) {
      const at = j.updatedAt || j.finishedAt || j.createdAt;
      if (at && at > (last.get(j.worker) || '')) last.set(j.worker, at);
      if (j.kind !== 'talk' && j.project !== 'talk' && j.displayChannel !== 'talk') continue;
      const body = j.fullOutput || j.summary || j.error;
      if (!body?.trim() || at < (reply.get(j.worker)?.updatedAt || '')) continue;
      reply.set(j.worker, { updatedAt: at, contentPreview: markdownPreviewText(body, { max: 120 }) });
    }
    return jobView = { at: time, reads, unread, last, reply, recent: jobs.slice(-100) };
  }
  function requestTimes() {
    const sig = stamp(webTalkRequestsFile(workersDir));
    if (requests?.sig === sig) return requests.times;
    const times = new Map();
    for (const r of listWebTalkRequests(workersDir, { limit: 10000 })) {
      const at = r.acceptedAt || r.createdAt || r.editedAt;
      if (at && at > (times.get(r.worker) || '')) times.set(r.worker, at);
    }
    requests = { sig, times };
    return times;
  }
  return async (entries, tokens) => {
    flight ??= jobsView().finally(() => { flight = null; });
    const jobs = await flight, attention = readWorkerAttention(workersDir), requested = requestTimes();
    const workers = entries.map(w => {
      const name = w.name || w.id, counts = jobs.unread.get(name), t = tokens?.get(name);
      return decorateWorkerAttention(attention, { ...w,
        unreadCount: w.unreadCount ?? counts?.unreadJobs ?? 0,
        lastInteractionAt: later(w.lastInteractionAt, requested.get(name), jobs.last.get(name), counts?.lastUnreadAt),
        lastTalkReply: jobs.reply.get(name) || null,
        tokenToday: w.tokenToday || (t ? { input: t.inputTokens, cachedInput: t.cachedInputTokens, uncachedInput: t.uncachedInputTokens,
          output: t.outputTokens, total: t.totalTokens, source: t.source } : null),
      });
    });
    return { workers, recent: jobs.recent };
  };
}
