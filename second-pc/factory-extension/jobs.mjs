import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { basename, dirname, join, resolve } from "node:path";
import { markOutsourceRunsStaleForJob, outsourceRunsFile } from "./outsource-agents.mjs";
import { readJsonl } from "./jsonl-reader.mjs";
import { tailEvents, eventsSince } from './event-reader.mjs';
import { recordUsageCheckpoint, retainObservedUsage } from './token-usage-journal.mjs';

const TERMINAL_STATUSES = new Set(["done", "failed", "aborted", "stale"]);
const MAX_LATEST_REPLY_CHARS = 8000;
const MAX_EVENT_TEXT_CHARS = 1200;
export const DEFAULT_JOB_HEARTBEAT_INTERVAL_MS = 5000;
export const DEFAULT_JOB_HEARTBEAT_TIMEOUT_MS = 30000;
const JOB_LIST_CACHE_TRUST_MS = 5000;
const JOB_LIST_CACHE_DEEP_CHECK_MS = 30000;
const JOB_LIST_VERSION_FILE = ".job-list-version";

const jobListCache = new Map();
const webJobListCache = new Map();
const jobListReadContext = new AsyncLocalStorage();

// Only explicit collection readers opt in. Reads/writes of selected jobs remain strict.
export function withJobListReadTolerance(callback) {
  return jobListReadContext.run(new Map(), callback);
}

export function getJobListReadWarnings() {
  const context = jobListReadContext.getStore();
  return context ? [...context.values()] : undefined;
}

function publishJobListWarnings(warnings = []) {
  const context = jobListReadContext.getStore();
  if (context) for (const warning of warnings) context.set(warning.jobId, warning);
}

function jobListVersionFile(jobsDir) {
  return join(jobsDir, JOB_LIST_VERSION_FILE);
}

function touchJobListVersion(jobsDir) {
  try {
    writeFileSync(jobListVersionFile(jobsDir), `${Date.now()}\n`, "utf8");
  } catch {
    // Best-effort cache invalidation only. The next deep check still repairs.
  }
}

