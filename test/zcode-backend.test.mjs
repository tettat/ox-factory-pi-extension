import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildZcodeCliArgs, createZcodeStreamState, zcodeMessageToEvents, extractZcodeUsage, readZcodeRuntime, runZcodeWorkerStreaming } from '../zcode-backend.mjs';
import { normalizeOutsourceProfile } from '../outsource-agents.mjs';
import { buildOutsourceZcodeWorker } from '../outsource-runner.mjs';
import { scanWorkerEntries } from '../worker-registry-snapshot.mjs';

const runtime = { command: 'node', args: ['zcode.mjs'], model: 'glm-test', thinking: 'high' };
const event = (type, payload = {}, rest = {}) => ({ type, sessionId: 's1', payload, ...rest });

test('native CLI uses yolo and exact resume, never ignored model/effort flags', () => {
  assert.deepEqual(buildZcodeCliArgs({ worker: { zcodeSessionId: 's1', zcodeSessionInitialized: true }, prompt: 'hello' }),
    ['-p', 'hello', '--output-format', 'stream-json', '--mode', 'yolo', '--resume', 's1']);
  assert.throws(() => buildZcodeCliArgs({ worker: { zcodeSessionInitialized: true }, prompt: 'x' }), /binding missing/);
});

test('text, reasoning, tools, nested sessions and duplicate events stay separate', () => {
  const s = createZcodeStreamState();
  assert.equal(zcodeMessageToEvents(event('session.created'), s)[0].type, 'zcode_session');
  assert.deepEqual(zcodeMessageToEvents(event('session.created', {}, { sessionId: 'child' }), s), []);
  assert.deepEqual(zcodeMessageToEvents(event('model.streaming', { kind: 'text_delta', delta: 'child' }, { sessionId: 'child' }), s), []);
  const m = event('model.streaming', { kind: 'text_delta', delta: '你好' }, { eventId: 'a' });
  assert.equal(zcodeMessageToEvents(m, s)[0].text, '你好');
  assert.deepEqual(zcodeMessageToEvents(m, s), []);
  assert.equal(zcodeMessageToEvents(event('model.streaming', { kind: 'reasoning_delta', delta: '思考' }), s)[0].type, 'thinking');
  assert.equal(zcodeMessageToEvents(event('tool.updated', { kind: 'started', toolCallId: 't', toolName: 'read' }), s)[0].name, 'read');
  assert.equal(zcodeMessageToEvents(event('tool.updated', { kind: 'result', toolCallId: 't', result: 'ok' }), s)[0].type, 'tool_end');
  assert.equal(s.output, '你好');
  assert.throws(() => zcodeMessageToEvents(event('session.resumed', {}, { sessionId: 'wrong' }), s), /different session/);
});

test('cache inclusive input is normalized; closing usage does not double count', () => {
  const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 10, reasoningTokens: 5 };
  assert.deepEqual(extractZcodeUsage(usage), { inputTokens: 60, cachedInputTokens: 40, cacheReadTokens: 30, cacheWriteTokens: 10, outputTokens: 20, reasoningOutputTokens: 5, totalTokens: 120 });
  const s = createZcodeStreamState();
  zcodeMessageToEvents(event('turn.completed', { usage }, { turnId: 'turn1' }), s);
  zcodeMessageToEvents({ type: 'result', sessionId: 's1', response: 'ok', usage }, s);
  assert.equal(s.usage.totalTokens, 120);
});

test('headless turn-start binds the session before tools or a final result', () => {
  const s = createZcodeStreamState();
  assert.equal(zcodeMessageToEvents(event('turn.started'), s)[0].type, 'zcode_session');
  assert.equal(s.sessionId, 's1');
  assert.deepEqual(zcodeMessageToEvents(event('turn.started', {}, { sessionId: 'child' }), s), []);
});

test('outsource selects native backend, preserves runtime path, starts fresh', () => {
  const p = normalizeOutsourceProfile({ name: 'glm', backend: 'zcode', model: runtime.model, thinking: 'high', zcodeConfigFile: 'private.json' });
  const w = buildOutsourceZcodeWorker({ ...p, zcodeSessionId: 'old' });
  assert.equal(w.zcodeConfigFile, 'private.json');
  assert.equal(w.zcodeSessionId, undefined);
  assert.equal(w.thinking, 'high');
});

test('registry snapshots retain binding and runtime after updates', () => {
  const make = (customType, data) => ({ type: 'custom', customType, data: { workerId: 'glm', ...data } });
  const workers = scanWorkerEntries([
    make('ox-worker-hire', { backend: 'zcode', zcodeConfigFile: 'private.json', zcodeCwd: 'workspace', zcodeSessionInitialized: false }),
    make('ox-worker-config', { zcodeSessionId: 's1', zcodeSessionInitialized: true, zcodeCommand: 'node.exe' }),
  ]);
  assert.equal(workers.get('glm').zcodeSessionId, 's1');
  assert.equal(workers.get('glm').zcodeSessionInitialized, true);
  assert.equal(workers.get('glm').zcodeConfigFile, 'private.json');
  assert.equal(workers.get('glm').zcodeCwd, 'workspace');
});

