// Kaggle Connector for OxFactory
// Security invariants:
//   - Wraps the operator-installed official Kaggle CLI (`kaggle` / `kaggle.exe`).
//   - Contains ZERO API keys, OAuth tokens, or cookies in code, config, manifest, or output.
//   - Authentication remains strictly managed by the operator via `kaggle auth login`,
//     `~/.kaggle/access_token`, `~/.kaggle/kaggle.json`, or `KAGGLE_API_TOKEN`.
//   - Local filesystem access is strictly restricted to operator-allowlisted `workspaces`.
//   - Dataset creation defaults to PRIVATE (never passes `--public`).
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const POS_INT_RE = /^[1-9]\d{0,6}$/;
const ANSI_RE = /\u001b\[[0-9;?]*[A-Za-z]/g;

function check(ok, code) {
  if (!ok) throw new Error(code);
}

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_RE, "");
}

export function sanitizeText(text, maxLen = 8000) {
  let clean = stripAnsi(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  clean = clean.replace(/KGAT_[A-Za-z0-9._-]+/g, "[REDACTED_KAGGLE_TOKEN]");
  clean = clean.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]");
  clean = clean.replace(/"key"\s*:\s*"[^"]+"/gi, '"key":"[REDACTED]"');
  clean = clean.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]");
  if (clean.length > maxLen) {
    clean = clean.slice(clean.length - maxLen);
  }
  return clean.trim();
}

export function parseJsonOrText(raw, maxLen = 12000) {
  const clean = sanitizeText(raw, 128000);
  try {
    return { parsed: JSON.parse(clean), raw: null };
  } catch {
    return { parsed: null, raw: clean.slice(-maxLen) };
  }
}

export function safeSubdir(baseDir, ...segments) {
  check(segments.length > 0, "INVALID_PATH");
  for (const seg of segments) {
    check(typeof seg === "string" && SLUG_RE.test(seg) && !seg.includes(".."), "INVALID_PATH_SEGMENT");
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
  return target;
}

export function defaultConfigPath() {
  const base = process.env.LOCALAPPDATA || process.env.XDG_CONFIG_HOME || process.env.HOME;
  check(base && isAbsolute(base), "OPERATOR_SETUP_REQUIRED");
  return join(base, "OxFactory", "Kaggle", "config.json");
}

export function loadConfig(configPathOverride = null, { allowCustomExecutable = false } = {}) {
  const cfgPath = configPathOverride || defaultConfigPath();
  const stat = lstatSync(cfgPath, { throwIfNoEntry: false });
  check(stat?.isFile() && stat.size <= 32768, "OPERATOR_SETUP_REQUIRED");
  const parsed = JSON.parse(readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, ""));
  check(parsed && typeof parsed === "object" && parsed.version === 1, "OPERATOR_SETUP_REQUIRED");
  check(typeof parsed.executable === "string" && isAbsolute(parsed.executable), "OPERATOR_SETUP_REQUIRED");
  if (!allowCustomExecutable) {
    check(/^kaggle(?:\.exe)?$/i.test(basename(parsed.executable)), "OPERATOR_SETUP_REQUIRED");
  }
  check(lstatSync(parsed.executable, { throwIfNoEntry: false })?.isFile(), "OPERATOR_SETUP_REQUIRED");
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
  return { executable: parsed.executable, workspaces };
}

export function detectAuthSources(homeDir = process.env.USERPROFILE || process.env.HOME || "") {
  const kaggleDir = homeDir ? join(homeDir, ".kaggle") : "";
  const exists = (name) => Boolean(kaggleDir && lstatSync(join(kaggleDir, name), { throwIfNoEntry: false })?.isFile());
  return {
    envToken: Boolean((process.env.KAGGLE_API_TOKEN || "").trim()),
    accessTokenFile: exists("access_token"),
    oauthFile: exists("oauth_credentials.json") || exists("oauth.json"),
    legacyKaggleJson: exists("kaggle.json"),
  };
}

