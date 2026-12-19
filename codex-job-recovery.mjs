import { CodexAppServerClient, getCodexServerUrl } from './codex-backend.mjs';
import { listHealthyJobs } from './jobs.mjs';

const STARTUP_ERROR = 'previous Pi process exited before this in-process job completed';
const OPEN = new Set(['queued', 'running', 'orphan-running']);

function uuidTime(id) {
  const value = String(id || '').replaceAll('-', '');
  return /^[0-9a-f]{32}$/i.test(value) && value[12] === '7'
    ? Number.parseInt(value.slice(0, 12), 16) : NaN;
}

function userText(item) {
  return (item?.content || []).filter(c => c.type === 'text').map(c => c.text || '').join('\n');
}

function inputMatches(job, item, deferred = false) {
  const text = String(job.task || '').trim();
  const created = Date.parse(job.createdAt);
  const sent = uuidTime(item?.id);
  // Repeated short prompts from older turns must not be mistaken for this job.
  return Boolean(text && Number.isFinite(created) && Number.isFinite(sent)
    && (deferred ? sent >= created - 5000 : Math.abs(created - sent) < 120_000)
    && userText(item).includes(text));
}

export function planActiveCodexJobRecovery(worker, thread, jobs) {
  if (thread?.id !== worker.codexThreadId || thread?.status?.type !== 'active') return null;
  const turn = [...(thread.turns || [])].reverse().find(t => t.status === 'inProgress');
  const inputs = turn?.items?.filter(i => i.type === 'userMessage') || [];
  if (!turn || !inputs.length) return null;
  const candidates = jobs.filter(j => j.worker === worker.id
    && (OPEN.has(j.status) || (j.status === 'stale' && j.error === STARTUP_ERROR))
    && j.deliveryMode !== 'steer'
    && (!j.codexThreadId || j.codexThreadId === thread.id)
    && (j.codexTurnId === turn.id || inputMatches(j, inputs[0])));
  if (candidates.length !== 1) return null;
  const job = candidates[0];
  const otherOpen = jobs.filter(j => j.worker === worker.id && j.id !== job.id && OPEN.has(j.status));
  const deliveredSteers = otherOpen.filter(j => j.deliveryMode === 'steer'
    && inputs.some(i => inputMatches(j, i, true)));
  const deliveredIds = new Set(deliveredSteers.map(j => j.id));
  const queued = otherOpen.filter(j => j.status === 'queued' && !deliveredIds.has(j.id));
  return {
    worker, job, turnId: turn.id, threadId: thread.id, deliveredSteers, queued,
    output: (turn.items || []).filter(i => i.type === 'agentMessage').map(i => i.text || '').join(''),
  };
}

export async function findActiveCodexJobRecoveries({ workers, workersDir, clientFactory = url => new CodexAppServerClient(url) }) {
  const jobs = listHealthyJobs(workersDir, { limit: 10000 });
  const byServer = new Map();
  for (const worker of workers) {
    if (worker.backend !== 'codex' || !worker.codexThreadId) continue;
    const url = getCodexServerUrl(worker);
    const group = byServer.get(url) || [];
    group.push(worker);
    byServer.set(url, group);
  }
  const plans = [];
  const errors = [];
  for (const [url, group] of byServer) {
    const client = clientFactory(url);
    try {
      await client.connect();
      await client.initialize();
      const loaded = new Set();
      let cursor;
      do {
        const page = await client.request('thread/loaded/list', { cursor, limit: 100 }, 5000);
        for (const id of page.data || []) loaded.add(id);
        cursor = page.nextCursor;
      } while (cursor);
      for (const worker of group) {
        if (!loaded.has(worker.codexThreadId)) continue;
        try {
          const summary = await client.request('thread/read', { threadId: worker.codexThreadId, includeTurns: false }, 5000);
          if (summary.thread.status?.type !== 'active') continue;
          const read = await client.request('thread/read', { threadId: worker.codexThreadId, includeTurns: true }, 15000);
          const plan = planActiveCodexJobRecovery(worker, read.thread, jobs);
          if (plan) plans.push(plan);
          else errors.push({ worker: worker.id, error: 'Active Codex turn has no unambiguous matching factory job' });
        } catch (error) { errors.push({ worker: worker.id, error: error.message }); }
      }
    } catch (error) { errors.push({ error: error.message }); }
    finally { client.close(); }
  }
  return { plans, errors };
}

// A steer queued during connection setup must be delivered as soon as the
// active turn is known, rather than waiting for the entire turn to finish.
export function takeReadyCodexSteers(queue, ready) {
  if (!ready) return [];
  const readyItems = queue.filter(item => item.job.deliveryMode === 'steer');
  for (const item of readyItems) queue.splice(queue.indexOf(item), 1);
  return readyItems;
}
