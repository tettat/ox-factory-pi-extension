import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, accessSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, isAbsolute, join } from "node:path";

const idPattern = /^[a-z][a-z0-9-]{0,47}$/;
const safe = (v, len) => typeof v === "string" && v.length > 0 && v.length <= len && !/[\u0000-\u001f\u007f]/.test(v);
const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);
const digest = x => createHash("sha256").update(x).digest("hex");
const root = dir => join(dir, "connectors");
function fail(message) { throw new Error(message); }
function idCheck(id) { if (!idPattern.test(id || "")) fail("Invalid connector/action ID"); return id; }
function read(path) {
  const stat = lstatSync(path, {throwIfNoEntry:false});
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 65536) fail("Invalid connector file");
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}
function atomic(path, value) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try { writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", {mode:0o600, flag:"wx"}); renameSync(tmp, path); }
  finally { rmSync(tmp, {force:true}); }
}

export function normalizeConnector(input) {
  if (!isObj(input) || input.version !== 1) fail("Expected connector manifest version 1");
  const id = idCheck(input.id);
  const {name, description, setup} = input;
  if (!safe(name, 120) || !safe(description, 420) || !safe(setup, 1000)) fail("Invalid connector display metadata");
  if (!Array.isArray(input.actions) || input.actions.length > 24) fail("Invalid connector actions");
  const actions = input.actions.map(a => {
    if (!isObj(a)) fail("Invalid connector action");
    idCheck(a.id);
    if (!safe(a.label, 120) || !safe(a.description, 420)) fail("Invalid action display metadata");
    const launch = a.launch;
    if (!isObj(launch) || !["node", "native"].includes(launch.kind) || !safe(launch.path, 2000) ||
        !isAbsolute(launch.path) || !Array.isArray(launch.args) || launch.args.length > 32 ||
        launch.args.some(v => !safe(v, 2048))) fail("An action requires an absolute reviewed launcher and fixed arguments");
    if (launch.kind === "node" ? !/\.[cm]?js$/i.test(launch.path) :
        (process.platform === "win32" && !/\.exe$/i.test(launch.path)) ||
        /^(?:cmd|command|powershell|pwsh|bash|dash|sh|zsh|fish|node|python\d*|perl|ruby|wmic|mshta|wscript|cscript|rundll32)(?:\.exe)?$/i.test(basename(launch.path))) {
      fail("Shells, interpreters and Windows command shims are not native connector launchers");
    }
    if (launch.cwd != null && (!safe(launch.cwd, 2000) || !isAbsolute(launch.cwd))) fail("Working directory must be absolute");
    const params = a.params ?? {};
    if (!isObj(params) || Object.keys(params).length > 8) fail("Invalid action parameters");
    const normalizedParams = {};
    for (const [key, spec] of Object.entries(params)) {
      idCheck(key);
      if (!isObj(spec) || !["slug", "positive-int"].includes(spec.type)) fail("Unsupported parameter type");
      if (!launch.args.includes("{" + key + "}")) fail("Unused action parameter");
      normalizedParams[key] = {type:spec.type};
    }
    for (const token of launch.args) {
      if (/[{}]/.test(token) && (!/^\{[a-z][a-z0-9-]*\}$/.test(token) || !Object.hasOwn(normalizedParams, token.slice(1, -1)))) fail("Parameter placeholders must be entire arguments");
    }
    const env = launch.env ?? [];
    if (!Array.isArray(env) || env.length > 12 || env.some(k => typeof k !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/.test(k) ||
         /^(NODE_|PYTHON|LD_|DYLD_|BASH_ENV|ENV$|PATH$|COMSPEC$)/.test(k))) fail("Invalid credential environment allowlist");
    let timeoutMs;
    if (a.timeoutMs != null) {
      if (!Number.isSafeInteger(a.timeoutMs) || (a.timeoutMs !== 0 && (a.timeoutMs < 1000 || a.timeoutMs > 86400000))) fail("Invalid action timeout");
      timeoutMs = a.timeoutMs;
    }
    return {id:a.id,label:a.label,description:a.description,params:normalizedParams,
      ...(timeoutMs !== undefined ? {timeoutMs} : {}),
      launch:{kind:launch.kind,path:launch.path,args:launch.args,cwd:launch.cwd || null,env:[...new Set(env)]}};
  });
  if (new Set(actions.map(a => a.id)).size !== actions.length) fail("Duplicate action IDs");
  return {version:1,id,name,description,setup,actions};
}

function config(dir, id) {
  idCheck(id);
  const dirpath = root(dir);
  const entry = read(join(dirpath,id+".json"));
  const approval = read(join(dirpath,id+".approval.json"));
  if (!entry) return null;
  const manifest = normalizeConnector(entry);
  if (manifest.id !== id) fail("Manifest/file ID mismatch");
  return {manifest,sha256:digest(JSON.stringify(manifest)),approval};
}
function installed(a) {
  try {
    const f = lstatSync(a.launch.path);
    if (!f.isFile()) return false;
    if (a.launch.cwd && !lstatSync(a.launch.cwd).isDirectory()) return false;
    if (a.launch.kind === "native" && process.platform !== "win32") accessSync(a.launch.path,constants.X_OK);
    return true;
  } catch {return false;}
}
function state(c) {
  if (c.approval?.enabled === false) return "disabled";
  if (c.approval?.enabled !== true || c.approval.sha256 !== c.sha256) return "draft";
  if (!c.manifest.actions.length || c.manifest.actions.some(a=>!installed(a))) return "needs-setup";
  return "ready";
}

