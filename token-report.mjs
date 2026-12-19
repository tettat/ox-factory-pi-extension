import { readJobUsageEvents } from './job-usage-events.mjs';
import { zeroTokens, normalizeTokens, addTokens, hasTokens } from './token-usage.mjs';
import { readUsageJournal, usageJournalPath, usageDate } from './token-usage-journal.mjs';
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { basename, join } from "node:path";

import { listJobs } from "./jobs.mjs";

export function localDateString(value = new Date()) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return usageDate(value);
}

function createWorkerSummary(worker) {
  return {
    worker,
    session: zeroTokens(),
    job: zeroTokens(),
    reported: zeroTokens(),
    source: "none",
    warnings: [],
  };
}

function ensureWorker(map, worker) {
  const name = String(worker || "未知员工");
  if (!map.has(name)) map.set(name, createWorkerSummary(name));
  return map.get(name);
}

function readJsonl(file) {
  if (!existsSync(file)) return { entries: [], warnings: [] };
  const entries = [];
  const warnings = [];
  readFileSync(file, "utf8").split("\n").forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      entries.push(JSON.parse(trimmed));
    } catch {
      warnings.push(`${file}:${index + 1} 不是合法 JSONL，已跳过`);
    }
  });
  return { entries, warnings };
}

function tokenSourceFingerprint(workersDir) {
  const parts = [];
  for (const [dirName, suffix] of [["sessions", ".jsonl"], ["jobs", ".json"], ["token-usage", ".jsonl"], ["events", ".jsonl"]]) {
    const dir = join(workersDir, dirName);
    if (!existsSync(dir)) {
      parts.push(`${dirName}:missing`);
      continue;
    }
    let count = 0;
    let size = 0;
    let maxMtime = 0;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(suffix)) continue;
      const stat = statSync(join(dir, name));
      if (!stat.isFile()) continue;
      count += 1;
      size += stat.size;
      maxMtime = Math.max(maxMtime, Math.trunc(stat.mtimeMs));
    }
    parts.push(`${dirName}:${count}:${size}:${maxMtime}`);
  }
  return parts.join("|");
}

function extractSessionUsage(entry) {
  const usage = entry?.message?.usage || entry?.usage;
  if (!usage || typeof usage !== "object") return null;
  return normalizeTokens(usage);
}

const tokenIndexCache = new Map();

function buildTokenIndex(workersDir) {
  const dates = new Map(), warnings = [], knownSessionWorkers = new Set();
  const jobs = listJobs(workersDir, { limit: 100000 });
  const journals = new Map(jobs.map(job => {
    const journal = readUsageJournal(usageJournalPath(workersDir, job.id));
    return [job.id, journal.snapshots.length ? journal : readJobUsageEvents(job)];
  }));
  const ensureDateWorker = (date, worker) => {
    if (!dates.has(date)) dates.set(date, new Map());
    const summary = ensureWorker(dates.get(date), worker);
    summary.accounted = true;
    return summary;
  };
  const entryTime = e => e.timestamp || e.time || e.message?.timestamp;
  const within = (time, job) => {
    const t = new Date(time).getTime(), start = new Date(job.startedAt || job.createdAt).getTime();
    const end = job.finishedAt ? new Date(job.finishedAt).getTime() : Infinity;
    return Number.isFinite(t) && Number.isFinite(start) && t >= start && t <= end;
  };
  const sessionEntries = new Map();
  const sessionsDir = join(workersDir, "sessions");
  if (existsSync(sessionsDir)) for (const name of readdirSync(sessionsDir)) {
    if (!name.endsWith('.jsonl')) continue;
    const worker = basename(name, '.jsonl'); knownSessionWorkers.add(worker);
    const file = join(sessionsDir, name), result = readJsonl(file);
    warnings.push(...result.warnings);
    const entries = result.entries.filter(e => e.type === 'message' && e.message?.role === 'assistant' && extractSessionUsage(e));
    sessionEntries.set(worker, entries);
    const covered = jobs.filter(j => j.worker === worker && j.sessionFile &&
      j.sessionFile.replaceAll('\\', '/').toLowerCase() === file.replaceAll('\\', '/').toLowerCase() && journals.get(j.id).snapshots.length);
    for (const entry of entries) {
      // A journal checkpoint and its Pi session message are the same paid usage.
      if (covered.some(j => within(entryTime(entry), j))) continue;
      const date = localDateString(entryTime(entry)); if (!date) continue;
      addTokens(ensureDateWorker(date, worker).session, extractSessionUsage(entry));
    }
  }
  for (const job of jobs) {
    const journal = journals.get(job.id);
    warnings.push(...journal.warnings);
    if (journal.snapshots.length) {
      const final = normalizeTokens(job), checkpoint = journal.snapshots.at(-1).total;
      const mismatch = ['inputTokens', 'cachedInputTokens', 'outputTokens'].some(k => final[k] !== checkpoint[k]);
      for (const row of journal.snapshots) {
        const summary = ensureDateWorker(localDateString(row.time), job.worker);
        // Unbound historical imports cannot be matched to a specific session.
        // Prefer the session on that day, explicitly flag ambiguity rather than sum twice.
        if (!job.sessionFile && (sessionEntries.get(job.worker) || []).some(e => localDateString(entryTime(e)) === localDateString(row.time))) {
          summary.warnings.push('历史 job 未绑定 session，可能与 session 重复；该日优先 session，未重复相加。');
          continue;
        }
        addTokens(summary.job, row.delta);
        summary.lastUsageAt = [summary.lastUsageAt, row.time].filter(Boolean).sort().at(-1);
        summary.live = summary.live || job.status === 'running';
        summary.usageIncomplete = summary.usageIncomplete || Boolean(job.usageIncomplete) || mismatch;
        if (mismatch) summary.warnings.push('任务累计与用量流水不一致：暂按流水已确认值统计，需核对；未自动补账。');
        if (row.quality === 'legacy-baseline') summary.warnings.push('升级前累计用量只能按最后记录日期归账，无法精确拆日。');
      }
      continue;
    }
    if (!hasTokens(normalizeTokens(job))) continue;
    const entries = sessionEntries.get(job.worker) || [];
    // Legacy Pi jobs: prefer actual timestamped session usage, never add both.
    if (entries.some(e => within(entryTime(e), job))) continue;
    const date = localDateString(job.startedAt || job.createdAt || job.finishedAt);
    if (!date) continue;
    const summary = ensureDateWorker(date, job.worker);
    addTokens(summary.job, job);
    summary.warnings.push('历史任务缺少用量流水：整笔仅归入开始日期，不重复计入其他日期；跨天分布未知。');
    summary.usageIncomplete = summary.usageIncomplete || ['failed', 'aborted', 'stale'].includes(job.status);
  }
  return { dates, warnings, knownSessionWorkers };
}

