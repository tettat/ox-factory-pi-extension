// AWS EC2 Connector for OxFactory
// Security invariants:
//   - Reads non-secret host & workspace registry strictly from `%LOCALAPPDATA%\OxFactory\AwsEc2\config.json`.
//   - Never embeds, logs, uploads, or prints private keys, `.env`, or `~/.sox-bot-secrets` credentials.
//   - Never accepts arbitrary shell commands or raw paths from callers; only validated slug / positive-int params.
//   - Uses OpenSSH (`ssh.exe` / `scp.exe`) with `BatchMode=yes`, `IdentitiesOnly=yes`, and fixed host registry.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const POS_INT_RE = /^[1-9]\d{0,6}$/;
const ANSI_RE = /\u001b\[[0-9;?]*[A-Za-z]/g;
const SENSITIVE_NAME_RE =
  /^(?:\.env(?:\..+)?|cred\.json|.*(?:secret|token|credential|apikey|api_key|private[_-]?key|\.pem|\.key).*)$/i;
const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".cache",
  ".sox-bot-secrets",
  "state",
]);
const MAX_SYNC_FILE_BYTES = 10 * 1024 * 1024;
const MAX_SYNC_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_SYNC_FILES = 2000;

function check(ok, msg) {
  if (!ok) throw new Error(msg);
}

