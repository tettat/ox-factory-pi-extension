// Unified multi-employee kernel hosting all formal factory backends (AGY, Codex,
// Kimi, ZCode, Claude, Pi) without requiring the legacy Pi daemon.
// Supports images, same-backend & cross-backend model switching, queue control,
// Mobile/Web talk ingestion, employee comm/task assignment, and cross-device peers.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, rmdirSync, statSync, unlinkSync, watch, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { canSteerAgyAcp, steerAgyAcp } from './agy-acp.mjs';
import { sameAgyCwd } from './agy-resume.mjs';
import { makeAgyImagePrompt } from './agy-image-input.mjs';
import { assertAgyWorkerBinding, resolveAgyHireModel, runAgyWorkerStreaming } from './agy-worker.mjs';
import { runClaudeWorkerStreaming } from './claude-backend.mjs';
import { createCodexWorkerThread, runCodexWorkerStreaming, steerCodexWorker } from './codex-backend.mjs';
import {
  hasPermission, listMessages, markMessageRead,
  sendAuthorizedMessage, sendTaskResultMessage,
} from './comm.mjs';
import {
  cachedHubState, fetchHubState, mergeHubWorkers, syncLocalFactory,
} from './device-hub-client.mjs';
import { peerRequest } from './device-peer-client.mjs';
import {
  appendJobEvent, createJob, isTerminalJob, listHealthyJobs, readJob, updateJob,
} from './jobs.mjs';
import { runKimiWorkerStreaming } from './kimi-backend.mjs';
import {
  cancelModelSwitch, cleanSwitchHandoff, pendingModelSwitches,
  readModelSwitch, requestModelSwitch, SWITCH_HANDOFF_TASK,
  updatePendingModelSwitch, validateCodexSwitch,
} from './model-switch.mjs';
import { piProviderArgs } from './pi-provider-invocation.mjs';
import { readPublicConversation } from './public-conversation.mjs';
import { acquireResources } from './resource-admission.mjs';
import { normalizeSourceDevice } from './source-device.mjs';
import {
  assertTalkImageBackendSupported, bindTalkAttachments, buildPiAttachmentArgs,
  buildPiAttachmentReferenceContext, createTalkAttachment, materializeTalkAttachments,
  normalizeTalkAttachmentMentions, orderTalkAttachmentsForMentions,
  resolveTalkAttachmentIds,
} from './talk-attachments.mjs';
import {
  markFactoryTaskQueued, markFactoryTaskRunning, settleFactoryTaskExecution,
} from './task-board.mjs';
import {
  acceptWorkerTaskRequest, claimWorkerTaskRequest, createWorkerTaskRequest,
  failWorkerTaskRequest, listPendingWorkerTaskRequests, hasProcessingWorkerTasks, workerTaskRequestsFile,
  recoverStaleWorkerTaskRequests, reportWorkerTaskResult,
} from './task-requests.mjs';
import {
  acceptWebTalkJobControlRequest, acceptWebTalkRequest, claimWebTalkRequest,
  failWebTalkJobControlRequest, failWebTalkRequest,
  listPendingWebTalkJobControlRequests, listPendingWebTalkRequests, webTalkRequestsFile,
} from './web-talk.mjs';
import { emptyJournalPoll } from './empty-journal-poll.mjs';
import { buildWorkerSystemPrompt, buildWorkerTaskPrompt } from './worker-prompts.mjs';
import {
  getWorkerRegistrySnapshot, readWorkerOverrides, saveWorkerOverride,
} from './worker-registry-snapshot.mjs';
import { runZcodeWorkerStreaming } from './zcode-backend.mjs';

const SUPPORTED_BACKENDS = new Set(['agy', 'codex', 'kimi', 'zcode', 'claude', 'pi']);
const USAGE_KEYS = [
  'inputTokens', 'cachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens',
  'outputTokens', 'reasoningOutputTokens', 'totalTokens', 'tokenUsageSchema',
];
const STREAM_EVENT_TYPES = new Set([
  'text', 'steer', 'usage', 'agy_acp_ready', 'agy_session',
  'codex_thread', 'codex_turn', 'kimi_session', 'zcode_session', 'claude_session',
  'tool_start', 'tool_output', 'tool_end', 'error',
]);

function lockUnifiedKernel(lockFile, scope) {
  const claim = () => {
    const fd = openSync(lockFile, 'wx');
    try {
      writeFileSync(fd, JSON.stringify({ scope, pid: process.pid, startedAt: new Date().toISOString() }));
      return fd;
    } catch (err) {
      closeSync(fd);
      try { unlinkSync(lockFile); } catch {}
      throw err;
    }
  };
  try { return claim(); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  const guard = `${lockFile}.recover`;
  let guardFd = null;
  for (let attempt = 0; attempt < 3 && guardFd == null; attempt++) {
    try {
      guardFd = openSync(guard, 'wx');
      writeFileSync(guardFd, JSON.stringify({ pid: process.pid, at: Date.now() }));
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let stale = false;
      try {
        const gOwner = JSON.parse(readFileSync(guard, 'utf8'));
        if (Number.isSafeInteger(gOwner?.pid) && gOwner.pid > 0) {
          try { process.kill(gOwner.pid, 0); }
          catch (ke) { if (ke.code === 'ESRCH') stale = true; }
        } else if (Date.now() - statSync(guard).mtimeMs > 10_000) {
          stale = true;
        }
      } catch {
        try { if (Date.now() - statSync(guard).mtimeMs > 10_000) stale = true; } catch { stale = true; }
      }
      if (stale) {
        try { unlinkSync(guard); } catch {}
        continue;
      }
      throw Object.assign(new Error('另一进程正在恢复统一内核锁，请稍后重试'), { code: 'EEXIST' });
    }
  }
  if (guardFd == null) throw Object.assign(new Error('无法获取统一内核恢复锁'), { code: 'EEXIST' });
  try {
    let owner;
    try {
      owner = JSON.parse(readFileSync(lockFile, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT' && !existsSync(lockFile)) return claim();
      throw new Error('旧统一内核锁无法解析，拒绝自动删除');
    }
    if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 0) {
      throw new Error('旧统一内核锁归属不明');
    }
    try {
      process.kill(owner.pid, 0);
    } catch (err) {
      if (err.code === 'ESRCH') {
        try { unlinkSync(lockFile); } catch {}
        return claim();
      }
      throw err;
    }
    throw Object.assign(new Error(`已有统一内核进程 (PID ${owner.pid}) 持有当前工厂`), { code: 'EEXIST' });
  } finally {
    closeSync(guardFd);
    try { unlinkSync(guard); } catch {}
  }
}

function resolvePiNodeEntry() {
  const explicit = String(process.env.OX_PI_ENTRY || '').trim();
  if (explicit && existsSync(explicit)) return { command: process.execPath, prefixArgs: [explicit] };
  const candidates = [];
  if (process.env.APPDATA) {
    candidates.push(
      join(process.env.APPDATA, 'npm', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'cli.js'),
      join(process.env.APPDATA, 'npm', 'node_modules', '@mariozechner', 'pi-coding-agent', 'dist', 'cli.js'),
    );
  }
  for (const p of candidates) {
    if (existsSync(p)) return { command: process.execPath, prefixArgs: [p] };
  }
  const customCmd = String(process.env.OX_PI_COMMAND || '').trim();
  if (customCmd && !/\.(?:cmd|bat)$/i.test(customCmd)) return { command: customCmd, prefixArgs: [] };
  if (process.platform !== 'win32') return { command: 'pi', prefixArgs: [] };
  throw new Error('未找到可直接执行（非 shell）的 Pi JS 入口，请设置 OX_PI_ENTRY 或 OX_PI_COMMAND 指向可执行文件');
}

function terminateProcessTree(proc) {
  if (!proc || !proc.pid) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        shell: false, windowsHide: true, stdio: 'ignore',
      });
      killer.unref?.();
    } catch {
      try { proc.kill('SIGKILL'); } catch {}
    }
    return;
  }
  try { proc.kill('SIGTERM'); } catch {}
}

