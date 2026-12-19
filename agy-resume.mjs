import { mkdirSync, openSync, readSync, closeSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const validAgyConversation = id => typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
const pathKey = path => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
export const sameAgyCwd = (a, b) => Boolean(a && b && pathKey(a) === pathKey(b));

// Older workers did not persist the ID. Verify the root conversation and its
// first prompt in the read-only local native database, never trust a bare ID.
export async function verifyLegacyAgyBinding({ id, cwd, task, home = join(homedir(), ".gemini", "antigravity-cli") }) {
  if (!validAgyConversation(id) || !String(task).trim()) throw Error("Invalid legacy agy binding");
  const { DatabaseSync } = await import("node:sqlite");
  const summaries = new DatabaseSync(join(home, "conversation_summaries.db"), { readOnly: true });
  try {
    const row = summaries.prepare("SELECT workspace_uris, parent_conversation_id, not_fully_idle FROM conversation_summaries WHERE conversation_id=?").get(id);
    const uris = row && JSON.parse(row.workspace_uris);
    if (!row || row.parent_conversation_id || row.not_fully_idle || !Array.isArray(uris) || uris.length !== 1 ||
        !sameAgyCwd(fileURLToPath(uris[0]), cwd)) throw Error("Legacy agy session is active or not bound to this workspace");
  } finally { summaries.close(); }
  const trajectory = new DatabaseSync(join(home, "conversations", id + ".db"), { readOnly: true });
  try {
    const first = trajectory.prepare("SELECT step_type, step_payload FROM steps WHERE idx=0").get();
    if (first?.step_type !== 14 || !Buffer.from(first.step_payload || []).includes(Buffer.from(String(task)))) {
      throw Error("Legacy agy session does not contain the original task");
    }
  } finally { trajectory.close(); }
}

export function readAgyInitPrefix(eventFile) {
  const fd = openSync(eventFile, "r");
  try {
    const buf = Buffer.alloc(64 * 1024);
    for (const line of buf.subarray(0, readSync(fd, buf)).toString("utf8").split("\n")) {
      try { const event = JSON.parse(line); if (event.type === "agy_init") return event; } catch {}
    }
    return null;
  } finally { closeSync(fd); }
}

// Hold from dispatch to terminal completion, including time waiting for a slot.
// If a process dies without finishing, leave the reservation for operator review.
export function agyResumeLeasePath(workersDir, id) {
  if (!validAgyConversation(id)) throw Error("Invalid agy conversation ID");
  return join(workersDir, ".agy-resume", id);
}
export function acquireAgyResumeLease(workersDir, id) {
  const dir = agyResumeLeasePath(workersDir, id);
  mkdirSync(join(workersDir, ".agy-resume"), { recursive: true });
  try { mkdirSync(dir); }
  catch (error) { if (error.code === "EEXIST") throw Error("This agy conversation already has a resume reservation"); throw error; }
}
export function releaseAgyResumeLease(workersDir, id) {
  rmdirSync(agyResumeLeasePath(workersDir, id));
}
