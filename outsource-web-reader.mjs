import { Worker } from 'node:worker_threads';
import { resolve } from 'node:path';

const readers = new Map();

export function createOutsourceWebReader(workersDir) {
  const worker = new Worker(new URL('./outsource-web-index.mjs', import.meta.url), {
    workerData: { outsourceWebReader: true, workersDir },
    execArgv: process.execArgv.filter(arg => !arg.startsWith('--input-type')),
    resourceLimits: { maxOldGenerationSizeMb: 384 },
  });
  const pending = new Map();
  const inFlight = new Map();
  let serial = 0;
  let failed = null;
  worker.unref();
  const fail = error => {
    failed = error;
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    pending.clear();
  };
  worker.on('error', fail);
  worker.on('exit', code => fail(new Error(`outsource read worker exited (${code})`)));
  worker.on('message', message => {
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    if (!pending.size) worker.unref();
    if (message.error) entry.reject(new Error(message.error)); else entry.resolve(message.value);
  });
  const dispatch = (action, input) => new Promise((resolve, reject) => {
    if (failed) { reject(failed); return; }
    if (pending.size >= 8) { reject(new Error('外包读取繁忙，请稍后重试')); return; }
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      if (!pending.size) worker.unref();
      reject(new Error('outsource read timed out'));
    }, 60_000);
    pending.set(id, { resolve, reject, timer }); worker.ref();
    worker.postMessage({ id, action, input });
  });
  const request = (action, input) => {
    const key = JSON.stringify([action,input]);
    if (inFlight.has(key)) return inFlight.get(key);
    const promise = dispatch(action,input).finally(() => inFlight.delete(key));
    inFlight.set(key,promise); return promise;
  };
  return { list: filters => request('list', filters || {}),
    detail: (runId, options = {}) => request('detail', { ...options, runId }),
    close: () => worker.terminate(), get failed() { return failed; } };
}

function reader(workersDir) {
  const key = resolve(workersDir);
  if (!readers.has(key) || readers.get(key).failed) readers.set(key, createOutsourceWebReader(key));
  return readers.get(key);
}

export const listOutsourceWebRuns = (workersDir, filters) => reader(workersDir).list(filters);
export const getOutsourceWebRun = (workersDir, id, options) => reader(workersDir).detail(id, options);