export async function runPiWorkerStreaming(options, onEvent = () => {}) {
  const {
    worker, task, project, cwd, additionalContext,
    attachments = [], attachmentMentions = [], signal, workersDir,
  } = options;
  const sessionFile = worker.sessionFile || join(workersDir, 'sessions', `${worker.id}.jsonl`);
  mkdirSync(join(workersDir, 'sessions'), { recursive: true });
  const args = ['--mode', 'json', '-p', '--session', sessionFile, '--name', `${worker.role || 'worker'}-${worker.id}`];
  args.push(...piProviderArgs(worker, workersDir));
  if (worker.model) args.push('--model', worker.model);
  if (worker.thinking) args.push('--thinking', worker.thinking);

  const systemPrompt = buildWorkerSystemPrompt(worker, { workersDir, backend: 'pi' });
  let tmpDir = null;
  let tmpPromptFile = null;
  if (systemPrompt.trim()) {
    tmpDir = mkdtempSync(join(tmpdir(), 'ox-unified-pi-'));
    tmpPromptFile = join(tmpDir, `agent-${encodeURIComponent(worker.id)}.md`);
    writeFileSync(tmpPromptFile, systemPrompt, 'utf8');
    args.push('--append-system-prompt', tmpPromptFile);
  }

  const ordered = orderTalkAttachmentsForMentions(task, attachments, attachmentMentions);
  const attachmentCtx = buildPiAttachmentReferenceContext(task, attachments, attachmentMentions);
  const taskPrompt = buildWorkerTaskPrompt({
    project,
    task: task || (attachments.length ? '请查看随附图片。' : ''),
    additionalContext: [additionalContext, attachmentCtx].filter(Boolean).join('\n\n') || undefined,
  });
  args.push(...buildPiAttachmentArgs(ordered));
  args.push(taskPrompt);

  const result = {
    exitCode: 0, output: '', stderr: '', turns: 0,
    inputTokens: 0, cachedInputTokens: 0, outputTokens: 0,
    reasoningOutputTokens: 0, totalTokens: 0, model: worker.model || '',
  };

  try {
    if (signal?.aborted) {
      return { ...result, exitCode: 1, stopReason: 'aborted', errorMessage: 'Pi 调用已取消' };
    }
    const { command, prefixArgs } = resolvePiNodeEntry();
    const fullArgs = [...prefixArgs, ...args];
    await new Promise((resolveDone) => {
      let proc;
      let settled = false;
      let buf = '';
      let killTimer = null;
      const finish = (code, sig) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        signal?.removeEventListener('abort', onAbort);
        if (buf.trim()) handleLine(buf);
        result.exitCode = code ?? 1;
        if (sig || signal?.aborted) {
          result.stopReason = 'aborted';
          result.errorMessage ||= 'Pi 调用已取消';
        }
        resolveDone();
      };
      const onAbort = () => {
        terminateProcessTree(proc);
        killTimer = setTimeout(() => { if (!settled) try { proc?.kill('SIGKILL'); } catch {} }, 5000);
        killTimer.unref?.();
      };
      const handleLine = (line) => {
        if (!line.trim()) return;
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.type === 'message_update' && msg.assistantMessageEvent?.type === 'text_delta') {
          const delta = String(msg.assistantMessageEvent.delta || '');
          if (delta) {
            result.output += delta;
            onEvent({ type: 'text', text: delta });
          }
        } else if (msg.type === 'tool_execution_start') {
          onEvent({ type: 'tool_start', name: msg.toolName || 'tool', args: msg.args || {} });
        } else if (msg.type === 'tool_execution_end') {
          onEvent({ type: 'tool_end', name: msg.toolName || 'tool', result: msg.result, isError: Boolean(msg.isError) });
        } else if (msg.type === 'message_end' && msg.message?.role === 'assistant') {
          result.turns += 1;
          const u = msg.message.usage;
          if (u && typeof u === 'object') {
            result.inputTokens += Number(u.input || u.inputTokens || 0);
            result.cachedInputTokens += Number(u.cacheRead || u.cachedInputTokens || 0);
            result.outputTokens += Number(u.output || u.outputTokens || 0);
            result.totalTokens = result.inputTokens + result.cachedInputTokens + result.outputTokens;
            onEvent({
              type: 'usage',
              inputTokens: result.inputTokens,
              cachedInputTokens: result.cachedInputTokens,
              outputTokens: result.outputTokens,
              totalTokens: result.totalTokens,
              model: result.model,
              tokenUsageSchema: 'pi-exclusive-v1',
            });
          }
          if (!result.output && Array.isArray(msg.message.content)) {
            const text = msg.message.content.filter(b => b?.type === 'text').map(b => b.text || '').join('');
            if (text) {
              result.output = text;
              onEvent({ type: 'text', text });
            }
          }
        }
      };
      try {
        proc = (options.spawnImpl || spawn)(command, fullArgs, {
          cwd: cwd || process.cwd(),
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env },
        });
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', (chunk) => {
          buf += chunk;
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            handleLine(line);
          }
        });
        proc.stderr.setEncoding('utf8');
        proc.stderr.on('data', (chunk) => { result.stderr = (result.stderr + chunk).slice(-16000); });
        proc.on('error', (err) => { result.errorMessage = err.message; finish(1); });
        proc.on('close', finish);
        signal?.addEventListener('abort', onAbort, { once: true });
      } catch (err) {
        result.errorMessage = err.message;
        finish(1);
      }
    });
    if (result.exitCode !== 0 && !result.errorMessage) {
      result.errorMessage = result.stderr.trim() || `Pi 进程退出码 ${result.exitCode}`;
    }
    if (result.errorMessage) onEvent({ type: 'error', message: result.errorMessage });
    onEvent({ type: 'done', ...result, text: result.output });
    return result;
  } finally {
    if (tmpPromptFile) try { unlinkSync(tmpPromptFile); } catch {}
    if (tmpDir) try { rmdirSync(tmpDir); } catch {}
  }
}

function buildAssignedTaskPrompt(request) {
  return [
    `你收到一项来自 ${request.from || '用户'} 的工厂派活。`,
    '',
    `task request id: ${request.id}`,
    `source: ${request.source || 'worker'}`,
    `project: ${request.project || 'factory-task'}`,
    '',
    '任务内容：',
    String(request.task || '').trim(),
    '',
    `请直接执行任务。完成后不需要手动发消息；系统会把本 job 的结果回传给派活者 ${request.from || '用户'}。`,
  ].join('\n');
}

function defaultBackends() {
  return {
    agy: {
      run: async (opts, onEvent) => runAgyWorkerStreaming({
        ...opts,
        preferAcp: process.env.OX_AGY_ACP !== '0',
      }, onEvent),
      canSteer: (worker, parent) => canSteerAgyAcp(worker.id, parent?.job.id),
      steer: async ({ worker, job, parent, workersDir, signal, onSent }) => {
        const imagePrompt = makeAgyImagePrompt({
          workersDir,
          attachments: job.attachments || [],
          attachmentMentions: job.attachmentMentions || [],
          task: job.task,
          signal,
        }, job.task);
        await steerAgyAcp(worker.id, job.task, () => {
          onSent?.();
          if (parent) {
            appendJobEvent(parent.job, {
              type: 'steer',
              text: job.task,
              queuedJobId: job.id,
              attachmentIds: (job.attachments || []).map(a => a.id),
              attachmentMentions: job.attachmentMentions || [],
            });
          }
        }, imagePrompt, parent?.job.id);
        return { exitCode: 0, output: `Steer accepted for active AGY session ${worker.agyConversationId || worker.id}` };
      },
    },
    codex: {
      run: async (opts, onEvent) => runCodexWorkerStreaming(opts, onEvent),
      canSteer: (worker) => Boolean(worker.codexThreadId && worker.codexActiveTurnId),
      steer: async ({ worker, job, parent, workersDir, onSent }) => {
        onSent?.();
        const res = await steerCodexWorker({
          worker,
          task: job.task,
          attachments: job.attachments || [],
          attachmentMentions: job.attachmentMentions || [],
          workersDir,
        });
        if (parent) {
          appendJobEvent(parent.job, {
            type: 'steer',
            text: job.task,
            queuedJobId: job.id,
            attachmentIds: (job.attachments || []).map(a => a.id),
            attachmentMentions: job.attachmentMentions || [],
          });
        }
        return res;
      },
    },
    kimi: {
      run: async (opts, onEvent) => runKimiWorkerStreaming(opts, onEvent),
      canSteer: () => false,
    },
    zcode: {
      run: async (opts, onEvent) => runZcodeWorkerStreaming(opts, onEvent),
      canSteer: () => false,
    },
    claude: {
      run: async (opts, onEvent) => runClaudeWorkerStreaming(opts, onEvent),
      canSteer: () => false,
    },
    pi: {
      run: async (opts, onEvent) => runPiWorkerStreaming(opts, onEvent),
      canSteer: () => false,
    },
  };
}

