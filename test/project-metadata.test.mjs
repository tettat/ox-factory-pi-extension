import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getProject, setProjectApp, upsertProject } from "../projects.mjs";

test("project app registration, replacement, and removal survive replay", t => {
  const dir = mkdtempSync(join(tmpdir(), "ox-project-app-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  upsertProject(dir, { id: "example" });
  assert.throws(() => setProjectApp(dir, { project: "example", appId: "local" }));
  setProjectApp(dir, { project: "example", appId: "local", script: "serve.mjs" });
  setProjectApp(dir, { project: "example", appId: "local", script: "preview.mjs" });
  assert.deepEqual(getProject(dir, "example").apps.map(app => app.script), ["preview.mjs"]);
  setProjectApp(dir, { project: "example", appId: "local", remove: true });
  assert.deepEqual(getProject(dir, "example").apps, []);
});

test("project overview metadata rejects non-relative HTML paths and can be cleared", t => {
  const dir = mkdtempSync(join(tmpdir(), "ox-project-overview-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const id = "example";
  for (const entry of ["../index.html", "/index.html", "C:/index.html", "index.js"]) {
    assert.throws(() => upsertProject(dir, { id, overview: { entry } }));
  }
  upsertProject(dir, { id, overview: { entry: "demo/index.html", height: 2000 } });
  assert.deepEqual(getProject(dir, id).overview, { entry: "demo/index.html", title: getProject(dir, id).overview.title, height: 1400 });
  upsertProject(dir, { id, overview: null });
  assert.equal(getProject(dir, id).overview, null);
});
