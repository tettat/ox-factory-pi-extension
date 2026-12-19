import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import cp from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import accounts from "../codex-account-route.cjs";
import { CodexAppServerClient } from "../codex-backend.mjs";
import { normalizeOutsourceProfile } from "../outsource-agents.mjs";
import { outsourceAccount, outsourceCliHome } from "../outsource-codex-account.mjs";
import { runOutsourceCodexStreaming } from "../outsource-runner.mjs";

const legacy = {backend:"codex",name:"codex-gpt-6.2-astra-high",model:"gpt-6.2-astra",thinking:"high",codexServerUrl:"ws://127.0.0.1:48183"};
const astra = {backend:"codex",name:"codex-gpt-6.3-astra-high",model:"gpt-6.3-astra",thinking:"high",codexRuntime:"factory-astra63-exec"};
const login = {type:"chatgpt",accountId:"fixture"};
const principal = accounts.identityKey(login);

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(os.tmpdir(),"ox-outsource-policy-")));
  const old = process.env.APPDATA;
  process.env.APPDATA = root;
  const workersDir = join(root,"workers");
  const dir = join(root,"OxFactoryDesktopPreview","workspace-v1");
  const named = join(root,".ox-factory-codex-accounts","second");
  mkdirSync(workersDir);
  mkdirSync(dir,{recursive:true});
  mkdirSync(join(named,"home"),{recursive:true});
  writeFileSync(join(named,"profile.json"),JSON.stringify({id:"second"}));
  const db = new DatabaseSync(join(dir,"desktop.sqlite"));
  t.after(()=>{
    db.close();
    if (old === undefined) delete process.env.APPDATA; else process.env.APPDATA = old;
    t.mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(root,{recursive:true,force:true,maxRetries:3});
  });
  const scope = createHash("sha256").update(process.platform==="win32"?workersDir.toLowerCase():workersDir).digest("hex");
  db.exec("CREATE TABLE codex_factory_policy(slot INTEGER PRIMARY KEY,scope TEXT,target TEXT,principal TEXT)");
  const select = target => db.prepare("INSERT OR REPLACE INTO codex_factory_policy VALUES(1,?,?,?)").run(scope,target,principal);
  select("second");
  return {root,workersDir,named,select};
}

test("factory policy is scoped, reread at admission and never overrides pins", t=>{
  const {root,workersDir,named,select} = fixture(t);
  const read = profile => outsourceAccount(workersDir,profile);
  assert.equal(read(legacy).target,"second");
  assert.equal(outsourceCliHome(read(astra),root),join(named,"home"));
  assert.equal(outsourceAccount(root,astra),null);
  assert.equal(read(normalizeOutsourceProfile({...astra,codexFollowFactory:false})),null);
  assert.equal(read({...legacy,codexServerUrl:"codex-account:explicit"}),null);
  assert.equal(read({...legacy,codexServerUrl:"ws://127.0.0.1:1234"}),null);
  assert.equal(read({...legacy,name:"custom"}),null);
  writeFileSync(join(named,"profile.json"),JSON.stringify({id:"second",external:root}));
  assert.throws(()=>outsourceCliHome(read(astra),root),/未注册/);
  select("factory");
  assert.equal(outsourceCliHome(read(astra),root),join(root,".ox-factory-codex"));
  assert.equal(read(legacy).target,"factory");
  select("../unsafe");
  assert.throws(()=>read(astra),/不会回退/);
});

test("gateway checks the factory principal before thread creation; no retries on mismatch",async t=>{
  const {workersDir,select} = fixture(t);
  const calls = [];
  let identity = principal;
  t.mock.method(globalThis,"fetch",async()=>({ok:true}));
  t.mock.method(CodexAppServerClient.prototype,"connect",async function(){
    calls.push(this.url);
    if(this.url.startsWith("codex-account:")) this.accountIdentity=identity;
  });
  t.mock.method(CodexAppServerClient.prototype,"initialize",async()=>{});
  t.mock.method(CodexAppServerClient.prototype,"request",async function(method,args){
    calls.push(method);
    if(method==="account/read") return {account:login};
    if(method==="thread/start" && args.ephemeral) throw Error("probe only");
    throw Error("unexpected request");
  });
  const run = ()=>runOutsourceCodexStreaming({profile:legacy,workersDir},e=>{
    if(e.type==="codex_account") calls.push(e.name);
  });
  await run();
  assert.deepEqual(calls.splice(0),["codex-account:second","second","thread/start"]);
  identity = "0".repeat(64);
  assert.match((await run()).errorMessage,/不一致/);
  assert.deepEqual(calls.splice(0),["codex-account:second"]);
  select("factory");
  await run();
  assert.deepEqual(calls,[legacy.codexServerUrl,"account/read","factory","thread/start"]);
});

test("isolated exec uses the verified home, retains ephemeral mode and sends nothing on mismatch",
  {skip:process.platform!=="win32"},async t=>{
  const {root,workersDir,named} = fixture(t);
  let current = login;
  const launches = [];
  t.mock.method(os,"homedir",()=>root);
  t.mock.method(cp,"spawn",(_exe,args,{env})=>{
    const child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>child.stdout.end()});
    launches.push({args,home:env.CODEX_HOME,db:env.CODEX_SQLITE_HOME,api:!!(env.OPENAI_API_KEY||env.CODEX_API_KEY)});
    if(args.includes("app-server")){
      child.stdin.on("data",chunk=>{
        const {id}=JSON.parse(chunk);
        if(id) queueMicrotask(()=>child.stdout.write(JSON.stringify({id,result:id===2?{account:current}:{}})+"\n"));
      });
    } else {
      child.stdin.on("finish",()=>{
        child.stdout.end('{"type":"turn.completed"}\n');
        child.emit("close",0);
      });
    }
    return child;
  });
  syncBuiltinESMExports();
  const run = ()=>runOutsourceCodexStreaming({workersDir,profile:astra,task:"fixture"});
  assert.equal((await run()).exitCode,0);
  assert.equal(launches.length,2);
  assert.ok(launches.every(x=>x.home===join(named,"home")&&!x.api&&x.args.includes('cli_auth_credentials_store="file"')));
  assert.ok(launches[1].args.includes("exec")&&launches[1].args.includes("--ephemeral"));
  assert.notEqual(launches[0].db,launches[1].db);
  current={...login,accountId:"wrong"};
  assert.match((await run()).errorMessage,/不一致/);
  assert.equal(launches.length,3);
  assert.ok(launches[2].args.includes("app-server"));
});