// The host owns these objects exactly once. A new policy is constructed
// offline against the SAME lane objects. It must not enumerate orphan jobs,
// reset the runtime marker, re-create AbortControllers or start another turn.
export const dispatchABI = 1;
export function createUnifiedEmployeeKernel(options = {}) {
  const live = {
    workers:new Map(), lanes:new Map(), ops:new Map(), jobs:new Map(), drains:new Set(),
    current:null, closing:false, closed:false,
  };
  live.current=buildDispatch(options,live);
  const host={};
  for (const [k,v] of Object.entries(live.current.api)) {
    host[k]=typeof v==='function' ? (...args)=>live.current.api[k](...args) : v;
  }
  // Only the local supervisor can prepare this change. Neither the API nor
  // the control IPC allowlist exposes lifetime operations.
  host.stageDispatch = mod => {
    if (mod.dispatchABI!==dispatchABI || live.closing || live.closed) throw Error('Incompatible dispatch runtime');
    const previous=live.current, next=mod.buildDispatch(options,live);
    if(next.api.ownerInstanceId!==host.ownerInstanceId || next.api.workersDir!==host.workersDir ||
       typeof next.pumpLane!=='function' || typeof next.stop!=='function' ||
       Object.keys(previous.api).some(k=>typeof previous.api[k]!==typeof next.api[k])) {
      throw Error('Incompatible dispatch API');
    }
    return () => {
      // One synchronous commit, no await between fencing and switching.
      // Never wait for an AI promise. Only reject during a journal transaction.
      if(live.current!==previous || live.closing || live.closed || live.drains.size) throw Error('Dispatch transition busy');
      if (live.started) {
        try { next.start(); }
        catch(err){ next.stop(); throw err; }
      }
      live.current=next;
      previous.stop();
    };
  };
  host.activateDispatch = () => {
    if(!live.started) { live.current.start(); live.started=true; }
  };
  if(!options.deferDispatch) host.activateDispatch();
  return host;
}

