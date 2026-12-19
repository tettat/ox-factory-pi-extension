import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  buildColabManifest,
  createWorkspaceArchive,
  executeAction,
  loadJobSpec,
  parseAccelerator,
  parseMemory,
  parseSessionsOutput,
  parseUsageOutput,
  safeExtractTarGz,
  safeRelPath,
  sanitizeText,
} from "../connector-colab.mjs";
import { normalizeConnector } from "../device-connectors.mjs";

test("parses accelerators, memory shapes, usage and sessions safely", () => {
  assert.deepEqual(parseAccelerator("cpu"), { kind: "cpu", label: "CPU", flags: [] });
  assert.deepEqual(parseAccelerator("a100"), { kind: "gpu", label: "A100", flags: ["--gpu", "A100"] });
  assert.deepEqual(parseAccelerator("v6e1"), { kind: "tpu", label: "V6E1", flags: ["--tpu", "V6E1"] });
  assert.throws(() => parseAccelerator("rtx9090"), /INVALID_ACCELERATOR/);

  assert.deepEqual(parseMemory("standard"), { memory: "standard", flags: [] });
  assert.deepEqual(parseMemory("high"), { memory: "high", flags: ["--high-mem"] });
  assert.throws(() => parseMemory("ultra"), /INVALID_MEMORY_SHAPE/);

  assert.deepEqual(
    parseUsageOutput("\u001b[32mCurrent balance: 2421.73 compute units\u001b[0m\nUsage rate: 1.50/hr\nActive assignments: 1\n"),
    { balanceUnits: 2421.73, usageRatePerHr: 1.5, activeAssignments: 1 }
  );
  assert.throws(() => parseUsageOutput("unexpected"), /CLI_OUTPUT_SCHEMA/);

  assert.deepEqual(parseSessionsOutput("[colab] No active sessions found on server.\n"), {
    activeCount: 0,
    lines: [],
  });
  const redacted = sanitizeText("Bearer abc.def-123 ya29.secret_tok user@example.com");
  assert.ok(!redacted.includes("abc.def-123"));
  assert.ok(!redacted.includes("secret_tok"));
  assert.ok(!redacted.includes("user@example.com"));
});

