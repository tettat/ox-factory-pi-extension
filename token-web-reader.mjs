import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { buildFactoryTokenReport, buildFactoryTokenTrend, localDateString } from './token-report.mjs';
import { listHealthyJobs, withJobListReadTolerance } from './jobs.mjs';
import { jobUsageForDate } from './token-usage-journal.mjs';
import { readApiPrices, summarizeApiCosts } from './api-cost.mjs';
import { freemem } from 'node:os';
import { resourcePolicy } from './resource-admission.mjs';

function report(input) {
  const value = buildFactoryTokenReport(input), prices = readApiPrices(input.workersDir);
  const jobs = listHealthyJobs(input.workersDir, { worker: input.worker || undefined, limit: 100000 })
    .map(job => jobUsageForDate(input.workersDir, job, value.date)).filter(Boolean);
  const groups = new Map();
  for (const job of jobs) { const name = job.worker || '未记录员工'; if (!groups.has(name)) groups.set(name, []); groups.get(name).push(job); }
  value.apiCost = summarizeApiCosts(jobs, prices);
  value.costByWorker = [...groups].map(([worker, rows]) => ({ worker, ...summarizeApiCosts(rows, prices) }))
    .sort((a,b) => (b.usd ?? -1) - (a.usd ?? -1));
  const lookup = new Map(value.costByWorker.map(row => [row.worker, row]));
  value.workers = value.workers.map(row => ({ ...row, apiCost: lookup.get(row.worker) || { status: 'usage_unknown', usd: null, pricedJobs: 0, unpricedJobs: 0 } }));
  return value;
}
if (!isMainThread && workerData?.factoryTokenReader) {
  parentPort.on('message', ({ id, action, input }) => {
    try { parentPort.postMessage({ id, value: withJobListReadTolerance(() => action === 'trend' ? buildFactoryTokenTrend(input) : report(input)) }); }
    catch (error) { parentPort.postMessage({ id, error: error.message }); }
  });
}

let reader;
const pending = new Map(), inFlight = new Map(), cache = new Map();
let serial = 0;
function tokenWorker() {
  if (reader) return reader;
  const w = new Worker(new URL('./token-web-reader.mjs', import.meta.url), {
    workerData: { factoryTokenReader: true }, execArgv: process.execArgv.filter(arg => !arg.startsWith('--input-type')),
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });
  reader = w; w.unref();
  const fail = error => {
    if (reader === w) reader = null;
    for (const [id,p] of pending) if (p.worker === w) { pending.delete(id); clearTimeout(p.timer); p.reject(error); }
  };
  w.on('error', fail); w.on('exit', code => fail(new Error(`Token reader exited (${code})`)));
  w.on('message', message => { const p = pending.get(message.id); if (!p) return; pending.delete(message.id); clearTimeout(p.timer); if (!pending.size) w.unref(); message.error ? p.reject(new Error(message.error)) : p.resolve(message.value); });
  return w;
}
export function peekWebTokenReport(workersDir, date = localDateString()) {
  return cache.get(JSON.stringify(['report', { workersDir, date }]))?.value || null;
}
export function readWebTokens(workersDir, { action = 'report', ...options } = {}) {
  const input = { workersDir, ...(action === 'report' ? { date: options.date || localDateString() } : {}), ...options };
  // Omit undefined filters so worker-list peeks and token-page reads share a key.
  for (const key of Object.keys(input)) if (input[key] == null) delete input[key];
  const key = JSON.stringify([action, input]), hit = cache.get(key);
  if (hit && Date.now() - hit.at < 2000) return Promise.resolve(hit.value);
  if (freemem() < resourcePolicy().minFreeBytes) {
    if (hit) return Promise.resolve({ ...hit.value, statisticsDeferred: true, statisticsNote: '内存紧张，暂用已有统计快照；原始消耗继续记录。' });
    return Promise.reject(new Error('内存紧张，暂缓历史统计计算，请稍后重试；原始消耗仍继续记录'));
  }
  if (inFlight.has(key)) return inFlight.get(key);
  if (pending.size >= 8) return Promise.reject(new Error('统计读取繁忙，请稍后重试'));
  const w = tokenWorker(), id = ++serial;
  const promise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); if (!pending.size) w.unref(); reject(new Error('统计读取超时')); }, 60000);
    pending.set(id, { resolve, reject, timer, worker: w }); w.ref(); w.postMessage({ id, action, input });
  }).then(value => { cache.delete(key); cache.set(key, { at: Date.now(), value }); if (cache.size > 16) cache.delete(cache.keys().next().value); return value; })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, promise); return promise;
}