export function sanitizeText(text, maxLen = 12000) {
  let clean = String(text ?? "").replace(ANSI_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  clean = clean.replace(/-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]");
  clean = clean.replace(/("?(?:apiSecret|api_secret|BINANCE_API_SECRET|secretKey|password|token)"?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1[REDACTED]");
  clean = clean.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]");
  if (clean.length > maxLen) {
    clean = clean.slice(clean.length - maxLen);
  }
  return clean.trim();
}

export function defaultConfigPath() {
  const base = process.env.LOCALAPPDATA || process.env.XDG_CONFIG_HOME || join(process.env.USERPROFILE || process.env.HOME || "", ".config");
  return join(base, "OxFactory", "AwsEc2", "config.json");
}

export function loadConfig(configPath = defaultConfigPath()) {
  check(existsSync(configPath), `AWS_EC2_CONFIG_MISSING: ${configPath}`);
  const cfg = JSON.parse(readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""));
  check(cfg && cfg.version === 1 && typeof cfg.hosts === "object" && !Array.isArray(cfg.hosts), "INVALID_AWS_EC2_CONFIG");
  const sshPath = cfg.sshPath || "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
  const scpPath = cfg.scpPath || "C:\\Windows\\System32\\OpenSSH\\scp.exe";
  check(existsSync(sshPath), `SSH_BINARY_MISSING: ${sshPath}`);
  check(existsSync(scpPath), `SCP_BINARY_MISSING: ${scpPath}`);
  return { ...cfg, sshPath, scpPath, configPath };
}

function getHost(cfg, hostSlug) {
  check(SLUG_RE.test(hostSlug || ""), "INVALID_HOST_SLUG");
  const h = cfg.hosts?.[hostSlug];
  check(h && typeof h.host === "string" && typeof h.user === "string", `UNKNOWN_HOST: ${hostSlug}`);
  check(typeof h.identityFile === "string" && isAbsolute(h.identityFile) && existsSync(h.identityFile), `IDENTITY_FILE_MISSING: ${hostSlug}`);
  const port = Number.isSafeInteger(h.port) ? h.port : 22;
  check(port >= 1 && port <= 65535, "INVALID_SSH_PORT");
  return {
    slug: hostSlug,
    label: String(h.label || hostSlug),
    host: h.host,
    port,
    user: h.user,
    identityFile: h.identityFile,
    nodeBin: String(h.nodeBin || "node"),
    appsBaseDir: String(h.appsBaseDir || `/home/${h.user}/apps`),
    soxBotDir: String(h.soxBotDir || `/home/${h.user}/sox-bot`),
    soxCredPath: String(h.soxCredPath || `/home/${h.user}/.sox-bot-secrets/cred.json`),
    allowedServices: Array.isArray(h.allowedServices) ? h.allowedServices.filter(s => SLUG_RE.test(s)) : [],
  };
}

function getWorkspace(cfg, wsSlug) {
  check(SLUG_RE.test(wsSlug || ""), "INVALID_WORKSPACE_SLUG");
  const raw = cfg.workspaces?.[wsSlug];
  check(typeof raw === "string" && isAbsolute(raw) && existsSync(raw), `UNKNOWN_OR_MISSING_WORKSPACE: ${wsSlug}`);
  const real = realpathSync(raw);
  check(lstatSync(real).isDirectory(), `WORKSPACE_NOT_DIRECTORY: ${wsSlug}`);
  return { slug: wsSlug, localDir: real };
}

function sshExec(cfg, hostInfo, remoteCmd, { timeoutMs = 25000 } = {}) {
  const args = [
    "-i", hostInfo.identityFile,
    "-p", String(hostInfo.port),
    "-o", "BatchMode=yes",
    "-o", "IdentitiesOnly=yes",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=10",
    `${hostInfo.user}@${hostInfo.host}`,
    remoteCmd,
  ];
  const r = spawnSync(cfg.sshPath, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (r.error) throw new Error(`SSH_SPAWN_ERROR: ${r.error.message}`);
  return {
    status: r.status ?? -1,
    stdout: sanitizeText(r.stdout || ""),
    stderr: sanitizeText(r.stderr || ""),
  };
}

function scpUpload(cfg, hostInfo, localFile, remotePath, { timeoutMs = 60000 } = {}) {
  const args = [
    "-i", hostInfo.identityFile,
    "-P", String(hostInfo.port),
    "-o", "BatchMode=yes",
    "-o", "IdentitiesOnly=yes",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=10",
    localFile,
    `${hostInfo.user}@${hostInfo.host}:${remotePath}`,
  ];
  const r = spawnSync(cfg.scpPath, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 512 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (r.error) throw new Error(`SCP_SPAWN_ERROR: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`SCP_FAILED (exit ${r.status}): ${sanitizeText(r.stderr || r.stdout, 1000)}`);
}

function collectSafeFiles(rootDir) {
  const files = [];
  let totalBytes = 0;
  function walk(dir) {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        walk(full);
      } else if (ent.isFile()) {
        if (SENSITIVE_NAME_RE.test(ent.name)) continue;
        const st = lstatSync(full);
        if (st.size > MAX_SYNC_FILE_BYTES) continue;
        totalBytes += st.size;
        check(files.length < MAX_SYNC_FILES, "SYNC_FILE_COUNT_EXCEEDED");
        check(totalBytes <= MAX_SYNC_TOTAL_BYTES, "SYNC_TOTAL_BYTES_EXCEEDED");
        const rel = relative(rootDir, full).replace(/\\/g, "/");
        files.push({ full, rel, size: st.size });
      }
    }
  }
  walk(rootDir);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const hash = createHash("sha256");
  for (const f of files) {
    hash.update(f.rel + "\n");
    hash.update(readFileSync(f.full));
  }
  return { files, totalBytes, sha256: hash.digest("hex") };
}

function remoteAppDir(hostInfo, wsSlug) {
  return wsSlug === "sox-bot" ? hostInfo.soxBotDir : `${hostInfo.appsBaseDir}/${wsSlug}`;
}

async function cmdHosts(cfg) {
  const hosts = Object.entries(cfg.hosts).map(([slug, h]) => ({
    slug,
    label: h.label || slug,
    host: h.host,
    user: h.user,
    port: h.port || 22,
    allowedServices: Array.isArray(h.allowedServices) ? h.allowedServices : [],
  }));
  const workspaces = Object.entries(cfg.workspaces || {}).map(([slug, p]) => ({
    slug,
    exists: existsSync(p),
  }));
  return { ok: true, defaultHost: cfg.defaultHost || hosts[0]?.slug || null, hosts, workspaces };
}

async function cmdHealth(cfg, hostSlug) {
  const h = getHost(cfg, hostSlug);
  const remoteCmd = [
    "echo \"HOST=$(hostname)\"",
    "echo \"UNAME=$(uname -srm)\"",
    "echo \"UTC=$(date -u +%Y-%m-%dT%H:%M:%SZ)\"",
    "echo \"UPTIME=$(uptime -p 2>/dev/null || uptime)\"",
    "echo \"MEM=$(free -m | awk '/Mem:/{printf \"%s/%sMB (avail %sMB)\", $3, $2, $7}')\"",
    "echo \"DISK=$(df -h / | awk 'NR==2{printf \"%s/%s (%s used, avail %s)\", $3, $2, $5, $4}')\"",
    `echo "NODE=$(${h.nodeBin} -v 2>/dev/null || node -v 2>/dev/null || echo missing)"`,
    "echo \"PYTHON=$(python3 --version 2>/dev/null || echo missing)\"",
    "echo \"OUTBOUND_IP=$(curl --noproxy '*' -s --max-time 5 https://api.ipify.org || echo unknown)\"",
    "echo \"BINANCE_FAPI=$(curl --noproxy '*' -s -o /dev/null -w 'HTTP=%{http_code} latency=%{time_total}s' --max-time 8 https://fapi.binance.com/fapi/v1/time || echo failed)\"",
  ].join("; ");
  const res = sshExec(cfg, h, remoteCmd, { timeoutMs: 25000 });
  check(res.status === 0, `HEALTH_CHECK_FAILED: ${res.stderr || res.stdout}`);
  const kv = {};
  for (const line of res.stdout.split("\n")) {
    const idx = line.indexOf("=");
    if (idx > 0) kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return { ok: true, host: h.slug, ip: h.host, label: h.label, health: kv };
}

async function cmdListApps(cfg, hostSlug) {
  const h = getHost(cfg, hostSlug);
  const svcChecks = h.allowedServices
    .map(s => `echo "SVC:${s}=$(systemctl is-active ${s} 2>/dev/null || systemctl --user is-active ${s} 2>/dev/null || echo inactive)"`)
    .join("; ");
  const remoteCmd = [
    `echo "SOX_BOT_EXISTS=$([ -d '${h.soxBotDir}' ] && echo yes || echo no)"`,
    `echo "SOX_CRED_EXISTS=$([ -f '${h.soxCredPath}' ] && echo yes || echo no)"`,
    `echo "APPS=$(ls -1 '${h.appsBaseDir}' 2>/dev/null | tr '\n' ',' | sed 's/,$//')"`,
    svcChecks || "true",
  ].join("; ");
  const res = sshExec(cfg, h, remoteCmd);
  check(res.status === 0, `LIST_APPS_FAILED: ${res.stderr || res.stdout}`);
  const out = { ok: true, host: h.slug, soxBotInstalled: false, soxCredPresent: false, apps: [], services: {} };
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("SOX_BOT_EXISTS=")) out.soxBotInstalled = line.endsWith("yes");
    else if (line.startsWith("SOX_CRED_EXISTS=")) out.soxCredPresent = line.endsWith("yes");
    else if (line.startsWith("APPS=")) {
      const v = line.slice(5).trim();
      out.apps = v ? v.split(",").filter(Boolean) : [];
    } else if (line.startsWith("SVC:")) {
      const [k, v] = line.slice(4).split("=");
      out.services[k] = v || "unknown";
    }
  }
  return out;
}

async function cmdServiceStatus(cfg, hostSlug, serviceSlug, linesStr) {
  const h = getHost(cfg, hostSlug);
  check(SLUG_RE.test(serviceSlug || ""), "INVALID_SERVICE_SLUG");
  check(h.allowedServices.includes(serviceSlug), `SERVICE_NOT_ALLOWLISTED: ${serviceSlug}`);
  check(POS_INT_RE.test(String(linesStr || "")), "INVALID_LINES");
  const lines = Math.min(200, Math.max(1, Number(linesStr)));
  const remoteCmd = [
    `ACTIVE=$(systemctl is-active '${serviceSlug}' 2>/dev/null || systemctl --user is-active '${serviceSlug}' 2>/dev/null || echo inactive)`,
    `echo "ACTIVE=$ACTIVE"`,
    `echo "---LOGS---"`,
    `(journalctl -u '${serviceSlug}' -n ${lines} --no-pager 2>/dev/null || journalctl --user -u '${serviceSlug}' -n ${lines} --no-pager 2>/dev/null || echo "(no systemd journal yet)")`,
  ].join("; ");
  const res = sshExec(cfg, h, remoteCmd);
  const [head, logs = ""] = res.stdout.split("---LOGS---");
  const active = (head.match(/ACTIVE=(.+)/)?.[1] || "unknown").trim();
  return { ok: true, host: h.slug, service: serviceSlug, active, lines, logs: sanitizeText(logs, 8000) };
}

async function cmdServiceRestart(cfg, hostSlug, serviceSlug) {
  const h = getHost(cfg, hostSlug);
  check(SLUG_RE.test(serviceSlug || ""), "INVALID_SERVICE_SLUG");
  check(h.allowedServices.includes(serviceSlug), `SERVICE_NOT_ALLOWLISTED: ${serviceSlug}`);
  const remoteCmd = [
    `(systemctl --user restart '${serviceSlug}' 2>/dev/null || sudo -n systemctl restart '${serviceSlug}')`,
    `echo "ACTIVE=$(systemctl is-active '${serviceSlug}' 2>/dev/null || systemctl --user is-active '${serviceSlug}' 2>/dev/null || echo unknown)"`,
  ].join(" && ");
  const res = sshExec(cfg, h, remoteCmd);
  check(res.status === 0, `SERVICE_RESTART_FAILED: ${res.stderr || res.stdout}`);
  const active = (res.stdout.match(/ACTIVE=(.+)/)?.[1] || "unknown").trim();
  return { ok: true, host: h.slug, service: serviceSlug, restarted: true, active };
}

async function cmdSyncWorkspace(cfg, hostSlug, wsSlug) {
  const h = getHost(cfg, hostSlug);
  const ws = getWorkspace(cfg, wsSlug);
  const { files, totalBytes, sha256 } = collectSafeFiles(ws.localDir);
  check(files.length > 0, "WORKSPACE_EMPTY");

  const stage = join(tmpdir(), `ox-ec2-sync-${wsSlug}-${Date.now()}`);
  const tarPath = join(tmpdir(), `ox-ec2-sync-${wsSlug}-${Date.now()}.tar.gz`);
  mkdirSync(stage, { recursive: true });
  try {
    for (const f of files) {
      const dst = join(stage, f.rel);
      mkdirSync(resolve(dst, ".."), { recursive: true });
      writeFileSync(dst, readFileSync(f.full));
    }
    const tar = spawnSync("tar", ["-czf", tarPath, "-C", stage, "."], {
      encoding: "utf8",
      timeout: 30000,
      windowsHide: true,
      shell: false,
    });
    check(!tar.error && tar.status === 0, `LOCAL_TAR_FAILED: ${tar.stderr || tar.error?.message}`);

    const remoteTar = `/tmp/ox-sync-${wsSlug}-${Date.now()}.tar.gz`;
    const targetDir = remoteAppDir(h, wsSlug);
    scpUpload(cfg, h, tarPath, remoteTar);
    const unpackCmd = `mkdir -p '${targetDir}' && tar -xzf '${remoteTar}' -C '${targetDir}' && rm -f '${remoteTar}' && echo SYNC_OK`;
    const res = sshExec(cfg, h, unpackCmd, { timeoutMs: 30000 });
    check(res.status === 0 && res.stdout.includes("SYNC_OK"), `REMOTE_UNPACK_FAILED: ${res.stderr || res.stdout}`);

    return {
      ok: true,
      host: h.slug,
      workspace: wsSlug,
      remoteDir: targetDir,
      fileCount: files.length,
      totalBytes,
      sha256,
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
    rmSync(tarPath, { force: true });
  }
}

async function cmdRunScript(cfg, hostSlug, wsSlug, scriptSlug) {
  const h = getHost(cfg, hostSlug);
  getWorkspace(cfg, wsSlug); // ensure workspace is allowlisted
  check(SLUG_RE.test(scriptSlug || "") && !scriptSlug.includes(".."), "INVALID_SCRIPT_SLUG");
  const targetDir = remoteAppDir(h, wsSlug);
  const remoteCmd = [
    `cd '${targetDir}'`,
    `if [ -f '${scriptSlug}.mjs' ]; then '${h.nodeBin}' '${scriptSlug}.mjs'`,
    `elif [ -f 'scripts/${scriptSlug}.mjs' ]; then '${h.nodeBin}' 'scripts/${scriptSlug}.mjs'`,
    `elif [ -f '${scriptSlug}.py' ]; then python3 '${scriptSlug}.py'`,
    `elif [ -f 'scripts/${scriptSlug}.py' ]; then python3 'scripts/${scriptSlug}.py'`,
    `else echo "SCRIPT_NOT_FOUND:${scriptSlug}" >&2; exit 2; fi`,
  ].join("; ");
  const res = sshExec(cfg, h, remoteCmd, { timeoutMs: 60000 });
  return {
    ok: res.status === 0,
    exitCode: res.status,
    host: h.slug,
    workspace: wsSlug,
    script: scriptSlug,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

async function cmdSoxBotCheck(cfg, hostSlug, mode) {
  const h = getHost(cfg, hostSlug);
  check(["test", "paper-live", "live-dry-run"].includes(mode), "INVALID_SOX_MODE: allowed test | paper-live | live-dry-run");
  let cliArgs = "";
  if (mode === "test") cliArgs = "--mode=test";
  else if (mode === "paper-live") cliArgs = "--mode=paper-live";
  else cliArgs = `--mode=live --dry-run --cred='${h.soxCredPath}'`;

  const remoteCmd = `cd '${h.soxBotDir}' && '${h.nodeBin}' cli.mjs ${cliArgs}`;
  const res = sshExec(cfg, h, remoteCmd, { timeoutMs: 35000 });
  return {
    ok: res.status === 0,
    exitCode: res.status,
    host: h.slug,
    mode,
    output: res.stdout || res.stderr,
  };
}

export async function runCli(argv) {
  const [action, ...rest] = argv;
  const cfg = loadConfig();
  if (action === "hosts") return cmdHosts(cfg);
  if (action === "health") return cmdHealth(cfg, rest[0]);
  if (action === "list-apps") return cmdListApps(cfg, rest[0]);
  if (action === "service-status") return cmdServiceStatus(cfg, rest[0], rest[1], rest[2]);
  if (action === "service-restart") return cmdServiceRestart(cfg, rest[0], rest[1]);
  if (action === "sync-workspace") return cmdSyncWorkspace(cfg, rest[0], rest[1]);
  if (action === "run-script") return cmdRunScript(cfg, rest[0], rest[1], rest[2]);
  if (action === "sox-bot-check") return cmdSoxBotCheck(cfg, rest[0], rest[1]);
  throw new Error(`UNKNOWN_ACTION: ${action || ""}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await runCli(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    if (result && result.ok === false) process.exitCode = 1;
  } catch (err) {
    console.error(sanitizeText(err?.message || String(err), 2000));
    process.exitCode = 1;
  }
}
