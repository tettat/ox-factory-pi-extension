import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { createUnifiedEmployeeKernel } from '../unified-employee-kernel.mjs';
import { startExecutionHost } from '../execution-host.mjs';
import { reloadControl, controlState, controlPaths } from '../kernel-control.mjs';
import { createWebTalkRequest, getWebTalkRequest } from '../web-talk.mjs';
import { runAgyWorkerStreaming } from '../agy-worker.mjs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Real child-process IPC, stdin/stdout JSON-RPC and active turns. The model
// process is a fixture only. No live factory paths, credentials, network AI or CLI.
const peer = `
const fs = require('node:fs'), rl = require('node:readline').createInterface({input:process.stdin});
let sid, running;
const send = msg => console.log(JSON.stringify(msg));
rl.on('line', line=>{
  const m=JSON.parse(line), {method,params,id}=m;
  const reply=result=>send({id,result});
  if(method==='initialize') return reply({protocolVersion:1});
  if(method==='session/resume'||method==='session/new'){
    sid=params.sessionId||require('crypto').randomUUID();
    fs.appendFileSync('trace',JSON.stringify({sid,pid:process.pid,method})+'\\n');
    return reply({sessionId:sid,models:{availableModels:[{modelId:'gemini-4-neon-high'}]},
      configOptions:[{id:'model',currentValue:'gemini-4-neon'},{id:'thought_level',currentValue:'high'}]});
  }
  if(method!=='session/prompt'||params.sessionId!==sid) process.exit(2);
  const text=params.prompt[0].text;
  fs.appendFileSync('trace',JSON.stringify({sid,pid:process.pid,text})+'\\n');
  send({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ok:'+text}}}});
  if(text.includes('HOLD')) { running=id;return; }
  reply({stopReason:'end_turn'});
  if(text==='finish') send({id:running,result:{stopReason:'end_turn'}});
});`;
const until=async check=>{
  for(let i=0;i<250;i++) {
    const v=await check(); if(v) return v;
    await sleep(25);
  }
  throw Error('Fixture timeout: '+String(check).slice(0,130));
};
async function fixture(t, extra={}) {
  const dir=mkdtempSync(join(tmpdir(),'ox-exec-')),wd=join(dir,'workers');
  mkdirSync(join(dir,'service'));
  writeFileSync(join(dir,'service','pi-process.json'),JSON.stringify({piPid:2147483600,supervisorPid:2147483601}));
  const probe=createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(r=>probe.close(r));
  const cfg={version:2,workersDir:wd,port,secret:randomBytes(32).toString('hex')};
  const workers=new Map(['A','B'].map(id=>[id,{id,backend:'agy',model:'gemini-4-neon-high',
    thinking:'high',agyConversationId:randomUUID(),agyCwd:dir,agySessionInitialized:true}]));
  const file=join(dir,'fixture.cjs');
  writeFileSync(file,peer);
  const stopped=[];
  const spawnImpl=(_,args,opts)=>{
    const p=spawn(process.execPath,[file],opts);
    stopped.push(once(p,'close'));
    return p;
  };
  let kernel,host;
  t.after(async()=>{
    if(host) {
      for(const w of kernel.listWorkers()) if(w.activeJobId) await kernel.cancel({worker:w.id,jobId:w.activeJobId});
      await host.close().catch(()=>{});
    }
    if(kernel) await kernel.close({force:true});
    await Promise.all(stopped);
    rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:50});
  });
  kernel=createUnifiedEmployeeKernel({workersDir:wd,workers,defaultCwd:dir,hubSyncIntervalMs:0,
    backends:{agy:{run:(options,emit)=>runAgyWorkerStreaming({...options,preferAcp:true,spawnImpl},emit)},...extra.backends}});
  host=await startExecutionHost({cfg,kernel,defaultWorker:null,handleSignals:false,
    assertExclusive:()=>{}, ...extra.host});
  const url='http://127.0.0.1:'+port;
  const call=async(route,body,headers={})=>{
    const r=await fetch(url+route,{method:body?'POST':'GET',headers:{authorization:'Bearer '+cfg.secret,...headers},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});
    const data=await r.json();
    if(!r.ok) throw Error('HTTP '+r.status+': '+data.error);
    return data;
  };
  const talk=(worker,text,mode='queue',operationId=randomUUID())=>call('/talk',{operationId,worker,text,mode});
  const history=()=>existsSync(join(dir,'trace')) ? readFileSync(join(dir,'trace'),'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];
  return {kernel,cfg,workers,url,call,talk,history,wd,host};
}