async function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), 'ox-zcode-'));
  try { await run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function mockSpawn(messages, code = 0, options = {}) {
  return (command, args, spawnOptions) => {
    options.capture?.({ command, args, spawnOptions });
    const proc = new EventEmitter(); proc.stdout = new PassThrough(); proc.stderr = new PassThrough();
    proc.kill = () => { options.killed = true; queueMicrotask(() => proc.emit('close', 1, 'SIGTERM')); };
    queueMicrotask(() => {
      for (const m of messages) {
        const bytes = Buffer.from(typeof m === 'string' ? m : JSON.stringify(m) + '\n');
        // Also exercise UTF-8 and partial NDJSON boundary decoding.
        for (const b of bytes) proc.stdout.write(Buffer.from([b]));
      }
      proc.stdout.end(); proc.emit('close', code);
    });
    return proc;
  };
}

test('streaming invocation persists binding, returns usage/output and keeps keys out of argv', () => fixture(async dir => {
  const patches = [], events = []; let launch;
  const result = await runZcodeWorkerStreaming({ worker: { id: 'employee', model: runtime.model }, task: 'say hello', workersDir: dir, cwd: dir,
    runtime, onWorkerPatch: p => patches.push(p), spawnImpl: mockSpawn([
      event('session.created'), event('model.streaming', { kind: 'text_delta', delta: '你好' }),
      { type: 'result', sessionId: 's1', turnId: 't1', response: '你好', usage: { inputTokens: 10, outputTokens: 2 } },
    ], 0, { capture: c => { launch = c; } }),
  }, e => events.push(e));
  assert.equal(result.exitCode, 0); assert.equal(result.output, '你好'); assert.equal(result.totalTokens, 12);
  assert.equal(patches[0].zcodeSessionId, 's1'); assert.equal(patches[0].zcodeSessionInitialized, true);
  assert.equal(launch.spawnOptions.shell, false);
  assert.match(launch.spawnOptions.env.ZCODE_SESSION_DB_PATH, /zcode.*employee.*db.sqlite/);
  assert.equal(events.at(-1).type, 'done');
}));

test('missing closing result is failure even with successful process exit', () => fixture(async dir => {
  const result = await runZcodeWorkerStreaming({ worker: { id: 'x' }, runtime, workersDir: dir, spawnImpl: mockSpawn([event('session.created')]) });
  assert.equal(result.exitCode, 1); assert.match(result.errorMessage, /without a final result/);
  assert.equal(result.zcodeSessionId, 's1');
}));

test('malformed stream fails without exposing invalid input', () => fixture(async dir => {
  const opts = {};
  const result = await runZcodeWorkerStreaming({ worker: { id: 'x' }, runtime, workersDir: dir, spawnImpl: mockSpawn(['secret invalid json\n'], 0, opts) });
  assert.equal(result.exitCode, 1); assert.doesNotMatch(result.errorMessage, /secret/); assert.equal(opts.killed, true);
}));

test('model mismatch and pre-launch cancellation cannot start native CLI', () => fixture(async dir => {
  const spawnImpl = () => assert.fail('must not launch');
  await assert.rejects(runZcodeWorkerStreaming({ worker: { id: 'x', model: 'wrong' }, runtime, workersDir: dir, spawnImpl }), /model must match/);
  const c = new AbortController(); c.abort();
  const r = await runZcodeWorkerStreaming({ worker: { id: 'x' }, runtime, workersDir: dir, spawnImpl, signal: c.signal });
  assert.equal(r.stopReason, 'aborted');
}));

test('runtime config fails closed when missing or malformed', () => fixture(async dir => {
  assert.throws(() => readZcodeRuntime(dir), /missing or invalid/);
  mkdirSync(join(dir, 'config')); const file = join(dir, 'config/zcode-runtime.json');
  writeFileSync(file, JSON.stringify(runtime)); assert.equal(readZcodeRuntime(dir).model, runtime.model);
  writeFileSync(file, JSON.stringify({ ...runtime, env: { BAD: 1 } }));
  assert.throws(() => readZcodeRuntime(dir), /environment/);
}));

test('cancellation after launch kills only its own child and preserves session', () => fixture(async dir => {
  const controller = new AbortController(); let killed = 0;
  const spawnImpl = () => {
    const p = new EventEmitter(); p.stdout = new PassThrough(); p.stderr = new PassThrough();
    p.kill = () => { killed++; queueMicrotask(() => p.emit('close', null, 'SIGTERM')); };
    queueMicrotask(() => { p.stdout.write(JSON.stringify(event('session.created')) + '\n'); controller.abort(); });
    return p;
  };
  const r = await runZcodeWorkerStreaming({ worker: { id: 'x' }, runtime, workersDir: dir, spawnImpl, signal: controller.signal });
  assert.equal(killed, 1); assert.equal(r.stopReason, 'aborted'); assert.equal(r.zcodeSessionId, 's1');
}));

test('child spawn error becomes failed result rather than an empty success', () => fixture(async dir => {
  const spawnImpl = () => {
    const p = new EventEmitter(); p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.kill = () => {};
    queueMicrotask(() => p.emit('error', new Error('spawn EPERM'))); return p;
  };
  const r = await runZcodeWorkerStreaming({ worker: { id: 'x' }, runtime, workersDir: dir, spawnImpl });
  assert.equal(r.exitCode, 1); assert.match(r.errorMessage, /EPERM/);
}));
