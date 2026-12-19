#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CodexAppServerClient, getCodexServerUrl } from "./codex-backend.mjs";
import { planOutsourceJobRecovery } from "./jobs.mjs";

import {
  formatOutsourceProfiles,
  formatOutsourceRuns,
  getOutsourceProfile,
  getOutsourceRun,
  listOutsourceProfiles,
  listOutsourceRuns,
  waitForOutsourceRuns,
} from "./outsource-agents.mjs";
import {
  normalizeOutsourceWait,
  prepareAgyOutsourceResume,
  renderOutsourceResult,
  renderOutsourceWaitResult,
  startOutsourceRunJob,
} from "./outsource-dispatcher.mjs";

function arg(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return "";
  return process.argv[index + 1] || "";
}

function flag(name) {
  return process.argv.includes(name);
}

function usage() {
  return [
    "Usage:",
    "  node .pi/extensions/ox-factory/outsource-cli.mjs profiles [--workers-dir DIR]",
    "  node .pi/extensions/ox-factory/outsource-cli.mjs run --from 员工 --profile 外包 --task 任务 [--project 项目] [--cwd DIR] [--group-id ID] [--wait|--background] [--workers-dir DIR]",
    "  node .pi/extensions/ox-factory/outsource-cli.mjs run --from 员工 --profile 外包 --task-file /tmp/task.md [--wait] [--workers-dir DIR]",
    "  AGY resume: run --from 原发起者 --profile 原外包 --resume-run-id ID [--resume-conversation-id UUID (legacy)] --task 续跑说明",
    "  node .pi/extensions/ox-factory/outsource-cli.mjs status [--run-id ID] [--group-id ID] [--profile 外包] [--status queued|running|done|failed|cancelled] [--workers-dir DIR]",
    "  node .pi/extensions/ox-factory/outsource-cli.mjs wait --run-id ID|--group-id ID [--timeout-ms MS] [--workers-dir DIR]",
    "",
    "备注：默认不设置墙钟超时；只有显式传 --timeout-ms 时才会超时返回。",
    "  node .pi/extensions/ox-factory/outsource-cli.mjs result --run-id ID [--wait] [--verbose] [--workers-dir DIR]",
    "  node .pi/extensions/ox-factory/outsource-cli.mjs interrupt --from 员工 --run-id ID [--workers-dir DIR]",
    "  node .pi/extensions/ox-factory/outsource-cli.mjs recover-job --run-id ID --workers-dir DIR [--dry-run] (read-only plan; no apply)",
    "",
    "说明：外包 agent 是白纸临时进程，不复用员工身份、记忆或 session。请把背景、文件路径、验收标准写进 task。",
  ].join("\n");
}

function readTask() {
  const file = arg("--task-file");
  if (file) return readFileSync(file, "utf8");
  return arg("--task") || arg("--content");
}

const command = process.argv[2] || "";
if (!command || flag("--help") || flag("-h")) {
  console.log(usage());
  process.exit(command ? 0 : 1);
}

const workersDir = arg("--workers-dir") || join(process.cwd(), ".pi", "workers");