test('two employees keep the original AGY process and session, queued edit, steer, cancel and idempotency during hot update',async t=>{
  const {kernel,cfg,workers,url,call,talk,history,wd,host}=await fixture(t);
  assert.equal((await fetch(url+'/status?probe=1')).status,401);
  assert.equal((await fetch(url+'/api/health',{headers:{origin:'https://untrusted.invalid'}})).status,403);
  const a=randomUUID();
  const first=await talk('A','HOLD-A','queue',a), second=await talk('B','HOLD-B');
  const q=await talk('A','queue'), q2=await talk('B','drop');
  await until(()=>history().filter(x=>x.text).length===2);
  const old=controlState(wd);
  assert.notEqual(old.pid,old.controlPid);
  await assert.rejects(host.close(),/busy|Active/);
  const start=performance.now();
  const changed=await reloadControl(cfg);
  t.diagnostic('control refresh '+Math.round(performance.now()-start)+'ms');
  assert.equal(changed.pid,old.pid);
  assert.equal(changed.owner,old.owner);
  assert.notEqual(changed.controlPid,old.controlPid);
  assert.equal((await call('/api/health')).ownerInstanceId,old.owner);
  assert.equal((await talk('A','HOLD-A','queue',a)).jobId,first.jobId);
  await assert.rejects(talk('B','HOLD-A','queue',a),/HTTP 409/);
  const list=(await call('/api/workers',undefined,{'x-ox-roster':'live-only'})).workers;
  assert.deepEqual(list.map(w=>[w.activeJobId,w.queueLength]),[[first.jobId,1],[second.jobId,1]]);
  assert.equal((await call('/queue/edit',{worker:'A',jobId:q.jobId,task:'edited'})).ok,true);
  assert.equal((await call('/queue/cancel',{worker:'B',jobId:q2.jobId,queuedOnly:true})).ok,true);
  for(const w of ['B','A']) {
    const s=await talk(w,'steer-'+w,'steer');
    await until(()=>kernel.getJob(s.jobId).status==='done');
    const row=history().find(x=>x.text==='steer-'+w);
    assert.equal(row.sid,workers.get(w).agyConversationId);
    assert.equal(row.pid,history().find(x=>x.text?.includes('HOLD-'+w)).pid);
    assert.equal(kernel.getJob(s.jobId).steerDelivery,'confirmed');
  }
  assert.equal(history().filter(x=>x.method).length,2);
  assert.equal(history().filter(x=>x.text?.includes('HOLD')).length,2);
  await talk('A','finish','steer');
  await until(()=>kernel.getJob(q.jobId).status==='done');
  assert.equal(kernel.getJob(first.jobId).status,'done');
  assert.equal((await call('/receipt?operationId='+a)).status,'completed');
  assert.equal(history().filter(x=>x.text?.includes('edited')).length,1);
  assert.equal((await call('/queue/cancel',{worker:'B',jobId:second.jobId})).ok,true);
  assert.equal(kernel.getJob(second.jobId).status,'aborted');
  assert.equal(history().some(x=>x.text?.includes('drop')),false);
});

test('control crash: Codex turn stays with host and web requests finish without replay',async t=>{
  let finish, starts=0;
  const done=new Promise(r=>finish=r);
  const {cfg,wd,workers,kernel,talk,call}=await fixture(t,{backends:{codex:{run:async (opts,emit)=>{
    starts++;
    emit({type:'codex_turn',threadId:'original-thread',turnId:'original-turn'});
    await done;
    emit({type:'text',text:'answer'});
    return {exitCode:0,output:'answer'};
  }}}});
  t.after(()=>finish());
  workers.set('C',{id:'C',backend:'codex',model:'test',codexThreadId:'original-thread'});
  const req=createWebTalkRequest(wd,{worker:'C',message:'once'});
  await until(()=>getWebTalkRequest(wd,req.id).status==='accepted');
  const id=getWebTalkRequest(wd,req.id).jobId;
  await until(()=>kernel.getJob(id).codexTurnId==='original-turn');
  const before=controlState(wd);
  const q=await talk('A','HOLD-during-crash');
  await until(()=>kernel.getJob(q.jobId).status==='running');
  // Only the isolated fixture child (whose parent and PID were just verified).
  assert.equal(before.pid,process.pid);
  assert.notEqual(before.controlPid,process.pid);
  process.kill(before.controlPid);
  const fresh=await until(()=>{try{const s=controlState(wd);return s.generation!==before.generation && s;}catch{return false;}});
  assert.equal(fresh.owner,before.owner);
  assert.equal(kernel.getJob(id).codexTurnId,'original-turn');
  assert.equal(kernel.getJob(id).status,'running');
  await until(async()=> (await call('/status?worker=A')).activeJobId===q.jobId);
  await talk('A','finish','steer');
  finish();
  await until(()=>kernel.getJob(q.jobId).status==='done' && kernel.getJob(id).status==='done');
  assert.equal(starts,1);
  assert.equal(getWebTalkRequest(wd,req.id).events.filter(e=>e.type==='accepted').length,1);
});