function jobListShallowSignal(jobsDir) {
  if (!existsSync(jobsDir)) return "missing";
  try {
    const stat = statSync(jobListVersionFile(jobsDir));
    return `marker:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {
    // Older running processes may not write the marker yet. Directory stats are
    // cheap and catch create/delete; existing-file updates are covered by the
    // periodic deep check below.
  }
  try {
    const stat = statSync(jobsDir);
    return `dir:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {
    return "missing";
  }
}

function cachedListHasOpenJobs(cached) {
  return (cached?.jobs || []).some((job) => !TERMINAL_STATUSES.has(job.status));
}

function jobListFingerprint(jobsDir) {
  if (!existsSync(jobsDir)) return "missing";
  const parts = [];
  for (const name of readdirSync(jobsDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const stat = statSync(join(jobsDir, name));
      if (!stat.isFile()) continue;
      parts.push(`${name}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
    } catch {
      parts.push(`${name}:missing`);
    }
  }
  return parts.sort().join("|");
}

function cloneJob(job) {
  return { ...job };
}

function listCachedJobs(workersDir) {
  const { jobsDir } = ensureJobDirs(workersDir);
  const tolerant = Boolean(jobListReadContext.getStore());
  const cache = tolerant ? webJobListCache : jobListCache;
  const now = Date.now();
  const cached = cache.get(jobsDir);
  if (cached && now < cached.trustUntil) {
    publishJobListWarnings(cached.warnings);
    return cached.jobs;
  }

  const shallowSignal = jobListShallowSignal(jobsDir);
  if (
    cached
    && cached.shallowSignal === shallowSignal
    && now < cached.deepCheckAfter
    && !cachedListHasOpenJobs(cached)
  ) {
    cached.trustUntil = now + JOB_LIST_CACHE_TRUST_MS;
    publishJobListWarnings(cached.warnings);
    return cached.jobs;
  }

  const fingerprint = jobListFingerprint(jobsDir);
  if (cached?.fingerprint === fingerprint) {
    cached.shallowSignal = shallowSignal;
    cached.trustUntil = now + JOB_LIST_CACHE_TRUST_MS;
    cached.deepCheckAfter = now + JOB_LIST_CACHE_DEEP_CHECK_MS;
    publishJobListWarnings(cached.warnings);
    return cached.jobs;
  }
  const warnings = [];
  const jobs = readdirSync(jobsDir)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      try { return [readJob(join(jobsDir, name))]; }
      catch (error) {
        if (!tolerant || error.code !== "ERR_JOB_CORRUPT") throw error;
        warnings.push({ jobId: name.slice(0, -5), reason: error.reason, code: error.code });
        return [];
      }
    })
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  cache.set(jobsDir, {
    fingerprint,
    shallowSignal,
    jobs,
    warnings,
    trustUntil: now + JOB_LIST_CACHE_TRUST_MS,
    deepCheckAfter: now + JOB_LIST_CACHE_DEEP_CHECK_MS,
  });
  publishJobListWarnings(warnings);
  return jobs;
}

export function nowIso() {
  return new Date().toISOString();
}

export function ensureJobDirs(workersDir) {
  const jobsDir = join(workersDir, "jobs");
  const eventsDir = join(workersDir, "events");
  mkdirSync(jobsDir, { recursive: true });
  mkdirSync(eventsDir, { recursive: true });
  return { jobsDir, eventsDir };
}

export function createJob(workersDir, input) {
  const { jobsDir, eventsDir } = ensureJobDirs(workersDir);
  const createdAt = nowIso();
  const safeWorker = String(input.worker || "worker").replace(/[^A-Za-z0-9_-]+/g, "_");
  const id = `${createdAt.replace(/[-:.TZ]/g, "").slice(0, 14)}-${safeWorker}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const job = {
    id,
    kind: input.kind || "dispatch",
    worker: input.worker,
    project: input.project || "",
    task: input.task || "",
    attachments: Array.isArray(input.attachments) ? input.attachments.map((attachment) => ({ ...attachment })) : [],
    attachmentMentions: Array.isArray(input.attachmentMentions) ? input.attachmentMentions.map((mention) => ({ ...mention })) : [],
    cwd: input.cwd || "",
    sessionFile: input.sessionFile || "",
    status: "queued",
    createdAt,
    updatedAt: createdAt,
    jobFile: join(jobsDir, `${id}.json`),
    eventFile: join(eventsDir, `${id}.jsonl`),
  };
  writeJob(job);
  appendJobEvent(job, { type: "queued", text: input.task || "" });
  return job;
}

export function readJob(jobOrPath) {
  const file = typeof jobOrPath === "string" ? jobOrPath : jobOrPath.jobFile;
  // I/O errors (including ENOENT/EACCES) keep their original codes. Corruption
  // is never an implicit queued/terminal job or permission to continue.
  const text = readFileSync(file, "utf8");
  let job;
  try {
    job = JSON.parse(text);
  } catch (cause) {
    throw corruptJobError(file, text.trim() ? "invalid-json" : "empty", cause);
  }
  if (!job || typeof job !== "object" || Array.isArray(job)
    || ["id", "status", "jobFile", "eventFile"].some((key) => typeof job[key] !== "string" || !job[key].trim())
    || !sameJobPath(job.jobFile, file)) {
    throw corruptJobError(file, "invalid-metadata");
  }
  return job;
}

function corruptJobError(file, reason, cause) {
  const error = new Error(`Cannot read job ${file}: ${reason}; explicit recovery review required`, { cause });
  error.code = "ERR_JOB_CORRUPT";
  error.jobFile = file;
  error.reason = reason;
  return error;
}

export function writeJob(job) {
  const data = `${JSON.stringify(job, null, 2)}\n`;
  const jobsDir = dirname(job.jobFile);
  mkdirSync(jobsDir, { recursive: true });
  // Same-directory exclusive temp: no cross-volume copy fallback, no truncate
  // of the previous job, and no sweeping another writer's temporary files.
  const temp = join(jobsDir, `.${basename(job.jobFile)}.${process.pid}.${randomUUID()}.tmp`);
  let fd;
  let created = false;
  try {
    fd = openSync(temp, "wx");
    created = true;
    writeFileSync(fd, data, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    // Windows readers/AV can briefly hold the destination without delete-share.
    // Retry only transient sharing errors; never delete/truncate the old job.
    for (let attempt = 0; ; attempt++) {
      try { renameSync(temp, job.jobFile); break; }
      catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 3) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (attempt + 1));
      }
    }
    created = false;
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch (closeError) { error.closeError = closeError; }
    }
    if (created) {
      try { unlinkSync(temp); } catch (cleanupError) { error.cleanupError = cleanupError; }
    }
    throw error;
  }
  jobListCache.delete(jobsDir);
  webJobListCache.delete(jobsDir);
  touchJobListVersion(jobsDir);
}

function recoveryId(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,180}$/.test(value)) {
    throw new Error(`Recovery requires an exact safe ${label}`);
  }
  return value;
}

