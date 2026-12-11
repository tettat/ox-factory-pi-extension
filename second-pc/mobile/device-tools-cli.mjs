#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createCodexPhoneRuntime } from './device-tools-runtime.mjs';
import {phoneControlResult} from './phone-control-result.mjs';

// The request file includes a stable operationId and createdAt. Re-run the same
// file after transport uncertainty; never generate a second create operation.
const [action, workersDir, fileOrId, ...extra] = process.argv.slice(2);
if (action==='--help') {
  console.log('device-tools-cli.mjs list|call|result|wait|ack WORKERS_DIR [REQUEST_FILE|OPERATION_ID]\nCodex runtime identity and an explicit local owner/admin grant are required.\ncall JSON: {operationId,createdAt,deviceId?,action,body}. Keep the same file on retry.\nwait listens for the existing operation receipt (up to 90s); never resubmits.\nOnly done + result.ok=true means success; acknowledge saved results with ack.');
  process.exit(0);
}
try {
  if (extra.length || !['list', 'call', 'result', 'ack', 'wait'].includes(action) || !workersDir || action==='list' && fileOrId) throw Error('DEVICE_TOOL_ARGUMENTS_INVALID');
  const client = createCodexPhoneRuntime({workersDir,threadId:process.env.CODEX_THREAD_ID});
  let result;
  if (action === 'call') {
    const raw = readFileSync(fileOrId, 'utf8'); if (raw.length > 16000) throw Error('REQUEST_TOO_LARGE');
    result = await client.execute('call',JSON.parse(raw));
  } else result = await client.execute(action,action==='list'?{}:{operationId:fileOrId});
  process.stdout.write(JSON.stringify(phoneControlResult(workersDir,result)) + '\n');
} catch (e) { process.stderr.write(JSON.stringify({ error: e.code || (/^[A-Z_]+$/.test(e.message) ? e.message : 'DEVICE_TOOL_CLIENT_FAILED') }) + '\n'); process.exitCode = 1; }
