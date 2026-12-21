import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { createConnector } from './connector.mjs';
import { createDirectoryJobs } from './directory-jobs.mjs';
import { createFactoryReader } from './factory-reader.mjs';
import { VERSION } from './protocol.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ox-heartbeat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const payload = {version:VERSION, acknowledgements:[], commands:[]};
const ok = value => ({ok:true, json:async()=>value});
const cmd = {id:'job-one',action:'talk.send',deliveryToken:'fixture',digest:'one'};
const hub = 'https://example.invalid';

for (const stage of ['fetch', 'body']) test('stalled HTTPS '+stage+' cannot trap the poll loop or execute a late command',async t=>{
  const stateDir = fixture(t), stop = new AbortController();
  t.mock.timers.enable({apis:['setTimeout']});
  let release, signal, calls=0, executed=0;
  const stalled = new Promise(resolve=>{release=resolve;});
  const connector = createConnector({hub,stateDir,credential:'test',
    adapter:{snapshot:async()=>({}),execute:async()=>{executed++;}},
    fetchImpl:async(_,opts)=>{
      if(++calls>1)return ok(payload);
      signal=opts.signal;
      return stage==='fetch'?stalled:{ok:true,json:()=>stalled};
    }});
  const status=[];
  const running=connector.run(stop.signal,s=>{status.push(s);if(s==='connected')stop.abort();});
  await nextTurn(); t.mock.timers.tick(12001); await nextTurn();
  assert.equal(signal.aborted,true);
  assert.deepEqual(status,['HUB_SYNC_TIMEOUT']);
  t.mock.timers.tick(1250);
  await running;
  const stale={...payload,commands:[cmd]};
  release(stage==='fetch'?ok(stale):stale);
  await nextTurn();
  assert.deepEqual(status,['HUB_SYNC_TIMEOUT','connected']);
  assert.equal(calls,2);assert.equal(executed,0);
});

test('late authorization does not execute; a missing acknowledgement retains the receipt without replaying a send',async t=>{
  const stateDir=fixture(t);
  t.mock.timers.enable({apis:['setTimeout']});
  let calls=0, executed=0, release;
  const connector=createConnector({hub,stateDir,credential:'test',
    adapter:{snapshot:async()=>({}),execute:async()=>{executed++;return {accepted:true};}},
    fetchImpl:async(url,{body})=>{
      calls++;
      if(calls===2 || calls===5)return new Promise(resolve=>{release=resolve;});
      if(url.endsWith('/authorize'))return ok({});
      if(calls===6)assert.equal(JSON.parse(body).results[0].id,cmd.id);
      if(calls===7)return ok({...payload,acknowledgements:[cmd.id]});
      return ok({...payload,commands:[cmd]});
    }});
  const expire=async code=>{
    const checked=assert.rejects(connector.cycle(),{code});
    await nextTurn(); t.mock.timers.tick(12001);await checked;
  };
  await expire('HUB_AUTHORIZE_TIMEOUT');release(ok({}));await nextTurn();assert.equal(executed,0);
  await connector.cycle();assert.equal(executed,1);
  await expire('HUB_SYNC_TIMEOUT');release(ok({...payload,acknowledgements:[cmd.id]}));await nextTurn();
  const pending=()=>JSON.parse(readFileSync(join(stateDir,'outbox.json'))).results.length;
  assert.equal(pending(),1);
  await connector.cycle();assert.equal(executed,1);assert.equal(pending(),1);
  await connector.cycle();assert.equal(pending(),0);assert.equal(calls,7);
});

test('a slow detail read leaves the live heartbeat and send path open, even on redelivery',async t=>{
  const stateDir=fixture(t), frames=[], executed=[];
  const detail={...cmd,id:'read-only',action:'worker.detail'};
  let finish;
  const connector=createConnector({stateDir,hub,credential:'test',
    adapter:{snapshot:async()=>({}),execute:async c=>{
      executed.push(c.id);
      if(c===detail)await new Promise(resolve=>{finish=resolve;});
      return {ok:true};
    }},
    fetchImpl:async(url,{body})=>{
      if(url.endsWith('/authorize'))return ok({});
      frames.push(JSON.parse(body));
      return ok({...payload,commands:frames.length===1?[detail]:frames.length===2?[detail,cmd]:[]});
    }});
  const tick=()=>connector.cycle({backgroundSnapshot:true});
  await tick();await tick();await tick();
  assert.deepEqual(executed,[detail.id,cmd.id]);
  assert.deepEqual(frames[2].results.map(x=>x.id),[cmd.id]);
  finish();await nextTurn();await tick();
  assert.deepEqual(frames[3].results.map(x=>x.id),[cmd.id,detail.id]);
});

test('slow kernel health proof can complete after 3s without falling back to legacy Web',async t=>{
  const workersDir=fixture(t), marker={version:2,pid:process.pid,ownerInstanceId:'uk_'+process.pid+'_deadbeef',port:39001};
  writeFileSync(join(workersDir,'unified-kernel-endpoint.json'),JSON.stringify(marker));
  const budgets=[];
  t.mock.method(AbortSignal,'timeout',ms=>{budgets.push(ms);return new AbortController().signal;});
  const reader=createFactoryReader({workersDir,factoryFetch:async url=>{
    assert.equal(url.port,'39001');
    return ok(url.pathname==='/api/health'?{service:'ox-factory-unified-kernel',ownerInstanceId:marker.ownerInstanceId}:{workers:[]});
  }});
  assert.equal((await reader.read('/api/workers')).source,'unified-kernel');
  assert.equal(budgets[0],9000);assert.ok(budgets[1]<=15000);
});

