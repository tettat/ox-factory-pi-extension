#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

function resolveFramework64Dir() {
  const windir = process.env.WINDIR || process.env.SystemRoot || "C:\\Windows";
  return path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319");
}

function buildNativeImage(options = {}) {
  const projectRoot = options.projectRoot || path.resolve(__dirname, "..");
  const fwDir = resolveFramework64Dir();
  const cscPath = path.join(fwDir, "csc.exe");
  const wpfDir = path.join(fwDir, "WPF");

  const presentationCore = path.join(wpfDir, "PresentationCore.dll");
  const windowsBase = path.join(wpfDir, "WindowsBase.dll");
  const systemXaml = path.join(fwDir, "System.Xaml.dll");
  const sourceFile = path.join(projectRoot, "native-image", "Preview.cs");
  const outputDir = path.join(projectRoot, "build", "native");
  const outputExe = path.join(outputDir, "OxImagePreview.exe");

  for (const requiredFile of [cscPath, presentationCore, windowsBase, systemXaml, sourceFile]) {
    if (!fs.existsSync(requiredFile)) {
      throw new Error(`Required build dependency not found: ${requiredFile}`);
    }
  }

  fs.mkdirSync(outputDir, { recursive: true });

  const cscArgs = [
    "/nologo",
    "/target:exe",
    "/optimize+",
    "/platform:x64",
    `/out:${outputExe}`,
    `/reference:${presentationCore}`,
    `/reference:${windowsBase}`,
    `/reference:${systemXaml}`,
    sourceFile,
  ];

  const result = spawnSync(cscPath, cscArgs, {
    cwd: projectRoot,
    encoding: "utf8",
    windowsHide: true,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    const details = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`csc.exe compilation failed (exit ${result.status}):\n${details}`);
  }

  if (!fs.existsSync(outputExe)) {
    throw new Error(`Compilation succeeded but output binary is missing: ${outputExe}`);
  }

  return {
    outputExe,
    cscPath,
    stdout: (result.stdout || "").trim(),
  };
}

if (require.main === module) {
  try {
    const res = buildNativeImage();
    console.log(`[build-native-image] Built ${res.outputExe}`);
  } catch (err) {
    console.error(`[build-native-image] ERROR: ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = {
  buildNativeImage,
  resolveFramework64Dir,
};
