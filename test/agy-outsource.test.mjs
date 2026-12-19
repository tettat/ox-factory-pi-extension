import { spawn } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute, relative } from "node:path";
import { listAgyGeminiProfiles, listAgyOutsourceProfiles, normalizeAgyUsage, runAgyOutsource } from "../agy-backend.mjs";
import { normalizeOutsourceProfile } from "../outsource-agents.mjs";
import { startOutsourceRunJob, prepareAgyOutsourceResume } from "../outsource-dispatcher.mjs";
import { acquireAgyResumeLease, releaseAgyResumeLease } from "../agy-resume.mjs";

test("agy headless permission denial is not a successful blank reply", async () => {
  const model = "gemini-4-neon-medium";
  const result = await runAgyOutsource({profile:{model,thinking:"medium"},task:"test",spawnImpl:(_cmd,_args,opts)=>{
    const rows = [{event:"init",conversation_id:"test",init:{model}}, {event:"result",result:{conversation_id:"test",status:"SUCCESS",response:""}}];
    return spawn(process.execPath, ["-e", `process.stdin.resume();process.stdin.on("end",()=>{for (const e of ${JSON.stringify(rows)}) console.log(JSON.stringify(e)); console.error('a tool required permission that headless mode cannot prompt for, so it was auto-denied.');});`],opts);
  }});
  assert.equal(result.stopReason,"error");
  assert.notEqual(result.exitCode,0);
  assert.match(result.errorMessage,/工具审批/);
});

test("agy imports only advertised Neon and Carbon variants", () => {
  const rows = listAgyGeminiProfiles("gemini-4-neon-xhigh\tNeon\r\ngemini-4-carbon-low\tCarbon\r\ngemini-4-carbon-low Duplicate\ngemini-4-argon-high");
  assert.deepEqual(rows.map(p => p.name), ["agy-gemini-4-neon-xhigh", "agy-gemini-4-carbon-low"]);
  assert.equal(normalizeOutsourceProfile({ ...rows[0], backend: "agy" }).backend, "agy");
  assert.equal(normalizeAgyUsage({input_tokens: 278, output_tokens: 4, cache_read_tokens: 30214, total_tokens: 282}).totalTokens, 30496);
});

test("Helium is available only for outsourcing with its four advertised efforts", () => {
  const efforts = ["low", "medium", "high", "xhigh"];
  const models = efforts.map(effort => "gemini-helium-" + effort);
  const catalog = [...models, "gemini-helium-max", "gemini-helium"].join("\n");
  assert.deepEqual(listAgyGeminiProfiles(catalog), []);
  assert.deepEqual(listAgyOutsourceProfiles(catalog), models.map((model, i) => ({
    model, family: "helium", thinking: efforts[i], name: "agy-" + model,
  })));
});

test("extra AGY families are available to outsourcing with exact effort and no Orchestrator effort", async () => {
  const rows=listAgyOutsourceProfiles([
    "gemini-4-argon-high", "gemini-4-hydrogen-xhigh", "gemini-3.8-flash-medium",
    "gemini-pro-orchestrator-neon", "gemini-pro-orchestrator", "gemini-pro-orchestrator-argon",
    "gemini-4-argon-xhigh", "gemini-3.8-flash-xhigh", "gemini-pro-orchestrator-carbon",
    "gemini-pro-orchestrator-neon",
  ].join("\n"));
  assert.deepEqual(rows.map(x=>[x.family,x.thinking]),[
    ["argon","high"],["hydrogen","xhigh"],["flash","medium"],
    ["orchestrator",""],["orchestrator",""],["orchestrator",""],
  ]);
  await assert.rejects(runAgyOutsource({profile:{...rows[3],thinking:"high"},task:"test"}),/binding/);
  const [,,,{model}]=rows;
  const result=await runAgyOutsource({
    profile:rows[3], task:"test",
    spawnImpl:(_cmd,args,opts)=>{
      assert.equal(args[args.indexOf("--model")+1],model);
      assert.ok(!args.includes("--effort"));
      const events=[{event:"init",conversation_id:"probe",init:{model}},
        {event:"result",result:{status:"SUCCESS",conversation_id:"probe",response:"OK"}}];
      return spawn(process.execPath,["-e",`process.stdin.resume();process.stdin.on("end",()=>{for(const e of ${JSON.stringify(events)})console.log(JSON.stringify(e))})`],opts);
    },
  });
  assert.equal(result.output,"OK");
});