test('directory cache follows creation time, replacements, removals and corruption without touching files',async t=>{
  const root=fixture(t), dir=join(root,'jobs'), scan=createDirectoryJobs(root);
  assert.deepEqual(await scan(),[]);mkdirSync(dir);
  function put(i,status='done'){
    const jobFile=join(dir,String(i)+'.json');
    writeFileSync(jobFile+'.tmp',JSON.stringify({id:String(i),status,jobFile,eventFile:'fixture',createdAt:new Date(i*1000).toISOString()}));
    renameSync(jobFile+'.tmp',jobFile);
  }
  for(let i=0;i<1002;i++)put(i);
  const first=await scan();
  assert.equal(first.length,1000);assert.equal(first[0].id,'2');
  rmSync(join(dir,'1001.json'));put(999,'live');
  const broken=join(dir,'1000.json');writeFileSync(broken,'broken');
  const second=await scan();
  assert.equal(second[0].id,'0');assert.equal(second.at(-1).status,'live');
  assert.equal(first.at(-1).id,'1001');assert.equal(readFileSync(broken,'utf8'),'broken');
  put(1000);assert.equal((await scan()).at(-1).id,'1000');
});

for (const slow of [true, false]) test('attention receipt cannot be paired with a stale background snapshot: '+(slow?'in flight':'ready'),async t=>{
  const stateDir=fixture(t), frames=[];
  let finish, reads=0;
  const stale=new Promise(resolve=>{finish=()=>resolve({attention:'auto'});});
  if(!slow)finish();
  const c=createConnector({hub,stateDir,credential:'test',
    adapter:{
      snapshot:async()=>++reads===1?stale:{attention:'follow'},
      execute:async()=>({worker:{worker:'demo',attention:'follow'}})
    },
    fetchImpl:async(url,{body})=>{
      if(url.endsWith('/authorize'))return ok({});
      const frame=JSON.parse(body);frames.push(frame);
      return ok({...payload,acknowledgements:frame.results.map(r=>r.id),
        commands:frames.length===1?[{...cmd,action:'worker.attention.update'}]:[]});
    }
  });
  t.after(()=>c.close());
  await c.cycle({backgroundSnapshot:true});finish();await nextTurn();
  await c.cycle({backgroundSnapshot:true});await nextTurn();
  await c.cycle({backgroundSnapshot:true});
  assert.equal(frames[1].results[0].data.worker.attention,'follow');
  assert.equal(frames[2].snapshot.attention,'follow');
  assert.equal(frames.some(f=>f.snapshot?.attention==='auto'),false);
});

test('slow independent question leaves heartbeats and employee messages available',async t=>{
  const stateDir=fixture(t), frames=[], executed=[];
  let finish;
  const waiting=new Promise(resolve=>{finish=resolve;});
  const branch={...cmd,id:'fork-job',action:'session.branch'};
  const c=createConnector({hub,stateDir,credential:'test',adapter:{
    snapshot:async()=>({}),execute:async c=>{executed.push(c.action);return c.action==='session.branch'?waiting:{ok:true};}
  },fetchImpl:async(url,{body})=>{
    if(url.endsWith('/authorize'))return ok({});
    const frame=JSON.parse(body);frames.push(frame);
    return ok({...payload,acknowledgements:frame.results.map(r=>r.id),
      commands:frames.length===1?[branch]:frames.length===2?[branch,cmd]:[]});
  }});
  t.after(()=>c.close());
  await c.cycle({backgroundSnapshot:true});
  await c.cycle({backgroundSnapshot:true});
  await c.cycle({backgroundSnapshot:true});
  assert.deepEqual(executed,['session.branch','talk.send']);
  assert.equal(frames[2].results[0].id,cmd.id);
  finish({session:{id:'ok'}});await nextTurn();
  await c.cycle({backgroundSnapshot:true});
  assert.equal(frames[3].results[0].id,branch.id);
});

test('compact read receipts do not hold the send or heartbeat lane',async t=>{
  const stateDir=fixture(t), frames=[], executed=[];
  let finish;
  const waiting=new Promise(resolve=>{finish=resolve;});
  const branch={...cmd,id:'fork-job',action:'read.mark',body:{compact:true}};
  const c=createConnector({hub,stateDir,credential:'test',adapter:{
    snapshot:async()=>({}),execute:async c=>{executed.push(c.action);return c.action==='read.mark'?waiting:{ok:true};}
  },fetchImpl:async(url,{body})=>{
    if(url.endsWith('/authorize'))return ok({});
    const frame=JSON.parse(body);frames.push(frame);
    return ok({...payload,acknowledgements:frame.results.map(r=>r.id),
      commands:frames.length===1?[branch]:frames.length===2?[branch,cmd]:[]});
  }});
  t.after(()=>c.close());
  await c.cycle({backgroundSnapshot:true});
  await c.cycle({backgroundSnapshot:true});
  await c.cycle({backgroundSnapshot:true});
  assert.deepEqual(executed,['read.mark','talk.send']);
  assert.equal(frames[2].results[0].id,cmd.id);
  finish({acknowledged:['test']});await nextTurn();
  await c.cycle({backgroundSnapshot:true});
  assert.equal(frames[3].results[0].id,branch.id);
});
