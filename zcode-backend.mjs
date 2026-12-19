import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { buildWorkerSystemPrompt, buildWorkerTaskPrompt } from './worker-prompts.mjs';

const clean = v => String(v ?? '').trim();
const count = v => Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0;
export function extractZcodeUsage(u = {}) {
  // Native AI SDK v6 input includes cache. Factory non-Codex counters exclude it.
  const cachedInputTokens = count(u.cacheReadTokens) + count(u.cacheWriteTokens);
  const inputTokens = Math.max(0, count(u.inputTokens) - cachedInputTokens);
  const outputTokens = count(u.outputTokens);
  return { inputTokens, cachedInputTokens, cacheReadTokens: count(u.cacheReadTokens), cacheWriteTokens: count(u.cacheWriteTokens), outputTokens,
    reasoningOutputTokens: count(u.reasoningTokens), totalTokens: inputTokens + cachedInputTokens + outputTokens };
}
export function buildZcodeCliArgs({ worker = {}, prompt }) {
  if (worker.zcodeSessionInitialized && !clean(worker.zcodeSessionId)) throw new Error('ZCode session binding missing; refusing a blank replacement session');
  const args = ['-p', prompt, '--output-format', 'stream-json', '--mode', 'yolo'];
  if (clean(worker.zcodeSessionId)) args.push('--resume', clean(worker.zcodeSessionId));
  return args;
}
export function createZcodeStreamState(worker = {}) {
  return { sessionId: clean(worker.zcodeSessionId), observedSession: false, seenFinal: false,
    output: '', turns: new Map(), tools: new Map(), toolInputs: new Map(), seen: new Set(), worker };
}
export function zcodeMessageToEvents(m, s) {
  if (!m || typeof m !== 'object') return [];
  if (m.eventId) { if (s.seen.has(m.eventId)) return []; s.seen.add(m.eventId); }
  const events = [], p = m.payload || {};
  // Headless CLI subscribes after creating/resuming its session, so turn.started
  // can be the first visible root-session event. Persist that binding before tools run.
  if (m.sessionId && ['session.created', 'session.resumed', 'turn.started', 'result'].includes(m.type)) {
    if (s.sessionId && s.sessionId !== m.sessionId) {
      if (['session.created', 'turn.started'].includes(m.type)) return []; // Native subagent, not a new employee binding.
      throw new Error('ZCode resumed a different session; refusing rebinding');
    }
    s.sessionId = m.sessionId;
    if (!s.observedSession) { s.observedSession = true; events.push({ type: 'zcode_session', sessionId: s.sessionId }); }
  }
  // Background/subagent session output must not masquerade as this employee's reply.
  if (m.sessionId && s.sessionId && m.sessionId !== s.sessionId) return events;
  if (m.type === 'model.streaming' && p.kind === 'text_delta' && typeof p.delta === 'string') {
    s.output += p.delta; events.push({ type: 'text', text: p.delta });
  }
  if (m.type === 'model.streaming' && p.kind === 'reasoning_delta') events.push({ type: 'thinking', text: String(p.delta || '') });
  if (m.type === 'model.streaming' && p.kind === 'tool_call' && p.toolCallId) {
    if (p.toolName) s.tools.set(p.toolCallId, p.toolName);
    s.toolInputs.set(p.toolCallId, p.input);
  }
  if (m.type === 'tool.updated') {
    const key = p.toolCallId, name = p.toolName || s.tools.get(key) || 'tool';
    if (p.kind === 'started') { s.tools.set(key, name); events.push({ type: 'tool_start', name, args: p.input ?? s.toolInputs.get(key) ?? {} }); }
    if (p.kind === 'progress') events.push({ type: 'tool_output', name, text: String(p.stdoutTail || p.stderrTail || '') });
    if (['result', 'error'].includes(p.kind)) events.push({ type: 'tool_end', name, result: p.result || p.error, isError: p.kind === 'error' });
  }
  if (m.type === 'turn.failed') { s.error = p.error?.message || p.message || 'ZCode turn failed'; events.push({ type: 'error', message: s.error }); }
  if (m.type === 'turn.completed' && p.usage) s.turns.set(m.turnId || 'prompt', extractZcodeUsage(p.usage));
  if (m.type === 'result') {
    s.seenFinal = true; s.output = String(m.response ?? s.output);
    // Closing usage repeats a turn snapshot, not an additional model request.
    if (m.usage && (m.turnId || s.turns.size <= 1)) {
      s.turns.set(m.turnId || s.turns.keys().next().value || 'prompt', extractZcodeUsage(m.usage));
    }
    if (['failed', 'error', 'cancelled'].includes(m.projection?.status)) s.error ||= `ZCode result: ${m.projection.status}`;
  }
  if ((m.type === 'result' || m.type === 'turn.completed') && s.turns.size) {
    const usage = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
    for (const u of s.turns.values()) for (const key of Object.keys(usage)) usage[key] += u[key];
    s.usage = usage;
    events.push({ type: 'usage', ...usage, tokenUsageSchema: 'zcode-exclusive-v1' });
  }
  return events;
}
export function readZcodeRuntime(workersDir, configFile) {
  const file = configFile || process.env.OX_ZCODE_CONFIG_FILE || join(workersDir, 'config', 'zcode-runtime.json');
  let c; try { c = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error('ZCode runtime configuration missing or invalid'); }
  if (!clean(c.command) || !Array.isArray(c.args) || c.args.some(a => typeof a !== 'string')) throw new Error('Invalid ZCode command/args');
  if (c.env && (typeof c.env !== 'object' || Array.isArray(c.env) || Object.values(c.env).some(v => typeof v !== 'string'))) throw new Error('Invalid ZCode environment');
  return c;
}
export async function runZcodeWorkerStreaming(options, onEvent = () => {}) {
  const { worker, task, project, additionalContext, workersDir = process.cwd(), signal, agentDef, onWorkerPatch, systemPromptOverride } = options;
  const runtime = options.runtime || readZcodeRuntime(workersDir, worker.zcodeConfigFile);
  // CLI has no --model/--effort flags. Never silently display an ignored selection.
  if (worker.model && worker.model !== runtime.model) throw new Error('ZCode worker model must match its native runtime configuration');
  if (worker.thinking && worker.thinking !== runtime.thinking) throw new Error('ZCode reasoning must match its native runtime configuration');
  const cwd = worker.zcodeCwd || options.cwd || process.cwd();
  const prompt = [systemPromptOverride ?? (worker.zcodeSessionInitialized ? '' : buildWorkerSystemPrompt(worker, { workersDir, backend: 'zcode', agentDef })),
    buildWorkerTaskPrompt({ task, project, additionalContext })].filter(Boolean).join('\n\n');
  const args = [...runtime.args, ...buildZcodeCliArgs({ worker, prompt })];
  const storage = join(resolve(workersDir), 'zcode', encodeURIComponent(worker.id)); mkdirSync(storage, { recursive: true });
  const state = createZcodeStreamState(worker);
  const result = { exitCode: 1, output: '', stderr: '', turns: 0, model: runtime.model,
    ...extractZcodeUsage(), zcodeSessionId: worker.zcodeSessionId || '' };
  if (signal?.aborted) return { ...result, stopReason: 'aborted', errorMessage: 'ZCode invocation cancelled before launch' };
  const spawnImpl = options.spawnImpl || spawn;
  await new Promise(resolveDone => {
    let proc, settled = false, buffer = '', killTimer;
    const decoder = new StringDecoder('utf8');
    const finish = (code, sig) => {
      if (settled) return; settled = true; clearTimeout(killTimer); signal?.removeEventListener('abort', abort);
      if (buffer.trim()) line(buffer);
      result.exitCode = code ?? 1;
      if (sig || signal?.aborted) { result.stopReason = 'aborted'; state.error ||= 'ZCode invocation cancelled'; }
      resolveDone();
    };
    const abort = () => { proc?.kill('SIGTERM'); killTimer = setTimeout(() => { if (!settled) proc?.kill('SIGKILL'); }, 5000); killTimer.unref?.(); };
    const line = value => {
      if (!value.trim()) return;
      try {
        const message = JSON.parse(value);
        for (const event of zcodeMessageToEvents(message, state)) {
          if (event.type === 'zcode_session') {
            onWorkerPatch?.({ zcodeSessionId: event.sessionId, zcodeSessionInitialized: true, zcodeCwd: cwd });
          }
          onEvent(event);
        }
      } catch { state.error ||= 'Invalid ZCode event stream or session binding'; abort(); }
    };
    try {
      proc = spawnImpl(worker.zcodeCommand || runtime.command, args, { cwd, shell: false, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...runtime.env, ZCODE_STORAGE_DIR: storage, ZCODE_SESSION_DB_PATH: join(storage, 'db.sqlite') } });
      proc.stdout.on('data', chunk => {
        buffer += decoder.write(chunk);
        if (buffer.length > 16 * 1024 * 1024) { state.error = 'ZCode event exceeds 16 MiB'; abort(); return; }
        let pos; while ((pos = buffer.indexOf('\n')) >= 0) { const value = buffer.slice(0, pos); buffer = buffer.slice(pos + 1); line(value); }
      });
      proc.stdout.on('end', () => { buffer += decoder.end(); });
      proc.stderr.on('data', chunk => { result.stderr = (result.stderr + chunk.toString()).slice(-32000); });
      proc.on('error', error => { state.error = error.message; finish(1); });
      proc.on('close', finish);
      signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    } catch (e) { state.error = e.message; finish(1); }
  });
  if (!state.seenFinal && !state.error) state.error = 'ZCode exited without a final result; completion not confirmed';
  Object.assign(result, state.usage || {}, { output: state.output, zcodeSessionId: state.sessionId, turns: state.turns.size || (state.seenFinal ? 1 : 0) });
  if (state.error || result.exitCode !== 0) {
    result.exitCode ||= 1; result.errorMessage = state.error || result.stderr || 'ZCode failed';
    onEvent({ type: 'error', message: result.errorMessage });
  }
  onEvent({ type: 'done', ...result });
  return result;
}