test('invalid local maintenance request and broken release cannot take over or abort a turn',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ox-entry-test-'));
  const file=join(dir,'candidate.mjs');
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  writeFileSync(file,'import '+JSON.stringify(new URL('../unified-control.mjs',import.meta.url).href));
  const {cfg,wd,call,talk,kernel}=await fixture(t,{host:{controlEntry:pathToFileURL(file)}});
  const j=await talk('A','HOLD');
  const old=controlState(wd), paths=controlPaths(wd);
  writeFileSync(paths.request,JSON.stringify({nonce:randomUUID(),owner:old.owner,at:Date.now(),generation:old.generation,tag:'0'.repeat(64)}));
  await until(()=>!existsSync(paths.request));
  assert.equal(old.generation,controlState(wd).generation);
  writeFileSync(file,"throw Error('broken release')");
  await assert.rejects(reloadControl(cfg),/refused/);
  assert.equal(old.generation,controlState(wd).generation);
  assert.equal((await call('/status?probe=1')).canSend,true);
  await talk('A','finish','steer');
  await until(()=>kernel.getJob(j.jobId).status==='done');
});

test('hot changes under HTTP traffic retain owner identity and do not lose requests',async t=>{
  const counts=new Map();
  const {cfg,call,wd,talk}=await fixture(t,{backends:{agy:{async run({task}) {
    counts.set(task,(counts.get(task)||0)+1);
    return {exitCode:0,output:'ack'};
  }}}});
  const owner=controlState(wd).owner;
  const tasks=[];
  let done=false;
  const upgrades=(async()=>{
    try{for(let i=0;i<3;i++) await reloadControl(cfg);}
    finally {done=true;}
  })();
  let posts=0;
  while(!done) {
    if(tasks.length%3===0) {
      const op=randomUUID(),text='item-'+posts++;
      tasks.push(Promise.all([talk('A',text,'queue',op),talk('A',text,'queue',op)])
        .then(([x,y])=>x.jobId===y.jobId || 'duplicate',e=>e));
    }
    tasks.push(call('/api/health').then(s=>{assert.equal(s.ownerInstanceId,owner);return true;},e=>e));
    await sleep(8);
  }
  await upgrades;
  const answers=await Promise.all(tasks);
  t.diagnostic('HTTP requests '+(answers.length+posts)+' including '+posts+' pairs of idempotent posts');
  await until(()=>counts.size===posts);
  assert.ok([...counts.values()].every(x=>x===1));
  assert.deepEqual(answers.filter(x=>x!==true),[]);
});

