#!/usr/bin/env node
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { getWorkerRegistrySnapshot } from './worker-registry-snapshot.mjs';
import { readWorkerAttention, workerAttention, setWorkerAttention } from './worker-attention.mjs';
const args = process.argv.slice(2), arg = key => args[args.indexOf(key) + 1];
try {
 const dir = resolve(args.includes('--workers-dir') ? arg('--workers-dir') : '.pi/workers');
 if (!process.env.OX_FACTORY_MAIN_SESSION_FILE && existsSync(resolve(dir, '../service/main.jsonl'))) process.env.OX_FACTORY_MAIN_SESSION_FILE = resolve(dir, '../service/main.jsonl');
 const workers = getWorkerRegistrySnapshot(dir);
 if (args[0] === 'list') console.log(JSON.stringify({ workers: [...workers.keys()].map(w => workerAttention(readWorkerAttention(dir), w)) }, null, 2));
 else if (args[0] === 'set') {
   const input = { worker: arg('--worker') };
   if (args.includes('--manager')) input.manager = arg('--manager') === 'user' ? null : arg('--manager');
   if (args.includes('--attention')) input.attention = arg('--attention');
   console.log(JSON.stringify(setWorkerAttention(dir, input, workers, 'Codex')));
 } else throw Error('用法: worker-attention-cli.mjs list | set --worker 员工 [--manager 负责人|user] [--attention auto|follow|mute|collapse] [--workers-dir DIR]');
} catch (error) { console.error(error.message); process.exitCode = 1; }
