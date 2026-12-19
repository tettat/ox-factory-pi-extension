import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJob, readJob, writeJob, updateJob, appendJobEvent } from '../jobs.mjs';
import { readJobUsageEvents } from '../job-usage-events.mjs';
import { recordUsageCheckpoint, readUsageJournal, usageJournalPath, usageDate, jobUsageForDate } from '../token-usage-journal.mjs';
import { addClaudeEvent, extractClaudeUsage } from '../claude-backend.mjs';
import { buildFactoryTokenReport, buildFactoryTokenTrend } from '../token-report.mjs';
import { normalizeTokens } from '../token-usage.mjs';
import { estimateApiCost } from '../api-cost.mjs';

function fixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-usage-'));
  try {
    const job = createJob(dir, { worker: 'test', sessionFile: join(dir, 'sessions/test.jsonl') });
    Object.assign(job, { status: 'running', createdAt: '2026-10-10T15:00:00Z', startedAt: '2026-10-10T15:00:00Z' });
    writeJob(job);
    const checkpoint = (time, usage) => {
      const before = readJob(job), next = { ...before, ...usage };
      Object.assign(next, recordUsageCheckpoint(before, next, time)); writeJob(next); return next;
    };
    return fn({ dir, job, checkpoint, journal: () => readUsageJournal(usageJournalPath(dir, job.id)),
      report: date => buildFactoryTokenReport({ workersDir: dir, date }) });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const codex = (inputTokens, cachedInputTokens, outputTokens) => ({ inputTokens, cachedInputTokens, outputTokens,
  reasoningOutputTokens: 2, tokenUsageSchema: 'codex-inclusive-v1' });

test('Beijing day does not depend on host timezone', () => {
  assert.equal(usageDate('2026-10-10T15:59:59Z'), '2026-10-10');
  assert.equal(usageDate('2026-10-10T16:00:00Z'), '2026-10-11');
  assert.equal(usageDate('invalid'), '');
});
test('cross-day cumulative checkpoints become deltas, cache and reasoning counted once', () => fixture(({ checkpoint, report, dir }) => {
  checkpoint('2026-10-10T15:59:00Z', codex(100, 80, 10));
  checkpoint('2026-10-10T16:01:00Z', codex(160, 120, 30));
  assert.equal(report('2026-10-10').totals.totalTokens, 110);
  const day = report('2026-10-11');
  assert.equal(day.totals.totalTokens, 80);
  assert.equal(day.totals.uncachedInputTokens, 20);
  assert.equal(day.totals.cachedInputTokens, 40);
  assert.equal(day.totals.reasoningOutputTokens, 0);
  assert.equal(buildFactoryTokenTrend({ workersDir: dir, endDate: '2026-10-11T04:00:00Z', days: 2 }).summary.totalWithCachedTokens, 190);
}));
test('repeated final checkpoints and replay after append-before-job-write do not double count', () => fixture(({ job, dir, checkpoint, journal }) => {
  const u = codex(100, 80, 10);
  checkpoint('2026-10-10T15:01:00Z', u);
  const file = usageJournalPath(dir, job.id), size = statSync(file).size;
  const stale = { ...job };
  recordUsageCheckpoint(stale, { ...stale, ...u }, '2026-10-10T16:01:00Z');
  checkpoint('2026-10-10T16:01:00Z', u);
  assert.equal(statSync(file).size, size); assert.equal(journal().snapshots.length, 1);
}));
test('failed final zero result retains paid usage in job and ledger', () => fixture(({ job, checkpoint, journal }) => {
  checkpoint('2026-10-10T15:01:00Z', codex(100, 80, 10));
  const failed = updateJob(job, { status: 'failed', inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 });
  assert.equal(failed.inputTokens, 100); assert.equal(failed.outputTokens, 10);
  assert.equal(failed.usageIncomplete, true);
  assert.equal(journal().snapshots.at(-1).total.totalTokens, 110);
}));
test('live metadata and checkpoint survive restart/readback', () => fixture(({ checkpoint, report, journal }) => {
  checkpoint('2026-10-10T15:01:00Z', codex(100, 80, 10));
  assert.equal(report('2026-10-10').workers[0].live, true);
  assert.equal(report('2026-10-10').workers[0].lastUsageAt, '2026-10-10T15:01:00Z');
  assert.equal(journal().snapshots[0].total.totalTokens, 110);
}));
test('upgrade baseline is labeled and not all reassigned to today', () => fixture(({ job, checkpoint, report }) => {
  Object.assign(job, codex(100, 80, 10), { usageUpdatedAt: '2026-10-10T15:01:00Z' }); writeJob(job);
  checkpoint('2026-10-10T16:01:00Z', codex(160, 120, 30));
  assert.equal(report('2026-10-10').totals.totalTokens, 110);
  assert.equal(report('2026-10-11').totals.totalTokens, 80);
  assert.match(report('2026-10-10').workers[0].warnings.join(' '), /无法精确拆日/);
}));
test('legacy cross-day job counted once, with uncertainty warning', () => fixture(({ job, report }) => {
  Object.assign(job, codex(100, 80, 10), { finishedAt: '2026-10-11T02:00:00Z', updatedAt: '2026-10-12T02:00:00Z' }); writeJob(job);
  assert.equal(report('2026-10-10').totals.totalTokens, 110);
  assert.equal(report('2026-10-11').totals.totalTokens, 0);
  assert.equal(report('2026-10-12').totals.totalTokens, 0);
  assert.match(report('2026-10-10').workers[0].warnings.join(' '), /跨天分布未知/);
}));
test('Pi session and job checkpoints not double counted; other session usage retained', () => fixture(({ dir, job, checkpoint, report }) => {
  mkdirSync(join(dir, 'sessions'));
  const entry = (timestamp, input) => JSON.stringify({ type: 'message', timestamp,
    message: { role: 'assistant', usage: { input, cacheRead: 40, cacheWrite: 10, output: 5 } } });
  writeFileSync(job.sessionFile, entry('2026-10-10T14:00:00Z', 20) + '\n' + entry('2026-10-10T15:01:00Z', 100) + '\n');
  checkpoint('2026-10-10T15:01:00Z', { inputTokens: 100, cachedInputTokens: 50, cacheReadTokens: 40, cacheWriteTokens: 10, outputTokens: 5 });
  const totals = report('2026-10-10').totals;
  assert.equal(totals.totalTokens, 230); assert.equal(totals.cacheReadTokens, 80); assert.equal(totals.cacheWriteTokens, 20);
}));
test('normalization is idempotent with separate cache reads and writes', () => {
  const n = normalizeTokens({ input: 100, cacheRead: 40, cacheWrite: 10, output: 5 });
  assert.deepEqual(normalizeTokens(n), n); assert.equal(n.totalTokens, 155);
});
test('partial trailing record is isolated and new checkpoint remains readable', () => fixture(({ checkpoint, dir, job, journal }) => {
  checkpoint('2026-10-10T15:01:00Z', codex(100, 80, 10));
  appendFileSync(usageJournalPath(dir, job.id), '{"partial":');
  checkpoint('2026-10-10T16:01:00Z', codex(160, 120, 30));
  assert.equal(journal().snapshots.length, 2); assert.equal(journal().warnings.length, 1);
}));
test('regressing snapshot rejected instead of adding new spend', () => fixture(({ checkpoint, journal }) => {
  checkpoint('2026-10-10T15:01:00Z', codex(100, 80, 10));
  checkpoint('2026-10-10T16:01:00Z', codex(90, 80, 5));
  assert.equal(journal().snapshots.length, 1);
}));
test('daily cost projection uses only that days input/cache/output deltas', () => fixture(({ checkpoint, job, dir }) => {
  checkpoint('2026-10-10T15:59:00Z', codex(100, 80, 10));
  checkpoint('2026-10-10T16:01:00Z', codex(160, 120, 30));
  const day = jobUsageForDate(dir, readJob(job), '2026-10-11');
  assert.equal(day.inputTokens, 60); assert.equal(day.cachedInputTokens, 40); assert.equal(day.outputTokens, 20);
  assert.equal(day.totalTokens, 80);
}));
test('Claude assistant messages accumulate by message id, final run usage replaces them', () => {
  const state = { result: {} }, events = [];
  const assistant = (id, input) => ({ type: 'assistant', message: { id, usage: { input_tokens: input, cache_read_input_tokens: 40, output_tokens: 5 } } });
  addClaudeEvent(assistant('a', 10), state, e => events.push(e));
  addClaudeEvent(assistant('a', 10), state, e => events.push(e));
  addClaudeEvent(assistant('b', 20), state, e => events.push(e));
  assert.equal(events.at(-1).inputTokens, 30); assert.equal(events.at(-1).cachedInputTokens, 80);
  addClaudeEvent({ type: 'result', usage: { input_tokens: 30, cache_read_input_tokens: 80, output_tokens: 10 } }, state, e => events.push(e));
  assert.equal(events.at(-1).totalTokens, 120);
});
test('Claude cache creation total and its lifetime breakdown describe same tokens', () => {
  const u = extractClaudeUsage({ input_tokens: 10, cache_creation_input_tokens: 30,
    cache_creation: { ephemeral_1h_input_tokens: 20, ephemeral_5m_input_tokens: 10 }, output_tokens: 5 });
  assert.equal(u.cachedInputTokens, 30); assert.equal(u.totalTokens, 45);
});
test('missing final cache fields cannot erase confirmed cache usage', () => fixture(({ job, checkpoint }) => {
  checkpoint('2026-10-10T15:01:00Z', codex(100, 80, 10));
  const final = updateJob(job, { status: 'done', cachedInputTokens: undefined,
    inputTokens: 100, outputTokens: 10, model: undefined });
  assert.equal(final.cachedInputTokens, 80);
}));
test('invalid inclusive cache count is rejected and flagged rather than miscounted', () => fixture(({ job, report }) => {
  const invalid = updateJob(job, codex(10, 100, 1));
  assert.equal(invalid.inputTokens, undefined);
  assert.equal(invalid.usageIncomplete, true);
  assert.equal(report('2026-10-10').totals.totalTokens, 0);
}));
test('old Pi cross-day job without new journal uses dated usage events, not its start day', () => fixture(({ job, report, dir }) => {
  Object.assign(job, codex(160, 120, 30), { updatedAt: '2026-10-11T02:00:00Z' }); writeJob(job);
  appendJobEvent(job, { type: 'usage', time: '2026-10-10T15:59:00Z', ...codex(100, 80, 10) });
  appendJobEvent(job, { type: 'usage', time: '2026-10-10T16:01:00Z', ...codex(160, 120, 30) });
  assert.equal(report('2026-10-10').totals.totalTokens, 110);
  assert.equal(report('2026-10-11').totals.totalTokens, 80);
  assert.equal(jobUsageForDate(dir, job, '2026-10-11').totalTokens, 80);
}));
test('legacy event reader consumes only appended bytes and deduplicates final usage', () => fixture(({ job }) => {
  appendJobEvent(job, { type: 'usage', time: '2026-10-10T15:59:00Z', ...codex(100, 80, 10) });
  const first = readJobUsageEvents(job), bytes = first.bytesRead;
  assert.equal(first.snapshots.length, 1);
  assert.equal(readJobUsageEvents(job).bytesRead, bytes);
  appendFileSync(job.eventFile, '{"type":"usage","time":"2026-10-10T16:01:00Z","inputTokens":160,');
  assert.equal(readJobUsageEvents(job).snapshots.length, 1);
  appendFileSync(job.eventFile, '"cachedInputTokens":120,"outputTokens":30,"reasoningOutputTokens":2,"tokenUsageSchema":"codex-inclusive-v1"}\n');
  assert.equal(readJobUsageEvents(job).snapshots.length, 2);
  appendJobEvent(job, { type: 'done', time: '2026-10-10T16:02:00Z', ...codex(160, 120, 30) });
  assert.equal(readJobUsageEvents(job).snapshots.length, 2);
}));

test('daily standard costs add across days and do not change token totals',()=>fixture(({job,dir,checkpoint,report})=>{
 const p={input:10,cachedInput:1,output:50,longContext:{inputThresholdTokens:100,inputMultiplier:2,cachedInputMultiplier:2,outputMultiplier:1.5}};
 Object.assign(job,{model:'test',apiPrice:p});writeJob(job);
 checkpoint('2026-10-10T15:59:00Z',codex(100,80,10));const final=checkpoint('2026-10-10T16:01:00Z',codex(160,120,30));
 const a=estimateApiCost(jobUsageForDate(dir,final,'2026-10-10'),{}),b=estimateApiCost(jobUsageForDate(dir,final,'2026-10-11'),{}),all=estimateApiCost(final,{});
 assert.equal(a.status,'estimated');assert.ok(Math.abs(a.usd+b.usd-all.usd)<1e-9);
 assert.equal(report('2026-10-10').totals.totalTokens+report('2026-10-11').totals.totalTokens,190);
}));
test('missing running outsource model recovers from recorded usage, not current employee config',()=>fixture(({job,dir,checkpoint})=>{
 appendJobEvent(job,{type:'usage',time:'2026-10-10T15:59:00Z',model:'gpt-6.1-sol',...codex(100,80,10)});
 const current=checkpoint('2026-10-10T15:59:00Z',codex(100,80,10));
 const daily=jobUsageForDate(dir,current,'2026-10-10');assert.equal(daily.model,'gpt-6.1-sol');assert.equal(daily.totalTokens,110);
 const c=estimateApiCost(current,{'gpt-6.1-sol':{input:2,cachedInput:0.1,output:10}});assert.equal(c.model,'gpt-6.1-sol');assert.notEqual(c.usd,null);
}));
