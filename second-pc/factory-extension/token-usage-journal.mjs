import { readJobUsageEvents } from './job-usage-events.mjs';
import { BudgetCache } from './budget-cache.mjs';
// Per-job append-only cumulative checkpoints. Reports derive deltas on replay:
// a crash between append and job write, or a repeated final event, cannot double count.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { zeroTokens, normalizeTokens, hasTokens } from './token-usage.mjs';

export function usageDate(value = new Date()) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10) : '';
}
export function usageJournalPath(workersDir, id) {
  if (!/^[\w-]+$/.test(id)) throw Error('Invalid usage job id');
  return join(workersDir, 'token-usage', `${id}.jsonl`);
}
const cache = new BudgetCache({ maxEntries: 512, maxBytes: 32 * 1024 * 1024,
  weight: (_key, entry) => entry.value.snapshots.length * 640 + entry.value.warnings.length * 512 + 256 });
const counters = ['uncachedInputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'];
export function readUsageJournal(file) {
  if (!existsSync(file)) return { snapshots: [], warnings: [] };
  const stat = statSync(file), stamp = `${stat.size}:${stat.mtimeMs}`;
  if (cache.get(file)?.stamp === stamp) return cache.get(file).value;
  const snapshots = [], warnings = [];
  let previous = zeroTokens();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row.schema !== 'factory-usage-v1' || !usageDate(row.time)) throw Error('invalid checkpoint');
      if (!row.total || !Object.values(row.total).every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw Error('invalid counters');
      const total = normalizeTokens(row.total);
      if (counters.some(k => total[k] < previous[k])) {
        warnings.push(`${file}: ignored regressing usage checkpoint`); continue;
      }
      const delta = zeroTokens();
      for (const k of Object.keys(delta)) delta[k] = Math.max(0, total[k] - previous[k]);
      snapshots.push({ ...row, total, delta }); previous = total;
    } catch { warnings.push(`${file}: invalid usage checkpoint skipped`); }
  }
  const value = { snapshots, warnings };
  cache.set(file, { stamp, value }); return value;
}

export function recordUsageCheckpoint(previous, next, time = new Date().toISOString()) {
  const workersDir = dirname(dirname(next.jobFile));
  const file = usageJournalPath(workersDir, next.id);
  const journal = readUsageJournal(file);
  const append = (job, at, quality) => {
    const total = normalizeTokens(job);
    const last = journal.snapshots.at(-1)?.total || zeroTokens();
    if (!hasTokens(total) || counters.some(k => total[k] < last[k])) return;
    if (Object.keys(total).every(k => total[k] === last[k])) return;
    mkdirSync(dirname(file), { recursive: true });
    // Leading newline recovers from a partial trailing append without concatenating records.
    const row = { schema: 'factory-usage-v1', jobId: next.id, worker: next.worker, model: job.model || null, time: at, quality, total };
    appendFileSync(file, '\n' + JSON.stringify(row) + '\n');
    const delta = zeroTokens();
    for (const k of Object.keys(delta)) delta[k] = Math.max(0, total[k] - last[k]);
    journal.snapshots.push({ ...row, delta });
    const stat = statSync(file);
    cache.set(file, { stamp: `${stat.size}:${stat.mtimeMs}`, value: journal });
  };
  if (!journal.snapshots.length && hasTokens(normalizeTokens(previous))) {
    append(previous, previous.usageUpdatedAt || previous.updatedAt || previous.createdAt || time, 'legacy-baseline');
  }
  append(next, time, 'observed');
  if (existsSync(file)) return { usageLedgerVersion: 1, usageUpdatedAt: journal.snapshots.at(-1)?.time || time };
  return {};
}

// Never replace paid usage with zeros when a backend returns an incomplete final result.
export function retainObservedUsage(previous, patch) {
  const next = { ...previous, ...patch };
  for (const k of ['inputTokens', 'cachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens',
    'outputTokens', 'reasoningOutputTokens', 'totalTokens', 'tokenUsageSchema', 'model']) {
    if (next[k] === undefined && previous[k] !== undefined) next[k] = previous[k];
  }
  const before = normalizeTokens(previous), after = normalizeTokens(next);
  if (after.inputTokens !== after.uncachedInputTokens + after.cachedInputTokens ||
    counters.some(k => !Number.isFinite(after[k]) || after[k] < before[k])) {
    for (const k of ['inputTokens', 'cachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'cacheReadInputTokens', 'cacheWrite',
      'outputTokens', 'reasoningOutputTokens', 'totalTokens', 'tokenUsageSchema']) {
      if (previous[k] !== undefined) next[k] = previous[k];
      else delete next[k];
    }
    next.usageIncomplete = true;
  }
  if (['failed', 'aborted', 'stale'].includes(next.status)) next.usageIncomplete = true;
  return next;
}

// Daily reference-cost views must use the same daily deltas, not the whole run.
export function jobUsageForDate(workersDir, job, date) {
  const journal = readUsageJournal(usageJournalPath(workersDir, job.id));
  const eventUsage = !job.model || !journal.snapshots.length ? readJobUsageEvents(job) : null;
  const { snapshots } = journal.snapshots.length ? journal : eventUsage;
  const model = job.model || journal.snapshots.findLast(row => row.model)?.model || eventUsage?.model;
  if (!snapshots.length) return usageDate(job.startedAt || job.createdAt || job.finishedAt) === date ? job : null;
  const rows = snapshots.filter(row => usageDate(row.time) === date);
  if (!rows.length) return null;
  const total = zeroTokens();
  for (const row of rows) for (const k of Object.keys(total)) total[k] += row.delta[k];
  const inclusive = job.tokenUsageSchema === 'codex-inclusive-v1' || Boolean(job.codexThreadId || job.codexTurnId);
  const result = { ...job, model, ...total, inputTokens: inclusive ? total.inputTokens : total.uncachedInputTokens,
    startedAt: rows[0].time, createdAt: rows[0].time, dailyUsage: true };
  if (!Object.hasOwn(job,'cacheWriteTokens') && total.cachedInputTokens > 0) result.cacheSplitUnknown = true;
  delete result.uncachedInputTokens;
  // Run aggregates are not native request lengths. The estimator must expose
  // a tariff range, not pick one tier from a whole day's accumulated tokens.
  if (job.apiPrice?.longContext || job.apiPrice?.tiers) result.dailyPricingUnknown = true;
  return result;
}
