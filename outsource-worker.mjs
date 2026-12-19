#!/usr/bin/env node
import { constants as osConstants, setPriority } from "node:os";
import { runExistingOutsourceRunJob } from "./outsource-dispatcher.mjs";

function arg(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return "";
  return process.argv[index + 1] || "";
}

const workersDir = arg("--workers-dir");
const runId = arg("--run-id");
const jobId = arg("--job-id");

if (!workersDir || !runId) {
  console.error("Usage: node outsource-worker.mjs --workers-dir DIR --run-id RUN_ID [--job-id JOB_ID]");
  process.exit(2);
}

// Keep detached compute behind the factory control plane.
if (process.platform === "win32") { try { setPriority(0, osConstants.priority.PRIORITY_BELOW_NORMAL); } catch { /* scheduling hint, not startup requirement */ } }

try {
  const result = await runExistingOutsourceRunJob({ workersDir, runId, jobId });
  process.exit(result?.exitCode ? 1 : 0);
} catch (error) {
  console.error(error?.stack || error?.message || String(error));
  process.exit(1);
}