function sameJobPath(a, b) {
  if (typeof a !== "string" || !a) return false;
  const normalize = (file) => process.platform === "win32" ? resolve(file).toLowerCase() : resolve(file);
  return normalize(a) === normalize(b);
}

// Read-only review artifact, deliberately NOT an execution/repair API. Existing
// writers do not participate in a CAS lock; hash-then-rename would still race.
// No directory creation, registry/profile lookup, PID probe, lifecycle append,
// diagnostic copy or writeJob call is permitted in this planning path.
export function planOutsourceJobRecovery(workersDir, { runId } = {}) {
  if (typeof workersDir !== "string" || !workersDir.trim()) throw new Error("Recovery requires explicit workersDir");
  recoveryId(runId, "runId");
  // Reduce only authoritative lifecycle/identity fields, not all stream deltas.
  // Avoid getOutsourceRun's retained events and linked-job mirror: validate the
  // ledger job ID before opening ANY job path. Memory stays bounded even when
  // almost the entire large ledger belongs to this run.
  let source;
  let createdCount = 0;
  let linkedJobId;
  let runEventCount = 0;
  let recordedLedgerStatus = null;
  let recordedOwnerPid = null;
  const runHash = createHash("sha256");
  for (const event of readJsonl(outsourceRunsFile(workersDir))) {
    if (event.id !== runId && event.runId !== runId) continue;
    if ((event.id && event.id !== runId) || (event.runId && event.runId !== runId)) throw new Error("Recovery run identity mismatch");
    if (event.jobId) {
      recoveryId(event.jobId, "linked jobId");
      if (linkedJobId && linkedJobId !== event.jobId) throw new Error("Recovery run/job identity mismatch");
      linkedJobId = event.jobId;
    }
    runEventCount++;
    runHash.update(`${JSON.stringify(event)}\n`);
    if (event.type === "run_created") {
      createdCount++;
      source = event;
      recordedLedgerStatus = event.status || "queued";
    } else if (event.type === "running") {
      recordedLedgerStatus = "running";
      recordedOwnerPid = Number.isInteger(event.pid) && event.pid > 0 ? event.pid : null;
    } else if (event.type === "completed") {
      recordedLedgerStatus = event.status || "done";
      if (!["done", "failed", "cancelled"].includes(recordedLedgerStatus)) throw new Error("Recovery completion evidence is invalid");
    } else if (["cancelled", "stale", "aborted"].includes(event.type)) {
      recordedLedgerStatus = event.type;
    }
  }
  if (createdCount !== 1) throw new Error("Recovery requires exactly one authoritative run_created record");
  const jobId = recoveryId(source.jobId, "linked jobId");
  const profile = source.profileName || source.profile;
  if (linkedJobId !== jobId || typeof profile !== "string" || !profile.trim()
    || (source.profile && source.profile !== profile)
    || (source.profileSnapshot?.name && source.profileSnapshot.name !== profile)
    || (source.status && source.status !== "queued")
    || (source.project != null && typeof source.project !== "string")
    || (source.cwd != null && typeof source.cwd !== "string")
    || typeof source.task !== "string" || !source.task.trim()
    || typeof source.createdAt !== "string" || !Number.isFinite(Date.parse(source.createdAt))) {
    throw new Error("Recovery authoritative metadata identity mismatch or incomplete creation evidence");
  }
  const jobFile = join(resolve(workersDir), "jobs", `${jobId}.json`);
  const eventFile = join(resolve(workersDir), "events", `${jobId}.jsonl`);
  const verifiedJobFields = {
    id: jobId, kind: "outsource-run", worker: `外包:${profile}`,
    project: source.project || "outsource", task: source.task,
    cwd: source.cwd || "", sessionFile: "", createdAt: source.createdAt,
    jobFile, eventFile,
  };
  let original;
  try {
    if (statSync(jobFile).size > 16 * 1024 * 1024) throw new Error("Recovery target exceeds 16 MiB review bound");
    original = readFileSync(jobFile);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let damage = original === undefined ? "missing" : original.toString("utf8").trim() ? "invalid-json" : "empty";
  if (original?.length) {
    let parsed;
    try { parsed = JSON.parse(original.toString("utf8")); damage = "invalid-metadata"; } catch {}
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const key of ["id", "kind", "worker", "project", "task", "cwd", "sessionFile", "createdAt"]) {
        if (key in parsed && parsed[key] !== verifiedJobFields[key]) throw new Error(`Recovery damaged metadata identity mismatch: ${key}`);
      }
      for (const key of ["jobFile", "eventFile"]) {
        if (key in parsed && !sameJobPath(parsed[key], verifiedJobFields[key])) throw new Error(`Recovery damaged metadata identity mismatch: ${key}`);
      }
      if (["id", "status", "jobFile", "eventFile"].every((key) => typeof parsed[key] === "string" && parsed[key].trim())) {
        throw new Error("Recovery refuses a valid job; only missing/empty/invalid targets are eligible");
      }
      damage = "invalid-metadata";
    }
  }

  let jobEventCount = 0;
  let recordedThreadId = null;
  let recordedTurnId = null;
  const jobHash = createHash("sha256");
  for (const event of readJsonl(eventFile)) {
    if ((event.jobId && event.jobId !== jobId) || (event.runId && event.runId !== runId)
      || (event.worker && event.worker !== verifiedJobFields.worker)) throw new Error("Recovery job event identity mismatch");
    jobEventCount++;
    jobHash.update(`${JSON.stringify(event)}\n`);
    if (["codex_thread", "codex_turn", "usage"].includes(event.type) && event.threadId) {
      if (typeof event.threadId !== "string" || (recordedThreadId && event.threadId !== recordedThreadId)) {
        throw new Error("Recovery thread evidence is ambiguous");
      }
      recordedThreadId = event.threadId;
      if (event.turnId) {
        if (typeof event.turnId !== "string") throw new Error("Recovery turn evidence is invalid");
        recordedTurnId = event.turnId;
      }
    }
  }
  const plan = {
    schema: "ox-factory.job-recovery-plan/v1", dryRun: true, applySupported: false,
    runId, jobId,
    target: { jobFile, damage, exists: original !== undefined, bytes: original?.length ?? null,
      sha256: original === undefined ? null : createHash("sha256").update(original).digest("hex") },
    verifiedJobFields,
    execution: { status: "unknown", recordedLedgerStatus,
      recordedOwnerPid,
      recordedThreadId, recordedTurnId, ownerLivenessVerified: false },
    evidence: { runEventCount, runEventsSha256: runHash.digest("hex"),
      jobEventCount, parsedJobEventsSha256: jobHash.digest("hex") },
    warnings: [
      "Only verifiable metadata can be recovered; execution status is unknown. Historical PID/thread/turn is not proof of current ownership.",
      "No status, heartbeat, completion or permission is inferred. No apply command is shipped; existing writers do not participate in a CAS lock.",
      "JSONL replay ignores malformed records and snapshots each file separately; this is not a cross-file transaction or an execution authorization.",
      "Future apply requires root review, exact target bytes/absence plus plan hash, same-directory diagnostic copy and standard writeJob; hashing alone cannot prevent TOCTOU.",
    ],
  };
  return { ...plan, planSha256: createHash("sha256").update(JSON.stringify(plan)).digest("hex") };
}

