// Google Colab Connector for OxFactory
// Security invariants:
//   - Wraps the operator-installed official Google Colab CLI (`colab` / `colab.exe`)
//     with isolated `stateHome` configured in `%LOCALAPPDATA%\OxFactory\Colab\config.json`.
//   - Contains ZERO credentials, OAuth tokens, cookies, or secrets in code, config, or output.
//   - Strictly restricts local filesystem access to operator-allowlisted `workspaces`.
//   - Never accepts arbitrary shell commands or raw local file paths from connector callers.
//   - Ephemeral `run-job` always tears down its own named session in `finally`.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const POS_INT_RE = /^[1-9]\d{0,6}$/;
const ANSI_RE = /\u001b\[[0-9;?]*[A-Za-z]/g;
const GPU_MAP = { t4: "T4", l4: "L4", g4: "G4", a100: "A100", h100: "H100" };
const TPU_MAP = { v5e1: "V5E1", v6e1: "V6E1" };
const SENSITIVE_NAME_RE =
  /^(?:\.env(?:\..+)?|kaggle\.json|.*(?:secret|token|credential|apikey|api_key|private[_-]?key).*)$/i;
const IGNORED_DIRS = new Set([
  ".git",
  "data",
  "artifacts",
  "models",
  "runs",
  ".venv",
  "venv",
  "__pycache__",
  "node_modules",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".ipynb_checkpoints",
]);
const MAX_SYNC_FILE_BYTES = 10 * 1024 * 1024;
const MAX_SYNC_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_SYNC_FILES = 2000;

function check(ok, code) {
  if (!ok) throw new Error(code);
}

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_RE, "");
}

export function sanitizeText(text, maxLen = 4000) {
  let clean = stripAnsi(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  clean = clean.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]");
  clean = clean.replace(/ya29\.[A-Za-z0-9._-]+/g, "[REDACTED_OAUTH_TOKEN]");
  clean = clean.replace(/1\/\/[A-Za-z0-9._-]+/g, "[REDACTED_REFRESH_TOKEN]");
  clean = clean.replace(
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    "[REDACTED_EMAIL]"
  );
  if (clean.length > maxLen) {
    clean = clean.slice(clean.length - maxLen);
  }
  return clean.trim();
}

export function parseAccelerator(accRaw) {
  const key = String(accRaw ?? "cpu").trim().toLowerCase();
  if (key === "cpu") return { kind: "cpu", label: "CPU", flags: [] };
  if (Object.hasOwn(GPU_MAP, key)) {
    return { kind: "gpu", label: GPU_MAP[key], flags: ["--gpu", GPU_MAP[key]] };
  }
  if (Object.hasOwn(TPU_MAP, key)) {
    return { kind: "tpu", label: TPU_MAP[key], flags: ["--tpu", TPU_MAP[key]] };
  }
  throw new Error("INVALID_ACCELERATOR");
}

export function parseMemory(memRaw) {
  const key = String(memRaw ?? "standard").trim().toLowerCase();
  if (key === "standard") return { memory: "standard", flags: [] };
  if (key === "high") return { memory: "high", flags: ["--high-mem"] };
  throw new Error("INVALID_MEMORY_SHAPE");
}

export function parseUsageOutput(raw) {
  const clean = stripAnsi(raw);
  const balance = /Current balance:\s*([0-9]+(?:\.[0-9]+)?)\s*compute units/i.exec(clean);
  const rate = /Usage rate:\s*([0-9]+(?:\.[0-9]+)?)\s*\/hr/i.exec(clean);
  const active = /Active assignments:\s*(\d+)/i.exec(clean);
  check(balance && rate && active, "CLI_OUTPUT_SCHEMA");
  return {
    balanceUnits: Number(balance[1]),
    usageRatePerHr: Number(rate[1]),
    activeAssignments: Number(active[1]),
  };
}

export function parseSessionsOutput(raw) {
  const clean = sanitizeText(raw, 16000);
  if (/No active sessions found on server/i.test(clean)) {
    return { activeCount: 0, lines: [] };
  }
  const lines = clean
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  const sessionLines = lines.filter(
    (l) => !/^[-─┌┐└┘┬┴┼═]+$/.test(l.replace(/\s+/g, "")) && !/^\[colab\]/i.test(l.trim())
  );
  return {
    activeCount: Math.max(0, sessionLines.length > 0 ? sessionLines.length : lines.length),
    lines: lines.slice(0, 100),
  };
}

export function safeRelPath(baseDir, relPath, { allowSensitive = false, requireExt = null } = {}) {
  check(typeof relPath === "string" && relPath.length > 0 && relPath.length <= 240, "INVALID_RELPATH");
  check(!relPath.includes("\0") && !relPath.startsWith("/") && !relPath.startsWith("\\"), "INVALID_RELPATH");
  check(!/^[A-Za-z]:/.test(relPath), "INVALID_RELPATH");
  const segments = relPath.split(/[\\/]+/).filter(Boolean);
  check(segments.length > 0 && !segments.some((s) => s === "." || s === ".."), "INVALID_RELPATH");
  if (!allowSensitive) {
    check(!segments.some((s) => SENSITIVE_NAME_RE.test(s)), "SENSITIVE_PATH_REJECTED");
  }
  if (requireExt) {
    check(segments[segments.length - 1].toLowerCase().endsWith(requireExt), "INVALID_FILE_EXTENSION");
  }
  const baseReal = realpathSync(baseDir);
  const target = resolve(baseReal, ...segments);
  const rel = relative(baseReal, target);
  check(rel && !rel.startsWith("..") && !isAbsolute(rel), "PATH_TRAVERSAL_REJECTED");
  if (existsSync(target)) {
    const targetReal = realpathSync(target);
    const relReal = relative(baseReal, targetReal);
    check(relReal && !relReal.startsWith("..") && !isAbsolute(relReal), "PATH_TRAVERSAL_REJECTED");
  }
  return { absPath: target, posixRel: segments.join("/") };
}

