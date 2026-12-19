import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildWorkerSystemPrompt, buildWorkerTaskPrompt } from "./worker-prompts.mjs";
import { buildCodexTurnInput } from "./talk-attachments.mjs";

export const DEFAULT_CODEX_SERVER_URL = "ws://127.0.0.1:48177";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const FACTORY_THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
const PI_THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);

export function assertWorkerThinkingSupported(backend, thinking) {
  if (!thinking) return thinking;
  if (!FACTORY_THINKING_LEVELS.has(thinking)) {
    throw new Error(`Unknown thinking level: ${thinking}`);
  }
  if ((backend || "pi") === "pi" && !PI_THINKING_LEVELS.has(thinking)) {
    throw new Error(`Thinking levels max and ultra are not supported by Pi workers; use Codex/Claude or lower thinking to xhigh`);
  }
  return thinking;
}

export function normalizeCodexEffort(thinking) {
  if (!thinking) return undefined;
  if (thinking === "off") return "none";
  if (thinking === "minimal") return "low";
  if (["low", "medium", "high", "xhigh", "max", "ultra"].includes(thinking)) return thinking;
  return undefined;
}

export function normalizeCodexModel(model) {
  if (!model) return undefined;
  const value = String(model).trim();
  if (!value) return undefined;
  const lowered = value.toLowerCase();
  if (/^\d+(?:\.\d+)?(?:-[a-z0-9-]+)?$/.test(lowered)) return `gpt-${lowered}`;
  if (/^gpt\d/.test(lowered)) return lowered.replace(/^gpt/, "gpt-");
  if (/^codex-?5/.test(lowered)) return lowered.replace(/^codex-?/, "gpt-");
  if (value.startsWith("GPT-")) return lowered;
  return value;
}

function messageText(value, fallback = "") {
  if (value == null) return fallback;
  if (typeof value === "string") return value;
  if (typeof value.message === "string") return value.message;
  try { return JSON.stringify(value); } catch { return fallback; }
}

function firstNumber(...values) {
  for (const value of values) {
    const numberValue = Number(value);
    if (Number.isFinite(numberValue)) return numberValue;
  }
  return 0;
}

function isObject(value) {
  return value !== null && typeof value === "object";
}

const TOKEN_INPUT_KEYS = ["inputTokens", "input_tokens", "input", "promptTokens", "prompt_tokens", "prompt"];
const TOKEN_CACHED_INPUT_KEYS = ["cachedInputTokens", "cached_input_tokens", "cachedInput", "cached_input", "cached", "cacheReadInputTokens", "cache_read_input_tokens"];
const TOKEN_OUTPUT_KEYS = ["outputTokens", "output_tokens", "output", "completionTokens", "completion_tokens", "completion"];
const TOKEN_REASONING_OUTPUT_KEYS = ["reasoningOutputTokens", "reasoning_output_tokens", "reasoningOutput", "reasoning_output"];
const TOKEN_TOTAL_KEYS = ["totalTokens", "total_tokens", "total"];

function hasTokenFields(value) {
  if (!isObject(value)) return false;
  return [
    ...TOKEN_INPUT_KEYS,
    ...TOKEN_CACHED_INPUT_KEYS,
    ...TOKEN_OUTPUT_KEYS,
    ...TOKEN_REASONING_OUTPUT_KEYS,
    ...TOKEN_TOTAL_KEYS,
  ].some((key) => value[key] != null);
}

function normalizeTokenUsageShape(value) {
  if (!isObject(value)) return {};
  // Codex app-server v2 sends ThreadTokenUsage as
  // { total: TokenUsageBreakdown, last: TokenUsageBreakdown, ... }.
  // Keep this legacy extractor on `last` because callers expect a single
  // non-cumulative usage object. The streaming job path below uses
  // createCodexTokenUsageTracker() to compute total cumulative deltas instead.
  if (hasTokenFields(value.last)) return value.last;
  if (hasTokenFields(value.last_token_usage)) return value.last_token_usage;
  if (hasTokenFields(value.total)) return value.total;
  if (hasTokenFields(value.total_token_usage)) return value.total_token_usage;
  return value;
}

