import { freemem, totalmem } from 'node:os';
import { mkdirSync, rmdirSync, openSync, writeFileSync, closeSync, readFileSync, unlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function resourcePolicy(env = process.env, total = totalmem()) {
  const number = (key, fallback, min, max) => Number.isFinite(Number(env[key])) && env[key] !== '' ? Math.max(min, Math.min(max, Number(env[key]))) : fallback;
  return { minFreeBytes: number('OX_FACTORY_MIN_FREE_MB', Math.max(1024, total / 1048576 * 0.06), 0, 65536) * 1048576,
    maxOutsource: Math.floor(number('OX_FACTORY_MAX_OUTSOURCE', 4, 1, 64)) };
}
// Only external outsource executions hold slots. Employee coordinators must not
// occupy the same pool while waiting for their children (parent/child deadlock).
export async function acquireResources({ workersDir, jobId, outsource = false, signal, onWaiting, cancelled, memory = freemem,
  policy = resourcePolicy(), pollMs = 2000 } = {}) {
  const dir = join(workersDir, '.resource-slots');
  if (outsource) mkdirSync(dir, { recursive: true });
  let reported = false;
  while (true) {
    signal?.throwIfAborted();
    if (cancelled?.()) throw new Error('Task cancelled while waiting for resources');
    let path;
    const free = memory();
    if (free >= policy.minFreeBytes) {
      if (!outsource) return () => {};
      for (let i = 0; i < policy.maxOutsource; i++) {
        const candidate = join(dir, `${i}.json`);
        const guard = candidate + '.guard';
        try { mkdirSync(guard); }
        catch (error) {
          if (error.code !== 'EEXIST') throw error;
          // A guard protects only synchronous local operations. Recover an
          // abandoned guard after a minute, not a live execution lease.
          try { if (Date.now() - statSync(guard).mtimeMs > 60000) rmdirSync(guard); } catch {}
          continue;
        }
        try {
          const fd = openSync(candidate, 'wx');
          try { writeFileSync(fd, JSON.stringify({ pid: process.pid, jobId, at: Date.now() })); } finally { closeSync(fd); }
          path = candidate; break;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          try {
            const raw = readFileSync(candidate, 'utf8');
            let owner;
            try { owner = JSON.parse(raw); } catch { if (Date.now() - statSync(candidate).mtimeMs < 60000) continue; }
            let alive = true;
            if (owner?.pid) { try { process.kill(owner.pid, 0); } catch (e) { alive = e.code !== 'ESRCH'; } }
            if (!owner || !alive) { if (readFileSync(candidate, 'utf8') === raw) unlinkSync(candidate); }
          } catch {}
        } finally { try { rmdirSync(guard); } catch {} }
      }
      if (path) {
        let released = false;
        return () => { if (released) return; released = true; try { const owner = JSON.parse(readFileSync(path,'utf8')); if (owner.pid === process.pid && owner.jobId === jobId) unlinkSync(path); } catch {} };
      }
    }
    if (!reported) { await onWaiting?.({ reason: free < policy.minFreeBytes ? 'low-memory' : 'outsource-capacity', freeBytes: free }); reported = true; }
    await delay(pollMs, undefined, { signal });
  }
}