export function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

export function defaultConfigPath() {
  const base = process.env.LOCALAPPDATA || process.env.XDG_CONFIG_HOME || process.env.HOME;
  check(base && isAbsolute(base), "OPERATOR_SETUP_REQUIRED");
  return join(base, "OxFactory", "Colab", "config.json");
}

export function loadConfig(configPathOverride = null, { allowCustomExecutable = false } = {}) {
  const cfgPath = configPathOverride || defaultConfigPath();
  const stat = lstatSync(cfgPath, { throwIfNoEntry: false });
  check(stat?.isFile() && stat.size <= 32768, "OPERATOR_SETUP_REQUIRED");
  const parsed = JSON.parse(readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, ""));
  check(parsed && typeof parsed === "object" && parsed.version === 1, "OPERATOR_SETUP_REQUIRED");
  check(typeof parsed.executable === "string" && isAbsolute(parsed.executable), "OPERATOR_SETUP_REQUIRED");
  if (!allowCustomExecutable) {
    check(/^colab(?:\.exe)?$/i.test(basename(parsed.executable)), "OPERATOR_SETUP_REQUIRED");
  }
  check(lstatSync(parsed.executable, { throwIfNoEntry: false })?.isFile(), "OPERATOR_SETUP_REQUIRED");
  check(typeof parsed.stateHome === "string" && isAbsolute(parsed.stateHome), "OPERATOR_SETUP_REQUIRED");
  check(lstatSync(parsed.stateHome, { throwIfNoEntry: false })?.isDirectory(), "OPERATOR_SETUP_REQUIRED");
  const workspaces = {};
  if (parsed.workspaces != null) {
    check(typeof parsed.workspaces === "object" && !Array.isArray(parsed.workspaces), "OPERATOR_SETUP_REQUIRED");
    for (const [slug, dirPath] of Object.entries(parsed.workspaces)) {
      check(SLUG_RE.test(slug) && !slug.includes(".."), "OPERATOR_SETUP_REQUIRED");
      check(typeof dirPath === "string" && isAbsolute(dirPath), "OPERATOR_SETUP_REQUIRED");
      check(lstatSync(dirPath, { throwIfNoEntry: false })?.isDirectory(), "OPERATOR_SETUP_REQUIRED");
      workspaces[slug] = dirPath;
    }
  }
  return { executable: parsed.executable, stateHome: parsed.stateHome, workspaces };
}

export function loadJobSpec(wsDir, jobSlug) {
  check(SLUG_RE.test(jobSlug) && !jobSlug.includes(".."), "INVALID_JOB_SLUG");
  const { absPath: jobsPath } = safeRelPath(wsDir, "configs/colab-jobs.json", { requireExt: ".json" });
  const stat = lstatSync(jobsPath, { throwIfNoEntry: false });
  check(stat?.isFile() && stat.size <= 65536, "JOB_CONFIG_MISSING");
  const parsed = JSON.parse(readFileSync(jobsPath, "utf8").replace(/^\uFEFF/, ""));
  check(parsed && parsed.version === 1 && parsed.jobs && typeof parsed.jobs === "object", "INVALID_JOB_CONFIG");
  const raw = parsed.jobs[jobSlug];
  check(raw && typeof raw === "object" && !Array.isArray(raw), "UNKNOWN_JOB");

  const scriptInfo = safeRelPath(wsDir, raw.script, { requireExt: ".py" });
  check(lstatSync(scriptInfo.absPath, { throwIfNoEntry: false })?.isFile(), "JOB_SCRIPT_MISSING");

  const args = raw.args ?? [];
  check(
    Array.isArray(args) &&
      args.length <= 32 &&
      args.every((v) => typeof v === "string" && v.length <= 512 && !/[\u0000-\u001f\u007f]/.test(v)),
    "INVALID_JOB_ARGS"
  );

  const acc = parseAccelerator(raw.accelerator ?? "cpu");
  const mem = parseMemory(raw.memory ?? "standard");
  const syncWorkspace = raw.syncWorkspace !== false;
  const downloadOut = raw.downloadOut !== false;
  const execTimeoutSec = raw.execTimeoutSec ?? 0;
  check(
    Number.isSafeInteger(execTimeoutSec) && (execTimeoutSec === 0 || (execTimeoutSec >= 10 && execTimeoutSec <= 86400)),
    "INVALID_JOB_TIMEOUT"
  );

  let requirements = null;
  if (raw.requirements != null) {
    const reqInfo = safeRelPath(wsDir, raw.requirements, { requireExt: ".txt" });
    check(lstatSync(reqInfo.absPath, { throwIfNoEntry: false })?.isFile(), "REQUIREMENTS_FILE_MISSING");
    requirements = reqInfo;
  }

  const dataFiles = [];
  const rawDataFiles = raw.dataFiles ?? [];
  check(Array.isArray(rawDataFiles) && rawDataFiles.length <= 24, "INVALID_DATA_FILES");
  if (rawDataFiles.length > 0) {
    const dataRoot = join(wsDir, "data");
    check(lstatSync(dataRoot, { throwIfNoEntry: false })?.isDirectory(), "DATA_DIR_MISSING");
    for (const rel of rawDataFiles) {
      const df = safeRelPath(dataRoot, rel);
      check(lstatSync(df.absPath, { throwIfNoEntry: false })?.isFile(), "DATA_FILE_MISSING");
      dataFiles.push(df);
    }
  }

  return {
    job: jobSlug,
    script: scriptInfo,
    args,
    accelerator: acc,
    memory: mem,
    syncWorkspace,
    downloadOut,
    execTimeoutSec,
    requirements,
    dataFiles,
  };
}

