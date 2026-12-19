// Read-only projection of factory-extension/token-usage-journal.mjs (factory-usage-v1).
import { BudgetCache } from './budget-cache.mjs';
// Per-job append-only cumulative checkpoints. Reports derive deltas on replay:
// a crash between append and job write, or a repeated final event, cannot double count.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { zeroTokens, normalizeTokens } from './token-usage.mjs';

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
