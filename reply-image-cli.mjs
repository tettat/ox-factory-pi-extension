#!/usr/bin/env node
// Local-only employee tool. Staging a picture cannot send a message, edit a
// job, or grant access. The owning job must include the receipt in its answer.
import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readJob } from "./jobs.mjs";
import { createTalkReplyImage, resolveTalkAttachmentIds, TALK_IMAGE_STORAGE_MAX_BYTES as MAX, TALK_IMAGE_MAX_COUNT } from "./talk-attachments.mjs";
import { replyImageLine, validReplyJobId } from "./reply-image-reference.mjs";

const mime = new Map(Object.entries({ ".png":"image/png", ".jpeg":"image/jpeg", ".jpg":"image/jpeg", ".webp":"image/webp", ".gif":"image/gif" }));

function active(dir, worker, id) {
  if (!validReplyJobId(id)) throw Error("无效的对话任务编号");
  const j = readJob(join(dir, id + ".json"));
  if (j.id !== id || j.worker !== worker || j.status !== "running" || j.kind !== "talk") throw Error("不是本员工正在执行的对话");
  return j;
}
function selectJob(dir, worker, jobId) {
  if (jobId) return active(dir, worker, jobId);
  const fragment = "-" + worker.replace(/[^A-Za-z0-9_-]+/g, "_") + "-";
  const candidates = [];
  // Older long-running turns also heartbeat: don't guess the most recent job
  // or deserialize many years of conversation history to find the active turn.
  const cutoff = Date.now() - 120000;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json") || !name.includes(fragment) || !validReplyJobId(name.slice(0,-5))) continue;
    const file = join(dir, name);
    if ((statSync(file, { throwIfNoEntry:false })?.mtimeMs || 0) < cutoff) continue;
    let j;
    try { j = readJob(file); } catch (e) { if (e.code === "ENOENT" || e.code === "ERR_JOB_CORRUPT") continue; throw e; }
    if (j.worker === worker && j.status === "running" && j.kind === "talk" && name === j.id + ".json") candidates.push(j);
  }
  if (candidates.length !== 1) throw Error("无法唯一确定本员工正在执行的对话；请用 --job 指定本次任务编号");
  return candidates[0];
}
function readLocalImage(file) {
  if (!file || /[\0-\x1f]/.test(file) || /^(?:[\\/]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(file)) throw Error("请选择本机的普通图片文件");
  const path = resolve(file), type = mime.get(extname(path).toLowerCase());
  if (!type || /^[\\/]{2}/.test(path) || (process.platform === "win32" && path.slice(2).includes(":")) ||
      !lstatSync(path).isFile()) throw Error("请选择 PNG、JPEG、WebP 或 GIF 普通文件");
  const fd = openSync(path, "r");
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size <= 0 || info.size > MAX) throw Error("回复图片不能为空，单张最多 50 MiB");
    const data = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, offset);
      if (!n) throw Error("源图片已变化，请重新选择");
      offset += n;
    }
    const after = fstatSync(fd);
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw Error("源图片已变化，请重试");
    return { data, originalName:basename(path), declaredMimeType:type, maxBytes:MAX };
  } finally { closeSync(fd); }
}
export function prepareReplyImage({ workersDir, worker, file, jobId }) {
  if (typeof worker !== "string" || !worker.trim()) throw Error("需要本员工姓名 --worker");
  const dir = join(workersDir, "jobs"), job = selectJob(dir, worker, jobId);
  const input = readLocalImage(file), sha = createHash("sha256").update(input.data).digest("hex");
  const slots = join(workersDir, "attachments", "reply-slots", job.id);
  mkdirSync(slots, {recursive:true, mode:0o700});
  // Six exclusive slots bound disk usage even with concurrent calls. A retry
  // of a completed preparation reuses the same immutable bytes and receipt.
  for (let i = 0; i < TALK_IMAGE_MAX_COUNT; i++) {
    const path = join(slots, String(i));
    let fd;
    try { fd = openSync(path, "wx", 0o600); } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const id = readFileSync(path, "utf8");
      if (id) {
        const [a] = resolveTalkAttachmentIds(workersDir, [id]);
        if (a.replyTo?.jobId === job.id && a.replyTo.worker === worker && a.sha256 === sha) return replyImageLine(a.id);
      }
      continue;
    }
    let saved = false;
    try {
      const a = createTalkReplyImage(workersDir, input, active(dir, worker, job.id));
      writeFileSync(fd, a.id); saved = true;
      return replyImageLine(a.id);
    } finally { closeSync(fd); if (!saved) unlinkSync(path); }
  }
  throw Error("每条回复最多附 6 张图片");
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values:v } = parseArgs({ options:Object.fromEntries(["workers-dir","worker","job","file"].map(k=>[k,{type:"string"}])) });
    console.log(prepareReplyImage({workersDir:resolve(v["workers-dir"] || ".pi/workers"), worker:v.worker, file:v.file, jobId:v.job}));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