export function buildColabEnv(stateHome) {
  return {
    ...process.env,
    USERPROFILE: stateHome,
    HOME: stateHome,
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    NO_COLOR: "1",
    TERM: "dumb",
  };
}

function tarBin() {
  if (process.platform === "win32") {
    const sysTar = join(process.env.SYSTEMROOT || "C:\\Windows", "System32", "tar.exe");
    if (existsSync(sysTar)) return sysTar;
    return "tar.exe";
  }
  return "tar";
}

function invokeColab(cfg, args, { timeoutMs = 60000, stdin = null, auth = true } = {}) {
  const t0 = Date.now();
  const fullArgs = auth ? ["--auth", "oauth2", ...args] : [...args];
  const spawnOpts = {
    env: buildColabEnv(cfg.stateHome),
    input: stdin ?? undefined,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
    windowsHide: true,
    stdio: [stdin == null ? "ignore" : "pipe", "pipe", "pipe"],
  };
  if (timeoutMs && timeoutMs > 0) spawnOpts.timeout = timeoutMs;
  const res = spawnSync(cfg.executable, fullArgs, spawnOpts);
  const seconds = Number(((Date.now() - t0) / 1000).toFixed(3));
  const combined = `${res.stdout || ""}${res.stderr ? "\n" + res.stderr : ""}`;
  return {
    exitCode: res.status,
    timedOut: Boolean(res.error && res.error.code === "ETIMEDOUT"),
    errorCode: res.error?.code ?? null,
    seconds,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    combined,
  };
}

function collectWorkspaceFiles(wsDir) {
  const candidates = [];
  if (existsSync(join(wsDir, ".git"))) {
    const gitRes = spawnSync("git", ["-C", wsDir, "ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
      shell: false,
      windowsHide: true,
    });
    if (!gitRes.error && gitRes.status === 0) {
      for (const item of gitRes.stdout.split("\0")) {
        if (item) candidates.push(item.replace(/\\/g, "/"));
      }
    }
  }
  if (candidates.length === 0) {
    const walk = (dir, prefix) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          walk(join(dir, entry.name), prefix ? `${prefix}/${entry.name}` : entry.name);
        } else if (entry.isFile()) {
          candidates.push(prefix ? `${prefix}/${entry.name}` : entry.name);
        }
      }
    };
    walk(wsDir, "");
  }

  const kept = [];
  let totalBytes = 0;
  for (const rel of candidates) {
    const parts = rel.split("/");
    if (parts.some((p) => !p || p === "." || p === ".." || IGNORED_DIRS.has(p) || SENSITIVE_NAME_RE.test(p))) {
      continue;
    }
    const full = resolve(wsDir, ...parts);
    const st = lstatSync(full, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.size > MAX_SYNC_FILE_BYTES) continue;
    totalBytes += st.size;
    if (totalBytes > MAX_SYNC_TOTAL_BYTES || kept.length >= MAX_SYNC_FILES) break;
    kept.push(parts.join("/"));
  }
  kept.sort();
  return kept;
}

export function createWorkspaceArchive(wsDir, archivePath) {
  const files = collectWorkspaceFiles(wsDir);
  check(files.length > 0, "WORKSPACE_EMPTY");
  const listPath = `${archivePath}.list`;
  try {
    writeFileSync(listPath, files.join("\n") + "\n", "utf8");
    const res = spawnSync(tarBin(), ["-czf", archivePath, "-C", wsDir, "-T", listPath], {
      encoding: "utf8",
      timeout: 60000,
      shell: false,
      windowsHide: true,
    });
    check(!res.error && res.status === 0 && existsSync(archivePath), "ARCHIVE_CREATE_FAILED");
    const st = lstatSync(archivePath);
    return { fileCount: files.length, bytes: st.size, sha256: sha256File(archivePath) };
  } finally {
    rmSync(listPath, { force: true });
  }
}

export function safeExtractTarGz(archivePath, destDir) {
  const listRes = spawnSync(tarBin(), ["-tzf", archivePath], {
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
    shell: false,
    windowsHide: true,
  });
  check(!listRes.error && listRes.status === 0, "ARCHIVE_INSPECT_FAILED");
  const entries = listRes.stdout
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  for (const entry of entries) {
    check(!entry.startsWith("/") && !entry.startsWith("\\") && !/^[A-Za-z]:/.test(entry), "UNSAFE_ARCHIVE_ENTRY");
    check(!entry.split(/[\\/]+/).includes(".."), "UNSAFE_ARCHIVE_ENTRY");
  }
  mkdirSync(destDir, { recursive: true });
  const extRes = spawnSync(tarBin(), ["-xzf", archivePath, "-C", destDir], {
    encoding: "utf8",
    timeout: 60000,
    shell: false,
    windowsHide: true,
  });
  check(!extRes.error && extRes.status === 0, "ARCHIVE_EXTRACT_FAILED");
  return entries;
}

function requireSession(session) {
  check(typeof session === "string" && SLUG_RE.test(session) && !session.includes(".."), "INVALID_SESSION");
  return session;
}

function requireWorkspace(cfg, wsSlug) {
  check(typeof wsSlug === "string" && Object.hasOwn(cfg.workspaces, wsSlug), "UNKNOWN_WORKSPACE");
  return { slug: wsSlug, dir: cfg.workspaces[wsSlug] };
}