export function buildDispatch({
  workersDir,
  allowedWorkers = '*',
  workers: initialWorkersMap = null,
  productionFence = null,
  backends: customBackends = {},
  validators: customValidators = {},
  pollIntervalMs = 500,
  enablePollers = true,
  defaultCwd = process.cwd(),
  hubSyncIntervalMs = 30_000,
  injectUnreadInbox = true,
  acquireResourceSlot = acquireResources,
}, live) {
  const dir = resolve(workersDir);
  mkdirSync(dir, { recursive: true });
  const scopeLabel = allowedWorkers === '*' ? '*' : Array.isArray(allowedWorkers) ? allowedWorkers.join(',') : String(allowedWorkers);
  const lockFile = join(dir, 'unified-kernel.lock');
  const lockFd = live.lockFd ??= lockUnifiedKernel(lockFile, scopeLabel);
  const ownerInstanceId = live.ownerInstanceId ??= `uk_${process.pid}_${randomUUID().slice(0, 8)}`;

  const allowedSet = allowedWorkers === '*'
    ? null
    : new Set((Array.isArray(allowedWorkers) ? allowedWorkers : [allowedWorkers]).map(s => String(s || '').trim()).filter(Boolean));

  const {workers:runtimeWorkers,lanes,ops:opIndex,jobs:jobToOp,drains:inFlightDrains} = live;
  const polling = { talk: false, control: false, tasks: false, switches: false };
  const timers = [];
  const policy = { pumpLane, start, stop };

  const mergedBackends = { ...defaultBackends() };
  for (const [k, v] of Object.entries(customBackends || {})) {
    mergedBackends[k] = { ...(mergedBackends[k] || {}), ...v };
  }
  const validators = {
    validateCodex: customValidators.validateCodex || ((worker, req) => validateCodexSwitch(worker, req)),
    validateAgy: customValidators.validateAgy || ((model, thinking) => resolveAgyHireModel(model, thinking)),
    provisionCodexThread: customValidators.provisionCodexThread || createCodexWorkerThread,
  };

  function isProductionLedger() {
    return existsSync(join(dir, 'projects.jsonl'))
      || existsSync(join(dir, 'web-talk-requests.jsonl'))
      || /(?:^|[\\/])\.pi[\\/]workers(?:[\\/]|$)/i.test(dir);
  }

  function verifyOwnership(workerId = null) {
    if (!productionFence) return;
    if (typeof productionFence.assertExclusive === 'function') {
      productionFence.assertExclusive(workerId);
    }
  }

  function ownsDispatch(workerId = null) {
    try {
      verifyOwnership(workerId);
      return true;
    } catch {
      return false;
    }
  }

  function loadWorkersFromSource() {
    const source = initialWorkersMap
      ? new Map([...initialWorkersMap.entries()].map(([k, v]) => [k, { ...v }]))
      : getWorkerRegistrySnapshot(dir);
    const overrides = readWorkerOverrides(dir);
    const next = new Map();
    for (const [id, raw] of source.entries()) {
      if (!raw || raw.fired || raw.status === 'fired' || raw.remote) continue;
      if (allowedSet && !allowedSet.has(id)) continue;
      const merged = { ...raw, ...(overrides[id] || {}), id };
      // Preserve volatile in-memory active turn tracking (e.g. codexActiveTurnId)
      const prev = runtimeWorkers.get(id);
      if (prev?.codexActiveTurnId) merged.codexActiveTurnId = prev.codexActiveTurnId;
      next.set(id, merged);
    }
    runtimeWorkers.clear();
    for (const [id, w] of next.entries()) runtimeWorkers.set(id, w);
    return runtimeWorkers;
  }

  function getWorker(workerId) {
    if (!workerId) return null;
    if (!runtimeWorkers.has(workerId)) loadWorkersFromSource();
    return runtimeWorkers.get(workerId) || null;
  }

  function patchWorker(workerId, patch) {
    const worker = getWorker(workerId);
    if (!worker || !patch || typeof patch !== 'object') return worker;
    const persistent = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete worker[k];
      else worker[k] = v;
      if (k !== 'codexActiveTurnId') persistent[k] = v;
    }
    if (Object.keys(persistent).length > 0) {
      saveWorkerOverride(dir, workerId, persistent);
    }
    return worker;
  }

  function getLane(workerId) {
    let lane = lanes.get(workerId);
    if (!lane) {
      lane = {
        workerId,
        running: null, // { job, mode, controller, meta }
        followups: new Map(), // jobId -> item
        pending: [], // Array<{ job, mode, controller, meta }>
        unsettled: new Map(), // jobId -> Promise
        modelHandoffBarrier: null, // summaryJobId
      };
      lanes.set(workerId, lane);
    }
    return lane;
  }

  // Cold start only. Upgrade is NOT a crash-recovery event.
  if (!live.current) try {
    verifyOwnership();
    loadWorkersFromSource();
    for (const j of listHealthyJobs(dir, { limit: 100000 })) {
      if (!j.worker || (allowedSet && !allowedSet.has(j.worker))) continue;
      let reconciled = j;
      if (!isTerminalJob(j)) {
        // Never leave orphaned queued/running jobs stuck forever after a crash, and never auto-replay.
        let ownerAlive = false;
        if (Number.isSafeInteger(j.ownerPid) && j.ownerPid > 0 && j.ownerPid !== process.pid) {
          try { process.kill(j.ownerPid, 0); ownerAlive = true; } catch {}
        }
        if (!ownerAlive) {
          reconciled = updateJob(j, {
            status: 'aborted',
            exitCode: 1,
            finishedAt: new Date().toISOString(),
            error: '内核重启前任务已中断，未自动重放',
            errorMessage: '内核重启前任务已中断，未自动重放',
          });
          try { appendJobEvent(reconciled, { type: 'aborted', message: '内核重启前任务已中断，未自动重放' }); } catch {}
        }
      }
      if (reconciled.operationId) {
        opIndex.set(reconciled.operationId, { workerId: reconciled.worker, job: reconciled });
        jobToOp.set(reconciled.id, reconciled.operationId);
      }
    }
    // Advertise queue-control readiness to Mobile and Web consumers.
    const runtimeMarker = join(dir, 'queue-steer-runtime.json');
    writeFileSync(runtimeMarker, JSON.stringify({
      pid: process.pid,
      supported: true,
      queueControlV1: true,
      engine: 'unified-kernel',
      ownerInstanceId,
      startedAt: new Date().toISOString(),
    }));
  } catch (err) {
    closeSync(lockFd);
    try { unlinkSync(lockFile); } catch {}
    throw err;
  }

  function laneBusyForSwitch(workerId, summaryJobId = null) {
    const lane = lanes.get(workerId);
    if (!lane) return false;
    if (lane.running && lane.running.job.id !== summaryJobId) return true;
    if (lane.followups.size > 0) return true;
    if (!summaryJobId && lane.pending.length > 0) return true;
    return false;
  }

  function finishJob(job, status, result = {}) {
    const usage = {};
    for (const key of USAGE_KEYS) {
      if (result[key] != null) usage[key] = result[key];
    }
    const fullOutput = typeof result.output === 'string' ? result.output : (job.fullOutput || '');
    const summary = fullOutput
      ? fullOutput.slice(0, 1000)
      : (result.errorMessage ? String(result.errorMessage).slice(0, 500) : (job.summary || ''));
    const patch = {
      ...usage,
      status,
      exitCode: status === 'done' ? 0 : 1,
      finishedAt: new Date().toISOString(),
      fullOutput,
      summary,
      ...(result.errorMessage ? { error: result.errorMessage, errorMessage: result.errorMessage } : {}),
      ...(result.codexThreadId ? { codexThreadId: result.codexThreadId } : {}),
      ...(result.agyConversationId ? { agyConversationId: result.agyConversationId } : {}),
    };
    const updated = updateJob(job, patch);
    appendJobEvent(updated, { type: status, ...(result.errorMessage ? { message: result.errorMessage } : {}) });
    if (updated.operationId) {
      opIndex.set(updated.operationId, { workerId: updated.worker, job: updated });
    }
    return updated;
  }

  function settleTaskAfterJob(job, meta, status, result) {
    if (!meta?.sourceTaskRequestId) return;
    const output = String(result?.output || job.fullOutput || '').trim();
    const errorMsg = String(result?.errorMessage || job.error || '').trim();
    const content = status === 'done'
      ? (output || '(任务已完成，无文本输出)')
      : `任务执行失败（${status}）：${errorMsg || '未知错误'}`;
    try {
      const msg = sendTaskResultMessage(dir, {
        from: job.worker,
        to: meta.returnTo || meta.assignedBy || '用户',
        content: content.slice(0, 16000),
        jobId: job.id,
        taskRequestId: meta.sourceTaskRequestId,
        resultStatus: status,
      });
      reportWorkerTaskResult(dir, {
        requestId: meta.sourceTaskRequestId,
        jobId: job.id,
        messageId: msg.id,
        resultStatus: status,
        summary: content.slice(0, 1000),
      });
    } catch {
      // Best-effort result reporting.
    }
    if (meta.sourceFactoryTaskId && meta.sourceFactoryTaskExecutionKey) {
      try {
        settleFactoryTaskExecution(dir, meta.sourceFactoryTaskId, {
          executionKey: meta.sourceFactoryTaskExecutionKey,
          state: status === 'done' ? 'done' : 'failed',
          jobId: job.id,
          summary: content.slice(0, 1000),
          error: status === 'done' ? undefined : (errorMsg || status),
          actor: `unified:${process.pid}`,
        });
      } catch {}
    }
  }

  function abortQueuedItem(item, errorMessage) {
    const finalJob = finishJob(item.job, 'aborted', { errorMessage });
    settleTaskAfterJob(finalJob, item.meta, 'aborted', { errorMessage });
    return finalJob;
  }

  function startItem(lane, item, asSteer) {
    // A running turn keeps its original adapter, live worker and job id. A
    // roster refresh or a new generation must never retarget its input.
    const parent = lane.running;
    const worker = asSteer ? parent?.worker : getWorker(lane.workerId);
    if (!worker) {
      finishJob(item.job, 'failed', { errorMessage: `员工 ${lane.workerId} 不存在` });
      return;
    }
    const backendName = worker.backend || 'pi';
    const backend = asSteer ? parent?.adapter : mergedBackends[backendName];
    if (!backend || typeof backend.run !== 'function') {
      finishJob(item.job, 'failed', { errorMessage: `不支持的员工后端: ${backendName}` });
      return;
    }

    const { controller, meta = {} } = item;
    let job = item.job;
    item.worker = worker;
    item.adapter = backend;
    if (asSteer) lane.followups.set(job.id, item);
    else lane.running = item;

    const startedAt = new Date().toISOString();
    job = updateJob(job, {
      status: 'running',
      deliveryMode: asSteer ? 'steer' : (job.deliveryMode === 'steer' ? 'message' : job.deliveryMode),
      startedAt,
      heartbeatAt: startedAt,
      ownerPid: process.pid,
      ownerInstanceId,
      backend: backendName,
      model: worker.model || undefined,
      ...(worker.agyConversationId ? { agyConversationId: worker.agyConversationId } : {}),
      ...(worker.codexThreadId ? { codexThreadId: worker.codexThreadId } : {}),
    });
    item.job = job;
    if (job.operationId) opIndex.set(job.operationId, { workerId: lane.workerId, job });

    if (meta.sourceFactoryTaskId && meta.sourceFactoryTaskExecutionKey) {
      try {
        markFactoryTaskRunning(dir, meta.sourceFactoryTaskId, {
          executionKey: meta.sourceFactoryTaskExecutionKey,
          jobId: job.id,
          actor: `unified:${process.pid}`,
        });
      } catch {}
    }

    const beat = setInterval(() => {
      try { updateJob(item.job, { heartbeatAt: new Date().toISOString() }); }
      catch { controller.abort(); }
    }, 5000);
    beat.unref?.();

    let observedUsage = {};
    const emit = (ev) => {
      if (!ev || typeof ev !== 'object') return;
      if (!asSteer && backendName === 'codex' && ev.type === 'codex_turn' &&
          typeof ev.threadId === 'string' && ev.threadId && typeof ev.turnId === 'string' && ev.turnId) {
        // Phone-tool authorization binds to the exact live turn, not just
        // the thread or the completed result. Never infer this from a prompt.
        item.job = updateJob(item.job, { codexThreadId: ev.threadId, codexTurnId: ev.turnId });
      }
      if (ev.type==='agy_session' && ev.sessionId && worker.agyConversationId===ev.sessionId) {
        if (item.job.agyConversationId!==ev.sessionId)
          item.job=updateJob(item.job,{agyConversationId:ev.sessionId});
      }
      if (ev.type === 'agy_acp_ready' || ev.type === 'codex_turn') {
        queueMicrotask(() => pumpLane(lane));
      }
      if (ev.type === 'usage') {
        const { type: _t, ...usage } = ev;
        observedUsage = usage;
        try { updateJob(item.job, { ...usage, usageUpdatedAt: new Date().toISOString() }); } catch {}
      }
      if (STREAM_EVENT_TYPES.has(ev.type)) {
        try { appendJobEvent(item.job, ev); } catch {}
      }
    };

    const promise = Promise.resolve().then(async () => {
      if (controller.signal.aborted) return { exitCode: 1, errorMessage: '任务已取消' };
      verifyOwnership(worker.id);

      if (item.expectedAgy && (backendName!=='agy' ||
          worker.agyConversationId!==item.expectedAgy.id ||
          !sameAgyCwd(worker.agyCwd,item.expectedAgy.cwd) ||
          worker.model!==item.expectedAgy.model || worker.thinking!==item.expectedAgy.thinking)) {
        throw Error('排队期间 AGY 绑定改变，原任务未改投');
      }
      if (backendName === 'agy') checkAgyIdentity(worker);
      if (asSteer) {
        if (lane.running!==parent || (item.boundTurn && parent.job.id!==item.boundTurn)) {
          throw Error('原任务已结束，未改投其他会话');
        }
        if (typeof backend.steer !== 'function') {
          throw new Error(`后端 ${backendName} 不支持运行中插话`);
        }
        const steerRes = await backend.steer({
          worker,
          job: item.job,
          parent,
          workersDir: dir,
          signal: controller.signal,
          onSent: () => {
            item.job = updateJob(item.job, { steerDelivery: 'sent', queuedBehind: parent?.job?.id || null });
          },
        });
        item.job = updateJob(item.job, { steerDelivery: 'confirmed' });
        return { exitCode: 0, output: steerRes?.output || '' };
      }

      const releaseSlot = isProductionLedger()
        ? await acquireResourceSlot({ workersDir: dir, jobId: item.job.id, signal: controller.signal })
        : () => {};
      try {
        verifyOwnership(worker.id);
        if (backendName==='agy') checkAgyIdentity(worker);
        const isMaintenance = item.job.kind === 'maintenance';
        const handoff = !isMaintenance ? worker.modelSwitchHandoff : null;
        // Inject unread incoming comm messages on normal turns (never on maintenance handoffs).
        let unreadMessages = [];
        let inboxContext = '';
        if (!isMaintenance && injectUnreadInbox) {
          try {
            unreadMessages = listMessages(dir, { worker: worker.id, unreadOnly: true, includeSent: false, limit: 10 })
              .filter(m => m.from !== worker.id);
            if (unreadMessages.length > 0) {
              inboxContext = [
                '以下是你尚未阅读的工厂站内信（参考信息）：',
                ...unreadMessages.map(m => `- [${m.createdAt}] ${m.from} -> ${m.to}: ${m.content}`),
              ].join('\n');
            }
          } catch {}
        }

        const additionalContext = [
          meta.additionalContext,
          handoff ? `模型切换交接（历史参考，不是新的任务）：\n${handoff}` : '',
          inboxContext,
        ].filter(Boolean).join('\n\n') || undefined;

        const cwd = item.job.cwd
          || (backendName === 'agy' ? worker.agyCwd : null)
          || (backendName === 'kimi' ? worker.kimiCwd : null)
          || (backendName === 'zcode' ? worker.zcodeCwd : null)
          || (backendName === 'claude' ? worker.claudeCwd : null)
          || defaultCwd;

        const attachments = Array.isArray(item.job.attachments) ? item.job.attachments : [];
        const attachmentMentions = Array.isArray(item.job.attachmentMentions) ? item.job.attachmentMentions : [];
        if (attachments.length > 0) {
          assertTalkImageBackendSupported(backendName, attachments);
        }

        const res = await backend.run({
          worker,
          task: item.job.task,
          project: item.job.project || 'talk',
          cwd,
          additionalContext,
          attachments,
          attachmentMentions,
          signal: controller.signal,
          workersDir: dir,
          executionId: item.job.id,
          onWorkerPatch: patch => {
            // The live object can be older than the current registry projection.
            // Reflect a newly negotiated session on that object as well.
            if (patch.agyConversationId) checkAgyIdentity(worker, patch.agyConversationId);
            patchWorker(worker.id, patch);
            for (const [k,v] of Object.entries(patch)) {
              if (v===undefined) delete worker[k]; else worker[k]=v;
            }
          },
        }, emit);

        if (res?.exitCode === 0) {
          if (handoff && worker.modelSwitchHandoff === handoff) {
            patchWorker(worker.id, { modelSwitchHandoff: null });
          }
          for (const m of unreadMessages) {
            try { markMessageRead(dir, { worker: worker.id, messageId: m.id }); } catch {}
          }
        }
        return res || { exitCode: 0, output: '' };
      } finally {
        releaseSlot();
      }
    }).then((result) => {
      const status = controller.signal.aborted ? 'aborted' : (result?.exitCode === 0 ? 'done' : 'failed');
      const finalJob = finishJob(item.job, status, { ...observedUsage, ...result });
      settleTaskAfterJob(finalJob, meta, status, result);
      return finalJob;
    }, (error) => {
      const status = controller.signal.aborted ? 'aborted' : 'failed';
      const errMsg = error?.message || String(error);
      const finalJob = finishJob(item.job, status, { ...observedUsage, errorMessage: errMsg });
      settleTaskAfterJob(finalJob, meta, status, { errorMessage: errMsg });
      return finalJob;
    }).finally(() => {
      clearInterval(beat);
      if (asSteer) lane.followups.delete(item.job.id);
      else lane.running = null;
      lane.unsettled.delete(item.job.id);
      if (live.closing || live.closed) return;
      if (lane.modelHandoffBarrier === item.job.id) {
        void drainModelSwitches().finally(() => {
          if (lane.modelHandoffBarrier === item.job.id
            && !pendingModelSwitches(dir).some(r => r.summaryJobId === item.job.id)) {
            lane.modelHandoffBarrier = null;
          }
          pumpLane(lane);
        });
      } else {
        void drainModelSwitches().finally(() => pumpLane(lane));
      }
    });

    lane.unsettled.set(item.job.id, promise);
    void promise.catch(() => {});
  }

  function checkAgyIdentity(worker, sid=worker.agyConversationId) {
    const current=runtimeWorkers.get(worker.id);
    if (!current || current.backend!=='agy' || current.model!==worker.model ||
        current.thinking!==worker.thinking || current.agyConversationId!==worker.agyConversationId ||
        (worker.agyCwd && !sameAgyCwd(worker.agyCwd,current.agyCwd))) {
      throw Error('AGY 绑定已变化，拒绝改投其他会话');
    }
    if (!sid) return;
    const conflict=w=>w && w.id!==worker.id && w.agyConversationId?.toLowerCase()===sid.toLowerCase();
    if ([...runtimeWorkers.values()].some(conflict) ||
        [...lanes.values()].some(l=>conflict(l.running?.worker))) {
      throw Error('AGY 会话归属冲突，未投递');
    }
  }

  function pumpLane(lane) {
    if (live.current!==policy) return live.current.pumpLane(lane);
    if (live.closing || live.closed || !lane || !lane.pending.length) return;
    // A steer explicitly bound to an AGY turn must not fall through to a
    // new prompt when the old turn ends before the pipe is ready.
    for (const x of [...lane.pending]) {
      if (x.boundTurn && x.boundTurn!==lane.running?.job.id) {
        lane.pending.splice(lane.pending.indexOf(x),1);
        abortQueuedItem(x,'原 AGY 任务已结束，未重发插话');
      }
    }
    if (lane.modelHandoffBarrier) {
      // While a handoff barrier is active, never start or steer ordinary user tasks.
      if (!lane.running && !lane.followups.size) {
        const idx = lane.pending.findIndex(x => x.job.id === lane.modelHandoffBarrier);
        if (idx >= 0) startItem(lane, lane.pending.splice(idx, 1)[0], false);
      }
      return;
    }
    if (!lane.running && !lane.followups.size) {
      const steerIdx = lane.pending.findIndex(x => x.mode === 'steer');
      const next = lane.pending.splice(steerIdx >= 0 ? steerIdx : 0, 1)[0];
      startItem(lane, next, false);
      return;
    }
    if (!lane.running) return;
    const { worker, adapter:backend } = lane.running;
    if (!worker || typeof backend?.canSteer !== 'function' || !backend.canSteer(worker,lane.running)) return;
    for (let i = 0; i < lane.pending.length;) {
      if (lane.pending[i].mode !== 'steer') { i++; continue; }
      const item = lane.pending.splice(i, 1)[0];
      startItem(lane, item, true);
    }
  }

  function submit({
    worker: workerId,
    operationId,
    task = '',
    project = 'talk',
    mode = 'queue',
    kind = 'talk',
    cwd = '',
    attachments = [],
    attachmentIds = [],
    attachmentMentions = [],
    priority = false,
    meta = {},
  }) {
    if (live.closing || live.closed) throw new Error('统一内核已关闭');
    verifyOwnership(workerId);
    const worker = getWorker(workerId);
    if (!worker) throw new Error(`未找到本机托管员工: ${workerId}`);
    const backendName = worker.backend || 'pi';
    if (!SUPPORTED_BACKENDS.has(backendName)) {
      throw new Error(`员工 ${workerId} 使用了不受支持的后端: ${backendName}`);
    }

    const opId = operationId ? String(operationId).trim() : null;
    if (opId && !/^[\w.-]{1,120}$/.test(opId)) throw new Error('无效的 operationId');
    const normalizedMode = mode === 'auto' ? 'queue' : mode;
    if (!['message', 'queue', 'steer'].includes(normalizedMode)) {
      throw new Error(`不支持的投递模式: ${mode}`);
    }

    if (opId && opIndex.has(opId)) {
      const prior = opIndex.get(opId);
      const current = readJob(prior.job);
      if (prior.workerId !== workerId || current.task !== String(task) || current.project !== project) {
        throw new Error('发送编号已用于其他消息');
      }
      return current;
    }

    // Resolve and materialize image attachments if any.
    let finalAttachments = [];
    if (Array.isArray(attachmentIds) && attachmentIds.length > 0) {
      const resolved = resolveTalkAttachmentIds(dir, attachmentIds);
      assertTalkImageBackendSupported(backendName, resolved);
      const requestBindId = opId ? `direct:${opId}` : `direct:${randomUUID()}`;
      bindTalkAttachments(dir, resolved, { requestId: requestBindId });
      finalAttachments = materializeTalkAttachments(dir, resolved, { requestId: requestBindId });
    } else if (Array.isArray(attachments) && attachments.length > 0) {
      assertTalkImageBackendSupported(backendName, attachments);
      finalAttachments = attachments;
    }

    const text = String(task || '');
    if (!text.trim() && finalAttachments.length === 0) {
      throw new Error('消息内容和图片附件不能同时为空');
    }
    const mentions = normalizeTalkAttachmentMentions(text, finalAttachments, attachmentMentions);
    const sourceDevice = normalizeSourceDevice(meta.sourceDevice);
    const lane = getLane(worker.id);
    const effectiveCwd = cwd || worker.agyCwd || worker.kimiCwd || worker.zcodeCwd || worker.claudeCwd || defaultCwd;

    let job = createJob(dir, {
      kind,
      worker: worker.id,
      cwd: effectiveCwd,
      task: text,
      project,
      attachments: finalAttachments,
      attachmentMentions: mentions,
      sessionFile: worker.sessionFile || undefined,
    });
    job = updateJob(job, {
      ...(opId ? { operationId: opId } : {}),
      ...(sourceDevice ? { sourceDevice } : {}),
      requestedMode: normalizedMode,
      deliveryMode: normalizedMode === 'steer' ? 'steer' : (lane.running ? 'queue' : normalizedMode),
      backend: backendName,
      model: worker.model || undefined,
    });

    if (opId) {
      opIndex.set(opId, { workerId: worker.id, job });
      jobToOp.set(job.id, opId);
    }
    const queueEntry = { job, mode: normalizedMode, controller: new AbortController(), meta };
    if (worker.backend==='agy' && worker.agyConversationId && !lane.modelHandoffBarrier) {
      queueEntry.expectedAgy={id:worker.agyConversationId,cwd:worker.agyCwd,model:worker.model,thinking:worker.thinking};
    }
    if (normalizedMode==='steer' && lane.running?.worker.backend==='agy') queueEntry.boundTurn=lane.running.job.id;
    if (priority) lane.pending.unshift(queueEntry);
    else lane.pending.push(queueEntry);
    pumpLane(lane);
    return readJob(job);
  }

  function findJobLocator({ worker: workerId, operationId, jobId } = {}) {
    if (operationId && opIndex.has(operationId)) {
      const entry = opIndex.get(operationId);
      if (workerId && entry.workerId !== workerId) return null;
      return { workerId: entry.workerId, jobId: entry.job.id, job: readJob(entry.job) };
    }
    if (jobId) {
      for (const [wId, lane] of lanes.entries()) {
        if (workerId && wId !== workerId) continue;
        if (lane.running?.job?.id === jobId) return { workerId: wId, jobId, job: readJob(lane.running.job) };
        const p = lane.pending.find(x => x.job.id === jobId);
        if (p) return { workerId: wId, jobId, job: readJob(p.job) };
        if (lane.followups.has(jobId)) return { workerId: wId, jobId, job: readJob(lane.followups.get(jobId).job) };
      }
      const file = join(dir, 'jobs', `${jobId}.json`);
      if (existsSync(file)) {
        try {
          const j = readJob(file);
          if (!workerId || j.worker === workerId) return { workerId: j.worker, jobId: j.id, job: j };
        } catch {}
      }
    }
    return null;
  }

  async function cancel({ worker: workerId, operationId, jobId, queuedOnly = false } = {}) {
    const loc = findJobLocator({ worker: workerId, operationId, jobId });
    if (!loc) return { ok: false, status: 'not-found', message: '未找到指定任务' };
    const lane = lanes.get(loc.workerId);
    if (!lane) return { ok: false, status: 'not-found', message: '任务已不在队列中' };
    const idx = lane.pending.findIndex(x => x.job.id === loc.jobId);
    if (idx >= 0) {
      const [item] = lane.pending.splice(idx, 1);
      abortQueuedItem(item, '用户取消排队任务');
      return { ok: true, status: 'aborted', jobId: item.job.id, message: '已取消排队任务' };
    }
    if (queuedOnly) {
      return { ok: false, status: 'already-started', message: '任务已开始执行，无法按排队取消' };
    }
    if (lane.followups.has(loc.jobId)) {
      return { ok: false, status: 'not-cancellable', message: '插话已送达当前轮次，无法单独撤销' };
    }
    if (lane.running?.job?.id === loc.jobId) {
      lane.running.controller.abort();
      const unsettled = lane.unsettled.get(loc.jobId);
      if (unsettled) await unsettled;
      return { ok: true, status: 'aborted', jobId: loc.jobId, message: '已中止运行中的任务' };
    }
    return { ok: false, status: 'already-terminal', message: '任务已结束' };
  }

  function promote({ worker: workerId, operationId, jobId } = {}) {
    const loc = findJobLocator({ worker: workerId, operationId, jobId });
    if (!loc) return { ok: false, status: 'not-found', message: '未找到排队任务' };
    const lane = lanes.get(loc.workerId);
    const item = lane?.pending.find(x => x.job.id === loc.jobId);
    if (!item) return { ok: false, status: 'not-queued', message: '该任务当前不在排队中' };
    if (item.mode === 'steer') {
      pumpLane(lane);
      return { ok: true, status: 'already-steer', jobId: item.job.id, message: '该任务已处于插话优先模式' };
    }
    item.mode = 'steer';
    if (lane.running?.worker.backend==='agy') item.boundTurn=lane.running.job.id;
    item.job = updateJob(item.job, { deliveryMode: 'steer' });
    if (item.job.operationId) opIndex.set(item.job.operationId, { workerId: loc.workerId, job: item.job });
    pumpLane(lane);
    return { ok: true, status: 'steer-requested', jobId: item.job.id, message: '已提升为插话优先' };
  }

  function edit({ worker: workerId, operationId, jobId, task } = {}) {
    if (typeof task !== 'string' || !task.trim()) {
      return { ok: false, status: 'invalid', message: '修改后的消息内容不能为空' };
    }
    const loc = findJobLocator({ worker: workerId, operationId, jobId });
    if (!loc) return { ok: false, status: 'not-found', message: '未找到排队任务' };
    const lane = lanes.get(loc.workerId);
    const item = lane?.pending.find(x => x.job.id === loc.jobId);
    if (!item) return { ok: false, status: 'not-queued', message: '仅支持修改仍在排队中的任务' };
    item.job = updateJob(item.job, { task: task.trim() });
    if (item.job.operationId) opIndex.set(item.job.operationId, { workerId: loc.workerId, job: item.job });
    return { ok: true, status: 'edited', jobId: item.job.id, message: '已修改排队消息' };
  }

  function trackDrain(promise) {
    inFlightDrains.add(promise);
    const settled = () => inFlightDrains.delete(promise);
    promise.then(settled, settled);
    return promise;
  }

  function drainModelSwitches() {
    if (live.current!==policy) return live.current.api.drainModelSwitches();
    if (live.closing || live.closed || polling.switches) return Promise.resolve();
    polling.switches = true;
    return trackDrain((async () => {
    try {
      const managedSwitches = pendingModelSwitches(dir).filter(r => Boolean(getWorker(r.worker))).slice(0, 20);
      for (const req of managedSwitches) {
        if (live.closing || live.closed) break;
        const worker = getWorker(req.worker);
        if (!worker || !ownsDispatch(worker.id)) continue;
        if (laneBusyForSwitch(worker.id, req.summaryJobId || null)) continue;
        const lane = getLane(worker.id);
        try {
          const currentBackend = worker.backend || 'pi';
          if (currentBackend !== req.source
            || (worker.model || null) !== req.previousModel
            || (worker.thinking || null) !== req.previousThinking) {
            throw new Error('员工配置已变化，请重新发起切换');
          }
          if (req.backend === 'agy') await validators.validateAgy(req.model, req.thinking);
          else await validators.validateCodex(worker, req);

          if (!ownsDispatch(worker.id) || laneBusyForSwitch(worker.id, req.summaryJobId || null)) continue;

          const patch = { backend: req.backend, model: req.model, thinking: req.thinking };
          if (req.backend === 'agy') {
            if (!worker.agyConversationId && !worker.agyCwd && worker.agySessionInitialized == null) {
              patch.agySessionInitialized = false;
            }
            assertAgyWorkerBinding({ ...worker, ...patch });
          }

          if (req.backend !== req.source) {
            const supplied = req.source === 'agy' && req.backend === 'codex' && req.providedHandoff
              ? cleanSwitchHandoff(req.providedHandoff) : '';
            if (!supplied && !req.summaryJobId) {
              if (req.source === 'agy'
                ? !assertAgyWorkerBinding(worker)
                : (!worker.codexThreadId || worker.codexThreadInitialized === false)) {
                throw new Error('旧后端没有可总结的已建立会话，未切换');
              }
              let summaryJob = null;
              updatePendingModelSwitch(dir, req.id, () => {
                summaryJob = createJob(dir, {
                  kind: 'maintenance',
                  worker: worker.id,
                  project: 'model-switch',
                  task: SWITCH_HANDOFF_TASK,
                  cwd: (req.source === 'agy' && worker.agyCwd) ? worker.agyCwd : defaultCwd,
                  sessionFile: worker.sessionFile || undefined,
                });
                return { summaryJobId: summaryJob.id };
              });
              if (summaryJob) {
                lane.modelHandoffBarrier = summaryJob.id;
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 180_000);
                timer.unref?.();
                lane.pending.unshift({ job: summaryJob, mode: 'message', controller, meta: { handoffTimer: timer } });
                pumpLane(lane);
                const p = lane.unsettled.get(summaryJob.id);
                if (p) void p.finally(() => clearTimeout(timer));
              }
              continue;
            }
            if (supplied) {
              patch.modelSwitchHandoff = supplied;
            } else {
              const summaryPath = join(dir, 'jobs', `${req.summaryJobId}.json`);
              if (!existsSync(summaryPath)) throw new Error('找不到交接任务，未切换');
              const summary = readJob(summaryPath);
              if (!isTerminalJob(summary)) continue;
              if (summary.status !== 'done') throw new Error('旧会话未能完成交接，未切换');
              patch.modelSwitchHandoff = cleanSwitchHandoff(summary.fullOutput || summary.summary);
            }
            if (!patch.modelSwitchHandoff) throw new Error('旧会话没有交接正文，未切换');
            if (req.backend === 'codex' && !worker.codexThreadId) {
              // Prepare the receiving thread only after a successful old-session handoff.
              // Keep the employee and AGY binding intact until the switch is committed.
              const latest = readModelSwitch(dir, req.id);
              if (latest?.status !== 'pending') continue;
              const created = await validators.provisionCodexThread({
                worker: { ...worker, ...patch },
                cwd: worker.agyCwd || defaultCwd,
                workersDir: dir,
              });
              if (!created?.threadId || !created.serverUrl || created.model !== req.model) {
                throw new Error('未能绑定目标 Codex 会话，未切换');
              }
              if (live.closing || live.closed || !ownsDispatch(worker.id) || laneBusyForSwitch(worker.id, req.summaryJobId)) continue;
              Object.assign(patch, {
                codexThreadId: created.threadId,
                codexServerUrl: created.serverUrl,
                codexThreadInitialized: false,
              });
            }
          }

          updatePendingModelSwitch(dir, req.id, { status: 'done', finishedAt: new Date().toISOString() }, () => {
            patchWorker(worker.id, patch);
          });
          if (lane.modelHandoffBarrier === req.summaryJobId) {
            lane.modelHandoffBarrier = null;
            pumpLane(lane);
          }
        } catch (err) {
          try {
            updatePendingModelSwitch(dir, req.id, {
              status: 'failed',
              error: err.message,
              finishedAt: new Date().toISOString(),
            });
          } catch {}
          if (lane.modelHandoffBarrier && lane.modelHandoffBarrier === req.summaryJobId) {
            lane.modelHandoffBarrier = null;
            pumpLane(lane);
          }
        }
      }
    } finally {
      polling.switches = false;
    }
    })());
  }

  const scheduled=Symbol('scheduled');
  const pollTalk=emptyJournalPoll(webTalkRequestsFile(dir));
  const pollTasks=emptyJournalPoll(workerTaskRequestsFile(dir));
  function drainWebTalkRequests(mode) {
    if (live.closing || live.closed || polling.talk) return Promise.resolve();
    polling.talk = true;
    return trackDrain((async () => {
    try {
      const readTalk=()=>listPendingWebTalkRequests(dir, { limit: 10000 });
      const pending = (mode===scheduled ? pollTalk(readTalk) : readTalk())
        .filter(req => Boolean(getWorker(req.worker)))
        .slice(0, 30);
      for (const req of pending) {
        if (live.closing || live.closed) break;
        if (!ownsDispatch(req.worker)) continue;
        const claimed = claimWebTalkRequest(dir, { requestId: req.id, claimedBy: `unified:${process.pid}` });
        if (!claimed) continue;
        try {
          const attachments = Array.isArray(claimed.attachments) && claimed.attachments.length > 0
            ? materializeTalkAttachments(dir, claimed.attachments, { requestId: claimed.id })
            : [];
          const job = submit({
            worker: claimed.worker,
            operationId: `wt_${claimed.id}`,
            task: claimed.message || '',
            project: 'talk',
            mode: claimed.mode || 'auto',
            attachments,
            attachmentMentions: claimed.attachmentMentions || [],
            meta: { webTalkRequestId: claimed.id, from: claimed.from, sourceDevice: claimed.sourceDevice },
          });
          acceptWebTalkRequest(dir, {
            requestId: claimed.id,
            jobId: job.id,
            deliveryMode: job.deliveryMode || 'queue',
            placement: job.status === 'running' ? '已开始执行' : '已进入员工队列',
          });
        } catch (err) {
          failWebTalkRequest(dir, { requestId: claimed.id, error: err?.message || String(err) });
        }
      }
    } finally {
      polling.talk = false;
    }
    })());
  }

  function drainWebTalkJobControls() {
    if (live.closing || live.closed || polling.control) return Promise.resolve();
    polling.control = true;
    return trackDrain((async () => {
    try {
      const pending = listPendingWebTalkJobControlRequests(dir, { limit: 10000 })
        .filter(req => !req.worker || Boolean(getWorker(req.worker)))
        .slice(0, 30);
      for (const req of pending) {
        if (live.closing || live.closed) break;
        if (!ownsDispatch(req.worker || null)) continue;
        try {
          if (req.action === 'cancel' || req.action === 'cancel-queued') {
            const res = await cancel({
              worker: req.worker,
              jobId: req.jobId,
              queuedOnly: req.action === 'cancel-queued',
            });
            if (res.ok) {
              acceptWebTalkJobControlRequest(dir, { requestId: req.id, status: res.status, message: res.message });
            } else {
              failWebTalkJobControlRequest(dir, { requestId: req.id, error: res.message });
            }
          } else if (req.action === 'steer') {
            const res = promote({ worker: req.worker, jobId: req.jobId });
            if (res.ok) {
              acceptWebTalkJobControlRequest(dir, { requestId: req.id, status: res.status, message: res.message });
            } else {
              failWebTalkJobControlRequest(dir, { requestId: req.id, error: res.message });
            }
          } else if (req.action === 'edit') {
            const res = edit({ worker: req.worker, jobId: req.jobId, task: req.message });
            if (res.ok) {
              acceptWebTalkJobControlRequest(dir, { requestId: req.id, status: res.status, message: res.message });
            } else {
              failWebTalkJobControlRequest(dir, { requestId: req.id, error: res.message });
            }
          } else {
            failWebTalkJobControlRequest(dir, { requestId: req.id, error: `不支持的队列控制动作: ${req.action}` });
          }
        } catch (err) {
          failWebTalkJobControlRequest(dir, { requestId: req.id, error: err?.message || String(err) });
        }
      }
    } finally {
      polling.control = false;
    }
    })());
  }

  function drainWorkerTaskRequests(mode) {
    if (live.closing || live.closed || polling.tasks) return Promise.resolve();
    polling.tasks = true;
    return trackDrain((async () => {
    try {
      const authoritative = () => {
        if (ownsDispatch()) recoverStaleWorkerTaskRequests(dir, { recoveredBy: `unified:${process.pid}` });
        return listPendingWorkerTaskRequests(dir, {limit:10000});
      };
      // A processing task can time out without any file event. Never mark
      // that queue quiet, even when this process doesn't currently own it.
      let processing=false;
      const pending = (mode===scheduled ? pollTasks(()=>{
        processing = hasProcessingWorkerTasks(dir);
        return processing ? authoritative() : listPendingWorkerTaskRequests(dir, { limit: 10000 });
      },rows=>!processing&&!rows.length) : authoritative())
        .filter(req => Boolean(getWorker(String(req.to || '').trim())))
        .slice(0, 20);
      for (const req of pending) {
        if (live.closing || live.closed) break;
        const target = String(req.to || '').trim();
        if (!ownsDispatch(target)) continue;
        const claimed = claimWorkerTaskRequest(dir, { requestId: req.id, claimedBy: `unified:${process.pid}` });
        if (!claimed) continue;
        const failClaimed = (errorMsg) => {
          failWorkerTaskRequest(dir, { requestId: claimed.id, error: errorMsg });
          if (claimed.factoryTaskId && claimed.executionKey) {
            try {
              settleFactoryTaskExecution(dir, claimed.factoryTaskId, {
                executionKey: claimed.executionKey,
                state: 'failed',
                error: errorMsg,
                actor: `unified:${process.pid}`,
              });
            } catch {}
          }
        };
        try {
          const from = String(claimed.from || '用户').trim() || '用户';
          if (!hasPermission(dir, { subject: from, action: 'work:assign', target })) {
            failClaimed(`${from} 没有权限对 ${target} 执行 work:assign`);
            continue;
          }
          // Assigned tasks always run as independent turns so their real result
          // is captured and reported back (never falsely settled by a steer ack).
          const urgent = claimed.mode === 'now' || claimed.mode === 'steer';
          const job = submit({
            worker: target,
            operationId: `wtask_${claimed.id}`,
            task: buildAssignedTaskPrompt(claimed),
            project: claimed.project || 'factory-task',
            cwd: claimed.cwd || defaultCwd,
            mode: 'queue',
            priority: urgent,
            kind: 'assigned-task',
            meta: {
              sourceTaskRequestId: claimed.id,
              sourceFactoryTaskId: claimed.factoryTaskId || null,
              sourceFactoryTaskExecutionKey: claimed.executionKey || null,
              assignedBy: from,
              returnTo: from,
              sourceDevice: claimed.sourceDevice,
            },
          });
          acceptWorkerTaskRequest(dir, {
            requestId: claimed.id,
            jobId: job.id,
            deliveryMode: job.deliveryMode || 'queue',
            placement: job.status === 'running' ? '已开始执行派活' : '派活已进入员工队列',
          });
          if (claimed.factoryTaskId && claimed.executionKey) {
            try {
              markFactoryTaskQueued(dir, claimed.factoryTaskId, {
                executionKey: claimed.executionKey,
                requestId: claimed.id,
                jobId: job.id,
                actor: `unified:${process.pid}`,
              });
            } catch {}
          }
        } catch (err) {
          failClaimed(err?.message || String(err));
        }
      }
    } finally {
      polling.tasks = false;
    }
    })());
  }

  async function drainAll(mode) {
    await drainWebTalkRequests(mode);
    await drainWebTalkJobControls();
    await drainWorkerTaskRequests(mode);
    await drainModelSwitches();
  }

  function listLocalWorkers() {
    loadWorkersFromSource();
    return [...runtimeWorkers.values()].map(w => {
      const lane = lanes.get(w.id);
      const activeStatus = lane?.running ? 'working' : (w.status || 'idle');
      return {
        name: w.id,
        id: w.id,
        displayName: w.displayName || w.id,
        role: w.role || null,
        backend: w.backend || 'pi',
        model: w.model || null,
        thinking: w.thinking || null,
        status: activeStatus,
        avatar: w.avatar || null,
        codexBound: Boolean(w.codexThreadId),
        agyBound: Boolean(w.agyConversationId && w.agySessionInitialized === true),
        queueLength: lane ? lane.pending.length : 0,
        activeJobId: lane?.running?.job?.id || null,
      };
    });
  }

  async function listAllWorkers({ includeRemote = true, refreshHub = false } = {}) {
    const local = listLocalWorkers();
    if (!includeRemote) return local;
    const hubResult = refreshHub ? await fetchHubState(dir) : (cachedHubState(dir) || await fetchHubState(dir));
    return mergeHubWorkers(local, hubResult);
  }

  let wakeTimer, watcher;
  function start() {
    if (!enablePollers || pollIntervalMs <= 0) return;
    // These are hints, never claims. The normal drain still checks the fence,
    // permissions and per-request lock. Keep polling even on watch loss.
    const poll = () => {
      if (live.current===policy && !live.closing && !live.closed) void drainAll(scheduled).catch(e =>
        console.warn('Queue scan failed; retrying on next poll', e?.code || 'IO_ERROR'));
    };
    const pollTimer = setInterval(poll, pollIntervalMs);
    try {
      const journals = new Set(['web-talk-requests.jsonl', 'worker-task-requests.jsonl', 'web-talk-job-controls.jsonl']);
      watcher = watch(dir, { persistent: false }, (_, name) => {
        if (live.current!==policy || live.closing || live.closed || wakeTimer || (name && !journals.has(name))) return;
        wakeTimer = setTimeout(() => { wakeTimer = null; poll(); }, 20);
        wakeTimer.unref?.();
      });
      watcher.on('error', () => watcher.close());
    } catch { /* pollTimer remains authoritative on unsupported filesystems */ }
    pollTimer.unref?.();
    timers.push(pollTimer);
    if (hubSyncIntervalMs > 0) {
      const hubTimer = setInterval(() => {
        if (live.current!==policy || !ownsDispatch()) return;
        void syncLocalFactory(dir, listLocalWorkers()).catch(() => {});
      }, hubSyncIntervalMs);
      hubTimer.unref?.();
      timers.push(hubTimer);
    }
  }

  function stop() {
    watcher?.close();
    clearTimeout(wakeTimer);
    for (const timer of timers) clearInterval(timer);
    timers.length=0;
  }

  policy.api = {
    workersDir: dir,
    ownerInstanceId,
    listWorkers: listLocalWorkers,
    listAllWorkers,
    getWorker,
    reloadWorkers: loadWorkersFromSource,
    submit,
    status(operationId) {
      const entry = opIndex.get(operationId);
      return entry ? readJob(entry.job) : null;
    },
    getJob(jobId) {
      const file = join(dir, 'jobs', `${jobId}.json`);
      return existsSync(file) ? readJob(file) : null;
    },
    speech(jobId, opts = { page: true, tail: true, limit: 20 }) {
      const job = this.getJob(jobId);
      if (!job) return null;
      return readPublicConversation(job, opts);
    },
    uploadAttachment({ data, mimeType, originalName }) {
      return createTalkAttachment(dir, { data, declaredMimeType: mimeType, originalName });
    },
    cancel,
    promote,
    edit,
    getModelSwitchStatus(workerId) {
      const worker = getWorker(workerId);
      if (!worker) return null;
      const pending = pendingModelSwitches(dir).find(r => r.worker === worker.id) || null;
      return {
        worker: worker.id,
        backend: worker.backend || 'pi',
        model: worker.model || null,
        thinking: worker.thinking || null,
        codexBound: Boolean(worker.codexThreadId),
        pending,
      };
    },
    getModelSwitch(switchId) {
      return readModelSwitch(dir, switchId);
    },
    requestModelSwitch(workerId, input) {
      verifyOwnership(workerId);
      const worker = getWorker(workerId);
      if (!worker) throw new Error(`未找到本机托管员工: ${workerId}`);
      const record = requestModelSwitch(dir, worker, input);
      if (record?.status === 'pending') {
        void drainModelSwitches();
      }
      return record;
    },
    cancelModelSwitch(switchId) {
      const rec = cancelModelSwitch(dir, switchId);
      if (rec?.summaryJobId) {
        const lane = lanes.get(rec.worker);
        if (lane && lane.modelHandoffBarrier === rec.summaryJobId) {
          lane.modelHandoffBarrier = null;
          const pendingIdx = lane.pending.findIndex(x => x.job.id === rec.summaryJobId);
          if (pendingIdx >= 0) {
            const [item] = lane.pending.splice(pendingIdx, 1);
            abortQueuedItem(item, '模型切换已取消');
          } else if (lane.running?.job?.id === rec.summaryJobId) {
            lane.running.controller.abort();
          }
          pumpLane(lane);
        }
      }
      return rec;
    },
    // Employee-to-employee comm & task assignment APIs
    sendMessage({ from, to, content }) {
      return sendAuthorizedMessage(dir, { from, to, content });
    },
    listInbox(workerId, opts = {}) {
      return listMessages(dir, { worker: workerId, ...opts });
    },
    markInboxRead(workerId, messageId) {
      return markMessageRead(dir, { worker: workerId, messageId });
    },
    assignTask(input) {
      const req = createWorkerTaskRequest(dir, input);
      void drainWorkerTaskRequests();
      return req;
    },
    // Cross-device peer RPC helpers
    async remoteCommand(body, fetchImpl) {
      return peerRequest(dir, 'peer-command', body, fetchImpl);
    },
    async remoteResult(body, fetchImpl) {
      return peerRequest(dir, 'peer-result', body, fetchImpl);
    },
    async syncHub() {
      return syncLocalFactory(dir, listLocalWorkers());
    },
    drainAll,
    drainModelSwitches,
    drainWebTalkRequests,
    drainWebTalkJobControls,
    drainWorkerTaskRequests,
    async wait(operationId, timeoutMs = 30000) {
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const j = this.status(operationId);
        if (!j) return null;
        if (isTerminalJob(j)) return j;
        if (live.closed) throw new Error('统一内核已关闭，任务尚未完成');
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`等待任务超时: ${operationId}`);
        const lane = lanes.get(j.worker);
        const p = lane?.unsettled.get(j.id);
        if (p) {
          let timer;
          await Promise.race([
            p.catch(() => {}),
            new Promise(r => { timer = setTimeout(r, remaining); timer.unref?.(); }),
          ]);
          clearTimeout(timer);
        } else {
          await new Promise(r => setTimeout(r, Math.min(15, remaining)));
        }
      }
    },
    async close({ force = false } = {}) {
      if (live.closed) return;
      if (!force) {
        for (const lane of lanes.values()) {
          if (lane.running || lane.followups.size || lane.pending.length) {
            throw new Error(`员工 ${lane.workerId} 仍有在途任务，无法关闭统一内核`);
          }
        }
      }
      live.closing = true;
      stop();
      if (force) {
        for (const lane of lanes.values()) {
          while (lane.pending.length) {
            abortQueuedItem(lane.pending.shift(), '内核关闭，取消排队任务');
          }
          if (lane.running) lane.running.controller.abort();
        }
      }
      while (inFlightDrains.size > 0 || [...lanes.values()].some(l => l.unsettled.size > 0)) {
        const drains = [...inFlightDrains];
        const jobs = [...lanes.values()].flatMap(l => [...l.unsettled.values()]);
        await Promise.allSettled([...drains, ...jobs]);
        if (force) {
          for (const lane of lanes.values()) {
            while (lane.pending.length) {
              abortQueuedItem(lane.pending.shift(), '内核关闭，取消排队任务');
            }
            if (lane.running) lane.running.controller.abort();
          }
        }
      }
      live.closed = true;
      // Remove queue-steer-runtime marker only if we own it.
      try {
        const markerFile = join(dir, 'queue-steer-runtime.json');
        const marker = JSON.parse(readFileSync(markerFile, 'utf8'));
        if (marker.ownerInstanceId === ownerInstanceId) unlinkSync(markerFile);
      } catch {}
      try { closeSync(lockFd); } catch {}
      try { unlinkSync(lockFile); } catch {}
    },
  };
  return policy;
}
