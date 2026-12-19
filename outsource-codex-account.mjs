import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import accounts from "./codex-account-route.cjs";

const require = createRequire(import.meta.url);
// Existing catalog entries use this literal endpoint, not a named account.
const factoryUrl = "ws://127.0.0.1:48183";

// Read once at admission, not when queuing the task. selected.json is the
// new-chat preference, not the desktop's scoped, verified factory switch.
export function outsourceAccount(workersDir, profile, appData = process.env.APPDATA) {
  if (!appData && process.platform === "win32") appData = join(homedir(), "AppData", "Roaming");
  if (!workersDir || !appData || profile.codexFollowFactory === false) return null;
  if (profile.codexServerUrl && profile.codexServerUrl !== factoryUrl) return null;
  if (profile.codexServerUrl && !profile.codexFollowFactory &&
      profile.name !== `codex-${profile.model}-${profile.thinking}`) return null;
  const file = join(appData, "OxFactoryDesktopPreview", "workspace-v1", "desktop.sqlite");
  let db;
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null; // installations without the desktop
    if (!stat.isFile()) throw Error();
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA busy_timeout=1500");
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='codex_factory_policy'").get()) return null;
    const path = resolve(realpathSync(workersDir));
    const scope = createHash("sha256").update(process.platform === "win32" ? path.toLowerCase() : path).digest("hex");
    const row = db.prepare("SELECT target,principal FROM codex_factory_policy WHERE slot=1 AND scope=?").get(scope);
    if (!row) return null;
    if (!/^[a-f0-9]{64}$/.test(row.principal) || typeof row.target !== "string") throw Error();
    if (row.target !== "factory") accounts.alias("codex-account:" + row.target);
    return row;
  } catch {
    throw Error("无法确认全厂 Codex 账号，外包未启动，不会回退到其他账号");
  } finally {
    db?.close();
  }
}

export function outsourceCliHome(account, home = homedir()) {
  if (!account || account.target === "factory") return join(home, ".ox-factory-codex");
  try {
    const dir = accounts.folder(account.target, home);
    const file = join(dir, "profile.json");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 2048) throw Error();
    const profile = JSON.parse(readFileSync(file, "utf8"));
    const location = join(dir, "home");
    if (profile.id !== account.target || profile.external || !lstatSync(location).isDirectory() ||
        relative(location, realpathSync(location))) throw Error();
    return location;
  } catch {
    throw Error("全厂 Codex 账号未注册或登录目录不可用，外包未启动");
  }
}

export function verifyOutsourceAccount(account, identity, onEvent) {
  if (!account) return;
  if (identity !== account.principal) throw Error("外包登录与全厂 Codex 账号不一致，任务未发送");
  // Only record the public alias, never the login, principal or gateway data.
  onEvent({ type: "codex_account", name: account.target });
}