function syncWorkspaceToSession(cfg, session, wsSlug, wsDir, events, invoke = invokeColab) {
  const remoteRoot = `/content/ox-work/${wsSlug}`;
  const tmpId = randomBytes(6).toString("hex");
  const archivePath = join(tmpdir(), `ox-colab-ws-${wsSlug}-${tmpId}.tar.gz`);
  try {
    const pack = createWorkspaceArchive(wsDir, archivePath);
    const prepCode = [
      "import pathlib",
      `p = pathlib.Path(${JSON.stringify(remoteRoot)})`,
      "p.mkdir(parents=True, exist_ok=True)",
      `(p / "data").mkdir(parents=True, exist_ok=True)`,
      `(p / "_bundles").mkdir(parents=True, exist_ok=True)`,
      "print('OX_MKDIR_OK')",
    ].join("\n");
    const mk = invoke(cfg, ["exec", "-s", session, "--timeout", "45"], { timeoutMs: 60000, stdin: prepCode });
    events.push({ step: "remote-mkdir", exitCode: mk.exitCode, seconds: mk.seconds });
    check(mk.exitCode === 0 && mk.combined.includes("OX_MKDIR_OK"), "REMOTE_MKDIR_FAILED");

    const remoteTar = `${remoteRoot}/_workspace.tar.gz`;
    const up = invoke(cfg, ["upload", "-s", session, archivePath, remoteTar], { timeoutMs: 120000 });
    events.push({ step: "upload-workspace", exitCode: up.exitCode, seconds: up.seconds, bytes: pack.bytes });
    check(up.exitCode === 0, "UPLOAD_WORKSPACE_FAILED");

    const untarCode = [
      "import pathlib, tarfile",
      `root = pathlib.Path(${JSON.stringify(remoteRoot)})`,
      `tar_path = pathlib.Path(${JSON.stringify(remoteTar)})`,
      "with tarfile.open(tar_path, 'r:gz') as tf:",
      "    for m in tf.getmembers():",
      "        if m.name.startswith('/') or '..' in pathlib.PurePosixPath(m.name).parts:",
      "            raise RuntimeError('unsafe tar member')",
      "    tf.extractall(path=root)",
      "tar_path.unlink(missing_ok=True)",
      "print('OX_UNTAR_OK')",
    ].join("\n");
    const ex = invoke(cfg, ["exec", "-s", session, "--timeout", "60"], { timeoutMs: 75000, stdin: untarCode });
    events.push({ step: "remote-extract", exitCode: ex.exitCode, seconds: ex.seconds });
    check(ex.exitCode === 0 && ex.combined.includes("OX_UNTAR_OK"), "REMOTE_EXTRACT_FAILED");
    return { remoteRoot, ...pack };
  } finally {
    rmSync(archivePath, { force: true });
  }
}

