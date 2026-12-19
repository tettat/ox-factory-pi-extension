import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAgyPilotKernel} from '../agy-pilot-kernel.mjs';
import {createJob,tailJobEvents} from '../jobs.mjs';

const worker = {id:'试点员工',backend:'agy',model:'gemini-4-neon-xhigh',thinking:'xhigh',
  agySessionInitialized:true,agyConversationId:'7f7ddef6-c3f8-41c7-a9af-52f321adeabd',agyCwd:tmpdir()};
function fixture(t) {
  const d=mkdtempSync(join(tmpdir(),'ox-agy-pilot-'));
  t.after(()=>rmSync(d,{recursive:true,force:true}));
  return d;
}
const tick = () => new Promise(r=>setImmediate(r));

test('AGY pilot preserves the original binding, serializes regular turns and records idempotent replies',async t=>{
  const dir=fixture(t), turns=[], finish=[];
  const run=(request,emit)=>{
    turns.push(request);request.onBinding(worker.agyConversationId);
    emit({type:'text',text:'合成回复'});
    return new Promise(resolve=>finish.push(()=>resolve({exitCode:0,output:'合成回复'})));
  };
  const args={stateDir:dir,worker,run};
  const k=createAgyPilotKernel(args);
  assert.throws(()=>createAgyPilotKernel(args),{code:'EEXIST'});
  const a={operationId:'001',task:'续上原会话'};
  assert.equal(k.submit(a).id,k.submit(a).id);
  assert.throws(()=>k.submit({...a,task:'不同消息'}),/发送编号/);
  k.submit({operationId:'002',task:'下一条',mode:'queue'});
  await tick();
  assert.equal(turns.length,1);
  assert.equal(turns[0].conversationId,worker.agyConversationId);
  assert.equal(turns[0].cwd,worker.agyCwd);
  assert.match(turns[0].prompt,/续上原会话/);
  assert.equal(k.status('002').status,'queued');
  finish.shift()();
  const reply=await k.wait('001');
  assert.equal(reply.fullOutput,'合成回复');
  assert.ok(tailJobEvents(reply).some(e=>e.type==='text'&&e.text==='合成回复'));
  assert.equal(turns.length,2);
  finish.shift()();await k.wait('002');k.close();
  const reopened=createAgyPilotKernel(args);
  assert.equal(reopened.submit(a).id,reply.id);
  assert.equal(turns.length,2);
  reopened.close();
});

test('steer waits for ACP readiness, is written to the active conversation and never creates a separate answer',async t=>{
  const dir=fixture(t); let ready=false, sent=[], finishMain, markReady;
  const k=createAgyPilotKernel({stateDir:dir,worker,canSteer:()=>ready,
    steer:async(id,text,onSent)=>{assert.equal(id,worker.id);onSent();sent.push(text);},
    run:(_r,emit)=>new Promise(resolve=>{
      markReady=()=>{ready=true;emit({type:'agy_acp_ready'});};
      finishMain=()=>resolve({exitCode:0,output:'原轮正文'});
    })});
  k.submit({operationId:'main',task:'主问题'});
  const s=k.submit({operationId:'steer',task:'插话',mode:'steer'});
  k.submit({operationId:'remove',task:'不会执行',mode:'queue'});
  await tick();
  assert.equal(s.status,'queued');assert.deepEqual(sent,[]);
  assert.equal(await k.cancel('remove'),true);
  assert.equal(k.status('remove').status,'aborted');
  markReady();
  const reply=await k.wait('steer');
  assert.equal(reply.steerDelivery,'confirmed');
  assert.equal(reply.fullOutput,'');
  assert.deepEqual(sent,['插话']);
  assert.equal(tailJobEvents(k.status('main')).find(e=>e.type==='steer').queuedJobId,s.id);
  finishMain(); await k.wait('main');k.close();
});

test('cannot start with an unbound worker, conflicting native binding, or unsettled ledger',async t=>{
  const dir=fixture(t);
  assert.throws(()=>createAgyPilotKernel({stateDir:dir,worker:{...worker,agyConversationId:undefined}}),/绑定/);
  const k=createAgyPilotKernel({stateDir:dir,worker,run:({onBinding})=>onBinding('not-the-bound-session')});
  k.submit({operationId:'wrong',task:'测试'});
  assert.match((await k.wait('wrong')).errorMessage,/绑定不一致/);
  k.close();
  createJob(dir,{kind:'talk',worker:worker.id,task:'未结算'});
  assert.throws(()=>createAgyPilotKernel({stateDir:dir,worker}),/未结算/);
  assert.equal(existsSync(join(dir,'agy-pilot.lock')),false);
  assert.throws(()=>createAgyPilotKernel({stateDir:join(dir,'.pi','workers'),worker}),/旧工厂账本/);
});

test('cold restart safely adopts the annotated old lock, but not an unknown lock',t=>{
  const dir=fixture(t),lock=join(dir,'agy-pilot.lock');
  const retired=spawnSync(process.execPath,['-e','']);
  assert.equal(retired.status,0);
  writeFileSync(lock,'');
  assert.throws(()=>createAgyPilotKernel({stateDir:dir,worker}),/没有可验证的归属/);
  writeFileSync(lock+'.owner.json',JSON.stringify({
    pid:retired.pid,worker:worker.id,createdMs:Math.floor(statSync(lock).birthtimeMs),
  }));
  const recovered=createAgyPilotKernel({stateDir:dir,worker});
  recovered.close();
  assert.equal(existsSync(lock),false);
});
