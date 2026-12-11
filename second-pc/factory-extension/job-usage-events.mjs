// Read legacy/live worker usage incrementally. Never replay the entire output
// log for every dashboard refresh, and never turn undated output into spend.
import { existsSync, openSync, closeSync, readSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { BudgetCache } from './budget-cache.mjs';
import { normalizeTokens, zeroTokens } from './token-usage.mjs';

const cache = new BudgetCache({ maxEntries: 512, maxBytes: 32 * 1024 * 1024,
  weight: (_key, state) => state.snapshots.length * 640 + state.pending.length * 2 + 256 });
const keys = ['inputTokens', 'uncachedInputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'];
export function readJobUsageEvents(job) {
  const day = value => {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10) : '';
  };
  // Completed, nonzero, same-day jobs already have an unambiguous daily total.
  // Avoid loading years of ordinary historical output merely to rediscover it.
  if (job.model && job.status === 'done' && (job.inputTokens > 0 || job.cachedInputTokens > 0 || job.outputTokens > 0) &&
    day(job.startedAt || job.createdAt) === day(job.finishedAt || job.updatedAt)) return { snapshots: [], warnings: [] };
  const file = job.eventFile;
  if (!file || !existsSync(file)) return { snapshots: [], warnings: [] };
  const stat = statSync(file);
  let state = cache.get(file);
  if (!state || stat.size < state.offset || state.ino !== stat.ino ||
    (stat.size === state.offset && stat.mtimeMs !== state.mtimeMs)) {
    state = { offset: 0, ino: stat.ino, mtimeMs: stat.mtimeMs, pending: '',
      decoder: new StringDecoder('utf8'), snapshots: [], warnings: [], total: zeroTokens(), bytesRead: 0 };
    cache.set(file, state);
  }
  const consume = line => {
    if (!/"type"\s*:\s*"(?:usage|done)"/.test(line)) return;
    let event; try { event = JSON.parse(line); } catch { return; }
    if (!['usage', 'done'].includes(event.type) || !['inputTokens', 'outputTokens', 'cachedInputTokens'].some(k => Number.isFinite(event[k]))) return;
    const time = event.time || event.timestamp;
    if (!time || !Number.isFinite(new Date(time).getTime())) return;
    if (typeof event.model === 'string' && event.model.trim()) state.model = event.model.trim();
    const total = normalizeTokens({ tokenUsageSchema: job.tokenUsageSchema,
      codexThreadId: job.codexThreadId, codexTurnId: job.codexTurnId, ...event });
    // Failure callbacks may carry a zero final result. Keep prior confirmed use.
    if (keys.some(k => total[k] < state.total[k])) return;
    if (keys.every(k => total[k] === state.total[k])) return;
    const delta = zeroTokens();
    for (const k of Object.keys(delta)) delta[k] = Math.max(0, total[k] - state.total[k]);
    state.snapshots.push({ time, total, delta, model: state.model || job.model, quality: 'legacy-event-observed' });
    state.total = total;
  };
  if (stat.size > state.offset) {
    const fd = openSync(file, 'r');
    try {
      while (state.offset < stat.size) {
        const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, stat.size - state.offset));
        const n = readSync(fd, buffer, 0, buffer.length, state.offset);
        if (!n) break;
        state.offset += n; state.bytesRead += n;
        const text = state.pending + state.decoder.write(buffer.subarray(0, n));
        let start = 0, end;
        while ((end = text.indexOf('\n', start)) !== -1) { consume(text.slice(start, end)); start = end + 1; }
        state.pending = text.slice(start);
      }
    } finally { closeSync(fd); }
  }
  state.mtimeMs = stat.mtimeMs;
  cache.set(file, state);
  return { snapshots: state.snapshots, warnings: state.warnings, bytesRead: state.bytesRead, model: state.model || job.model };
}