export function updateJob(jobOrPath, patch) {
  const previous = readJob(jobOrPath);
  const job = retainObservedUsage(previous, { ...patch, updatedAt: nowIso() });
  if (['inputTokens', 'cachedInputTokens', 'outputTokens', 'totalTokens'].some(k => Object.hasOwn(patch, k))) {
    Object.assign(job, recordUsageCheckpoint(previous, job, patch.usageUpdatedAt || (previous.status !== 'running' && job.finishedAt ? job.finishedAt : nowIso())));
  }
  writeJob(job);
  if (typeof jobOrPath === "object") Object.assign(jobOrPath, job);
  return job;
}

function toDate(value) {
  if (value instanceof Date) return value;
  if (!value) return new Date();
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : new Date();
}

export function appendJobEvent(jobOrPath, event) {
  const job = typeof jobOrPath === "string" ? readJob(jobOrPath) : jobOrPath;
  mkdirSync(join(job.eventFile, ".."), { recursive: true });
  appendFileSync(job.eventFile, `${JSON.stringify({ time: nowIso(), ...event })}\n`, "utf8");
}

export function appendJobEventIfOpen(jobOrPath, event) {
  const job = readJob(jobOrPath);
  if (isTerminalJob(job)) {
    appendJobEvent(job, {
      type: "late_event_after_terminal",
      originalType: event?.type || "unknown",
      terminalStatus: job.status,
      message: `late event after terminal status ${job.status}`,
    });
    return { appended: false, job };
  }
  appendJobEvent(job, event);
  return { appended: true, job };
}

