import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";

const registryCache = { map: null, file: null, mtime: 0, overrideFile: null, overrideMtime: 0 };

function withFileLock(lockFile, fn) {
  mkdirSync(dirname(lockFile), { recursive: true });
  let fd = null;
  const deadline = Date.now() + 3000;
  while (fd == null) {
    try {
      fd = openSync(lockFile, "wx");
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        if (Date.now() - statSync(lockFile).mtimeMs > 15_000) unlinkSync(lockFile);
      } catch {}
      if (Date.now() >= deadline) throw new Error("文件锁争用超时，请重试");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
  try {
    return fn();
  } finally {
    try { closeSync(fd); } catch {}
    try { unlinkSync(lockFile); } catch {}
  }
}

export function workerOverridesFile(workersDir) {
  return join(resolve(workersDir), "kernel-worker-overrides.json");
}

export function readWorkerOverrides(workersDir) {
  if (!workersDir) return {};
  const file = workerOverridesFile(workersDir);
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed.workers === "object" && !Array.isArray(parsed.workers) ? parsed.workers : {};
  } catch {
    return {};
  }
}

export function saveWorkerOverride(workersDir, workerId, patch) {
  if (!workersDir || !workerId || !patch || typeof patch !== "object") return;
  const file = workerOverridesFile(workersDir);
  const lockFile = `${file}.lock`;
  return withFileLock(lockFile, () => {
    const current = readWorkerOverrides(workersDir);
    const next = { ...(current[workerId] || {}) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    const payload = { version: 1, updatedAt: new Date().toISOString(), workers: { ...current, [workerId]: next } };
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    renameSync(tmp, file);
    registryCache.map = null;
    return next;
  });
}

export function findMainSessionFile(workersDir) {
  const configured = process.env.OX_FACTORY_MAIN_SESSION_FILE;
  if (configured) return existsSync(resolve(configured)) ? resolve(configured) : null;
  const serviceMain = resolve(workersDir, "..", "service", "main.jsonl");
  if (existsSync(serviceMain)) return serviceMain;
  const projectRoot = resolve(workersDir, "..", "..");
  const sanitized = projectRoot.replace(/^[\\/]+/, "").replace(/[\\/:]+/g, "-");
  const sessionDirName = "--" + sanitized + "--";
  const mainSessionDir = join(homedir(), ".pi", "agent", "sessions", sessionDirName);
  if (!existsSync(mainSessionDir)) return null;
  const files = readdirSync(mainSessionDir)
    .filter((f) => f.endsWith(".jsonl") && !f.includes(".bak"))
    .map((f) => {
      const fp = join(mainSessionDir, f);
      return { fp, mtime: statSync(fp).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return files[0]?.fp || null;
}

function applyWorkerPatch(worker, data) {
  const fields = [
    "backend",
    "displayName",
    "avatar",
    "model",
    "thinking",
    "codexThreadId",
    "codexThreadInitialized",
    "codexServerUrl",
    "codexApprovalPolicy",
    "codexSandbox",
    "codexThreadHandoff",
    "claudeSessionId",
    "claudeSessionInitialized",
    "claudeCwd",
    "claudeCommand",
    "claudePermissionMode",
    "claudeTools",
    "claudeAllowedTools",
    "claudeDisallowedTools",
    "claudeBare",
    "kimiSessionId",
    "zcodeSessionId",
    "kimiSessionInitialized",
    "zcodeSessionInitialized",
    "kimiCwd",
    "zcodeCwd",
    "kimiCommand",
    "zcodeCommand",
    "zcodeConfigFile",
    "agyConversationId",
    "agySessionInitialized",
    "agyCwd",
    "modelSwitchHandoff",
    "sessionFile",
  ];
  for (const field of fields) {
    if (field in data) worker[field] = data[field];
  }
}

export function scanWorkerEntries(entries) {
  const workers = new Map();
  for (const entry of entries || []) {
    if (!entry || entry.type !== "custom") continue;
    const ct = entry.customType;
    if (!ct || !ct.startsWith("ox-worker-")) continue;
    const data = entry.data || {};
    const workerId = data.workerId || data.worker;
    if (!workerId) continue;

    if (ct === "ox-worker-hire") {
      const worker = {
        id: workerId,
        role: data.role || null,
        backend: data.backend || "pi",
        displayName: data.displayName || null,
        avatar: data.avatar || null,
        model: data.model || null,
        thinking: data.thinking || null,
        hired: data.hired || null,
        status: data.status || "idle",
        fired: false,
        sessionFile: data.sessionFile || null,
      };
      applyWorkerPatch(worker, data);
      workers.set(workerId, worker);
      continue;
    }

    const worker = workers.get(workerId);
    if (!worker) continue;

    if (ct === "ox-worker-config") {
      applyWorkerPatch(worker, data);
    } else if (ct === "ox-worker-promote") {
      if (data.to) worker.role = data.to;
    } else if (ct === "ox-worker-fire") {
      worker.fired = true;
      worker.status = "fired";
    } else if (ct === "ox-worker-status") {
      if (data.status && data.status !== "working") worker.status = data.status;
    }
  }

  for (const [name, worker] of workers) {
    if (worker.fired) workers.delete(name);
  }
  return workers;
}

export function scanWorkerEntriesFromFile(sessionFile) {
  if (!sessionFile || !existsSync(sessionFile)) return new Map();
  const entries = [];
  const lines = readFileSync(sessionFile, "utf8").split("\n");
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // ignore corrupt lines; registry recovery must be best-effort
    }
  }
  return scanWorkerEntries(entries);
}

export function getWorkerRegistrySnapshot(workersDir) {
  const sessionFile = findMainSessionFile(workersDir);
  if (!sessionFile) return new Map();
  const mtime = statSync(sessionFile).mtimeMs;
  const overrideFile = workerOverridesFile(workersDir);
  const overrideMtime = existsSync(overrideFile) ? statSync(overrideFile).mtimeMs : 0;
  if (
    registryCache.map &&
    registryCache.file === sessionFile &&
    registryCache.mtime === mtime &&
    registryCache.overrideFile === overrideFile &&
    registryCache.overrideMtime === overrideMtime
  ) {
    return registryCache.map;
  }
  const map = scanWorkerEntriesFromFile(sessionFile);
  const overrides = readWorkerOverrides(workersDir);
  for (const [workerId, patch] of Object.entries(overrides)) {
    const worker = map.get(workerId);
    if (worker && patch && typeof patch === "object") {
      applyWorkerPatch(worker, patch);
    }
  }
  registryCache.map = map;
  registryCache.file = sessionFile;
  registryCache.mtime = mtime;
  registryCache.overrideFile = overrideFile;
  registryCache.overrideMtime = overrideMtime;
  return map;
}
