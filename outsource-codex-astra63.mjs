import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import accounts from "./codex-account-route.cjs";
import { outsourceAccount, outsourceCliHome, verifyOutsourceAccount } from "./outsource-codex-account.mjs";

export const ASTRA63_RUNTIME = "factory-astra63-exec";
const model = "gpt-6.3-astra";
const levels = new Set(["low", "medium", "high", "xhigh", "max"]);
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
// Opt-in for observed benchmark sessions. Emit tool metadata only (no tool
// outputs or reasoning text); exec --json can send both a start and a finish.
export function emitAstra63Audit(event, audit, emit) {
  const it = event.item;
  if (!audit || !it || !["item.started","item.updated","item.completed"].includes(event.type)) return;
  if (["agent_message","reasoning","todo_list","plan","error","context_compaction"].includes(it.type)) return;
  if (it.id && audit.seen.has(it.id)) return;
  if (it.id) audit.seen.add(it.id);
  if (it.type === "command_execution") {
    emit({type:"tool_start",name:"bash",args:{command:typeof it.command==="string"?it.command:"",
      cwd:it.cwd || audit.cwd},cwdSource:it.cwd?"native_item":"session_default",itemId:it.id});
  } else {
    // Unknown or non-shell tools are evidence for the game's normal review path.
    emit({type:"tool_start",name:"native:"+String(it.type || "unknown"),args:{},itemId:it.id});
  }
}
export function consumeAstra63Event(result, event, emit) {
  if (event.type === "item.completed" && event.item?.type === "agent_message") {
    const text = String(event.item.text || "");
    if (event.item.phase === "final_answer") result.final = text;
    if (text) { result.output += (result.output ? "\n\n" : "") + text; emit({type:"text",text}); }
  } else if (event.type === "turn.completed") {
    const u = event.usage || {};
    result.turns++;
    result.inputTokens += count(u.input_tokens);
    result.cachedInputTokens += Math.min(count(u.input_tokens), count(u.cached_input_tokens));
    result.outputTokens += count(u.output_tokens);
    result.reasoningOutputTokens += count(u.reasoning_output_tokens);
    result.cacheWriteTokens += count(u.cache_write_input_tokens);
    result.totalTokens = result.inputTokens + result.outputTokens;
    const {inputTokens,cachedInputTokens,outputTokens,reasoningOutputTokens,cacheWriteTokens,totalTokens}=result;
    emit({type:"usage",model,inputTokens,cachedInputTokens,outputTokens,reasoningOutputTokens,cacheWriteTokens,totalTokens,tokenUsageSchema:"codex-inclusive-v1"});
  } else if (event.type === "turn.failed" || event.type === "error") {
    const message = event.error?.message ?? event.message;
    if (typeof message === "string") result.errorMessage = message.slice(0,800);
  }
}

// The isolated CLI does not use the employee gateway. Check the actual
// CLI login before handing it any task text. Never inspect login files.
async function cliIdentity({exe, env, loginArgs, cwd, signal}) {
  const probe = spawn(exe, [...loginArgs, "app-server", "--listen", "stdio://"], {
    env, cwd, windowsHide:true, stdio:["pipe","pipe","ignore"],
  });
  const stop = () => { probe.stdin.end(); probe.kill(); };
  const timer = setTimeout(stop, 30000);
  signal?.addEventListener("abort", stop, {once:true});
  try {
    const lines = createInterface({input:probe.stdout, crlfDelay:Infinity});
    probe.on("error", () => lines.close());
    probe.stdin.on("error", () => lines.close());
    const send = msg => probe.stdin.write(JSON.stringify(msg) + "\n");
    send({id:1,method:"initialize",params:{clientInfo:{name:"ox_outsource",version:"1"}}});
    for await (const line of lines) {
      const msg = JSON.parse(line);
      if (msg.error) break;
      if (msg.id === 1) {
        send({method:"initialized"});
        send({id:2,method:"account/read",params:{refreshToken:false}});
      } else if (msg.id === 2) {
        return accounts.identityKey(msg.result?.account);
      }
    }
  } catch {
    // Keep raw provider responses out of the run log.
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    stop();
  }
  throw Error("无法核验外包 Codex 登录，任务未发送");
}

