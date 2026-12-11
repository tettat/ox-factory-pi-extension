import { statSync } from 'node:fs';
import { listHealthyJobs } from '../factory-extension/jobs.mjs';
import { buildWorkerJobUnreadSummary, webJobReadFile } from '../factory-extension/web-job-read.mjs';
import { listWebTalkRequests, webTalkRequestsFile } from '../factory-extension/web-talk.mjs';
import { readWorkerAttention, decorateWorkerAttention } from '../factory-extension/worker-attention.mjs';
import { markdownPreviewText } from '../factory-extension/markdown-preview.mjs';

const stamp = file => {
  const s = statSync(file, { throwIfNoEntry: false });
  return s ? s.mtimeMs + ':' + s.size : '-';
};
const later = (...times) => times.filter(Boolean).sort().at(-1) || null;

// The kernel supplies live roster/status/model. Older unified kernels omit
// the phone's read receipts and last conversation preview from their roster.
// Enrich only display reads, using the same journals/cursors as desktop.
export function createKernelDirectoryView(workersDir, now = Date.now) {
  let jobView, requests;
  function jobsView() {
    const time = now(), reads = stamp(webJobReadFile(workersDir));
    if (jobView?.reads === reads && time >= jobView.at && time - jobView.at < 5000) return jobView;
    const jobs = listHealthyJobs(workersDir, { limit: 1000 });
    const unread = buildWorkerJobUnreadSummary(workersDir, jobs).byWorker, last = new Map(), reply = new Map();
    for (const j of jobs) {
      const at = j.updatedAt || j.finishedAt || j.createdAt;
      if (at && at > (last.get(j.worker) || '')) last.set(j.worker, at);
      if (j.kind !== 'talk' && j.project !== 'talk' && j.displayChannel !== 'talk') continue;
      const body = j.fullOutput || j.summary || j.error;
      if (!body?.trim() || at < (reply.get(j.worker)?.updatedAt || '')) continue;
      reply.set(j.worker, { updatedAt: at, contentPreview: markdownPreviewText(body, { max: 120 }) });
    }
    return jobView = { at: time, reads, unread, last, reply };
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
  return (entries, tokens) => {
    const attention = readWorkerAttention(workersDir), jobs = jobsView(), requested = requestTimes();
    return entries.map(w => {
      const name = w.name || w.id, counts = jobs.unread.get(name), t = tokens?.get(name);
      return decorateWorkerAttention(attention, { ...w,
        unreadCount: w.unreadCount ?? counts?.unreadJobs ?? 0,
        lastInteractionAt: later(w.lastInteractionAt, requested.get(name), jobs.last.get(name), counts?.lastUnreadAt),
        lastTalkReply: jobs.reply.get(name) || null,
        tokenToday: w.tokenToday || (t ? { input: t.inputTokens, cachedInput: t.cachedInputTokens, uncachedInput: t.uncachedInputTokens,
          output: t.outputTokens, total: t.totalTokens, source: t.source } : null),
      });
    });
  };
}
