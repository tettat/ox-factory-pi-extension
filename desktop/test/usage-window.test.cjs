'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {openRuntime}=require('../src/core/runtime.cjs');
const {Usage}=require('../src/core/usage.cjs');
const {eligible}=require('../src/service/usage-window.cjs');
function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'ox-window-usage-')),root=path.join(home,'.pi/workers');
  for(const dir of ['jobs','events','token-usage','sessions'])fs.mkdirSync(path.join(root,dir),{recursive:true});
  const write=(dir,name,value)=>fs.writeFileSync(path.join(root,dir,name),Array.isArray(value)?value.map(v=>JSON.stringify(v)).join('\n')+'\n':JSON.stringify(value));
  const job=(id,data)=>write('jobs',id+'.json',{id,worker:id,model:'fixture',status:'done',...data});
  const direct={route:async()=>({version:2,root,workersDir:root,workers:'*'})};
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:6}));
  return {home,root,write,job,direct};
}
test('daily ledger uses Beijing midnight, deduplicates Pi, journals, old events and inclusive cache',async t=>{
  const {root,write,job}=fixture(t);
  const {readWindow}=await import('../usage/window-reader.mjs');
  const before='2025-12-13T15:59:00Z',after='2025-12-13T16:01:00Z',date='2025-12-14';
  const jobBase={status:'running',startedAt:before,createdAt:before,updatedAt:after,tokenUsageSchema:'codex-inclusive-v1'};
  job('cross',{...jobBase,inputTokens:150,cachedInputTokens:70,outputTokens:9});
  const snap=(time,inputTokens,cachedInputTokens,outputTokens)=>({schema:'factory-usage-v1',time,total:{inputTokens,cachedInputTokens,uncachedInputTokens:inputTokens-cachedInputTokens,outputTokens}});
  write('token-usage','cross.jsonl',[snap(before,100,40,5),snap(after,150,70,9),snap(after,150,70,9),snap(after,0,0,0)]);
  // If a journal exists, a duplicate final usage event must not be added.
  write('events','cross.jsonl',[{type:'done',time:after,inputTokens:999}]);
  job('live',{...jobBase});
  write('events','live.jsonl',[{type:'text',text:'private fixture'},{type:'usage',time:after,inputTokens:19,outputTokens:3,cachedInputTokens:9}]);
  job('legacy',{createdAt:after,startedAt:after,finishedAt:after,inputTokens:10,cacheReadTokens:5,outputTokens:1});
  job('pi',{createdAt:after,startedAt:before,finishedAt:after,inputTokens:999});
  write('sessions','pi.jsonl',[{type:'message',timestamp:after,message:{role:'assistant',usage:{input:10,output:2,cacheRead:2},content:'private fixture'}}]);
  const data=readWindow(root,date,2,date);
  assert.deepEqual(data.trend.days.map(x=>x.totalTokens),[105,54+22+16+14]);
  assert.equal(data.report.totals.totalTokens,106);
  assert.equal(data.report.totals.cachedInputTokens,30+9+5+2);
  assert.equal(data.report.workers.length,4);assert(!JSON.stringify(data).includes('private fixture'));
});
test('same authorized source, one scan, no old Web or expensive token endpoint, paging and cached reopen',async t=>{
  const {home,root,direct,job}=fixture(t);
  const rt=openRuntime(path.join(home,'profile'),{scan:async()=>[]});
  const lib={init:async()=>{},root};
  let attempts=0;
  const bridge={direct,verified:async()=>{attempts++;return false;}};
  const date='2025-11-11',createdAt=date+'T12:00:00+08:00';
  for(let i=0;i<7;i++)job('worker-'+i,{createdAt,finishedAt:createdAt,inputTokens:10+i,outputTokens:2});
  let u=new Usage(rt,lib,bridge,{budget:5000});
  try{
    const r=await u.read({date,workerLimit:3});
    assert.equal(r.factory.reportState,'ready');assert.equal(r.factory.trendState,'ready');
    assert.equal(r.factory.totals.total,105);assert.equal(r.factory.workersCount,7);assert.equal(r.factory.workers.length,3);
    const p=await u.workers({date,cursor:r.factory.workersNext,limit:4});
    assert.equal(p.items.length,4);assert.equal(p.next,null);assert.equal(u.reader.serial,1);
    u.close();u=new Usage(rt,lib,bridge);
    assert.equal((await u.read({date})).factory.totals.total,105);
    assert.equal(u.reader.serial,0);assert.equal(attempts,0);
    direct.route=async()=>({version:2,root,workersDir:root,workers:['worker-0']});
    assert(!await eligible(direct,root));
    assert(!(await u.read({date})).factory.available);
    assert.equal(u.reader.serial,0);
    await assert.rejects(u.read({date,root:'arbitrary'}),{code:'invalid'});
  }finally{u.close();rt.close();}
});
test('a job event path from disk cannot choose a file outside the authorized ledger',async t=>{
  const {root,home,job}=fixture(t);
  const {readWindow}=await import('../usage/window-reader.mjs');
  const outside=path.join(home,'elsewhere.jsonl');
  fs.writeFileSync(outside,JSON.stringify({type:'usage',time:'2025-11-11T12:00:00+08:00',inputTokens:999999})+'\n');
  job('foreign',{eventFile:outside,status:'running',createdAt:'2025-11-11'});
  assert.equal(readWindow(root,'2025-11-11',7,'2025-11-11').report.totals.totalTokens,0);
});