function executeJobOnSession(cfg, session, wsSlug, wsDir, spec, runId, events, invoke = invokeColab) {
  const remoteRoot = `/content/ox-work/${wsSlug}`;
  const runDir = join(wsDir, "runs", spec.job, runId);
  mkdirSync(runDir, { recursive: true });

  let syncInfo = null;
  if (spec.syncWorkspace) {
    syncInfo = syncWorkspaceToSession(cfg, session, wsSlug, wsDir, events, invoke);
  } else {
    const prepCode = [
      "import pathlib",
      `p = pathlib.Path(${JSON.stringify(remoteRoot)})`,
      "p.mkdir(parents=True, exist_ok=True)",
      `(p / "data").mkdir(parents=True, exist_ok=True)`,
      `(p / "_bundles").mkdir(parents=True, exist_ok=True)`,
      "print('OX_MKDIR_OK')",
    ].join("\n");
    const mk = invoke(cfg, ["exec", "-s", session, "--timeout", "45"], { timeoutMs: 60000, stdin: prepCode });
    events.push({ step: "remote-mkdir", exitCode: mk.exitCode, seconds: mk.seconds });
    check(mk.exitCode === 0 && mk.combined.includes("OX_MKDIR_OK"), "REMOTE_MKDIR_FAILED");

    const remoteScript = `${remoteRoot}/${spec.script.posixRel}`;
    const up = invoke(cfg, ["upload", "-s", session, spec.script.absPath, remoteScript], { timeoutMs: 90000 });
    events.push({ step: "upload-script", exitCode: up.exitCode, seconds: up.seconds });
    check(up.exitCode === 0, "UPLOAD_SCRIPT_FAILED");
  }

  for (const df of spec.dataFiles) {
    const remoteData = `${remoteRoot}/data/${df.posixRel}`;
    const parentPosix = remoteData.slice(0, remoteData.lastIndexOf("/"));
    const mkParent = invoke(cfg, ["exec", "-s", session, "--timeout", "30"], {
      timeoutMs: 45000,
      stdin: `import pathlib\npathlib.Path(${JSON.stringify(parentPosix)}).mkdir(parents=True, exist_ok=True)\nprint('OK')\n`,
    });
    check(mkParent.exitCode === 0, "REMOTE_MKDIR_FAILED");
    const upDf = invoke(cfg, ["upload", "-s", session, df.absPath, remoteData], { timeoutMs: 480000 });
    events.push({ step: "upload-data", file: df.posixRel, exitCode: upDf.exitCode, seconds: upDf.seconds });
    check(upDf.exitCode === 0, "UPLOAD_DATA_FAILED");
  }

  if (spec.requirements) {
    const ins = invoke(cfg, ["install", "-s", session, "-r", spec.requirements.absPath], { timeoutMs: 0 });
    events.push({ step: "install-requirements", exitCode: ins.exitCode, seconds: ins.seconds });
    check(ins.exitCode === 0, "INSTALL_REQS_FAILED");
  }

  const remoteOutDir = `${remoteRoot}/out/${runId}`;
  const remoteBundle = `${remoteRoot}/_bundles/${runId}.tar.gz`;
  const subprocTimeoutArg = spec.execTimeoutSec > 0 ? `, timeout=${spec.execTimeoutSec}` : "";
  const driverCode = [
    "import os, pathlib, subprocess, sys, tarfile",
    `root = pathlib.Path(${JSON.stringify(remoteRoot)})`,
    `out = pathlib.Path(${JSON.stringify(remoteOutDir)})`,
    "out.mkdir(parents=True, exist_ok=True)",
    `script = root / ${JSON.stringify(spec.script.posixRel)}`,
    `extra_args = ${JSON.stringify(spec.args)}`,
    "env = os.environ.copy()",
    "env['PYTHONPATH'] = str(root) + (os.pathsep + env['PYTHONPATH'] if env.get('PYTHONPATH') else '')",
    "cmd = [sys.executable, '-u', str(script), '--out-dir', str(out)] + extra_args",
    "try:",
    `    proc = subprocess.run(cmd, cwd=str(root), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True${subprocTimeoutArg})`,
    "    log_txt = proc.stdout or ''",
    "    rc = proc.returncode",
    "except subprocess.TimeoutExpired as exc:",
    "    raw_out = exc.stdout.decode('utf-8', errors='replace') if isinstance(exc.stdout, bytes) else (exc.stdout or '')",
    "    log_txt = raw_out + '\\n[OX_REMOTE_TIMEOUT]'",
    "    rc = 124",
    "(out / 'remote_stdout.log').write_text(log_txt, encoding='utf-8')",
    "print('=== OX_STDOUT_TAIL ===')",
    "print(log_txt[-4000:])",
    "print(f'OX_REMOTE_EXIT_CODE={rc}')",
    ...(spec.downloadOut
      ? [
          `bundle = pathlib.Path(${JSON.stringify(remoteBundle)})`,
          "bundle.parent.mkdir(parents=True, exist_ok=True)",
          "with tarfile.open(bundle, 'w:gz') as tf:",
          "    tf.add(out, arcname='out')",
          "print(f'OX_BUNDLE_BYTES={bundle.stat().st_size}')",
        ]
      : []),
  ].join("\n");

  const cliExecTimeout = spec.execTimeoutSec > 0 ? String(spec.execTimeoutSec + 90) : "0";
  const localExecTimeoutMs = spec.execTimeoutSec > 0 ? (spec.execTimeoutSec + 150) * 1000 : 0;
  const execRes = invoke(
    cfg,
    ["exec", "-s", session, "--timeout", cliExecTimeout],
    { timeoutMs: localExecTimeoutMs, stdin: driverCode }
  );
  events.push({ step: "exec-script", exitCode: execRes.exitCode, seconds: execRes.seconds, timedOut: execRes.timedOut });

  const cleanOut = sanitizeText(execRes.combined, 6000);
  const rcMatch = /OX_REMOTE_EXIT_CODE=(-?\d+)/.exec(cleanOut);
  const remoteExitCode = rcMatch ? Number(rcMatch[1]) : null;

  let bundleSha256 = null;
  let bundleBytes = null;
  let extractedEntries = [];
  if (spec.downloadOut && /OX_BUNDLE_BYTES=\d+/.test(cleanOut)) {
    const localBundle = join(runDir, "bundle.tar.gz");
    const dl = invoke(cfg, ["download", "-s", session, remoteBundle, localBundle], { timeoutMs: 0 });
    events.push({ step: "download-bundle", exitCode: dl.exitCode, seconds: dl.seconds });
    check(dl.exitCode === 0 && existsSync(localBundle), "DOWNLOAD_BUNDLE_FAILED");
    bundleSha256 = sha256File(localBundle);
    bundleBytes = lstatSync(localBundle).size;
    extractedEntries = safeExtractTarGz(localBundle, runDir);
  }

  return {
    runDir,
    remoteRoot,
    syncInfo,
    remoteExitCode,
    bundleSha256,
    bundleBytes,
    extractedEntries: extractedEntries.slice(0, 100),
    stdoutTail: cleanOut.slice(-3000),
  };
}