function invokeKaggle(cfg, args, { timeoutMs = 45000, cwd = null } = {}) {
  const t0 = Date.now();
  const env = {
    ...process.env,
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    NO_COLOR: "1",
  };
  const res = spawnSync(cfg.executable, ["-W", ...args], {
    cwd: cwd || undefined,
    env,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const seconds = Number(((Date.now() - t0) / 1000).toFixed(3));
  const combined = `${res.stdout || ""}${res.stderr ? "\n" + res.stderr : ""}`;
  return {
    exitCode: res.status,
    timedOut: Boolean(res.error && res.error.code === "ETIMEDOUT"),
    seconds,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    combined,
  };
}

function requireSlug(v, code = "INVALID_ARGUMENTS") {
  check(typeof v === "string" && SLUG_RE.test(v) && !v.includes(".."), code);
  return v;
}

function requireWorkspace(cfg, wsSlug) {
  check(typeof wsSlug === "string" && Object.hasOwn(cfg.workspaces, wsSlug), "UNKNOWN_WORKSPACE");
  return { slug: wsSlug, dir: cfg.workspaces[wsSlug] };
}

export function executeAction(
  action,
  args,
  { configPath = null, allowCustomExecutable = false, invokeImpl = invokeKaggle, homeDir } = {}
) {
  const cfg = loadConfig(configPath, { allowCustomExecutable });
  const invoke = invokeImpl;

  if (action === "version") {
    check(args.length === 0, "INVALID_ARGUMENTS");
    const r = invoke(cfg, ["--version"], { timeoutMs: 25000 });
    check(r.exitCode === 0, "KAGGLE_CLI_FAILED");
    const ver = /Kaggle\s+(?:CLI|API)\s+([0-9A-Za-z._-]+)/i.exec(stripAnsi(r.combined));
    return {
      ok: true,
      cliVersion: ver ? ver[1] : sanitizeText(r.combined, 120),
      workspaces: Object.keys(cfg.workspaces).sort(),
      authDetected: detectAuthSources(homeDir),
    };
  }

  if (action === "auth-check") {
    check(args.length === 0, "INVALID_ARGUMENTS");
    const r = invoke(cfg, ["quota", "--format", "json"], { timeoutMs: 40000 });
    if (r.exitCode !== 0) {
      if (/401|403|unauthorized|authenticate|login|credentials|token/i.test(r.combined)) {
        throw new Error("KAGGLE_AUTH_REQUIRED");
      }
      throw new Error("KAGGLE_AUTH_CHECK_FAILED");
    }
    const { parsed, raw } = parseJsonOrText(r.stdout || r.combined, 4000);
    return { ok: true, authenticated: true, quota: parsed ?? raw };
  }

  if (action === "competitions") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const search = requireSlug(args[0]);
    const cliArgs = ["competitions", "list", "--format", "json", "--page-size", "20"];
    if (search.toLowerCase() !== "all") cliArgs.push("-s", search);
    const r = invoke(cfg, cliArgs, { timeoutMs: 40000 });
    check(r.exitCode === 0, "KAGGLE_COMPETITIONS_FAILED");
    const { parsed, raw } = parseJsonOrText(r.stdout || r.combined);
    return { ok: true, search, items: parsed ?? raw };
  }

  if (action === "files") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const competition = requireSlug(args[0]);
    const r = invoke(cfg, ["competitions", "files", competition, "--format", "json", "-q"], { timeoutMs: 40000 });
    check(r.exitCode === 0, "KAGGLE_FILES_FAILED");
    const { parsed, raw } = parseJsonOrText(r.stdout || r.combined);
    return { ok: true, competition, files: parsed ?? raw };
  }

  if (action === "leaderboard") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const competition = requireSlug(args[0]);
    const r = invoke(cfg, ["competitions", "leaderboard", competition, "-s", "--format", "json", "-q"], {
      timeoutMs: 40000,
    });
    check(r.exitCode === 0, "KAGGLE_LEADERBOARD_FAILED");
    const { parsed, raw } = parseJsonOrText(r.stdout || r.combined);
    return { ok: true, competition, leaderboard: parsed ?? raw };
  }

  if (action === "submissions") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const competition = requireSlug(args[0]);
    const r = invoke(cfg, ["competitions", "submissions", competition, "--format", "json", "-q"], {
      timeoutMs: 40000,
    });
    check(r.exitCode === 0, "KAGGLE_SUBMISSIONS_FAILED");
    const { parsed, raw } = parseJsonOrText(r.stdout || r.combined);
    return { ok: true, competition, submissions: parsed ?? raw };
  }

  if (action === "submission-limits") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const competition = requireSlug(args[0]);
    const r = invoke(cfg, ["competitions", "submission-limits", competition, "--json", "-q"], { timeoutMs: 40000 });
    check(r.exitCode === 0, "KAGGLE_LIMITS_FAILED");
    const { parsed, raw } = parseJsonOrText(r.stdout || r.combined);
    return { ok: true, competition, limits: parsed ?? raw };
  }

  if (action === "topics") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const competition = requireSlug(args[0]);
    const r = invoke(cfg, ["competitions", "topics", "list", competition, "--format", "json", "-q"], {
      timeoutMs: 40000,
    });
    check(r.exitCode === 0, "KAGGLE_TOPICS_FAILED");
    const { parsed, raw } = parseJsonOrText(r.stdout || r.combined);
    return { ok: true, competition, topics: parsed ?? raw };
  }

  if (action === "kernels-list") {
    check(args.length === 1, "INVALID_ARGUMENTS");
    const competition = requireSlug(args[0]);
    const r = invoke(cfg, ["kernels", "list", "--competition", competition, "--format", "json", "--page-size", "20"], {
      timeoutMs: 40000,
    });
    check(r.exitCode === 0, "KAGGLE_KERNELS_LIST_FAILED");
    const { parsed, raw } = parseJsonOrText(r.stdout || r.combined);
    return { ok: true, competition, kernels: parsed ?? raw };
  }

  if (action === "kernel-status") {
    check(args.length === 2, "INVALID_ARGUMENTS");
    const ref = `${requireSlug(args[0])}/${requireSlug(args[1])}`;
    const r = invoke(cfg, ["kernels", "status", ref], { timeoutMs: 40000 });
    check(r.exitCode === 0, "KAGGLE_KERNEL_STATUS_FAILED");
    return { ok: true, kernel: ref, output: sanitizeText(r.combined, 4000) };
  }

  if (action === "kernel-logs") {
    check(args.length === 2, "INVALID_ARGUMENTS");
    const ref = `${requireSlug(args[0])}/${requireSlug(args[1])}`;
    const r = invoke(cfg, ["kernels", "logs", ref], { timeoutMs: 55000 });
    check(r.exitCode === 0, "KAGGLE_KERNEL_LOGS_FAILED");
    return { ok: true, kernel: ref, output: sanitizeText(r.combined, 12000) };
  }

  if (action === "download-data") {
    check(args.length === 2, "INVALID_ARGUMENTS");
    const ws = requireWorkspace(cfg, args[0]);
    const competition = requireSlug(args[1]);
    const dataRoot = join(ws.dir, "data");
    mkdirSync(dataRoot, { recursive: true });
    const destDir = safeSubdir(dataRoot, competition);
    mkdirSync(destDir, { recursive: true });
    const r = invoke(cfg, ["competitions", "download", competition, "-p", destDir, "--unzip", "-q"], {
      timeoutMs: 540000,
    });
    if (r.exitCode !== 0) {
      if (/403|accept|rules/i.test(r.combined)) throw new Error("KAGGLE_RULES_NOT_ACCEPTED");
      throw new Error("KAGGLE_DOWNLOAD_FAILED");
    }
    const files = readdirSync(destDir, { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => ({ name: d.name, bytes: lstatSync(join(destDir, d.name)).size }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { ok: true, workspace: ws.slug, competition, destDir, seconds: r.seconds, files };
  }

  if (action === "dataset-push") {
    check(args.length === 4, "INVALID_ARGUMENTS");
    const ws = requireWorkspace(cfg, args[0]);
    const name = requireSlug(args[1]);
    const mode = requireSlug(args[2]).toLowerCase();
    const tag = requireSlug(args[3]);
    check(mode === "create" || mode === "version", "INVALID_DATASET_MODE");
    const datasetsRoot = join(ws.dir, "artifacts", "datasets");
    check(lstatSync(datasetsRoot, { throwIfNoEntry: false })?.isDirectory(), "DATASET_DIR_MISSING");
    const targetDir = safeSubdir(datasetsRoot, name);
    check(lstatSync(join(targetDir, "dataset-metadata.json"), { throwIfNoEntry: false })?.isFile(), "DATASET_METADATA_MISSING");
    // Private by default: NEVER pass --public
    const cliArgs =
      mode === "create"
        ? ["datasets", "create", "-p", targetDir, "-r", "tar", "-q"]
        : ["datasets", "version", "-p", targetDir, "-m", tag, "-r", "tar", "-q"];
    const r = invoke(cfg, cliArgs, { timeoutMs: 840000 });
    check(r.exitCode === 0, "KAGGLE_DATASET_PUSH_FAILED");
    return {
      ok: true,
      workspace: ws.slug,
      dataset: name,
      mode,
      privateDefault: true,
      seconds: r.seconds,
      output: sanitizeText(r.combined, 4000),
    };
  }

  if (action === "kernel-push") {
    check(args.length === 2, "INVALID_ARGUMENTS");
    const ws = requireWorkspace(cfg, args[0]);
    const notebook = requireSlug(args[1]);
    const nbRoot = join(ws.dir, "notebooks");
    check(lstatSync(nbRoot, { throwIfNoEntry: false })?.isDirectory(), "NOTEBOOKS_DIR_MISSING");
    const targetDir = safeSubdir(nbRoot, notebook);
    check(lstatSync(join(targetDir, "kernel-metadata.json"), { throwIfNoEntry: false })?.isFile(), "KERNEL_METADATA_MISSING");
    const r = invoke(cfg, ["kernels", "push", "-p", targetDir], { timeoutMs: 150000 });
    check(r.exitCode === 0, "KAGGLE_KERNEL_PUSH_FAILED");
    return {
      ok: true,
      workspace: ws.slug,
      notebook,
      seconds: r.seconds,
      output: sanitizeText(r.combined, 4000),
    };
  }

  if (action === "submit-kernel") {
    check(args.length === 6 && POS_INT_RE.test(args[3]), "INVALID_ARGUMENTS");
    const competition = requireSlug(args[0]);
    const kernelRef = `${requireSlug(args[1])}/${requireSlug(args[2])}`;
    const version = Number(args[3]);
    const outputFile = requireSlug(args[4]);
    const tag = requireSlug(args[5]);
    const r = invoke(
      cfg,
      ["competitions", "submit", competition, "-k", kernelRef, "-v", String(version), "-f", outputFile, "-m", tag, "-q"],
      { timeoutMs: 90000 }
    );
    check(r.exitCode === 0, "KAGGLE_SUBMIT_FAILED");
    return {
      ok: true,
      competition,
      kernel: kernelRef,
      version,
      outputFile,
      tag,
      seconds: r.seconds,
      output: sanitizeText(r.combined, 4000),
    };
  }

  throw new Error("UNKNOWN_ACTION");
}

export function buildKaggleManifest(scriptPath) {
  const act = (id, label, description, args, params = {}, timeoutMs = 60000) => ({
    id,
    label,
    description,
    params,
    timeoutMs,
    launch: {
      kind: "node",
      path: scriptPath,
      args,
      env: ["KAGGLE_API_TOKEN"],
    },
  });
  return {
    version: 1,
    id: "kaggle",
    name: "Kaggle",
    description:
      "通过本机官方 Kaggle CLI 查询竞赛/榜单/配额/讨论、拉取竞赛数据到白名单工作区、推送私有数据集与离线代码竞赛 Notebook，并支持按版本号提交 Notebook。不保存或暴露任何登录凭据。",
    setup:
      "1) 官方 Kaggle CLI 已安装于 F:\\tools\\kaggle-cli\\venv；2) 由本机操作员双击 F:\\tools\\kaggle-cli\\登录Kaggle.cmd（或运行 kaggle auth login / 配置 ~/.kaggle/access_token 或 kaggle.json）完成登录；3) 使用 connector-cli inspect --id kaggle 审核后，用 enable --id kaggle --sha256 <SHA> 启用。",
    actions: [
      act("version", "检查 CLI 与登录状态", "只读：返回本机 Kaggle CLI 版本、已登记工作区及本机凭据文件检测状态（不读密钥内容）。", ["version"], {}, 45000),
      act("auth-check", "验证登录与算力配额", "只读：调用 kaggle quota 验证登录态并返回每周 GPU/TPU 配额。", ["auth-check"], {}, 60000),
      act("competitions", "搜索或列出竞赛", "只读：按关键词搜索竞赛（传入 all 列出常规竞赛）。", ["competitions", "{search}"], { search: { type: "slug" } }, 60000),
      act("files", "查询竞赛文件清单", "只读：查看指定竞赛包含的数据文件清单，不下载。", ["files", "{competition}"], { competition: { type: "slug" } }, 60000),
      act("leaderboard", "查询竞赛榜单", "只读：查看指定竞赛排行榜前列。", ["leaderboard", "{competition}"], { competition: { type: "slug" } }, 60000),
      act("submissions", "查询我的提交记录", "只读：查看当前账号在指定竞赛的历史提交与分数。", ["submissions", "{competition}"], { competition: { type: "slug" } }, 60000),
      act("submission-limits", "查询剩余提交次数", "只读：查询当前队伍每日剩余提交配额。", ["submission-limits", "{competition}"], { competition: { type: "slug" } }, 60000),
      act("topics", "浏览竞赛讨论帖", "只读：列出指定竞赛的热门讨论主题。", ["topics", "{competition}"], { competition: { type: "slug" } }, 60000),
      act("kernels-list", "浏览竞赛公开 Notebook", "只读：列出指定竞赛的热门公开 Notebook。", ["kernels-list", "{competition}"], { competition: { type: "slug" } }, 60000),
      act("kernel-status", "查询 Notebook 运行状态", "只读：查看 <owner>/<kernel> 最新一次运行状态。", ["kernel-status", "{owner}", "{kernel}"], { owner: { type: "slug" }, kernel: { type: "slug" } }, 60000),
      act("kernel-logs", "读取 Notebook 运行日志", "只读：拉取 <owner>/<kernel> 最新一次运行日志（脱敏）。", ["kernel-logs", "{owner}", "{kernel}"], { owner: { type: "slug" }, kernel: { type: "slug" } }, 75000),
      act("download-data", "下载竞赛数据到工作区", "将指定竞赛数据下载并解压到白名单工作区 data/<competition>/ 目录。", ["download-data", "{workspace}", "{competition}"], { workspace: { type: "slug" }, competition: { type: "slug" } }, 600000),
      act(
        "dataset-push",
        "上传私有权重/数据到 Kaggle",
        "将工作区 artifacts/datasets/<name>/ 推送为私有 Kaggle Dataset（mode=create|version，绝不公开）。",
        ["dataset-push", "{workspace}", "{name}", "{mode}", "{tag}"],
        { workspace: { type: "slug" }, name: { type: "slug" }, mode: { type: "slug" }, tag: { type: "slug" } },
        900000
      ),
      act(
        "kernel-push",
        "推送并运行离线 Notebook",
        "推送工作区 notebooks/<notebook>/（含 kernel-metadata.json）到 Kaggle 执行。",
        ["kernel-push", "{workspace}", "{notebook}"],
        { workspace: { type: "slug" }, notebook: { type: "slug" } },
        180000
      ),
      act(
        "submit-kernel",
        "提交代码竞赛 Notebook 版本",
        "将指定 <owner>/<kernel> 的特定版本号及其输出文件提交到代码竞赛评分。",
        ["submit-kernel", "{competition}", "{owner}", "{kernel}", "{version}", "{output}", "{tag}"],
        {
          competition: { type: "slug" },
          owner: { type: "slug" },
          kernel: { type: "slug" },
          version: { type: "positive-int" },
          output: { type: "slug" },
          tag: { type: "slug" },
        },
        120000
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
      "INVALID_PATH",
      "INVALID_PATH_SEGMENT",
      "PATH_TRAVERSAL_REJECTED",
      "UNKNOWN_WORKSPACE",
      "INVALID_DATASET_MODE",
      "DATASET_DIR_MISSING",
      "DATASET_METADATA_MISSING",
      "NOTEBOOKS_DIR_MISSING",
      "KERNEL_METADATA_MISSING",
      "KAGGLE_CLI_FAILED",
      "KAGGLE_AUTH_REQUIRED",
      "KAGGLE_AUTH_CHECK_FAILED",
      "KAGGLE_RULES_NOT_ACCEPTED",
      "KAGGLE_COMPETITIONS_FAILED",
      "KAGGLE_FILES_FAILED",
      "KAGGLE_LEADERBOARD_FAILED",
      "KAGGLE_SUBMISSIONS_FAILED",
      "KAGGLE_LIMITS_FAILED",
      "KAGGLE_TOPICS_FAILED",
      "KAGGLE_KERNELS_LIST_FAILED",
      "KAGGLE_KERNEL_STATUS_FAILED",
      "KAGGLE_KERNEL_LOGS_FAILED",
      "KAGGLE_DOWNLOAD_FAILED",
      "KAGGLE_DATASET_PUSH_FAILED",
      "KAGGLE_KERNEL_PUSH_FAILED",
      "KAGGLE_SUBMIT_FAILED",
    ]);
    console.log(JSON.stringify({ ok: false, code: known.has(err.message) ? err.message : "KAGGLE_CONNECTOR_ERROR" }, null, 2));
    process.exitCode = 1;
  }
}