test('production launch: real source upgrade and incompatible candidate; no replay, no AGY process rebind', async t=>{
  const {copyFileSync,readdirSync,cpSync}=await import('node:fs');
  const {fileURLToPath}=await import('node:url');
  const src=fileURLToPath(new URL('../',import.meta.url));
  // Use a separate module tree with the public repository's mobile layout.
  const app=mkdtempSync(join(src,'..','ox-control-test-'));
  const dir=mkdtempSync(join(tmpdir(),'ox-control-job-')),wd=join(dir,'workers');
  mkdirSync(join(dir,'service'));
  mkdirSync(wd);
  for(const file of readdirSync(src)) if(/\.[cm]js$/.test(file)) copyFileSync(join(src,file),join(app,file));
  cpSync(join(src,'mobile'),join(app,'mobile'),{recursive:true,filter:file=>!/[\\/](?:node_modules|\.wrangler|output|results|qa)(?:[\\/]|$)/.test(file)});
  cpSync(join(src,'mobile','node_modules','ws'),join(app,'mobile','node_modules','ws'),{recursive:true});
  const update=(file,a,b)=>{
    const p=join(app,file), s=readFileSync(p,'utf8');
    assert.ok(s.includes(a),'test patch matches '+file);
    writeFileSync(p,s.replace(a,b));
  };
  const main=join(dir,'service','main.jsonl'), session=randomUUID();
  const writeWorkers=(conflict=false)=>writeFileSync(main,['A','B'].map(id=>JSON.stringify({
    type:'custom',customType:'ox-worker-hire',data:{workerId:id,backend:'agy',model:'gemini-4-neon-high',
      thinking:'high',agyConversationId:id==='A'||conflict?session:sidB,agyCwd:dir,agySessionInitialized:true},
  })).join('\n')+'\n');
  const sidB=randomUUID();
  writeWorkers();
  writeFileSync(join(dir,'service','pi-process.json'),JSON.stringify({piPid:2147483600,supervisorPid:2147483601}));
  writeFileSync(join(dir,'acp'),peer);
  const probe=createServer(); probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(r=>probe.close(r));
  const cfg={version:2,port,cwd:dir,workersDir:wd,workers:'*',secret:randomBytes(32).toString('hex')};
  const config=join(dir,'fixture.json');writeFileSync(config,JSON.stringify(cfg));
  const child=spawn(process.execPath,[join(app,'unified-kernel-server.mjs'),config],{
    windowsHide:true,cwd:dir,stdio:['ignore','pipe','pipe'],env:{...process.env,
      OX_FACTORY_MAIN_SESSION_FILE:main,OX_AGY_ACP:'1',OX_AGY_COMMAND:process.execPath,OX_FACTORY_MIN_FREE_MB:'0'}});
  let err='';
  child.stderr.on('data',b=>{err+=b.toString().slice(0,300);});
  t.after(async()=>{
    if(child.exitCode===null && !child.signalCode){
      const gone=once(child,'exit');
      child.kill();
      await Promise.race([gone,sleep(1000)]);
      if(child.exitCode===null && !child.signalCode) child.kill('SIGKILL');
    }
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
    rmSync(app,{recursive:true,force:true,maxRetries:5});
  });
  await until(()=>{if(child.exitCode!==null)throw Error('test service failed: '+err);
    try{return controlState(wd).pid===child.pid;}catch{return false;}});
  const server='http://127.0.0.1:'+port;
  const call=async(route,body)=>{
    const r=await fetch(server+route,{method:body?'POST':'GET',headers:{authorization:'Bearer '+cfg.secret,connection:'close'},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(4000)});
    const data=await r.json();assert.equal(r.ok,true,'HTTP '+r.status+' '+data.error);return data;
  };
  const messages=()=>existsSync(join(dir,'trace')) ? readFileSync(join(dir,'trace'),'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];
  const send=(text,mode='queue',worker='A')=>call('/talk',{worker,text,mode,operationId:randomUUID()});
  const job=res=>JSON.parse(readFileSync(join(wd,'jobs',res.jobId+'.json'),'utf8'));
  const first=await send('HOLD-a');
  const queued=await send('after-hot-upgrade');
  await until(()=>messages().some(m=>m.text?.includes('HOLD-a')));
  const before=controlState(wd), original=messages()[0];
  const marker=readFileSync(join(wd,'queue-steer-runtime.json'),'utf8');
  // Replace actual management, scheduler and imported backend sources, not
  // merely a version marker. The original ACP session must keep its adapter.
  update('unified-kernel-server.mjs','multiWorker: true,','testRelease: 2, multiWorker: true,');
  update('unified-employee-kernel.mjs','displayName: w.displayName || w.id',"displayName: 'hot-policy:'+w.id");
  update('agy-worker.mjs','const prompt=[',"const prompt='NEXT-ADAPTER:'+[" );
  const start=performance.now();
  const next=await reloadControl(cfg);
  t.diagnostic('full code upgrade '+Math.round(performance.now()-start)+'ms');
  assert.notEqual(next.release.dispatch,before.release.dispatch);
  assert.notEqual(next.controlPid,before.controlPid);
  assert.equal(next.pid,child.pid);
  assert.equal(next.owner,before.owner);
  assert.equal((await call('/api/health')).features.testRelease,2);
  const info=await call('/status?worker=A');
  assert.equal(info.displayName,'hot-policy:A');
  assert.equal(info.activeJobId,first.jobId);
  assert.equal(info.queueLength,1);
  assert.equal(job(queued).status,'queued');
  assert.equal(job(first).status,'running');
  assert.equal(readFileSync(join(wd,'queue-steer-runtime.json'),'utf8'),marker);
  const steering=await send('still-here','steer');
  await until(()=>job(steering).status==='done');
  assert.equal(messages().find(m=>m.text==='still-here').pid,original.pid);
  assert.equal(messages().filter(x=>x.method).length,1);
  // New backend code for new turns. Wrong ABI must leave both old and new
  // live sessions untouched.
  const b=await send('HOLD-b','queue','B');
  await until(()=>messages().some(x=>x.text?.startsWith('NEXT-ADAPTER:')&&x.sid===sidB));
  update('unified-kernel-server.mjs','service: \'ox-factory-unified-kernel\'','service: \'wrong-service\'');
  await assert.rejects(reloadControl(cfg),/refused/);
  assert.equal(controlState(wd).generation,next.generation);
  update('unified-kernel-server.mjs','service: \'wrong-service\'','service: \'ox-factory-unified-kernel\'');
  update('unified-employee-kernel.mjs','const dispatchABI = 1','const dispatchABI = 101');
  await assert.rejects(reloadControl(cfg),/refused/);
  assert.equal(controlState(wd).generation,next.generation);
  assert.equal(job(first).status,'running');
  assert.equal(job(b).status,'running');
  await send('finish','steer','B');
  await send('finish','steer');
  await until(()=>job(first).status==='done'&&job(b).status==='done'&&job(queued).status==='done');
  assert.equal(messages().filter(x=>x.text?.includes('HOLD-a')).length,1);
  assert.equal(messages().filter(x=>x.text?.includes('HOLD-b')).length,1);
  assert.equal(messages().filter(x=>x.text?.startsWith('NEXT-ADAPTER:')&&x.sid===session).length,1);
  assert.equal(messages().filter(x=>x.method==='session/new').length,0);
  assert.equal(job(queued).agyConversationId,session);
  writeWorkers(true);
  await call('/api/workers');
  const conflict=await send('must-not-reach-AGY');
  await until(()=>job(conflict).status==='failed');
  assert.match(job(conflict).error,/会话归属冲突/);
  assert.ok(!messages().some(x=>x.text?.includes('must-not-reach-AGY')));
});

test('live rebind refuses an old steer and queued task; neither is sent to another AGY session', async t=>{
  const {cfg,wd,workers,kernel,call,talk,history}=await fixture(t);
  const running=await talk('A','HOLD-origin');
  const queued=await talk('A','do-not-forward');
  await until(()=>history().some(x=>x.text?.includes('HOLD-origin')));
  const owner=controlState(wd).owner;
  workers.get('A').agyConversationId=randomUUID();
  await reloadControl(cfg);
  assert.equal(controlState(wd).owner,owner);
  const steer=await talk('A','do-not-steer','steer');
  await until(()=>kernel.getJob(steer.jobId).status==='failed');
  assert.match(kernel.getJob(steer.jobId).error,/绑定/);
  await call('/queue/cancel',{worker:'A',jobId:running.jobId});
  await until(()=>kernel.getJob(queued.jobId).status==='failed');
  assert.match(kernel.getJob(queued.jobId).error,/绑定/);
  assert.equal(history().filter(x=>x.text).length,1);
});

test('a mismatched ACP resume reply cannot fall back to another prompt, even before first input', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ox-resume-test-')),file=join(dir,'fake.cjs');
  const closed=[];
  t.after(async()=>{await Promise.all(closed);rmSync(dir,{recursive:true,force:true,maxRetries:4});});
  writeFileSync(file,peer.replace('params.sessionId||require','require'));
  let spawns=0;
  const result=await runAgyWorkerStreaming({
    worker:{id:'A',model:'gemini-4-neon-high',thinking:'high',agyCwd:dir,
      agyConversationId:randomUUID(),agySessionInitialized:true},task:'do-not-send',
    cwd:dir,workersDir:dir,preferAcp:true,executionId:'fixture-run',
    spawnImpl:(_,args,opts)=>{spawns++;const p=spawn(process.execPath,[file],opts);closed.push(once(p,"close"));return p;},
  });
  assert.equal(result.exitCode,1);
  assert.equal(spawns,1);
  assert.equal(result.safeToFallback,false);
  assert.equal(readFileSync(join(dir,'trace'),'utf8').trim().split('\n').length,1);
  assert.match(result.errorMessage,/未确认原会话/);
});