export function tailJobEvents(jobOrPath, limit = 50) {
  const job = typeof jobOrPath === "string" ? readJob(jobOrPath) : jobOrPath;
  if (!existsSync(job.eventFile)) return [];
  return tailEvents(job.eventFile, limit);
}

export function readJobEventsSince(jobOrPath, offset = 0, limit = 200) {
  const job = typeof jobOrPath === "string" ? readJob(jobOrPath) : jobOrPath;
  if (!existsSync(job.eventFile)) return { events: [], nextOffset: 0 };
  return eventsSince(job.eventFile, offset, limit);
}

export function listJobs(workersDir, { worker, status, limit = 20 } = {}) {
  const jobs = listCachedJobs(workersDir)
    .filter((job) => !worker || job.worker === worker)
    .filter((job) => !status || job.status === status)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return jobs.slice(-limit).map(cloneJob);
}

// A damaged historical record must not block unrelated workers from accepting
// new messages. Never invent a job or lifecycle state for the skipped record.
export function listHealthyJobs(workersDir, options = {}) {
  const read = () => listJobs(workersDir, options);
  return jobListReadContext.getStore() ? read() : withJobListReadTolerance(read);
}

export function isTerminalJob(job) {
  return TERMINAL_STATUSES.has(job.status);
}

function pidLooksAlive(pid) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) return true;
  try {
    process.kill(numericPid, 0);
    return true;
  } catch {
    return false;
  }
}

export function recordJobHeartbeat(jobOrPath, options = {}) {
  const job = readJob(jobOrPath);
  if (isTerminalJob(job)) return job;
  const heartbeatAt = toDate(options.now).toISOString();
  return updateJob(job, {
    ownerPid: options.ownerPid ?? job.ownerPid,
    ownerInstanceId: options.ownerInstanceId ?? job.ownerInstanceId,
    ownerStartedAt: options.ownerStartedAt ?? job.ownerStartedAt,
    heartbeatIntervalMs: options.heartbeatIntervalMs ?? job.heartbeatIntervalMs ?? DEFAULT_JOB_HEARTBEAT_INTERVAL_MS,
    heartbeatAt,
  });
}

export function hasFreshJobHeartbeat(job, options = {}) {
  const now = toDate(options.now);
  const heartbeatAt = job.heartbeatAt ? new Date(job.heartbeatAt) : null;
  if (!heartbeatAt || !Number.isFinite(heartbeatAt.getTime())) return false;
  const timeoutMs = Number(options.heartbeatTimeoutMs ?? DEFAULT_JOB_HEARTBEAT_TIMEOUT_MS);
  if (now.getTime() - heartbeatAt.getTime() > timeoutMs) return false;
  if (options.checkOwnerPid !== false && !pidLooksAlive(job.ownerPid)) return false;
  return true;
}

export function markOpenJobsStale(workersDir, reason = "previous Pi process exited before this job completed") {
  const openJobs = listJobs(workersDir, { limit: 10000 }).filter((job) => !isTerminalJob(job));
  for (const job of openJobs) {
    const staleJob = updateJob(job, {
      status: "stale",
      finishedAt: nowIso(),
      error: reason,
    });
    appendJobEvent(staleJob, { type: "stale", message: reason });
    markLinkedOutsourceRunsStale(workersDir, staleJob, reason);
  }
  return openJobs.length;
}