function getTokenIndex(workersDir) {
  const fingerprint = tokenSourceFingerprint(workersDir);
  const cached = tokenIndexCache.get(workersDir);
  if (cached?.fingerprint === fingerprint) return cached.index;
  const index = buildTokenIndex(workersDir);
  tokenIndexCache.set(workersDir, { fingerprint, index });
  return index;
}

function cloneTokens(tokens) {
  return { ...zeroTokens(), ...(tokens || {}) };
}

function cloneSummary(summary) {
  return {
    worker: summary.worker,
    accounted: summary.accounted, lastUsageAt: summary.lastUsageAt,
    live: Boolean(summary.live), usageIncomplete: Boolean(summary.usageIncomplete),
    session: cloneTokens(summary.session),
    job: cloneTokens(summary.job),
    reported: zeroTokens(),
    source: "none",
    warnings: [...(summary.warnings || [])],
  };
}

function buildReportFromIndex(index, { date, worker } = {}) {
  const reportDate = localDateString(date || new Date());
  const sourceMap = index.dates.get(reportDate) || new Map();
  const warnings = [...(index.warnings || [])];
  const reportMap = new Map();
  for (const name of index.knownSessionWorkers || []) {
    reportMap.set(name, createWorkerSummary(name));
  }
  for (const summary of sourceMap.values()) {
    reportMap.set(summary.worker, cloneSummary(summary));
  }
  const summaries = [...reportMap.values()];

  for (const summary of summaries) chooseReported(summary);
  let workers = sortWorkers(summaries);
  if (worker) workers = workers.filter((item) => item.worker === worker);

  const totals = zeroTokens();
  for (const summary of workers) {
    addTokens(totals, summary.reported);
  }

  return {
    date: reportDate,
    generatedAt: new Date().toISOString(),
    workers,
    totals,
    warnings,
  };
}

function chooseReported(summary) {
  if (summary.accounted) {
    summary.reported = zeroTokens();
    addTokens(summary.reported, summary.session); addTokens(summary.reported, summary.job);
    summary.source = hasTokens(summary.session) && hasTokens(summary.job) ? 'session+usage' : hasTokens(summary.session) ? 'session' : hasTokens(summary.job) ? 'usage' : 'none';
    if (summary.reported.cachedInputTokens > summary.reported.cacheReadTokens + summary.reported.cacheWriteTokens)
      summary.warnings.push('部分服务只报告缓存合计，无法进一步区分读取与写入；未将未知部分当作零。');
    if (summary.live) summary.warnings.push('执行中：仅包含服务已报告的用量。');
    if (summary.usageIncomplete) summary.warnings.push('用量可能不完整：任务异常退出或出现计数回退，已保留确认消耗。');
    return;
  }
  if (hasTokens(summary.session)) {
    summary.reported = { ...summary.session };
    summary.source = "session";
    if (hasTokens(summary.job)) {
      summary.warnings.push("同时存在 session/job token；已按 session 口径上报，避免重复相加。");
    }
    return;
  }
  if (hasTokens(summary.job)) {
    summary.reported = { ...summary.job };
    summary.source = "job";
    return;
  }
  summary.reported = zeroTokens();
  summary.source = "none";
}