test("detached outsource persists absolute paths before changing cwd", () => {
  const dir = mkdtempSync(join(tmpdir(), "ox-agy-test-"));
  try {
    const profile = normalizeOutsourceProfile({ backend: "agy", model: "gemini-4-neon-low", thinking: "low", name: "agy-test" });
    const { job } = startOutsourceRunJob({ workersDir: relative(process.cwd(), dir), profile, task: "test",
      cwd: ".", detached: true, spawnDetached: opts => {
        assert.equal(opts.workersDir, dir);
        assert.ok(isAbsolute(opts.run.cwd));
        return { pid: process.pid };
      } });
    assert.ok(isAbsolute(job.jobFile));
    assert.ok(isAbsolute(job.eventFile));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const modelMatches of [true, false]) {
  test("agy stream " + (modelMatches ? "isolates replies and records one usage snapshot" : "fails closed on a model mismatch"), async () => {
    const model = "gemini-4-neon-medium";
    const events = [
      { event: "init", conversation_id: "a", init: {model: modelMatches ? model : "other"} },
      { event: "step_update", step_update: { conversation_id: "child", step_type: "agent_response", text_delta: "hidden" } },
      { event: "step_update", step_update: { conversation_id: "a", step_type: "agent_response", text_delta: "你好", usage: {input_tokens: 10} } },
      { event: "result", result: { conversation_id: "a", status: "SUCCESS", response: "你好", num_turns: 1, usage: {input_tokens: 10, output_tokens: 2, total_tokens: 12} } },
    ];
    const seen = [];
    const result = await runAgyOutsource({profile: {model, thinking: "medium"}, task: "你好", spawnImpl: (_command, args, opts) => {
      assert.equal(args[args.indexOf("--model") + 1], model);
      assert.equal(args.includes("--continue"), false);
      assert.equal(args[args.indexOf("--print-timeout")+1], "0");
      assert.ok(args.includes("--dangerously-skip-permissions"));
      assert.ok(!args.includes("--settings"));
      return spawn(process.execPath, ["-e", `let data="";process.stdin.setEncoding("utf8");process.stdin.on("data",x=>data+=x);process.stdin.on("end",()=>{if(JSON.parse(data).message.content!=="你好")process.exit(2);for(const e of ${JSON.stringify(events)})console.log(JSON.stringify(e));});`], opts);
    }}, event => seen.push(event));
    if (!modelMatches) { assert.notEqual(result.exitCode, 0); assert.equal(seen.length, 0); return; }
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, "你好");
    assert.deepEqual(seen.map(e => e.type), ["agy_init", "text", "usage"]);
    assert.equal(result.totalTokens, 12);
  });
}

const id = "579c822a-5b3d-4b3e-8456-91c25ae0c911";
test("resume validates cwd/ID before publishing init and bills only the new segment", async () => {
  const cwd = process.cwd();
  const model = "gemini-4-neon-medium";
  for (const confirmed of [true, false]) {
    const events = [
      {event:"init", conversation_id:id, init:{model,cwd:confirmed ? cwd : tmpdir()}},
      {event:"step_update", step_update:{conversation_id:id, step_index:8, state:"DONE", step_type:"agent_response", text_delta:"OLD", usage:{input_tokens:500}}},
      {event:"step_update", step_update:{conversation_id:id, step_index:9, state:"DONE", step_type:"user_input"}},
      {event:"step_update", step_update:{conversation_id:id, step_index:10, state:"DONE", step_type:"agent_response", text_delta:"NEW", usage:{input_tokens:14,output_tokens:1}}},
      {event:"result",result:{status:"SUCCESS",conversation_id:id,response:"NEW",num_turns:10,usage:{input_tokens:514,output_tokens:9,total_tokens:523}}},
    ];
    const seen = [];
    const result = await runAgyOutsource({ profile:{model,thinking:"medium"}, cwd, task:"continue", agyResume:{conversationId:id},
      spawnImpl: (_, args, opts) => {
        assert.equal(args[args.indexOf("--conversation")+1], id);
        assert.equal(args[args.indexOf("--print-timeout")+1], "0");
        assert.ok(args.includes("--dangerously-skip-permissions"));
        return spawn(process.execPath, ["-e", `process.stdin.resume();process.stdin.on('end',()=>{for(const item of ${JSON.stringify(events)})console.log(JSON.stringify(item));});`], opts);
      }}, e=>seen.push(e));
    if (!confirmed) {
      assert.notEqual(result.exitCode,0);
      assert.deepEqual(seen,[]);
    } else {
      assert.equal(result.exitCode,0);
      assert.equal(result.totalTokens,15);
      assert.equal(result.turns,1);
      assert.equal(seen[0].conversationId,id);
      assert.equal(seen[0].resumed,true);
      assert.deepEqual(seen.filter(e=>e.type==="text").map(e=>e.text),["NEW"]);
    }
  }
});

test("explicit game audit retains its command allowlist rather than auto-approving tools", async () => {
  const model = "gemini-4-neon-medium";
  const result = await runAgyOutsource({profile:{model,thinking:"medium"},task:"test",benchmarkAudit:true,
    spawnImpl: (_, args, opts) => {
      assert.ok(!args.includes("--dangerously-skip-permissions"));
      assert.equal(args[args.indexOf("--print-timeout")+1], "0");
      assert.match(JSON.parse(args[args.indexOf("--settings")+1]).permissions.allow[0], /^command\(regex:\^node play/);
      const rows = [{event:"init",conversation_id:id,init:{model}},
        {event:"result",result:{conversation_id:id,status:"SUCCESS",response:"test"}}];
      return spawn(process.execPath, ["-e", `for (const row of ${JSON.stringify(rows)}) console.log(JSON.stringify(row));`],opts);
    }});
  assert.equal(result.exitCode,0);
});

test("resume binds a finished source to its requester, working directory and profile", async () => {
  const dir = mkdtempSync(join(tmpdir(),"ox-agy-resume-test-"));
  try {
    const model="gemini-4-neon-medium";
    const profile=normalizeOutsourceProfile({backend:"agy",model,thinking:"medium",name:"agy-test"});
    const source=startOutsourceRunJob({workersDir:dir,profile,cwd:dir,requestedBy:"owner",project:"game",task:"original",
      runner:(_, emit)=>{
        emit({type:"agy_init",conversationId:id,model,cwd:dir,benchmarkAudit:true});
        return {exitCode:1,model,errorMessage:"EOF"};
      }});
    await source.promise;
    const args={workersDir:dir,runId:source.run.id,requestedBy:"owner",profile};
    const prepared=await prepareAgyOutsourceResume(args);
    assert.equal(prepared.agyResume.conversationId,id);
    assert.equal(prepared.agyResume.benchmarkAudit,true);
    assert.equal(prepared.groupId,source.run.groupId);
    await assert.rejects(prepareAgyOutsourceResume({...args,requestedBy:"other"}),/requester/);
    await assert.rejects(prepareAgyOutsourceResume({...args,cwd:process.cwd()}),/work directory/);
    acquireAgyResumeLease(dir,id);
    assert.throws(()=>startOutsourceRunJob({workersDir:dir,task:"new",...prepared}),/reservation/);
    releaseAgyResumeLease(dir,id);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