function markLinkedOutsourceRunsStale(workersDir, job, reason) {
  if (job?.kind !== "outsource-run") return;
  try {
    markOutsourceRunsStaleForJob(workersDir, job, reason);
  } catch {
    // Job recovery must not fail because an auxiliary outsource index is corrupt.
  }
}

export function recoverOpenJobsOnStartup(
  workersDir,
  reason = "previous Pi process exited before this in-process job completed",
  options = {},
) {
  const now = toDate(options.now);
  const enumeration = withJobListReadTolerance(() => {
    const jobs = listJobs(workersDir, { limit: 10000 });
    return { jobs, corruptJobs: getJobListReadWarnings() };
  });
  const openJobs = enumeration.jobs.filter((job) => !isTerminalJob(job));
  const preserved = new Set(options.preserveJobIds || []);
  const summary = {
    totalOpen: openJobs.length,
    recovered: 0,
    stale: 0,
    checkedAt: now.toISOString(),
    corruptJobs: enumeration.corruptJobs,
  };

  for (const job of openJobs) {
    if (preserved.has(job.id)) continue;
    if (hasFreshJobHeartbeat(job, { ...options, now })) {
      const alreadyOrphan = job.status === "orphan-running";
      const recoveredJob = updateJob(job, {
        status: "orphan-running",
        recoveryState: "orphan-running",
        recoveryCheckedAt: now.toISOString(),
        recoveredAt: job.recoveredAt || now.toISOString(),
        recoveryReason: "fresh heartbeat observed during plugin startup",
      });
      appendJobEvent(recoveredJob, {
        type: alreadyOrphan ? "recovery_check" : "recovered",
        message: "fresh heartbeat observed during plugin startup; keeping job open as orphan-running",
        heartbeatAt: job.heartbeatAt,
        ownerPid: job.ownerPid,
        ownerInstanceId: job.ownerInstanceId,
      });
      summary.recovered++;
      continue;
    }

    const staleJob = updateJob(job, {
      status: "stale",
      finishedAt: now.toISOString(),
      error: reason,
      recoveryState: "stale",
      recoveryCheckedAt: now.toISOString(),
    });
    appendJobEvent(staleJob, { type: "stale", message: reason });
    markLinkedOutsourceRunsStale(workersDir, staleJob, reason);
    summary.stale++;
  }

  return summary;
}

export function formatJobLine(job) {
  const elapsed = job.elapsedSeconds == null ? "" : ` | ${job.elapsedSeconds}s`;
  const error = job.error ? ` | error: ${String(job.error).slice(0, 80)}` : "";
  const mode = job.deliveryMode ? ` | ${job.deliveryMode}` : "";
  const queued = job.status === "queued" && job.queuePosition ? ` | queue #${job.queuePosition}` : "";
  return `${job.id} | ${job.status}${queued} | ${job.worker} | ${job.project || job.kind}${mode}${elapsed}${error}`;
}

function truncate(text, max = MAX_EVENT_TEXT_CHARS) {
  const value = String(text ?? "");
  if (value.length <= max) return value;
  return `${value.slice(0, max)}\n...(${value.length - max} chars omitted)`;
}

function parseMaybeJson(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try { return JSON.parse(trimmed); } catch { return value; }
}

function extractText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(extractText).filter(Boolean).join("\n");
  if (typeof value === "object") {
    if (Array.isArray(value.content)) return extractText(value.content);
    if (typeof value.text === "string") return value.text;
    if (typeof value.output === "string") return value.output;
    if (typeof value.stdout === "string" || typeof value.stderr === "string") {
      return [value.stdout, value.stderr].filter(Boolean).join("\n");
    }
    if (value.details) {
      const detailsText = extractText(value.details);
      if (detailsText) return detailsText;
    }
  }
  return "";
}