function sortWorkers(workers) {
  return workers.sort((a, b) => {
    if (a.reported.totalWithCachedTokens !== b.reported.totalWithCachedTokens) return b.reported.totalWithCachedTokens - a.reported.totalWithCachedTokens;
    if (a.reported.totalTokens !== b.reported.totalTokens) return b.reported.totalTokens - a.reported.totalTokens;
    return a.worker.localeCompare(b.worker, "zh-Hans-CN");
  });
}

export function buildFactoryTokenReport({ workersDir, date, worker } = {}) {
  if (!workersDir) throw new Error("workersDir is required");
  return buildReportFromIndex(getTokenIndex(workersDir), { date, worker });
}

export function buildFactoryTokenTrend({ workersDir, days = 7, endDate = new Date() } = {}) {
  if (!workersDir) throw new Error("workersDir is required");
  const normalizedDays = Math.min(60, Math.max(1, Number(days) || 7));
  const index = getTokenIndex(workersDir);
  const dayList = [];
  const today = new Date(localDateString(endDate) + 'T00:00:00Z');
  for (let i = normalizedDays - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const dateStr = d.toISOString().slice(0, 10);
    const r = buildReportFromIndex(index, { date: dateStr });
    dayList.push({
      date: dateStr,
      totalTokens: r.totals.totalTokens,
      totalWithCachedTokens: r.totals.totalWithCachedTokens,
      inputTokens: r.totals.inputTokens,
      uncachedInputTokens: r.totals.uncachedInputTokens,
      outputTokens: r.totals.outputTokens,
      cachedInputTokens: r.totals.cachedInputTokens,
      cacheReadTokens: r.totals.cacheReadTokens,
      cacheWriteTokens: r.totals.cacheWriteTokens,
      reasoningOutputTokens: r.totals.reasoningOutputTokens,
    });
  }
  return {
    generatedAt: new Date().toISOString(),
    days: dayList,
    summary: {
      totalDays: dayList.length,
      totalWithCachedTokens: dayList.reduce((a, b) => a + (b.totalWithCachedTokens || 0), 0),
      avgWithCachedTokens: dayList.length
        ? Math.round(dayList.reduce((a, b) => a + (b.totalWithCachedTokens || 0), 0) / dayList.length)
        : 0,
    },
  };
}

function formatTokenCount(value) {
  const numberValue = Number(value || 0);
  if (!Number.isFinite(numberValue) || numberValue === 0) return "0";
  const sign = numberValue < 0 ? "-" : "";
  const absolute = Math.abs(numberValue);
  if (absolute >= 1_000_000) return `${sign}${(absolute / 1_000_000).toFixed(2)}M`;
  if (absolute >= 1_000) {
    const thousands = absolute / 1_000;
    return `${sign}${Number.isInteger(thousands) ? String(thousands) : thousands.toFixed(2)}K`;
  }
  return `${sign}${new Intl.NumberFormat("en-US").format(absolute)}`;
}

export function formatFactoryTokenReport(report) {
  const lines = [
    `# 工厂 Token 报告 — ${report.date}`,
    "",
    "| 员工 | 输入 Token（含缓存） | 非缓存输入 | 缓存输入 | 输出 Token | 推理输出（输出子集） | 总 Token | 数据来源 | 备注 |",
    "|---|---:|---:|---:|---:|---:|---:|---|---|",
  ];

  if (report.workers.length === 0) {
    lines.push("| — | 0 | 0 | 0 | 0 | 0 | 0 | none | 当日暂无 token 记录 |");
  } else {
    for (const worker of report.workers) {
      lines.push(
        `| ${worker.worker} | ${formatTokenCount(worker.reported.inputTokens)} | ${formatTokenCount(worker.reported.uncachedInputTokens)} | ${formatTokenCount(worker.reported.cachedInputTokens)} | ${formatTokenCount(worker.reported.outputTokens)} | ${formatTokenCount(worker.reported.reasoningOutputTokens)} | ${formatTokenCount(worker.reported.totalTokens)} | ${worker.source} | ${worker.warnings.join("<br>") || "—"} |`,
      );
    }
  }

  lines.push("");
  lines.push("## 合计");
  lines.push("");
  lines.push(`- 输入 Token（含缓存）：${formatTokenCount(report.totals.inputTokens)}`);
  lines.push(`- 非缓存输入 Token：${formatTokenCount(report.totals.uncachedInputTokens)}`);
  lines.push(`- 缓存输入 Token：${formatTokenCount(report.totals.cachedInputTokens)}`);
  lines.push(`- 输出 Token：${formatTokenCount(report.totals.outputTokens)}`);
  lines.push(`- 推理输出 Token：${formatTokenCount(report.totals.reasoningOutputTokens)}`);
  lines.push(`- 总 Token（输入含缓存且只计一次 + 输出）：${formatTokenCount(report.totals.totalTokens)}`);

  if (report.warnings.length > 0) {
    lines.push("");
    lines.push("## 数据警告");
    for (const warning of report.warnings) lines.push(`- ${warning}`);
  }

  return lines.join("\n");
}
