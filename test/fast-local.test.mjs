import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, appendFileSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { journalView } from '../journal-view.mjs';
import { createWebTalkRequest, getWebTalkRequest, listWebTalkRequests, claimWebTalkRequest,
  editWebTalkRequest, cancelWebTalkRequest, listPendingWebTalkRequests } from '../web-talk.mjs';
import { createWorkerTaskRequest, claimWorkerTaskRequest, getWorkerTaskRequest,
  hasProcessingWorkerTasks, recoverStaleWorkerTaskRequests } from '../task-requests.mjs';
import { grantPermission, listMessages, markMessageRead, sendAuthorizedMessage } from '../comm.mjs';
import { readWebJobReadState, markJobSnapshotRead } from '../web-job-read.mjs';
import { createUnifiedKernelServer } from '../unified-kernel-server.mjs';
import { createUnifiedEmployeeKernel } from '../unified-employee-kernel.mjs';
import { createJob, updateJob } from '../jobs.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ox-local-speed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('incremental journal: no duplicate folds, split UTF-8, legacy tails, replacement, growing rewrite and deletion', t => {
  const file = join(fixture(t), 'sample.jsonl');
  let calls = 0;
  const read = journalView(() => [], (v,e) => { calls++; v.push(e.n); });
  const line = n => JSON.stringify({ n })+'\n';
  assert.deepEqual(read(file), []);
  writeFileSync(file, line(1)+'broken\n');
  assert.deepEqual(read(file), [1]);
  assert.deepEqual(read(file), [1]);
  appendFileSync(file, line(2));
  assert.deepEqual(read(file), [1,2]);
  assert.equal(calls, 2);
  const buf = Buffer.from(line('甲乙'));
  appendFileSync(file, buf.subarray(0,7));
  assert.deepEqual(read(file), [1,2]);
  appendFileSync(file, buf.subarray(7,-1));
  assert.deepEqual(read(file), [1,2,'甲乙']);
  appendFileSync(file, '\n'+line(3));
  assert.deepEqual(read(file), [1,2,'甲乙',3]);
  writeFileSync(file, line(4));
  assert.deepEqual(read(file), [4]);
  writeFileSync(file, line(5)+line(6));
  assert.deepEqual(read(file), [5,6]);
  writeFileSync(file+'.new', line(7)+line(8));
  renameSync(file+'.new', file);
  assert.deepEqual(read(file), [7,8]);
  unlinkSync(file);
  assert.deepEqual(read(file), []);
});

test('detached projections preserve the original dedupe key and edits during claim/cancel', t => {
  const d=fixture(t), req={worker:'A', message:'one', idempotencyKey:'once-only-123'};
  const a=createWebTalkRequest(d,req);
  const view=listWebTalkRequests(d)[0];
  view.message='tamper'; view.events[0].message='tamper'; view.attachments.push({});
  assert.equal(getWebTalkRequest(d,a.id).message,'one');
  assert.equal(getWebTalkRequest(d,a.id).attachments.length,0);
  editWebTalkRequest(d,{requestId:a.id,message:'two'});
  assert.equal(createWebTalkRequest(d,req).message,'two');
  assert.throws(()=>createWebTalkRequest(d,{...req,message:'two'}),/conflict/);
  cancelWebTalkRequest(d,{requestId:a.id});
  assert.equal(claimWebTalkRequest(d,{requestId:a.id}),null);
  assert.deepEqual(listPendingWebTalkRequests(d),[]);
  assert.equal(getWebTalkRequest(d,a.id).events.length,3);
  const b=createWorkerTaskRequest(d,{from:'A',to:'B',task:'demo'});
  claimWorkerTaskRequest(d,{requestId:b.id});
  assert.equal(hasProcessingWorkerTasks(d),true);
  recoverStaleWorkerTaskRequests(d,{now:new Date(Date.now()+300000)});
  assert.equal(getWorkerTaskRequest(d,b.id).status,'pending');
  assert.equal(hasProcessingWorkerTasks(d),false);
});

test('read projections remain scoped, monotone and detached from callers', t=>{
  const d=fixture(t);
  grantPermission(d,{subject:'A',actions:['message:send'],targets:['B']});
  const msg=sendAuthorizedMessage(d,{from:'A',to:'B',content:'hello'});
  const inbox=listMessages(d,{worker:'B'});
  inbox[0].content='local';
  assert.equal(listMessages(d,{worker:'B'})[0].content,'hello');
  assert.equal(listMessages(d,{worker:'C'}).length,0);
  markMessageRead(d,{worker:'B',messageId:msg.id});
  assert.equal(listMessages(d,{worker:'B',unreadOnly:true}).length,0);
  const j=createJob(d,{worker:'B',task:'demo'});
  markJobSnapshotRead(d,j,{eventOffset:4});
  const seen=readWebJobReadState(d);
  seen.get(j.id).eventOffset=99; seen.clear();
  markJobSnapshotRead(d,j,{eventOffset:2});
  assert.equal(readWebJobReadState(d).get(j.id).eventOffset,4);
});

test('probe verifies bearer, origin and writer fence without entering the directory; regular status stays live',async t=>{
  const d=fixture(t), secret=randomBytes(32).toString('hex');
  let allowed=true, visits=0, status='idle';
  const kernel={workersDir:d,listWorkers(){visits++;return [{name:'A',status}]}};
  const server=createUnifiedKernelServer({kernel,secret,assertExclusive(){if(!allowed)throw Error('not owner')}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const auth={authorization:'Bearer '+secret};
  const get=(route,headers=auth)=>fetch('http://127.0.0.1:'+server.address().port+route,{headers});
  const probe='/status?probe=1';
  assert.equal((await get(probe,{})).status,401);
  assert.equal((await get(probe,{...auth,origin:'https://example.invalid'})).status,403);
  assert.deepEqual(await (await get(probe)).json(),{version:2,online:true,canSend:true});
  allowed=false;assert.equal((await (await get(probe)).json()).canSend,false);
  assert.equal(visits,0);
  allowed=true;
  const j=updateJob(createJob(d,{worker:'A',task:'one'}),{status:'done',summary:'first'});
  const normal=async()=> (await (await get('/status')).json()).workers[0];
  assert.equal((await normal()).lastTalkReply.contentPreview,'first');
  updateJob(j,{summary:'other'});status='working';
  const w=await normal();
  assert.equal(w.status,'working');
  assert.equal(w.lastTalkReply.contentPreview,'other');
  unlinkSync(j.jobFile);
  assert.equal((await normal()).lastTalkReply,undefined);
});

test('journal events wake a 60s poller, coalesce duplicate posts, and stop on close',async t=>{
  const d=fixture(t);let count=0;
  const kernel=createUnifiedEmployeeKernel({workersDir:d,workers:new Map([['A',{id:'A',backend:'codex',status:'idle',codexThreadId:'mock'}]]),
    pollIntervalMs:60000,hubSyncIntervalMs:0,backends:{codex:{run:async()=>{count++;return {exitCode:0,output:'ok'}}}}});
  t.after(()=>kernel.close({force:true}));
  const req={worker:'A',message:'once',idempotencyKey:'only-one-post'};
  const first=createWebTalkRequest(d,req);
  assert.equal(first.id,createWebTalkRequest(d,req).id);
  for(let i=0;i<120&&!count;i++)await sleep(20);
  assert.equal(count,1);
  await kernel.wait('wt_'+first.id,3000);
  await sleep(100);assert.equal(count,1);
  await kernel.close();
  const second=createWebTalkRequest(d,{worker:'A',message:'after'});
  await sleep(100);assert.equal(getWebTalkRequest(d,second.id).status,'pending');
});