function compactWhitespace(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

export function formatToolArgs(name, args) {
  const value = parseMaybeJson(args);
  if (!value || value === "{}") return "";
  if (typeof value === "string") return compactWhitespace(value).slice(0, 300);
  if (typeof value !== "object") return compactWhitespace(String(value)).slice(0, 300);

  if (name === "bash") return compactWhitespace(value.command || value.cmd || JSON.stringify(value)).slice(0, 300);
  if (["read", "write", "edit", "grep", "find", "ls"].includes(name)) {
    const path = value.path || value.file || value.pattern || value.command;
    const extra = [];
    if (value.offset != null) extra.push(`offset=${value.offset}`);
    if (value.limit != null) extra.push(`limit=${value.limit}`);
    if (value.timeout != null) extra.push(`timeout=${value.timeout}`);
    return [path, ...extra].filter(Boolean).join(" ");
  }
  return compactWhitespace(JSON.stringify(value)).slice(0, 300);
}

export function formatToolResult(name, result, isError = false) {
  const text = compactWhitespace(extractText(result));
  if (!text) return isError ? "error" : "";
  return truncate(text, 500);
}

export function formatJobEvent(event) {
  if (event.type === "thinking") return `[thinking] ${truncate(event.text || "", 300)}`;
  if (event.type === "text") return `[text] ${truncate(event.text || "")}`;
  if (event.type === "tool") {
    const args = formatToolArgs(event.name || "", event.args);
    const output = truncate(compactWhitespace(event.output || ""), 500);
    const result = formatToolResult(event.name || "", event.result, event.isError);
    const parts = [];
    if (output) parts.push(`output: ${output}`);
    if (result && result !== output) parts.push(`result: ${result}`);
    return `[tool${event.isError ? ":error" : ""}] ${event.name || ""}${args ? `: ${args}` : ""}${parts.length ? ` | ${parts.join(" | ")}` : ""}`;
  }
  if (event.type === "tool_start") {
    const args = formatToolArgs(event.name || "", event.args);
    return `[tool:start] ${event.name || ""}${args ? `: ${args}` : ""}`;
  }
  if (event.type === "tool_end") {
    const result = formatToolResult(event.name || "", event.result, event.isError);
    return `[tool:end] ${event.name || ""}${event.isError ? " error" : ""}${result ? `: ${result}` : ""}`;
  }
  if (event.type === "tool_output") {
    const text = truncate(compactWhitespace(event.text || ""), 500);
    return `[tool:output] ${event.name || ""}${text ? `: ${text}` : ""}`;
  }
  if (event.type === "codex_thread") return `[codex:thread] ${event.threadId || event.text || ""}`;
  if (event.type === "claude_session") return `[claude:session] ${event.sessionId || event.text || ""}`;
  if (event.type === "zcode_session") return `[zcode:session] ${event.sessionId || event.text || ""}`;
  if (event.type === "kimi_session") return `[kimi:session] ${event.sessionId || event.text || ""}`;
  if (event.type === "compaction") return `[compact:${event.phase || "unknown"}] ${event.text || ""}`;
  if (event.type === "error") return `[${event.willRetry === true ? "retry" : "error"}] ${event.message || event.text || ""}`;
  if (event.type === "late_event_after_terminal") {
    return `[late event after terminal] ${event.originalType || "unknown"} ignored because job is ${event.terminalStatus || "terminal"}`;
  }
  if (event.type === "done") {
    if (event.text) return `[done] ${truncate(event.text)}`;
    const cached = event.cachedInputTokens ? `, cached ${event.cachedInputTokens}` : "";
    const reasoning = event.reasoningOutputTokens ? `, reasoning ${event.reasoningOutputTokens}` : "";
    const total = event.totalTokens ? `, total ${event.totalTokens}` : "";
    return `[done] ${event.turns ?? 0} rounds, input ${event.inputTokens ?? 0}${cached}, output ${event.outputTokens ?? 0}${reasoning}${total}`;
  }
  return `[${event.type}] ${event.text || event.message || ""}`;
}

export function latestReplyFromEvents(events = []) {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === "done" && event.text) return event.text;
  }
  return "";
}

export function compactJobEvents(events = []) {
  const compacted = [];
  let textBuffer = "";
  const flushText = () => {
    if (!textBuffer) return;
    compacted.push({ type: "text", text: textBuffer });
    textBuffer = "";
  };

  for (const event of events) {
    if (event.type === "text") {
      textBuffer += event.text || "";
      continue;
    }
    flushText();
    compacted.push(event);
  }
  flushText();
  return compacted;
}