export function executeAction(
  action,
  args,
  { configPath = null, allowCustomExecutable = false, invokeImpl = invokeColab } = {}
) {
  const cfg = loadConfig(configPath, { allowCustomExecutable });
  const invoke = invokeImpl;

  if (action === "version") {
    check(args.length === 0, "INVALID_ARGUMENTS");
    const r = invoke(cfg, ["version"], { timeoutMs: 30000, auth: false });
    check(r.exitCode === 0, "COLAB_CLI_FAILED");
    const ver = /Version:\s*([0-9A-Za-z._-]+)/i.exec(stripAnsi(r.combined));
    return {
      ok: true,
      cliVersion: ver ? ver[1] : sanitizeText(r.combined, 120),
      workspaces: Object.keys(cfg.workspaces).sort(),
    };
  }

  if (action === "usage") {
    check(args.length === 0, "INVALID_ARGUMENTS");
    const r = invoke(cfg, ["usage"], { timeoutMs: 45000 });
    check(r.exitCode === 0, "COLAB_USAGE_FAILED");
    return { ok: true, ...parseUsageOutput(r.combined) };
  }

  if (action === "sessions") {
    check(args.length === 0, "INVALID_ARGUMENTS");
    const r = invoke(cfg, ["sessions"], { timeoutMs: 45000 });
    check(r.exitCode === 0, "COLAB_SESSIONS_FAILED");
    return { ok: true, ...parseSessionsOutput(r.combined) };
  }

  if (action === "status") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const r = invoke(cfg, ["status", "-s", session], { timeoutMs: 45000 });
    check(r.exitCode === 0, "COLAB_STATUS_FAILED");
    return { ok: true, session, output: sanitizeText(r.combined, 4000) };
  }

  if (action === "ls") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const r = invoke(cfg, ["ls", "-s", session, "/content"], { timeoutMs: 45000 });
    check(r.exitCode === 0, "COLAB_LS_FAILED");
    return { ok: true, session, path: "/content", output: sanitizeText(r.combined, 4000) };
  }

  if (action === "url") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const r = invoke(cfg, ["url", "-s", session], { timeoutMs: 35000 });
    check(r.exitCode === 0, "COLAB_URL_FAILED");
    const m = /https:\/\/[^\s]+/.exec(stripAnsi(r.combined));
    check(Boolean(m), "CLI_OUTPUT_SCHEMA");
    return { ok: true, session, url: m[0] };
  }

  if (action === "log") {
    check(args.length === 2 && POS_INT_RE.test(args[1]), "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const lines = Number(args[1]);
    check(lines >= 1 && lines <= 200, "INVALID_ARGUMENTS");
    const r = invoke(cfg, ["log", "-s", session, "-n", String(lines)], { timeoutMs: 45000 });
    check(r.exitCode === 0, "COLAB_LOG_FAILED");
    return { ok: true, session, lines, output: sanitizeText(r.combined, 6000) };
  }

  if (action === "new-session") {
    check(args.length === 3, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const acc = parseAccelerator(args[1]);
    const mem = parseMemory(args[2]);
    const r = invoke(cfg, ["new", "-s", session, ...acc.flags, ...mem.flags], { timeoutMs: 300000 });
    check(r.exitCode === 0, "COLAB_NEW_FAILED");
    return {
      ok: true,
      session,
      accelerator: acc.label,
      memory: mem.memory,
      seconds: r.seconds,
      ready: /Session READY/i.test(stripAnsi(r.combined)),
      output: sanitizeText(r.combined, 2000),
    };
  }

  if (action === "restart-kernel") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const r = invoke(cfg, ["restart-kernel", "-s", session], { timeoutMs: 50000 });
    check(r.exitCode === 0, "COLAB_RESTART_FAILED");
    return { ok: true, session, seconds: r.seconds, output: sanitizeText(r.combined, 1000) };
  }

  if (action === "stop-session") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const r = invoke(cfg, ["stop", "-s", session], { timeoutMs: 75000 });
    check(r.exitCode === 0, "COLAB_STOP_FAILED");
    return { ok: true, session, stopped: true, seconds: r.seconds, output: sanitizeText(r.combined, 1000) };
  }

  if (action === "sync-workspace") {
    check(args.length === 2, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const ws = requireWorkspace(cfg, args[1]);
    const events = [];
    const syncInfo = syncWorkspaceToSession(cfg, session, ws.slug, ws.dir, events, invoke);
    return { ok: true, session, workspace: ws.slug, ...syncInfo, events };
  }

  if (action === "upload-data") {
    check(args.length === 3, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const ws = requireWorkspace(cfg, args[1]);
    const dataRoot = join(ws.dir, "data");
    check(lstatSync(dataRoot, { throwIfNoEntry: false })?.isDirectory(), "DATA_DIR_MISSING");
    const fileInfo = safeRelPath(dataRoot, args[2]);
    check(lstatSync(fileInfo.absPath, { throwIfNoEntry: false })?.isFile(), "DATA_FILE_MISSING");
    const remoteDir = `/content/ox-work/${ws.slug}/data`;
    const mk = invoke(cfg, ["exec", "-s", session, "--timeout", "30"], {
      timeoutMs: 45000,
      stdin: `import pathlib\npathlib.Path(${JSON.stringify(remoteDir)}).mkdir(parents=True, exist_ok=True)\nprint('OK')\n`,
    });
    check(mk.exitCode === 0, "REMOTE_MKDIR_FAILED");
    const remotePath = `${remoteDir}/${fileInfo.posixRel}`;
    const up = invoke(cfg, ["upload", "-s", session, fileInfo.absPath, remotePath], { timeoutMs: 0 });
    check(up.exitCode === 0, "UPLOAD_DATA_FAILED");
    return {
      ok: true,
      session,
      workspace: ws.slug,
      file: fileInfo.posixRel,
      remotePath,
      bytes: lstatSync(fileInfo.absPath).size,
      seconds: up.seconds,
    };
  }

  if (action === "install-reqs") {
    check(args.length === 3, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const ws = requireWorkspace(cfg, args[1]);
    const profile = requireSession(args[2]);
    const relFile = profile === "default" ? "requirements.txt" : `requirements-${profile}.txt`;
    const reqInfo = safeRelPath(ws.dir, relFile, { requireExt: ".txt" });
    check(lstatSync(reqInfo.absPath, { throwIfNoEntry: false })?.isFile(), "REQUIREMENTS_FILE_MISSING");
    const r = invoke(cfg, ["install", "-s", session, "-r", reqInfo.absPath], { timeoutMs: 0 });
    check(r.exitCode === 0, "INSTALL_REQS_FAILED");
    return {
      ok: true,
      session,
      workspace: ws.slug,
      requirements: reqInfo.posixRel,
      seconds: r.seconds,
      output: sanitizeText(r.combined, 2000),
    };
  }

  if (action === "exec-job") {
    check(args.length === 3, "INVALID_ARGUMENTS");
    const session = requireSession(args[0]);
    const ws = requireWorkspace(cfg, args[1]);
    const spec = loadJobSpec(ws.dir, args[2]);
    const t0 = Date.now();
    const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const runId = `${ts}-${randomBytes(3).toString("hex")}`;
    const events = [];
    const result = executeJobOnSession(cfg, session, ws.slug, ws.dir, spec, runId, events, invoke);
    const receipt = {
      mode: "exec-job",
      runId,
      session,
      workspace: ws.slug,
      job: spec.job,
      script: spec.script.posixRel,
      startedAtUtc: new Date(t0).toISOString(),
      finishedAtUtc: new Date().toISOString(),
      totalWallSec: Number(((Date.now() - t0) / 1000).toFixed(3)),
      remoteExitCode: result.remoteExitCode,
      bundleSha256: result.bundleSha256,
      bundleBytes: result.bundleBytes,
      extractedEntries: result.extractedEntries,
      events,
    };
    const receiptPath = join(result.runDir, "receipt.json");
    writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
    const ok = result.remoteExitCode === 0;
    const summary = { ok, ...receipt, receiptPath, stdoutTail: result.stdoutTail };
    if (!ok) {
      const err = new Error("REMOTE_JOB_FAILED");
      err.summary = summary;
      throw err;
    }
    return summary;
  }

  if (action === "run-job") {
    check(args.length === 2, "INVALID_ARGUMENTS");
    const ws = requireWorkspace(cfg, args[0]);
    const spec = loadJobSpec(ws.dir, args[1]);
    const t0 = Date.now();
    const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const hex = randomBytes(3).toString("hex");
    const runId = `${ts}-${hex}`;
    const wsTag = ws.slug.replace(/[^A-Za-z0-9]/g, "").slice(0, 10) || "ws";
    const jobTag = spec.job.replace(/[^A-Za-z0-9]/g, "").slice(0, 10) || "job";
    const session = `ox-${wsTag}-${jobTag}-${ts.slice(-6)}-${hex}`;
    const events = [];
    const runDir = join(ws.dir, "runs", spec.job, runId);
    mkdirSync(runDir, { recursive: true });

    let created = false;
    let teardownConfirmed = false;
    let jobResult = null;
    let failureCode = null;
    try {
      const newRes = invoke(
        cfg,
        ["new", "-s", session, ...spec.accelerator.flags, ...spec.memory.flags],
        { timeoutMs: 300000 }
      );
      events.push({ step: "new-session", exitCode: newRes.exitCode, seconds: newRes.seconds });
      check(newRes.exitCode === 0, "COLAB_NEW_FAILED");
      created = true;
      jobResult = executeJobOnSession(cfg, session, ws.slug, ws.dir, spec, runId, events, invoke);
      if (jobResult.remoteExitCode !== 0) failureCode = "REMOTE_JOB_FAILED";
    } catch (err) {
      failureCode = err.message || "RUN_JOB_FAILED";
    } finally {
      if (created) {
        const stopRes = invoke(cfg, ["stop", "-s", session], { timeoutMs: 75000 });
        events.push({ step: "stop-session", exitCode: stopRes.exitCode, seconds: stopRes.seconds });
        teardownConfirmed = stopRes.exitCode === 0;
      }
      const receipt = {
        mode: "run-job",
        runId,
        session,
        workspace: ws.slug,
        job: spec.job,
        script: spec.script.posixRel,
        accelerator: spec.accelerator.label,
        memory: spec.memory.memory,
        startedAtUtc: new Date(t0).toISOString(),
        finishedAtUtc: new Date().toISOString(),
        totalWallSec: Number(((Date.now() - t0) / 1000).toFixed(3)),
        remoteExitCode: jobResult?.remoteExitCode ?? null,
        bundleSha256: jobResult?.bundleSha256 ?? null,
        bundleBytes: jobResult?.bundleBytes ?? null,
        extractedEntries: jobResult?.extractedEntries ?? [],
        teardownConfirmed,
        failureCode,
        events,
      };
      const receiptPath = join(runDir, "receipt.json");
      writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
    }

    const receiptPath = join(runDir, "receipt.json");
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    const ok = !failureCode && receipt.remoteExitCode === 0 && teardownConfirmed;
    const summary = { ok, ...receipt, receiptPath, stdoutTail: jobResult?.stdoutTail ?? "" };
    if (!ok) {
      const err = new Error(failureCode || "TEARDOWN_UNCONFIRMED");
      err.summary = summary;
      throw err;
    }
    return summary;
  }

  throw new Error("UNKNOWN_ACTION");
}

export function buildColabManifest(scriptPath) {
  const act = (id, label, description, args, params = {}, timeoutMs = 30000) => ({
    id,
    label,
    description,
    params,
    timeoutMs,
    launch: {
      kind: "node",
      path: scriptPath,
      args,
      env: [],
    },
  });
  return {
    version: 1,
    id: "colab",
    name: "Google Colab",
    description:
      "通过本机已登录的官方 Google Colab CLI 管理远端算力会话并运行白名单工作区内的计算任务（含自动停机与 SHA-256 回执）。不暴露 OAuth 凭据，不接受任意 shell 或路径参数。",
    setup:
      "1) 本机操作员通过官方 google-colab-cli 完成 OAuth2 登录；2) 维护 %LOCALAPPDATA%\\OxFactory\\Colab\\config.json（仅含 colab.exe 路径、stateHome 与允许的 workspaces 映射，不含密钥）；3) 使用 connector-cli inspect --id colab 审核清单后，用 enable --id colab --sha256 <SHA> 启用。",
    actions: [
      act("version", "检查 CLI 与工作区", "只读：返回本机 Colab CLI 版本及已登记工作区名称。", ["version"], {}, 45000),
      act("usage", "查询算力余额", "只读：查询 Colab 计算单元余额、当前消耗速率与活跃分配数。", ["usage"], {}, 60000),
      act("sessions", "列出活跃会话", "只读：列出当前账号在 Colab 服务端的活跃会话。", ["sessions"], {}, 60000),
      act("status", "查询会话状态", "只读：查看指定会话的硬件配置、状态和最近执行信息。", ["status", "{session}"], { session: { type: "slug" } }, 60000),
      act("ls", "列出远端目录", "只读：列出指定会话 /content 目录内容。", ["ls", "{session}"], { session: { type: "slug" } }, 60000),
      act("url", "获取浏览器附着链接", "只读：返回可附着到指定活跃会话的 Colab 浏览器 URL。", ["url", "{session}"], { session: { type: "slug" } }, 45000),
      act(
        "log",
        "查看会话日志",
        "只读：读取指定会话最近 N 条结构化事件日志（1..200）。",
        ["log", "{session}", "{lines}"],
        { session: { type: "slug" }, lines: { type: "positive-int" } },
        60000
      ),
      act(
        "new-session",
        "启动命名会话",
        "按指定加速器（cpu/t4/l4/g4/a100/h100/v5e1/v6e1）和内存规格（standard/high）创建命名 Colab 会话。",
        ["new-session", "{session}", "{accelerator}", "{memory}"],
        { session: { type: "slug" }, accelerator: { type: "slug" }, memory: { type: "slug" } },
        360000
      ),
      act(
        "restart-kernel",
        "重启会话内核",
        "保留远端 VM，仅重置指定会话的 Jupyter 内核状态。",
        ["restart-kernel", "{session}"],
        { session: { type: "slug" } },
        90000
      ),
      act(
        "stop-session",
        "停止并释放会话",
        "释放指定 Colab 会话 VM 以停止计算单元计费。",
        ["stop-session", "{session}"],
        { session: { type: "slug" } },
        120000
      ),
      act(
        "sync-workspace",
        "同步工作区代码",
        "打包白名单工作区内的干净源码（排除数据/模型/密钥）上传并解压到远端会话。",
        ["sync-workspace", "{session}", "{workspace}"],
        { session: { type: "slug" }, workspace: { type: "slug" } },
        0
      ),
      act(
        "upload-data",
        "上传工作区数据文件",
        "将白名单工作区 data/ 目录下的单个文件上传到远端会话。",
        ["upload-data", "{session}", "{workspace}", "{file}"],
        { session: { type: "slug" }, workspace: { type: "slug" }, file: { type: "slug" } },
        0
      ),
      act(
        "install-reqs",
        "安装远端 Python 依赖",
        "在指定会话上安装工作区 requirements.txt（profile=default）或 requirements-<profile>.txt。",
        ["install-reqs", "{session}", "{workspace}", "{profile}"],
        { session: { type: "slug" }, workspace: { type: "slug" }, profile: { type: "slug" } },
        0
      ),
      act(
        "exec-job",
        "在已有会话执行任务",
        "按工作区 configs/colab-jobs.json 中的命名任务在已有会话上同步、执行并回收产物与回执（无硬超时）。",
        ["exec-job", "{session}", "{workspace}", "{job}"],
        { session: { type: "slug" }, workspace: { type: "slug" }, job: { type: "slug" } },
        0
      ),
      act(
        "run-job",
        "一键临时会话执行并自动停机",
        "按工作区 configs/colab-jobs.json 自动拉起临时 Colab VM、同步代码、执行、下载产物并保证 finally 停机（无硬超时）。",
        ["run-job", "{workspace}", "{job}"],
        { workspace: { type: "slug" }, job: { type: "slug" } },
        0
      ),
    ],
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [action, ...args] = process.argv.slice(2);
  try {
    const out = executeAction(action, args);
    console.log(JSON.stringify(out, null, 2));
  } catch (err) {
    const known = new Set([
      "OPERATOR_SETUP_REQUIRED",
      "UNKNOWN_ACTION",
      "INVALID_ARGUMENTS",
      "INVALID_SESSION",
      "INVALID_ACCELERATOR",
      "INVALID_MEMORY_SHAPE",
      "UNKNOWN_WORKSPACE",
      "INVALID_JOB_SLUG",
      "JOB_CONFIG_MISSING",
      "INVALID_JOB_CONFIG",
      "UNKNOWN_JOB",
      "JOB_SCRIPT_MISSING",
      "INVALID_JOB_ARGS",
      "INVALID_JOB_TIMEOUT",
      "REQUIREMENTS_FILE_MISSING",
      "DATA_DIR_MISSING",
      "DATA_FILE_MISSING",
      "INVALID_DATA_FILES",
      "INVALID_RELPATH",
      "SENSITIVE_PATH_REJECTED",
      "INVALID_FILE_EXTENSION",
      "PATH_TRAVERSAL_REJECTED",
      "WORKSPACE_EMPTY",
      "ARCHIVE_CREATE_FAILED",
      "ARCHIVE_INSPECT_FAILED",
      "UNSAFE_ARCHIVE_ENTRY",
      "ARCHIVE_EXTRACT_FAILED",
      "CLI_OUTPUT_SCHEMA",
      "COLAB_CLI_FAILED",
      "COLAB_USAGE_FAILED",
      "COLAB_SESSIONS_FAILED",
      "COLAB_STATUS_FAILED",
      "COLAB_LS_FAILED",
      "COLAB_URL_FAILED",
      "COLAB_LOG_FAILED",
      "COLAB_NEW_FAILED",
      "COLAB_RESTART_FAILED",
      "COLAB_STOP_FAILED",
      "REMOTE_MKDIR_FAILED",
      "UPLOAD_WORKSPACE_FAILED",
      "REMOTE_EXTRACT_FAILED",
      "UPLOAD_SCRIPT_FAILED",
      "UPLOAD_DATA_FAILED",
      "INSTALL_REQS_FAILED",
      "DOWNLOAD_BUNDLE_FAILED",
      "REMOTE_JOB_FAILED",
      "TEARDOWN_UNCONFIRMED",
    ]);
    const payload = err.summary ?? {
      ok: false,
      code: known.has(err.message) ? err.message : "COLAB_CONNECTOR_ERROR",
    };
    console.log(JSON.stringify(payload, null, 2));
    process.exitCode = 1;
  }
}
