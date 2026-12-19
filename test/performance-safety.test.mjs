import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetCache } from '../budget-cache.mjs';
import { tailEvents, eventsSince } from '../event-reader.mjs';
import { acquireResources, resourcePolicy } from '../resource-admission.mjs';
import { createJob, writeJob, readJob } from '../jobs.mjs';
import { createOutsourceRun, appendOutsourceRunEvent, listOutsourceRuns } from '../outsource-agents.mjs';
import { buildRouter, createFactoryEventBroker } from '../web-server.mjs';
import { readPublicConversation } from '../public-conversation.mjs';
import { EventEmitter } from 'node:events';
import { jobEventCursor } from '../web-job-read.mjs';

function fixture(t) { const dir = fs.mkdtempSync(join(tmpdir(),'factory-perf-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); return dir; }
test('cache evicts by payload budget and recency, including oversized entries',()=>{
  const c = new BudgetCache({maxEntries:2,maxBytes:10,weight:(_k,v)=>v.length});
  c.set('a','1234');c.set('b','1234');assert.equal(c.get('a'),'1234');c.set('c','1234');
  assert.equal(c.has('b'),false);assert.equal(c.bytes,8);c.set('d','x'.repeat(11));assert.equal(c.has('d'),false);
  c.clear();assert.equal(c.bytes,0);assert.equal(c.size,0);
});
test('tail reads bounded bytes; since reads only appended bytes on a warm cursor',t=>{
  const dir=fixture(t),file=join(dir,'events.jsonl');
  const row=JSON.stringify({type:'text',text:'x'.repeat(1024)})+'\n';
  fs.writeFileSync(file,row.repeat(10000));
  const original=fs.readSync;let bytes=0;
  t.mock.method(fs,'readSync',function(...args){const n=original.apply(this,args);bytes+=n;return n;});syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  assert.equal(tailEvents(file,5).length,5);assert.ok(bytes<=65536);
  const small=join(dir,'small.jsonl');fs.writeFileSync(small,row);
  const a=eventsSince(small);assert.equal(a.nextOffset,1);const before=bytes;
  fs.appendFileSync(small,JSON.stringify({type:'text',text:'中文 😀'})+'\n');
  const b=eventsSince(small,a.nextOffset);assert.equal(b.events[0].text,'中文 😀');assert.ok(bytes-before<100);
  fs.appendFileSync(small,'{"type":"text","text":"partial');assert.equal(eventsSince(small,b.nextOffset).events.length,0);
  fs.appendFileSync(small,'"}\n');assert.equal(eventsSince(small,b.nextOffset).events[0].text,'partial');
});
test('transient Windows sharing failures retry without destroying previous job',t=>{
  const dir=fixture(t),job=createJob(dir,{worker:'fixture',task:'original'}),original=fs.renameSync;
  let attempts=0;t.mock.method(fs,'renameSync',function(...args){if(attempts++<2)throw Object.assign(new Error('sharing violation'),{code:'EPERM'});return original.apply(this,args);});syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  writeJob({...job,task:'new'});assert.equal(attempts,3);assert.equal(readJob(job).task,'new');
  t.mock.method(fs,'renameSync',()=>{throw Object.assign(new Error('sharing'),{code:'EPERM'});});syncBuiltinESMExports();
  assert.throws(()=>writeJob({...job,task:'must not land'}),/sharing/);assert.equal(readJob(job).task,'new');
  assert.ok(fs.readdirSync(join(dir,'jobs')).every(n=>!n.endsWith('.tmp')));
});
test('unchanged outsource status queries perform zero history reads after index warmup',t=>{
  const dir=fixture(t),run=createOutsourceRun(dir,{profileName:'fixture',task:'fixture'});
  for(let i=0;i<100;i++)appendOutsourceRunEvent(dir,{runId:run.id,type:'stream',text:'noise'.repeat(2000)},{readBack:false});
  listOutsourceRuns(dir,{includeEvents:false});
  const original=fs.readSync;let bytes=0;t.mock.method(fs,'readSync',function(...args){const n=original.apply(this,args);bytes+=n;return n;});syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  for(let i=0;i<10;i++)assert.equal(listOutsourceRuns(dir,{runId:run.id,includeEvents:false})[0].id,run.id);
  assert.equal(bytes,0);
});
test('resource admission queues low memory, resumes, and responds to abort without consuming slots',async t=>{
  const dir=fixture(t),policy={minFreeBytes:100,maxOutsource:1};let free=0,waiting;
  const admission=acquireResources({workersDir:dir,jobId:'a',memory:()=>free,policy,pollMs:5,onWaiting:i=>{waiting=i;}});
  await new Promise(r=>setTimeout(r,15));assert.equal(waiting.reason,'low-memory');free=200;const release=await admission;release();
  const controller=new AbortController();const blocked=acquireResources({workersDir:dir,jobId:'b',memory:()=>0,policy,signal:controller.signal,pollMs:5});controller.abort();await assert.rejects(blocked);
  assert.equal(resourcePolicy({},32*1024**3).maxOutsource,4);
});
test('outsource slots cap concurrent execution and employee coordinators do not consume those slots',async t=>{
  const dir=fixture(t),opts={workersDir:dir,outsource:true,memory:()=>1000,policy:{minFreeBytes:0,maxOutsource:1},pollMs:5};
  const first=await acquireResources({...opts,jobId:'first'});let admitted=false;
  const next=acquireResources({...opts,jobId:'second'}).then(release=>{admitted=true;return release;});
  await new Promise(r=>setTimeout(r,20));assert.equal(admitted,false);
  const coordinator=await acquireResources({...opts,outsource:false,jobId:'coordinator'});coordinator();
  first();const second=await next;assert.equal(admitted,true);second();assert.equal(fs.readdirSync(join(dir,'.resource-slots')).length,0);
});
test('worker list never triggers cold token statistics; tail conversation exposes older pages',async t=>{
  const dir=fixture(t),job=createJob(dir,{worker:'fixture',task:'test'}),router=buildRouter({workersDir:dir});
  for(let i=0;i<300;i++)fs.appendFileSync(job.eventFile,JSON.stringify({type:'text',text:`speech ${i}`})+'\n'+JSON.stringify({type:'tool'})+'\n');
  const tail=readPublicConversation(job,{page:true,tail:true,limit:40});assert.equal(tail.startOffset,260);assert.equal(tail.blocks[0].text,'speech 260');
  const older=readPublicConversation(job,{page:true,offset:220,limit:40});assert.equal(older.blocks.at(-1).text,'speech 259');
  let body;await router({method:'GET',url:'/api/workers',headers:{}},{writeHead(status){assert.equal(status,200);},end(data){body=JSON.parse(data);}});
  assert.equal(body.workers[0].tokenToday,null);
});
test('slow SSE consumers are disconnected rather than buffered forever',()=>{
  const b=createFactoryEventBroker({watch:false}),req=new EventEmitter();let writes=0,ended=false;
  b.handle(req,{writeHead(){},write(){return ++writes===1;},end(){ended=true;req.emit('close');}});
  b.publish(['workers']);assert.equal(ended,true);assert.equal(b.clientCount,0);b.close();
});

test('unread cursor consumes only appended bytes and does not double count a valid non-LF tail',t=>{
  const dir=fixture(t),file=join(dir,'unread.jsonl'),job={eventFile:file,createdAt:'2026-10-27'};
  fs.writeFileSync(file,JSON.stringify({type:'text',text:'hello',time:'a'})+'\n');
  assert.equal(jobEventCursor(job).eventOffset,1);
  const original=fs.readSync;let bytes=0;t.mock.method(fs,'readSync',function(...args){const n=original.apply(this,args);bytes+=n;return n;});syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  for(let i=0;i<10;i++)assert.equal(jobEventCursor(job).eventOffset,1);assert.equal(bytes,0);
  fs.appendFileSync(file,JSON.stringify({type:'text',text:'中文 😀',time:'b'}));
  assert.equal(jobEventCursor(job).eventOffset,2);assert.ok(bytes<100);
  fs.appendFileSync(file,'\n');assert.equal(jobEventCursor(job).eventOffset,2);
  fs.writeFileSync(file,JSON.stringify({type:'queued',time:'c'})+'\n');assert.equal(jobEventCursor(job).eventOffset,0);
});