export async function prepareAstra63Cli({workersDir, profile, cwd, signal, dir}, onEvent) {
  const account = outsourceAccount(workersDir, profile);
  const exe = join(homedir(),"Tools","ox-factory","codex-runtime-0.177.3","bin","codex.exe");
  const loginArgs = account && account.target !== "factory" ? ["-c",'cli_auth_credentials_store="file"'] : [];
  const env = {...process.env,CODEX_HOME:outsourceCliHome(account),CODEX_SQLITE_HOME:join(dir,"state")};
  // Never switch this subscription route to an API-key provider.
  delete env.OPENAI_API_KEY; delete env.CODEX_API_KEY;
  if (account) {
    const probeState = join(dir, "login-check");
    mkdirSync(probeState);
    const identity = await cliIdentity({exe, env:{...env,CODEX_SQLITE_HOME:probeState}, loginArgs, cwd, signal});
    verifyOutsourceAccount(account, identity, onEvent);
  }
  return {exe, env, loginArgs};
}

export async function runAstra63Cli({ profile, task, cwd, signal, systemPrompt, workersDir }, onEvent) {
  const result = {model, output:"", exitCode:1, turns:0, inputTokens:0, cachedInputTokens:0, outputTokens:0,
    reasoningOutputTokens:0, cacheWriteTokens:0, totalTokens:0};
  let dir, child, abort;
  try {
    if (process.platform !== "win32" || profile.model !== model || !levels.has(profile.thinking) || profile.codexServerUrl)
      throw Error("Invalid isolated Astra 6.3 runtime profile");
    if (signal?.aborted) throw Error("Cancelled");
    dir = mkdtempSync(join(tmpdir(),"ox-astra63-outsource-"));
    mkdirSync(join(dir,"state"));
    const sandbox = ["read-only","workspace-write","danger-full-access"].includes(profile.codexSandbox) ? profile.codexSandbox : "workspace-write";
    const {exe, env, loginArgs} = await prepareAstra63Cli({workersDir, profile, cwd, signal, dir}, onEvent);
    if (signal?.aborted) throw Error("Cancelled");
    child = spawn(exe,[...loginArgs,"exec","--ephemeral","--sandbox",sandbox,"--skip-git-repo-check","--json","--model",model,
      "-c",`model_reasoning_effort="${profile.thinking}"`,"-"],{env,cwd:cwd||process.cwd(),windowsHide:true,stdio:["pipe","pipe","pipe"]});
    abort=()=>child.kill();
    signal?.addEventListener("abort",abort,{once:true});
    if(signal?.aborted)abort();
    let stderr="";
    child.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-2500);});
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    const audit=process.env.OX_ASTRA63_GAME_AUDIT==="1"?{cwd:cwd||process.cwd(),seen:new Set()}:null;
    lines.on("line",line=>{let event;try{event=JSON.parse(line);}catch{return;}
      emitAstra63Audit(event,audit,onEvent);consumeAstra63Event(result,event,onEvent);});
    child.stdin.on("error",()=>{});
    const status=new Promise((resolve,reject)=>{child.once("error",reject);child.once("close",resolve);});
    child.stdin.end(String(systemPrompt||"")+"\n\nTask:\n"+String(task||""));
    const code=await status;
    if(code!==0||!result.turns||signal?.aborted){
      throw Error(result.errorMessage||(signal?.aborted?"Cancelled":stderr.replace(/(?:Bearer\s+|(?:api[_ -]?key|token)\s*[:=]\s*)[A-Za-z0-9._-]+/gi,"[redacted]").trim().slice(-500))||"Astra CLI did not complete a turn");
    }
    result.exitCode=0;delete result.errorMessage;
    result.output=result.final||result.output;delete result.final;
  } catch(e) {
    result.stopReason=signal?.aborted?"cancelled":"error";
    result.errorMessage=String(e?.message||e).slice(0,800);
    result.stderr=result.errorMessage;
    onEvent({type:"error",message:result.errorMessage});
  } finally {
    if(abort)signal?.removeEventListener("abort",abort);
    if(dir)try{rmSync(dir,{recursive:true,force:true,maxRetries:3});}catch{}
  }
  onEvent({type:"done",...result,text:result.output});
  return result;
}
