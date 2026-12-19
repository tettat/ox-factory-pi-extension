import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { resolveAgyHireModel, assertAgyWorkerBinding, runAgyWorkerStreaming } from "../agy-worker.mjs";
import { scanWorkerEntries } from "../worker-registry-snapshot.mjs";

const id = "6ff479a3-6b21-4f7f-a077-6b80eec7d9ff";
const cwd = process.cwd();
const model = "gemini-4-neon-high";
const worker = {id:"AGY fixture",role:"programmer",backend:"agy",model,thinking:"high",agySessionInitialized:false};

test("formal AGY hiring requires an advertised exact model and effort",async()=>{
  const catalog = model+"\tNeon High\ngemini-4-carbon-low\tCarbon";
  assert.deepEqual(await resolveAgyHireModel("gemini-4-neon","high",{catalog}),{model,thinking:"high"});
  assert.deepEqual(await resolveAgyHireModel(model,undefined,{catalog}),{model,thinking:"high"});
  await assert.rejects(resolveAgyHireModel(model,"low",{catalog}),/不一致/);
  await assert.rejects(resolveAgyHireModel("gemini-4-neon-max",undefined,{catalog}),/未列出/);
  await assert.rejects(resolveAgyHireModel(undefined,undefined,{catalog}),/需要 model/);
});

test("initializes AGY once, persists binding, then resumes only same cwd and ID",async()=>{
  const entries=[{type:"custom",customType:"ox-worker-hire",data:{...worker,workerId:worker.id}}];
  const onWorkerPatch=patch=>entries.push({type:"custom",customType:"ox-worker-config",data:{workerId:worker.id,...patch}});
  const options={task:"hello",project:"fixture",cwd,onWorkerPatch};
  let confirmed = false, resuming = false, wrongId = false;
  const seen = [];
  const spawnImpl=(_cmd,args,opts)=>{
    assert.equal(args.includes("--conversation"),resuming);
    assert.equal(args.includes("--continue"),false);
    if (resuming) assert.equal(args[args.indexOf("--conversation")+1],id);
    const cid=wrongId ? "688479a3-6b21-4f7f-a077-6b80eec7d9ff" : id;
    const events=[
      {event:"init",conversation_id:cid,init:{model,cwd}},
      {event:"step_update",step_update:{conversation_id:cid,step_index:2,state:"DONE",step_type:"user_input"}},
      {event:"step_update",step_update:{conversation_id:cid,step_index:3,state:"DONE",step_type:"agent_response",text_delta:"Hello",
        usage:{input_tokens:7,output_tokens:2,cache_read_tokens:5,total_tokens:9}}},
      {event:"result",result:{status:"SUCCESS",conversation_id:cid,response:"Hello",num_turns:resuming?2:1,
        usage:{input_tokens:resuming?77:7,output_tokens:2,cache_read_tokens:5,total_tokens:resuming?79:9}}},
    ];
    const code="let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',v=>s+=v);process.stdin.on('end',()=>{const p=JSON.parse(s).message.content;if(p.includes('Google Antigravity')!=="+
      JSON.stringify(!resuming)+")process.exit(7);for(const e of "+JSON.stringify(events)+")console.log(JSON.stringify(e));});";
    return spawn(process.execPath,["-e",code],opts);
  };
  const record=e=>{seen.push(e);if(e.type==="agy_session")confirmed=entries.length===2;};
  const first=await runAgyWorkerStreaming({...options,worker,spawnImpl},record);
  assert.equal(first.exitCode,0);
  assert.equal(first.agyConversationId,id);
  assert.equal(confirmed,true);
  const saved=scanWorkerEntries(entries).get(worker.id);
  assert.equal(saved.agyConversationId,id);
  assert.equal(saved.agyCwd,cwd);
  assert.equal(saved.agySessionInitialized,true);
  resuming=true;
  const second=await runAgyWorkerStreaming({...options,worker:saved,spawnImpl},record);
  assert.equal(second.exitCode,0);
  assert.equal(second.totalTokens,14);
  assert.equal(entries.length,2);
  await assert.rejects(runAgyWorkerStreaming({...options,cwd:cwd+"/other",worker:saved,spawnImpl}),/原工作目录/);
  wrongId=true;
  const mismatch=await runAgyWorkerStreaming({...options,worker:saved,spawnImpl},record);
  assert.notEqual(mismatch.exitCode,0);
  assert.equal(entries.length,2);
});

test("a malformed persisted binding cannot silently launch a new AGY session",async()=>{
  for(const state of [{agySessionInitialized:true},{agySessionInitialized:false,agyCwd:cwd},
    {agySessionInitialized:true,agyConversationId:id}]) {
    const w={...worker,...state};
    assert.throws(()=>assertAgyWorkerBinding(w),/拒绝新开会话/);
    await assert.rejects(runAgyWorkerStreaming({worker:w,cwd,task:"test",spawnImpl:()=>assert.fail("launched")}),/拒绝新开会话/);
  }
  await assert.rejects(runAgyWorkerStreaming({worker,cwd,task:"test",spawnImpl:()=>assert.fail("launched")}),/persistent session storage/);
});