export function extractCodexTokenUsage(turn = {}) {
  const candidates = [
    turn?.usage,
    turn?.tokenUsage,
    turn?.tokens,
    turn?.metrics?.usage,
    turn?.params?.tokenUsage,
    turn?.params?.usage,
    turn,
  ];

  for (const candidate of candidates) {
    const usage = normalizeTokenUsageShape(candidate);
    if (!hasTokenFields(usage)) continue;
    const inputTokens = firstNumber(...TOKEN_INPUT_KEYS.map((key) => usage[key]));
    const cachedInputTokens = firstNumber(...TOKEN_CACHED_INPUT_KEYS.map((key) => usage[key]));
    const outputTokens = firstNumber(...TOKEN_OUTPUT_KEYS.map((key) => usage[key]));
    const reasoningOutputTokens = firstNumber(...TOKEN_REASONING_OUTPUT_KEYS.map((key) => usage[key]));
    const explicitTotalTokens = firstNumber(...TOKEN_TOTAL_KEYS.map((key) => usage[key]));
    const totalTokens = explicitTotalTokens || inputTokens + outputTokens;
    return { inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens };
  }

  return { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
}

function zeroTokenUsage() {
  return { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
}

export function subtractCodexTokenUsage(after = {}, before = {}) {
  const afterUsage = normalizeTokenUsageShape(after);
  const beforeUsage = normalizeTokenUsageShape(before);
  const inputTokens = Math.max(0, firstNumber(...TOKEN_INPUT_KEYS.map((key) => afterUsage[key])) - firstNumber(...TOKEN_INPUT_KEYS.map((key) => beforeUsage[key])));
  const cachedInputTokens = Math.max(0, firstNumber(...TOKEN_CACHED_INPUT_KEYS.map((key) => afterUsage[key])) - firstNumber(...TOKEN_CACHED_INPUT_KEYS.map((key) => beforeUsage[key])));
  const outputTokens = Math.max(0, firstNumber(...TOKEN_OUTPUT_KEYS.map((key) => afterUsage[key])) - firstNumber(...TOKEN_OUTPUT_KEYS.map((key) => beforeUsage[key])));
  const reasoningOutputTokens = Math.max(0, firstNumber(...TOKEN_REASONING_OUTPUT_KEYS.map((key) => afterUsage[key])) - firstNumber(...TOKEN_REASONING_OUTPUT_KEYS.map((key) => beforeUsage[key])));
  const totalTokens = Math.max(0, firstNumber(...TOKEN_TOTAL_KEYS.map((key) => afterUsage[key])) - firstNumber(...TOKEN_TOTAL_KEYS.map((key) => beforeUsage[key]))) || inputTokens + outputTokens;
  return { inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens };
}

function extractTokenUsagePair(candidate) {
  if (!isObject(candidate)) return null;
  const total = candidate.total || candidate.totalTokenUsage || candidate.total_token_usage || candidate.info?.total_token_usage || candidate.info?.totalTokenUsage;
  const last = candidate.last || candidate.lastTokenUsage || candidate.last_token_usage || candidate.info?.last_token_usage || candidate.info?.lastTokenUsage;
  if (hasTokenFields(total) || hasTokenFields(last)) {
    return {
      total: hasTokenFields(total) ? extractCodexTokenUsage(total) : zeroTokenUsage(),
      last: hasTokenFields(last) ? extractCodexTokenUsage(last) : zeroTokenUsage(),
    };
  }
  return null;
}

export function extractCodexThreadTokenUsage(turn = {}) {
  const candidates = [
    turn?.usage,
    turn?.tokenUsage,
    turn?.tokens,
    turn?.metrics?.usage,
    turn?.params?.tokenUsage,
    turn?.params?.usage,
    turn?.params,
    turn?.info,
    turn,
  ];

  for (const candidate of candidates) {
    const pair = extractTokenUsagePair(candidate);
    if (pair) return pair;
  }

  return { total: zeroTokenUsage(), last: zeroTokenUsage() };
}

export function createCodexTokenUsageTracker() {
  const byTurn = new Map();
  let latestCumulative = zeroTokenUsage();
  let latestDelta = zeroTokenUsage();

  const remember = (params = {}, activeTurnId = "") => {
    const { total, last } = extractCodexThreadTokenUsage(params);
    const id = params.turnId || params.turn?.id || activeTurnId || "";
    if (hasNonZeroTokenUsage(total)) {
      if (id) {
        const state = byTurn.get(id) || {};
        if (!state.baseline) {
          state.baseline = hasNonZeroTokenUsage(last)
            ? subtractCodexTokenUsage(total, last)
            : latestCumulative;
        }
        state.total = total;
        state.last = last;
        state.delta = subtractCodexTokenUsage(total, state.baseline);
        byTurn.set(id, state);
        latestDelta = state.delta;
      } else {
        latestDelta = hasNonZeroTokenUsage(last) ? last : subtractCodexTokenUsage(total, latestCumulative);
      }
      latestCumulative = total;
      return latestDelta;
    }

    const directUsage = extractCodexTokenUsage(params);
    if (hasNonZeroTokenUsage(directUsage)) {
      if (id) {
        const state = byTurn.get(id) || {};
        state.delta = directUsage;
        byTurn.set(id, state);
      }
      latestDelta = directUsage;
    }
    return latestDelta;
  };

  const get = (id = "") => byTurn.get(id)?.delta || latestDelta || zeroTokenUsage();

  return { remember, get };
}

function hasNonZeroTokenUsage(usage) {
  return Boolean(
    (usage?.inputTokens || 0) ||
    (usage?.cachedInputTokens || 0) ||
    (usage?.outputTokens || 0) ||
    (usage?.reasoningOutputTokens || 0) ||
    (usage?.totalTokens || 0)
  );
}

// New employee bindings can use an explicit locally registered account alias.
// Existing ws:// bindings (including all current running employees) are unchanged.
import accountRoute from './codex-account-route.cjs';
export function getCodexServerUrl(worker = {}) {
  return worker.codexServerUrl || process.env.OX_CODEX_APP_SERVER_URL || DEFAULT_CODEX_SERVER_URL;
}

export function assertCodexThreadBinding(worker = {}) {
  const threadId = String(worker.codexThreadId || "").trim();
  if (!threadId) {
    throw new Error(
      `Codex worker ${worker.id || "(unknown)"} missing codexThreadId; refuse to start a new empty thread. ` +
      `Repair the worker's thread binding or explicitly reset/re-hire the worker.`,
    );
  }
  return threadId;
}

function applyWorkerPatch(worker = {}, patch = {}, onWorkerPatch) {
  // Persist first. Registry persistence compares against the current Worker
  // object; mutating that object before the callback makes durable changes look
  // like no-ops after reload.
  onWorkerPatch?.(patch);
  Object.assign(worker, patch);
}

export function reconcileCodexThreadId(worker = {}, resumedThreadId, onWorkerPatch) {
  const threadId = String(resumedThreadId || "").trim();
  if (!threadId) {
    throw new Error(`Codex worker ${worker.id || "(unknown)"} resume returned an empty thread id`);
  }
  if (worker.codexThreadId !== threadId) {
    const patch = {
      codexThreadId: threadId,
      codexServerUrl: getCodexServerUrl(worker),
      model: normalizeCodexModel(worker.model) || worker.model,
    };
    applyWorkerPatch(worker, patch, onWorkerPatch);
  }
  return threadId;
}

export function codexNotificationToStreamEvents(message) {
  if (!message || typeof message !== "object") return [];
  const params = message.params || {};
  const item = params.item || {};

  switch (message.method) {
    case "item/agentMessage/delta":
      return params.delta ? [{ type: "text", text: params.delta }] : [];
    case "item/reasoning/textDelta":
    case "item/reasoning/summaryTextDelta":
      return params.delta ? [{ type: "thinking", text: params.delta }] : [];
    case "item/started":
      if (item.type === "contextCompaction") {
        return [{ type: "compaction", phase: "started", itemId: item.id, text: "正在压缩上下文，等待 Codex 返回；不会重置会话。" }];
      }
      if (item.type === "commandExecution") {
        return [{ type: "tool_start", name: "bash", args: { command: item.command, cwd: item.cwd } }];
      }
      if (item.type === "mcpToolCall") {
        return [{ type: "tool_start", name: `${item.server}.${item.tool}`, args: item.arguments ?? {} }];
      }
      if (item.type === "dynamicToolCall") {
        return [{ type: "tool_start", name: item.tool || "tool", args: item.arguments ?? {} }];
      }
      return [];
    case "item/commandExecution/outputDelta":
      return params.delta ? [{ type: "tool_output", name: "bash", text: params.delta }] : [];
    case "item/mcpToolCall/progress":
      return params.delta || params.message
        ? [{ type: "tool_output", name: params.tool || "mcp", text: params.delta || params.message }]
        : [];
    case "item/completed":
      if (item.type === "contextCompaction") {
        return [{ type: "compaction", phase: "completed", itemId: item.id, text: "上下文压缩完成，继续原会话。" }];
      }
      if (item.type === "commandExecution") {
        return [{
          type: "tool_end",
          name: "bash",
          result: { command: item.command, output: item.aggregatedOutput || "", exitCode: item.exitCode },
          isError: item.status === "failed" || (item.exitCode != null && item.exitCode !== 0),
        }];
      }
      if (item.type === "mcpToolCall") {
        return [{
          type: "tool_end",
          name: `${item.server}.${item.tool}`,
          result: item.result ?? item.error ?? null,
          isError: item.status === "failed" || Boolean(item.error),
        }];
      }
      if (item.type === "dynamicToolCall") {
        return [{
          type: "tool_end",
          name: item.tool || "tool",
          result: item.contentItems ?? null,
          isError: item.success === false || item.status === "failed",
        }];
      }
      return [];
    case "error":
      return [{
        type: "error",
        message: messageText(params.message || params.error, "codex app-server error"),
        ...(typeof params.willRetry === "boolean" ? { willRetry: params.willRetry } : {}),
      }];
    default:
      return [];
  }
}

export function buildCodexBaseInstructions(worker, agentDef = "", { workersDir } = {}) {
  const handoff = typeof worker.codexThreadHandoff === "string" ? worker.codexThreadHandoff.trim() : "";
  return [
    buildWorkerSystemPrompt(worker, { agentDef, workersDir, backend: "codex" }),
    handoff ? `\n## 旧 Codex thread handoff\n\n${handoff}` : "",
  ].join("\n").trim();
}

function wsToHttpReadyz(url) {
  const parsed = new URL(url);
  parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
  parsed.pathname = "/readyz";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

async function isReady(url) {
  try {
    const response = await fetch(wsToHttpReadyz(url), { signal: AbortSignal.timeout(3000) });
    if (response.ok) return true;
  } catch {
    // A busy app-server or older version may not answer HTTP readiness quickly.
  }
  // Verify the actual protocol before attempting to launch another app-server.
  const client = new CodexAppServerClient(url);
  try {
    await client.connect();
    await client.initialize();
    return true;
  } catch { return false; }
  finally { client.close(); }
}

function shouldAutoStart(url) {
  const parsed = new URL(url);
  return (parsed.protocol === "ws:" || parsed.protocol === "http:") && LOCAL_HOSTS.has(parsed.hostname);
}

export async function ensureCodexAppServer(url, { workersDir = process.cwd(), timeoutMs = 10000 } = {}) {
  if(accountRoute.alias(url))return {started:false,url}; // The authenticated account service is operator-owned, not auto-launched on a default login.
  if (await isReady(url)) return { started: false, url };
  if (!shouldAutoStart(url)) {
    throw new Error(`Codex app-server is not reachable at ${url}`);
  }

  const logDir = join(workersDir, "codex");
  mkdirSync(logDir, { recursive: true });
  const logStream = createWriteStream(join(logDir, "app-server.log"), { flags: "a" });
  const command = process.env.OX_CODEX_APP_SERVER_CMD || "codex";
  const child = spawn(command, ["app-server", "--listen", url], {
    cwd: process.cwd(),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: {
      ...process.env,
      ...(url === process.env.OX_CODEX_ISOLATED_URL && process.env.OX_CODEX_ISOLATED_HOME
        ? { CODEX_HOME: process.env.OX_CODEX_ISOLATED_HOME, CODEX_SQLITE_HOME: process.env.OX_CODEX_ISOLATED_HOME }
        : {}),
    },
  });
  child.stdout.pipe(logStream, { end: false });
  child.stderr.pipe(logStream, { end: false });
  child.unref();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isReady(url)) return { started: true, url, pid: child.pid };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(`Timed out waiting for Codex app-server at ${url}; see ${join(logDir, "app-server.log")}`);
}

export class CodexAppServerClient {
  constructor(url, {profileHome} = {}) {
    this.url = url;
    this.profileHome = profileHome;
    this.nextId = 1;
    this.pending = new Map();
    this.notificationHandlers = new Set();
    this.ws = null;
  }

  onNotification(handler) {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  async connect() {
    if (typeof WebSocket !== "function") {
      throw new Error("Global WebSocket is unavailable; run Pi with Node 22+ or provide a WebSocket runtime");
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;

    const account=accountRoute.alias(this.url);
    if(account){let route;try{route=accountRoute.socket(account,this.profileHome);}catch{throw new Error('未连接指定 Codex 账号；请在本机启动该账号，不会改走其他账号。');}this.ws=route.ws;this.accountIdentity=route.identity;}
    else this.ws = new WebSocket(this.url);
    this.ws.onmessage = (event) => this.#handleMessage(event.data);

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out connecting to ${this.url}`)), 5000);
      this.ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      this.ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`Failed to connect to ${this.url}`));
      };
    });
  }

  close() {
    try { this.ws?.close(); } catch {}
    this.ws = null;
  }

  async initialize() {
    const result = await this.request("initialize", {
      clientInfo: { name: "pi-ox-factory", title: "Pi Ox Factory", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    this.notify("initialized");
    if(this.accountIdentity){const r=await this.request("account/read",{refreshToken:false});if(accountRoute.identityKey(r?.account)!==this.accountIdentity){this.close();throw new Error("Codex 登录与该员工绑定的账号不一致，未启动任务");}}
    return result;
  }

  notify(method, params) {
    this.ws?.send(JSON.stringify({ method, params }));
  }

  async request(method, params, timeoutMs = 30000) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw new Error(`Codex app-server connection is not open: ${method}`);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  #handleMessage(data) {
    let message;
    try { message = JSON.parse(String(data)); } catch { return; }

    if (message.id && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else pending.resolve(message.result);
      return;
    }

    for (const handler of this.notificationHandlers) {
      try { handler(message); } catch {}
    }
  }
}

function sandboxMode(worker) {
  return worker.codexSandbox || process.env.OX_CODEX_SANDBOX || "workspace-write";
}

function approvalPolicy(worker) {
  return worker.codexApprovalPolicy || process.env.OX_CODEX_APPROVAL_POLICY || "never";
}

export function buildCodexTaskContent({ worker, task, project, additionalContext, workersDir }) {
  return buildWorkerTaskPrompt({ worker, task, project, additionalContext, workersDir });
}

async function startThread(client, { worker, cwd, agentDef, workersDir, ephemeral = false }) {
  const model = normalizeCodexModel(worker.model);
  return client.request("thread/start", {
    cwd: cwd || process.cwd(),
    approvalPolicy: approvalPolicy(worker),
    sandbox: sandboxMode(worker),
    model: model || null,
    baseInstructions: buildCodexBaseInstructions(worker, agentDef, { workersDir }),
    ephemeral,
  });
}

function shouldReplaceCodexThread(error) {
  const message = error?.message || String(error || "");
  return /no rollout found|thread .*not found|unknown thread/i.test(message);
}

function hasSuccessfulCodexWorkerJob(workerId, workersDir) {
  const id = String(workerId || "").trim();
  const jobsDir = workersDir ? join(workersDir, "jobs") : "";
  if (!id || !jobsDir || !existsSync(jobsDir)) return false;
  for (const file of readdirSync(jobsDir)) {
    if (!file.endsWith(".json")) continue;
    try {
      const job = JSON.parse(readFileSync(join(jobsDir, file), "utf8"));
      if (job?.worker === id && job?.status === "done") return true;
    } catch {
      // Ignore corrupt job files; the safety decision remains conservative
      // unless another successful job is found.
    }
  }
  return false;
}

export function canReplaceMissingCodexThread(worker = {}, workersDir = "") {
  if ((worker.backend || "codex") !== "codex") return false;
  if (worker.codexThreadInitialized === true) return false;
  if (!String(worker.codexThreadId || "").trim()) return false;
  if (worker.codexThreadInitialized === false) return true;
  return Boolean(workersDir) && !hasSuccessfulCodexWorkerJob(worker.id, workersDir);
}

export async function createCodexWorkerThread({ worker, cwd, agentDef, workersDir }) {
  const url = getCodexServerUrl(worker);
  await ensureCodexAppServer(url, { workersDir });
  const client = new CodexAppServerClient(url);
  const model = normalizeCodexModel(worker.model);
  if (model && model !== worker.model) worker.model = model;
  try {
    await client.connect();
    await client.initialize();
    const start = await startThread(client, { worker, cwd, agentDef, workersDir, ephemeral: false });
    return {
      threadId: start.thread.id,
      serverUrl: url,
      model: start.model || model,
      cwd: start.cwd,
    };
  } finally {
    client.close();
  }
}

async function ensureThread(client, { worker, cwd, agentDef, workersDir, onWorkerPatch }) {
  const url = getCodexServerUrl(worker);
  await ensureCodexAppServer(url, { workersDir });
  const model = normalizeCodexModel(worker.model);
  if (model && model !== worker.model) {
    applyWorkerPatch(worker, { model }, onWorkerPatch);
  }

  const boundThreadId = assertCodexThreadBinding(worker);
  try {
    const resume = await client.request("thread/resume", {
      threadId: boundThreadId,
      // We only need the binding here. Large histories can exceed the WebSocket payload limit.
      excludeTurns: true,
      cwd: cwd || process.cwd(),
      approvalPolicy: approvalPolicy(worker),
      sandbox: sandboxMode(worker),
      model: model || null,
      baseInstructions: buildCodexBaseInstructions(worker, agentDef, { workersDir }),
    }, 60_000);
    return reconcileCodexThreadId(worker, resume.thread.id, onWorkerPatch);
  } catch (error) {
    if (!shouldReplaceCodexThread(error)) throw error;
    if (canReplaceMissingCodexThread(worker, workersDir)) {
      const start = await startThread(client, { worker, cwd, agentDef, workersDir, ephemeral: false });
      const threadId = reconcileCodexThreadId(worker, start.thread.id, onWorkerPatch);
      applyWorkerPatch(worker, {
        codexThreadInitialized: false,
        codexServerUrl: url,
        model: start.model || model || worker.model,
      }, onWorkerPatch);
      return threadId;
    }
    throw new Error(
      `Codex worker ${worker.id} thread ${boundThreadId} cannot be resumed; refusing to silently create a new thread. ` +
      `Repair codexThreadId with codex-thread-audit.mjs or explicitly reset/re-hire the worker. ` +
      `Original error: ${error?.message || String(error)}`,
    );
  }
}

export async function runCodexWorkerStreaming(options, onEvent) {
  const { worker, task, project, cwd, additionalContext, attachments = [], attachmentMentions = [], signal, agentDef, workersDir, onWorkerPatch } = options;
  const url = getCodexServerUrl(worker);
  const model = normalizeCodexModel(worker.model);
  if (model && model !== worker.model) {
    applyWorkerPatch(worker, { model }, onWorkerPatch);
  }
  const client = new CodexAppServerClient(url);
  const result = {
    exitCode: 0,
    output: options.recoveredOutput || "",
    stderr: "",
    turns: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    model: model || worker.model,
  };
  let turnId = options.resumeActiveTurnId || "";
  let completedTurn = null;
  let interruptOnAbort;
  const tokenUsageTracker = createCodexTokenUsageTracker();
  const capturedTokenUsage = (id) => tokenUsageTracker.get(id);
  const waitForCapturedTokenUsage = async (id, timeoutMs = 1000) => {
    let usage = capturedTokenUsage(id);
    if (hasNonZeroTokenUsage(usage)) return usage;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      usage = capturedTokenUsage(id);
      if (hasNonZeroTokenUsage(usage)) return usage;
    }
    return capturedTokenUsage(id);
  };
  let resolveCompleted;
  const completedPromise = new Promise((resolve) => {
    resolveCompleted = resolve;
  });

  try {
    await ensureCodexAppServer(url, { workersDir });
    await client.connect();
    await client.initialize();
    const threadId = options.resumeActiveTurnId
      ? assertCodexThreadBinding(worker)
      : await ensureThread(client, { worker, cwd, agentDef, workersDir, onWorkerPatch });
    result.codexThreadId = threadId;
    onEvent({ type: "codex_thread", threadId, text: `Codex thread: ${threadId}` });

    client.onNotification((message) => {
      const params = message.params || {};
      if (params.threadId && params.threadId !== threadId) return;

      if (message.method === "turn/started" && params.turn?.id) {
        if (options.resumeActiveTurnId && params.turn.id !== options.resumeActiveTurnId) return;
        turnId = params.turn.id;
        result.codexTurnId = turnId;
        applyWorkerPatch(worker, { codexActiveTurnId: turnId }, onWorkerPatch);
      }

      if (message.method === "thread/tokenUsage/updated") {
        if (turnId && params.turnId && params.turnId !== turnId) return;
        const liveUsage = tokenUsageTracker.remember(params, turnId);
        if (turnId && hasNonZeroTokenUsage(liveUsage)) {
          onEvent({ type: "usage", ...liveUsage, model: result.model, tokenUsageSchema: "codex-inclusive-v1" });
        }
      }

      for (const event of codexNotificationToStreamEvents(message)) {
        if (event.type === "text") result.output += event.text || "";
        onEvent(event);
      }

      if (message.method === "turn/completed" && params.turn) {
        if (turnId && params.turn.id !== turnId) return;
        completedTurn = params.turn;
        resolveCompleted(params.turn);
      }
    });

    if (options.resumeActiveTurnId) {
      // Subscribe to the existing run without submitting the original task a
      // second time or changing its model/cwd/permission configuration.
      const resumed = await client.request("thread/resume", { threadId }, 60_000);
      const observed = resumed.thread.turns?.find(t => t.id === turnId);
      if (!observed) throw new Error(`Recovered Codex turn ${turnId} was not found`);
      if (observed.status !== "inProgress") resolveCompleted(observed);
    } else {
      const start = await client.request("turn/start", {
        threadId,
        input: buildCodexTurnInput(
          buildCodexTaskContent({ worker, task, project, additionalContext, workersDir }),
          attachments,
          attachmentMentions,
        ),
        cwd: cwd || process.cwd(),
        model: model || null,
        effort: normalizeCodexEffort(worker.thinking),
      });
      turnId = start.turn.id;
    }
    result.codexTurnId = turnId;
    applyWorkerPatch(worker, { codexActiveTurnId: turnId }, onWorkerPatch);
    onEvent({ type: "codex_turn", threadId, turnId });

    if (signal) {
      interruptOnAbort = () => {
        if (completedTurn) return;
        client.request("turn/interrupt", { threadId, turnId }, 5000).catch(() => {});
      };
      if (signal.aborted) interruptOnAbort();
      else signal.addEventListener("abort", interruptOnAbort, { once: true });
    }

    const turn = await completedPromise;
    completedTurn = turn;
    if (options.resumeActiveTurnId) {
      const messages = turn.items?.filter(item => item.type === "agentMessage") || [];
      if (messages.length) result.output = messages.map(item => item.text || "").join("");
    }
    result.turns = 1;
    applyWorkerPatch(worker, { codexThreadInitialized: true }, onWorkerPatch);
    const turnUsage = extractCodexTokenUsage(turn);
    const capturedUsage = await waitForCapturedTokenUsage(turn.id);
    const usage = hasNonZeroTokenUsage(capturedUsage) ? capturedUsage : turnUsage;
    if (hasNonZeroTokenUsage(usage)) onEvent({ type: "usage", ...usage, model: result.model, tokenUsageSchema: "codex-inclusive-v1" });
    result.inputTokens += usage.inputTokens;
    result.cachedInputTokens += usage.cachedInputTokens;
    result.outputTokens += usage.outputTokens;
    result.reasoningOutputTokens += usage.reasoningOutputTokens;
    result.totalTokens += usage.totalTokens || usage.inputTokens + usage.outputTokens;
    if (turn.status !== "completed") {
      result.exitCode = 1;
      result.stopReason = turn.status;
      result.errorMessage = turn.error?.message || turn.status;
      onEvent({ type: "error", message: result.errorMessage });
    }
    onEvent({
      type: "done",
      turns: result.turns,
      inputTokens: result.inputTokens,
      cachedInputTokens: result.cachedInputTokens,
      outputTokens: result.outputTokens,
      reasoningOutputTokens: result.reasoningOutputTokens,
      totalTokens: result.totalTokens,
      model: result.model,
      exitCode: result.exitCode,
      stopReason: result.stopReason,
      text: result.output,
      codexThreadId: result.codexThreadId,
      codexTurnId: result.codexTurnId,
    });
    return result;
  } catch (error) {
    result.exitCode = 1;
    result.stopReason = "error";
    result.errorMessage = error?.message || String(error);
    result.stderr = result.errorMessage;
    // Preserve observed spend when a transport error interrupts completion.
    const observedUsage = tokenUsageTracker.get(turnId);
    if (hasNonZeroTokenUsage(observedUsage)) Object.assign(result, observedUsage);
    onEvent({ type: "error", message: result.errorMessage });
    onEvent({ type: "done", turns: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0, model: result.model, exitCode: 1, stopReason: "error", text: result.output, codexThreadId: result.codexThreadId, codexTurnId: result.codexTurnId });
    return result;
  } finally {
    if (interruptOnAbort) signal.removeEventListener("abort", interruptOnAbort);
    worker.codexActiveTurnId = undefined;
    onWorkerPatch?.({ codexActiveTurnId: undefined });
    client.close();
  }
}

export async function steerCodexWorker(options, onEvent) {
  const { worker, task, attachments = [], attachmentMentions = [], workersDir } = options;
  if (!worker.codexThreadId || !worker.codexActiveTurnId) {
    throw new Error(`Codex worker ${worker.id} has no active turn to steer`);
  }
  const url = getCodexServerUrl(worker);
  const model = normalizeCodexModel(worker.model);
  if (model && model !== worker.model) worker.model = model;
  await ensureCodexAppServer(url, { workersDir });
  const client = new CodexAppServerClient(url);
  try {
    await client.connect();
    await client.initialize();
    await client.request("turn/steer", {
      threadId: worker.codexThreadId,
      expectedTurnId: worker.codexActiveTurnId,
      input: buildCodexTurnInput(task, attachments, attachmentMentions),
    });
    const text = `Steer accepted for active turn ${worker.codexActiveTurnId}`;
    onEvent?.({ type: "text", text });
    onEvent?.({ type: "done", turns: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0, model: model || worker.model, exitCode: 0, text });
    return { exitCode: 0, output: text, stderr: "", turns: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0, model: model || worker.model };
  } finally {
    client.close();
  }
}
