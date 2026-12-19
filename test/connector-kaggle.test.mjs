import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildKaggleManifest, executeAction, safeSubdir, sanitizeText } from "../connector-kaggle.mjs";
import { normalizeConnector } from "../device-connectors.mjs";

test("sanitizes tokens/keys/emails and rejects traversal", () => {
  const red = sanitizeText('KGAT_abcdef12345 Bearer tok999 {"key":"mysecret"} user@test.com');
  assert.ok(!red.includes("abcdef12345"));
  assert.ok(!red.includes("tok999"));
  assert.ok(!red.includes("mysecret"));
  assert.ok(!red.includes("user@test.com"));

  const dir = mkdtempSync(join(tmpdir(), "ox-kaggle-path-"));
  try {
    assert.ok(safeSubdir(dir, "name-that-llm").endsWith("name-that-llm"));
    assert.throws(() => safeSubdir(dir, "../escape"));
    assert.throws(() => safeSubdir(dir, "a/b"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("manifest normalizes cleanly with 15 actions and KAGGLE_API_TOKEN env only", () => {
  const manifest = normalizeConnector(buildKaggleManifest(resolve("connector-kaggle.mjs")));
  assert.equal(manifest.id, "kaggle");
  assert.equal(manifest.actions.length, 15);
  assert.ok(manifest.actions.every((a) => a.launch.env.length === 1 && a.launch.env[0] === "KAGGLE_API_TOKEN"));
  assert.equal(manifest.actions.find((a) => a.id === "download-data").timeoutMs, 600000);
});

test("mocked actions enforce executable guard, private dataset push, and code competition submit", () => {
  const dir = mkdtempSync(join(tmpdir(), "ox-kaggle-e2e-"));
  const ws = join(dir, "ws");
  const cfgPath = join(dir, "config.json");
  try {
    mkdirSync(join(ws, "artifacts", "datasets", "weights-v1"), { recursive: true });
    mkdirSync(join(ws, "notebooks", "infer-v1"), { recursive: true });
    writeFileSync(join(ws, "artifacts", "datasets", "weights-v1", "dataset-metadata.json"), '{"title":"w"}\n');
    writeFileSync(join(ws, "notebooks", "infer-v1", "kernel-metadata.json"), '{"id":"u/k"}\n');
    writeFileSync(
      cfgPath,
      JSON.stringify({
        version: 1,
        executable: process.execPath,
        workspaces: { "name-that-llm": ws },
      })
    );

    assert.throws(() => executeAction("version", [], { configPath: cfgPath }), /OPERATOR_SETUP_REQUIRED/);

    const calls = [];
    const mockInvoke = (_cfg, args) => {
      calls.push(args);
      if (args[0] === "--version") return { exitCode: 0, seconds: 0.1, stdout: "Kaggle CLI 2.2.5\n", combined: "Kaggle CLI 2.2.5\n" };
      if (args[0] === "quota") return { exitCode: 0, seconds: 0.2, stdout: '{"gpuQuota":30}\n', combined: '{"gpuQuota":30}\n' };
      if (args[0] === "datasets") return { exitCode: 0, seconds: 0.5, stdout: "Created\n", combined: "Created\n" };
      if (args[0] === "kernels") return { exitCode: 0, seconds: 0.4, stdout: "Kernel version 3 pushed\n", combined: "Kernel version 3 pushed\n" };
      if (args[0] === "competitions" && args[1] === "submit") {
        return { exitCode: 0, seconds: 0.3, stdout: "Successfully submitted\n", combined: "Successfully submitted\n" };
      }
      throw new Error("unexpected " + args.join(" "));
    };

    const opts = { configPath: cfgPath, allowCustomExecutable: true, invokeImpl: mockInvoke, homeDir: dir };
    const ver = executeAction("version", [], opts);
    assert.equal(ver.cliVersion, "2.2.5");
    assert.deepEqual(ver.workspaces, ["name-that-llm"]);

    const auth = executeAction("auth-check", [], opts);
    assert.equal(auth.authenticated, true);
    assert.deepEqual(auth.quota, { gpuQuota: 30 });

    const ds = executeAction("dataset-push", ["name-that-llm", "weights-v1", "create", "v1"], opts);
    assert.equal(ds.privateDefault, true);
    assert.ok(!calls.at(-1).includes("--public"));

    const kp = executeAction("kernel-push", ["name-that-llm", "infer-v1"], opts);
    assert.equal(kp.ok, true);

    const sub = executeAction("submit-kernel", ["name-that-llm", "tettat", "infer-v1", "3", "submission.parquet", "exp01"], opts);
    assert.equal(sub.ok, true);
    assert.ok(calls.at(-1).includes("-k") && calls.at(-1).includes("tettat/infer-v1") && calls.at(-1).includes("-v") && calls.at(-1).includes("3"));

    // Unauthenticated error maps cleanly to KAGGLE_AUTH_REQUIRED
    assert.throws(
      () =>
        executeAction("auth-check", [], {
          ...opts,
          invokeImpl: () => ({ exitCode: 1, seconds: 0.1, stdout: "", combined: "401 Unauthorized: please run kaggle auth login" }),
        }),
      /KAGGLE_AUTH_REQUIRED/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
