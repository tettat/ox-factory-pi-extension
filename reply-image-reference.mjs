// The printable receipt is a normal local dashboard image. On mobile it becomes
// a native attachment only when its original, completed talk job returns it.
import { join } from "node:path";
import { readJob } from "./jobs.mjs";

const prefix = "![回复图片](/api/talk-attachments/";
const linePattern = /^!\[回复图片\]\(\/api\/talk-attachments\/(timg_[a-z0-9]+_[a-f0-9]{16})\/content\)[ \t]*$/;
export const validReplyJobId = id => typeof id === "string" && /^[0-9]{14}-[A-Za-z0-9_-]+-[a-z0-9]{1,12}$/.test(id) && id.length < 220;
export const replyImageLine = id => `${prefix}${id}/content)`;

// Never interpret user input, paths, URLs, quoted Markdown or fenced examples.
// The CLI prints exactly one standalone receipt line per explicitly selected file.
export function replyImageLines(value, remove) {
  if (typeof value !== "string" || !value.includes(prefix)) return { text: value || "", ids: [] };
  const kept = [], ids = new Set();
  let fence = "";
  for (const line of value.split(/\r?\n/)) {
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = "";
    }
    const id = !fence && linePattern.exec(line)?.[1];
    if (id) {
      if (ids.size < 6) ids.add(id);
      if (remove?.has(id)) continue;
    }
    kept.push(line);
  }
  return { text: remove ? kept.join("\n").trim() : value, ids: [...ids] };
}

export function replyOwnerJob(workersDir, m) {
  const owner = m?.replyTo;
  if (!owner?.worker || !validReplyJobId(owner.jobId) || m.requestId !== `reply:${owner.jobId}`) return null;
  const job = readJob(join(workersDir, "jobs", owner.jobId + ".json"));
  return job.id === owner.jobId && job.worker === owner.worker && job.kind === "talk" ? job : null;
}
export function replyReturned(job, id) {
  return job?.status === "done" && job.kind === "talk" && replyImageLines(job.fullOutput).ids.includes(id);
}
export function isReturnedReplyImage(workersDir, worker, m) {
  if (!worker || m?.replyTo?.worker !== worker) return false;
  try { return replyReturned(replyOwnerJob(workersDir, m), m.id); } catch { return false; }
}