test("rejects traversal, absolute paths, and sensitive filenames in workspace", () => {
  const dir = mkdtempSync(join(tmpdir(), "ox-colab-ws-"));
  try {
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "ok.py"), "print(1)\n");
    assert.equal(safeRelPath(dir, "scripts/ok.py", { requireExt: ".py" }).posixRel, "scripts/ok.py");
    for (const bad of ["../outside.py", "/etc/passwd", "C:\\Windows\\win.ini", ".env", "kaggle.json", "my_token.txt"]) {
      assert.throws(() => safeRelPath(dir, bad));
    }
    assert.throws(() => safeRelPath(dir, "scripts/ok.py", { requireExt: ".txt" }), /INVALID_FILE_EXTENSION/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspace archive excludes secrets/data and extracts safely", () => {
  const dir = mkdtempSync(join(tmpdir(), "ox-colab-tar-"));
  const ws = join(dir, "ws");
  const out = join(dir, "extracted");
  try {
    mkdirSync(join(ws, "scripts"), { recursive: true });
    mkdirSync(join(ws, "data"), { recursive: true });
    writeFileSync(join(ws, "scripts", "train.py"), "print('hi')\n");
    writeFileSync(join(ws, "data", "train.csv"), "id,text\n1,a\n");
    writeFileSync(join(ws, ".env"), "SECRET=123\n");
    writeFileSync(join(ws, "kaggle.json"), '{"key":"secret"}\n');

    const archive = join(dir, "ws.tar.gz");
    const info = createWorkspaceArchive(ws, archive);
    assert.equal(info.fileCount, 1);
    const entries = safeExtractTarGz(archive, out);
    assert.deepEqual(entries, ["scripts/train.py"]);
    assert.equal(readFileSync(join(out, "scripts", "train.py"), "utf8"), "print('hi')\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadJobSpec validates colab-jobs.json and buildColabManifest normalizes cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "ox-colab-job-"));
  try {
    mkdirSync(join(dir, "configs"), { recursive: true });
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "smoke.py"), "print('ok')\n");
    writeFileSync(
      join(dir, "configs", "colab-jobs.json"),
      JSON.stringify({
        version: 1,
        jobs: {
          smoke: {
            script: "scripts/smoke.py",
            args: ["--flag"],
            accelerator: "t4",
            memory: "high",
            execTimeoutSec: 120,
          },
        },
      })
    );
    const spec = loadJobSpec(dir, "smoke");
    assert.equal(spec.script.posixRel, "scripts/smoke.py");
    assert.equal(spec.accelerator.label, "T4");
    assert.equal(spec.memory.memory, "high");
    assert.throws(() => loadJobSpec(dir, "missing"), /UNKNOWN_JOB/);

    const manifest = normalizeConnector(buildColabManifest(resolve("connector-colab.mjs")));
    assert.equal(manifest.id, "colab");
    assert.equal(manifest.actions.length, 15);
    assert.ok(manifest.actions.every((a) => a.launch.env.length === 0));
    assert.equal(manifest.actions.find((a) => a.id === "run-job").timeoutMs, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("end-to-end mocked run-job always stops session on failure and extracts bundle on success", () => {
  const dir = mkdtempSync(join(tmpdir(), "ox-colab-e2e-"));
  const ws = join(dir, "ws");
  const stateHome = join(dir, "state");
  const fakeOutStage = join(dir, "remote-out-stage");
  try {
    mkdirSync(join(ws, "configs"), { recursive: true });
    mkdirSync(join(ws, "scripts"), { recursive: true });
    mkdirSync(stateHome, { recursive: true });
    mkdirSync(join(fakeOutStage, "out"), { recursive: true });
    writeFileSync(join(ws, "scripts", "fail.py"), "raise SystemExit(3)\n");
    writeFileSync(join(ws, "scripts", "ok.py"), "print('done')\n");
    writeFileSync(join(fakeOutStage, "out", "env_check.json"), '{"cuda":true}\n');
    const prebuiltBundle = join(dir, "fake-bundle.tar.gz");
    createWorkspaceArchive(fakeOutStage, prebuiltBundle);

    writeFileSync(
      join(ws, "configs", "colab-jobs.json"),
      JSON.stringify({
        version: 1,
        jobs: {
          failjob: {
            script: "scripts/fail.py",
            accelerator: "cpu",
            syncWorkspace: false,
            downloadOut: false,
            execTimeoutSec: 30,
          },
          okjob: {
            script: "scripts/ok.py",
            accelerator: "t4",
            memory: "high",
            syncWorkspace: true,
            downloadOut: true,
            execTimeoutSec: 30,
          },
        },
      })
    );

    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        version: 1,
        executable: process.execPath,
        stateHome,
        workspaces: { demo: ws },
      })
    );
    // Reject non-colab executable when allowCustomExecutable is false (production default)
    assert.throws(() => executeAction("version", [], { configPath: cfgPath }), /OPERATOR_SETUP_REQUIRED/);

    // Failure path: remote exit code 3 must STILL invoke `stop` in finally!
    const failCalls = [];
    const mockFailInvoke = (_cfg, args, opts = {}) => {
      failCalls.push(args[0]);
      if (args[0] === "new") return { exitCode: 0, seconds: 0.1, combined: "Session READY\n" };
      if (args[0] === "upload") return { exitCode: 0, seconds: 0.1, combined: "Uploaded\n" };
      if (args[0] === "exec") {
        if (opts.stdin?.includes("OX_MKDIR_OK")) return { exitCode: 0, seconds: 0.1, combined: "OX_MKDIR_OK\n" };
        return { exitCode: 0, seconds: 0.2, combined: "OX_REMOTE_EXIT_CODE=3\n" };
      }
      if (args[0] === "stop") return { exitCode: 0, seconds: 0.1, combined: "Stopped\n" };
      throw new Error("unexpected " + args.join(" "));
    };
    let caught = null;
    try {
      executeAction("run-job", ["demo", "failjob"], {
        configPath: cfgPath,
        allowCustomExecutable: true,
        invokeImpl: mockFailInvoke,
      });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught && caught.message === "REMOTE_JOB_FAILED");
    assert.equal(caught.summary.teardownConfirmed, true);
    assert.equal(caught.summary.remoteExitCode, 3);
    assert.equal(failCalls.at(-1), "stop");

    // Success path: sync -> exec -> download -> extract -> stop
    const okCalls = [];
    const mockOkInvoke = (_cfg, args, opts = {}) => {
      okCalls.push(args);
      if (args[0] === "new") return { exitCode: 0, seconds: 0.2, combined: "Session READY\n" };
      if (args[0] === "upload") return { exitCode: 0, seconds: 0.1, combined: "Uploaded\n" };
      if (args[0] === "exec") {
        if (opts.stdin?.includes("OX_MKDIR_OK")) return { exitCode: 0, seconds: 0.05, combined: "OX_MKDIR_OK\n" };
        if (opts.stdin?.includes("OX_UNTAR_OK")) return { exitCode: 0, seconds: 0.05, combined: "OX_UNTAR_OK\n" };
        return { exitCode: 0, seconds: 0.3, combined: "OX_REMOTE_EXIT_CODE=0\nOX_BUNDLE_BYTES=128\n" };
      }
      if (args[0] === "download") {
        const dest = args[4];
        writeFileSync(dest, readFileSync(prebuiltBundle));
        return { exitCode: 0, seconds: 0.1, combined: "Downloaded\n" };
      }
      if (args[0] === "stop") return { exitCode: 0, seconds: 0.1, combined: "Stopped\n" };
      throw new Error("unexpected " + args.join(" "));
    };
    const res = executeAction("run-job", ["demo", "okjob"], {
      configPath: cfgPath,
      allowCustomExecutable: true,
      invokeImpl: mockOkInvoke,
    });
    assert.equal(res.ok, true);
    assert.equal(res.teardownConfirmed, true);
    assert.equal(res.accelerator, "T4");
    assert.equal(res.memory, "high");
    assert.ok(res.bundleSha256 && res.bundleSha256.length === 64);
    assert.ok(okCalls.some((c) => c[0] === "new" && c.includes("--gpu") && c.includes("T4") && c.includes("--high-mem")));
    assert.equal(okCalls.at(-1)[0], "stop");
    assert.ok(readFileSync(join(res.receiptPath, "..", "out", "env_check.json"), "utf8").includes('"cuda":true'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