export function proposeConnector(dir, input) {
  const m=normalizeConnector(input);
  mkdirSync(root(dir),{recursive:true});
  atomic(join(root(dir), m.id + ".json"),m);
  return {id:m.id,sha256:digest(JSON.stringify(m)),state:state(config(dir,m.id))};
}
export function inspectConnector(dir, id) {
  const c = config(dir,id);
  if (!c) fail("Connector not registered");
  return {manifest:c.manifest,sha256:c.sha256,state:state(c)};
}
export function setConnectorEnabled(dir, id, enabled, expectedSha256) {
  const c=config(dir,id);
  if (!c) fail("Connector not registered");
  if (enabled && expectedSha256 !== c.sha256) fail("Review this exact manifest with inspect, then pass its SHA-256");
  atomic(join(root(dir), id+".approval.json"),{enabled:Boolean(enabled),sha256:c.sha256});
  return {id,state:state(config(dir,id))};
}
export function listDeviceConnectors(dir) {
  let files=[];
  try { files=readdirSync(root(dir)); } catch(e) {if(e.code!=="ENOENT")throw e;}
  const seen=files.filter(x=>/^[a-z][a-z0-9-]{0,47}\.json$/.test(x)).sort().slice(0,500);
  const connectors=[];
  for (const file of seen) {
    const id=basename(file,".json");
    try {
      const c=config(dir,id), m=c.manifest;
      connectors.push({id,name:m.name,description:m.description,setup:m.setup,state:state(c),
        actions:m.actions.map(({id,label,description,params})=>({id,label,description,params}))});
    } catch { connectors.push({id,name:id,description:"配置无效",setup:"请在本机检查清单。",state:"disabled",actions:[]}); }
  }
  return {deviceId:"device-"+digest(hostname()).slice(0,12),connectors};
}

const OS_ENV=/^(?:PATH|PATHEXT|HOME|USERPROFILE|USERNAME|USER|APPDATA|LOCALAPPDATA|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|SYSTEMDRIVE|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|COMSPEC|LANG|LC_[A-Z_]+|(?:HTTP|HTTPS|ALL|NO)_PROXY|SSL_CERT_(?:FILE|DIR)|NODE_EXTRA_CA_CERTS|XDG_(?:CONFIG|DATA|CACHE)_HOME)$/i;
export async function runConnector(dir, id, actionId, values = {}, {signal,timeoutMs}={}) {
  if (!isObj(values)) fail("Action arguments must be a JSON object");
  const c=config(dir,id);
  if (!c || state(c)!=="ready") fail("Connector has not been approved or is not configured on this device");
  const a=c.manifest.actions.find(x=>x.id===actionId);
  if (!a) fail("Unknown connector action");
  const keys=Object.keys(a.params);
  if (Object.keys(values).length!==keys.length || keys.some(k=>!Object.hasOwn(values,k))) fail("Unexpected or missing action arguments");
  for (const k of keys) {
    const v=values[k];
    if (a.params[k].type==="slug" ? typeof v!=="string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(v) :
        !Number.isSafeInteger(v) || v<1 || v>1000000) fail("Invalid action argument: "+k);
  }
  const l=a.launch;
  const args=l.args.map(x=>x.startsWith("{")?String(values[x.slice(1,-1)]):x);
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>OS_ENV.test(k)||l.env.includes(k)));
  signal?.throwIfAborted();
  return await new Promise((ok,bad) => {
    const proc=spawn(l.kind==="node"?process.execPath:l.path,l.kind==="node"?[l.path,...args]:args,{
      cwd:l.cwd || root(dir),env,shell:false,windowsHide:true,stdio:["ignore","pipe","pipe"]
    });
    const chunks=[]; let bytes=0, failure;
    const halt=reason=>{failure ||= reason; proc.kill("SIGKILL");};
    const abort=()=>halt("Connector operation cancelled");
    const effectiveTimeout = timeoutMs ?? a.timeoutMs ?? 20000;
    const timer = effectiveTimeout > 0 ? setTimeout(()=>halt("Connector operation timed out"),effectiveTimeout) : null;
    signal?.addEventListener("abort",abort,{once:true});
    if(signal?.aborted)abort();
    proc.stdout.on("data",v=>{bytes+=v.length;if(bytes>256*1024)halt("Connector output exceeded limit");else chunks.push(v);});
    proc.stderr.on("data",v=>{bytes+=v.length;if(bytes>256*1024)halt("Connector output exceeded limit");});
    proc.on("error",()=>{failure ||= "Could not launch connector operation";});
    proc.on("close",code=>{
      if (timer) clearTimeout(timer);signal?.removeEventListener("abort",abort);
      if(failure||code!==0)bad(new Error(failure || "Connector command failed (exit "+code+"); check its native login or configuration."));
      else ok(Buffer.concat(chunks).toString("utf8").trimEnd());
    });
  });
}