try {
  if (command === "recover-job") {
    const seen = new Set();
    for (let index = 3; index < process.argv.length; index++) {
      const option = process.argv[index];
      if (!["--run-id", "--workers-dir", "--dry-run"].includes(option) || seen.has(option)) {
        throw new Error(`recover-job is read-only; unsupported/duplicate option: ${option}`);
      }
      seen.add(option);
      if (option !== "--dry-run" && (!process.argv[++index] || process.argv[index].startsWith("--"))) {
        throw new Error(`recover-job requires a value for ${option}`);
      }
    }
    if (!arg("--workers-dir") || !arg("--run-id")) throw new Error("recover-job requires explicit --workers-dir and --run-id");
    console.log(JSON.stringify(planOutsourceJobRecovery(arg("--workers-dir"), { runId: arg("--run-id") }), null, 2));
    process.exit(0);
  }

  if (command === "profiles" || command === "list-profiles") {
    console.log(formatOutsourceProfiles(listOutsourceProfiles(workersDir)));
    process.exit(0);
  }

  if (command === "run") {
    const profileName = arg("--profile");
    const profile = getOutsourceProfile(workersDir, profileName);
    if (!profile) throw new Error(`未找到外包 profile: ${profileName || "(empty)"}`);
    const task = readTask();
    if (!String(task || "").trim()) throw new Error("task 不能为空，请传 --task 或 --task-file");
    const resumeRunId = arg("--resume-run-id");
    const conversationId = arg("--resume-conversation-id");
    if (flag("--resume-run-id") && (!resumeRunId || resumeRunId.startsWith("--"))) throw Error("Missing --resume-run-id value");
    if (flag("--resume-conversation-id") && (!resumeRunId || !conversationId || conversationId.startsWith("--"))) throw Error("--resume-conversation-id requires a value and --resume-run-id");
    const requestedBy = arg("--from") || arg("--requested-by");
    const resume = resumeRunId ? await prepareAgyOutsourceResume({ workersDir, runId: resumeRunId,
      profile, conversationId, requestedBy, project: arg("--project"), cwd: arg("--cwd"),
    }) : {};
    const shouldWait = normalizeOutsourceWait({
      wait: flag("--wait") ? true : undefined,
      background: flag("--background") ? true : undefined,
    }, profile);
    const { run, job, promise } = startOutsourceRunJob({
      workersDir,
      profile,
      task,
      project: arg("--project") || "outsource",
      cwd: arg("--cwd") || process.cwd(),
      requestedBy: requestedBy || "员工",
      groupId: arg("--group-id"),
      ...resume,
      wait: shouldWait,
      background: !shouldWait,
      detached: !shouldWait,
    });
    if (!shouldWait) {
      console.log(`started ${run.id} job=${job.id} profile=${profile.name}`);
      process.exit(0);
    }
    await promise;
    const waited = await waitForOutsourceRuns(workersDir, {
      runId: run.id,
      mode: "all",
      timeoutMs: Number(arg("--timeout-ms")) || profile.timeoutMs || 0,
    });
    console.log(renderOutsourceWaitResult(waited));
    process.exit(waited.status === "timeout" ? 3 : 0);
  }

  if (command === "status") {
    const runs = listOutsourceRuns(workersDir, {
      includeEvents: false,
      runId: arg("--run-id"),
      groupId: arg("--group-id"),
      profile: arg("--profile"),
      status: arg("--status"),
      limit: Number(arg("--limit")) || 20,
    }).reverse();
    console.log(formatOutsourceRuns(runs));
    process.exit(0);
  }

  if (command === "wait") {
    const waited = await waitForOutsourceRuns(workersDir, {
      runId: arg("--run-id"),
      groupId: arg("--group-id"),
      mode: arg("--mode") || "all",
      timeoutMs: Number(arg("--timeout-ms")) || 0,
      pollIntervalMs: Number(arg("--poll-ms")) || 500,
    });
    console.log(renderOutsourceWaitResult(waited));
    process.exit(waited.status === "timeout" ? 3 : 0);
  }

  if (command === "result") {
    const runId = arg("--run-id");
    if (!runId) throw new Error("run-id 不能为空");
    if (flag("--wait")) {
      await waitForOutsourceRuns(workersDir, {
        runId,
        mode: "all",
        timeoutMs: Number(arg("--timeout-ms")) || 0,
      });
    }
    console.log(renderOutsourceResult(getOutsourceRun(workersDir, runId), flag("--verbose")));
    process.exit(0);
  }

  if (command === "interrupt") {
    const run = getOutsourceRun(workersDir, arg("--run-id"));
    if (!run) throw new Error("未找到外包 run");
    if (!arg("--from") || arg("--from") !== run.requestedBy) {
      throw new Error("只能中断自己发起的外包 run");
    }
    if (["done", "failed", "cancelled", "aborted", "stale"].includes(run.status)) {
      console.log(`already terminal ${run.id}`);
      process.exit(0);
    }
    if (run.profileSnapshot?.backend !== "codex") throw new Error("interrupt 目前仅支持 Codex 外包");
    const file = join(workersDir, "events", `${run.jobId}.jsonl`);
    const events = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    }) : [];
    const active = events.filter((e) => e.type === "codex_turn" || e.type === "usage").reverse()
      .find((e) => e.threadId && e.turnId);
    if (!active) throw new Error("尚未获得活动 turn ID，请稍后重试");
    const client = new CodexAppServerClient(getCodexServerUrl(run.profileSnapshot));
    try {
      await client.connect();
      await client.initialize();
      await client.request("turn/interrupt", { threadId: active.threadId, turnId: active.turnId }, 10000);
      // The running dispatcher owns lifecycle/usage persistence. Do not forge a
      // terminal state here: interruption acknowledgement is not completion.
      console.log(`interrupt requested ${run.id}`);
    } finally { client.close(); }
    process.exit(0);
  }

  console.error(`unknown command: ${command}`);
  console.error(usage());
  process.exit(1);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
