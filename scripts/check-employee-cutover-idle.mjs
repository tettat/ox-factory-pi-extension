import { resolve } from 'node:path';
import { isTerminalJob, listHealthyJobs } from '../jobs.mjs';
import { listWebTalkRequests } from '../web-talk.mjs';
import { listWorkerTaskRequests } from '../task-requests.mjs';

const dir = resolve(process.argv[2] || '.pi/workers');
const active = listHealthyJobs(dir, { limit: Infinity }).filter(j => !isTerminalJob(j));
const inFlight = x => x.status === 'pending' || x.status === 'processing';
const pending = listWebTalkRequests(dir, { limit: Infinity }).filter(inFlight).length
  + listWorkerTaskRequests(dir, { limit: Infinity }).filter(inFlight).length;
console.log(JSON.stringify({ idle: active.length === 0 && pending === 0, active: active.length, pending }));
