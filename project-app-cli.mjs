#!/usr/bin/env node
import { resolve } from "node:path";
import { setProjectApp } from "./projects.mjs";

const args = process.argv.slice(2);
const arg = (name) => {
  const idx = args.indexOf(name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : "";
};

if (args.includes("--help") || args.includes("-h")) {
  console.log(
    "用法: node factory-extension/project-app-cli.mjs --project <项目ID或名称> --script <脚本路径> [--url http://127.0.0.1:PORT/] [--label 名称] [--cwd 目录] [--note 说明] [--id 入口ID] [--remove] [--workers-dir DIR]"
  );
  process.exit(0);
}

try {
  const workersDir = resolve(arg("--workers-dir") || ".pi/workers");
  const project = arg("--project");
  if (!project) throw new Error("必须指定 --project");
  const remove = args.includes("--remove");
  const updated = setProjectApp(workersDir, {
    project,
    appId: arg("--id") || undefined,
    label: arg("--label") || undefined,
    script: arg("--script") || undefined,
    url: arg("--url") || undefined,
    cwd: arg("--cwd") || undefined,
    note: arg("--note") || undefined,
    remove,
  });
  console.log(JSON.stringify({ ok: true, project: updated.id, apps: updated.apps || [] }, null, 2));
} catch (error) {
  console.error(error?.message || String(error));
  process.exitCode = 1;
}