export function compactJobTimelineEvents(events = []) {
  const compacted = [];
  let textBuffer = "";
  let textTime = null;
  let thinkingBuffer = "";
  let thinkingTime = null;
  let activeTool = null;

  const flushText = () => {
    if (!textBuffer) return;
    compacted.push({ time: textTime, type: "text", text: textBuffer });
    textBuffer = "";
    textTime = null;
  };
  const flushThinking = () => {
    if (!thinkingBuffer) return;
    compacted.push({ time: thinkingTime, type: "thinking", text: thinkingBuffer });
    thinkingBuffer = "";
    thinkingTime = null;
  };
  const flushTool = () => {
    if (!activeTool) return;
    compacted.push(activeTool);
    activeTool = null;
  };
  const isThinkingDelimiterText = (event) =>
    event.type === "text" && ["<think>", "</think>"].includes(String(event.text || "").trim());
  const sameTool = (event) => {
    if (!activeTool) return false;
    if (!event.name || !activeTool.name) return true;
    return activeTool.name === event.name;
  };
  const ensureTool = (event) => {
    if (activeTool && !sameTool(event)) flushTool();
    if (!activeTool) {
      activeTool = {
        time: event.time || null,
        type: "tool",
        name: event.name || null,
        args: event.args,
        output: "",
        isError: false,
        sourceTypes: [],
      };
    }
    if (event.name && !activeTool.name) activeTool.name = event.name;
    if (event.args && !activeTool.args) activeTool.args = event.args;
    if (event.time && !activeTool.time) activeTool.time = event.time;
    activeTool.sourceTypes.push(event.type);
    return activeTool;
  };

  for (const event of events) {
    if (isThinkingDelimiterText(event)) {
      flushThinking();
      continue;
    }
    if (event.type === "thinking") {
      flushText();
      flushTool();
      if (!thinkingBuffer) thinkingTime = event.time || null;
      thinkingBuffer += event.text || "";
      continue;
    }
    if (event.type === "text") {
      flushThinking();
      flushTool();
      if (!textBuffer) textTime = event.time || null;
      textBuffer += event.text || "";
      continue;
    }
    if (event.type === "tool_start") {
      flushText();
      flushThinking();
      flushTool();
      ensureTool(event);
      continue;
    }
    if (event.type === "tool_output") {
      flushText();
      flushThinking();
      const tool = ensureTool(event);
      tool.output += event.text || "";
      continue;
    }
    if (event.type === "tool_end") {
      flushText();
      flushThinking();
      const tool = ensureTool(event);
      tool.result = event.result;
      tool.isError = Boolean(event.isError);
      tool.finishedAt = event.time || null;
      flushTool();
      continue;
    }

    flushText();
    flushThinking();
    flushTool();
    compacted.push(event.type === "done" && event.text ? { ...event, text: "" } : event);
  }

  flushText();
  flushThinking();
  flushTool();
  return compacted;
}

export function formatJobDetails(job, events = tailJobEvents(job, 80)) {
  const latestReply = job.fullOutput || latestReplyFromEvents(events) || "";
  const lines = [
    `Job: ${job.id}`,
    `Status: ${job.status}`,
    `Worker: ${job.worker}`,
    `Project: ${job.project || "-"}`,
    `Task: ${truncate(job.task || "-", 500)}`,
    `Created: ${job.createdAt}`,
    `Updated: ${job.updatedAt}`,
  ];
  if (job.pid) lines.push(`PID: ${job.pid}`);
  if (job.model) lines.push(`Model: ${job.model}`);
  if (job.deliveryMode) lines.push(`Delivery: ${job.deliveryMode}`);
  if (job.queuedBehind) lines.push(`Queued behind: ${job.queuedBehind}`);
  if (job.error) lines.push(`Error: ${job.error}`);
  if (!latestReply && job.summary) lines.push(`Summary: ${job.summary}`);
  if (latestReply) {
    lines.push("");
    lines.push("Latest reply:");
    lines.push(truncate(latestReply, MAX_LATEST_REPLY_CHARS));
  }
  lines.push("");
  lines.push("Recent events:");
  const compactedEvents = compactJobEvents(events).filter((event) => !(event.type === "done" && event.text));
  for (const event of compactedEvents) {
    lines.push(formatJobEvent(event));
  }
  return lines.join("\n");
}
