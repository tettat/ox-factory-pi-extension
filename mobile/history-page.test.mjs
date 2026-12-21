import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { historyCursors } from './history-cursors.mjs';
import { historyDeltas, historyPage } from './history-page.mjs';
import { createFactoryAdapter } from './factory-adapter.mjs';
import { createDirectoryJobs } from './directory-jobs.mjs';
import { validateAction, commandDigest } from './protocol.mjs';
import { createJob, updateJob, appendJobEvent } from '../jobs.mjs';
import { buildWorkerJobUnreadSummary, jobEventCursor, readWebJobReadState } from '../web-job-read.mjs';
import { createWebTalkRequest } from '../web-talk.mjs';
import { once } from 'node:events';
import { createUnifiedKernelServer } from '../unified-kernel-server.mjs';

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'ox-history-'));
  const workersDir=join(root,'workers'), stateDir=join(root,'state');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {workersDir,stateDir};
}
test('pages are stable for mixed types, equal timestamps and arrivals at the head',()=>{
  const rows=Array.from({length:147},(_,i)=>({id:'id'+i,worker:'w',createdAt:'2026',status:'done'}));
  const jobs=rows.slice(0,64),talk=rows.slice(64,100),tasks=rows.slice(100);
  const page=p=>historyPage('owner:w',p,jobs,talk,tasks);
  const ids=r=>[...r.jobs,...r.talkRequests,...r.requests].map(x=>x.id);
  const first=page('head');assert.equal(ids(first).length,60);
  talk.push({id:'late',createdAt:'2027'});
  const second=page(first.next),third=page(second.next);
  assert.equal(ids(second).length,60);assert.equal(third.next,null);
  assert.deepEqual([...ids(first),...ids(second),...ids(third)].sort(),rows.map(r=>r.id).sort());
  assert.throws(()=>historyPage('owner:other',first.next,[],[],[]),/INVALID_HISTORY_PAGE/);
  assert.throws(()=>page('abc'),/INVALID_HISTORY_PAGE/);
  for(const body of [{page:'../secret'},{page:'cursor',readHistory:true},{page:'head',preview:true},{base:'a'.repeat(64)},{page:'head',base:'bad'}]){
    assert.throws(()=>validateAction('worker.detail',{worker:'w',...body}));
  }
  assert.throws(()=>validateAction('read.mark',{worker:'w',tokens:['example'],compact:'true'}));
});
test('running, queued and steered origins remain in the head outside the page',()=>{
  const rows=Array.from({length:95},(_,i)=>({id:'j'+i,createdAt:String(100+i),status:'done',worker:'w'}));
  rows[1].status='running';rows[2].status='queued';rows[94].deliveryMode='steer';rows[94].queuedBehind='j0';
  const head=historyPage('w','head',rows,[{id:'q',createdAt:'000',status:'pending'}],[]);
  for(const i of [0,1,2,94])assert.ok(head.jobs.some(j=>j.id==='j'+i));
  assert.equal(head.talkRequests[0].id,'q');
});
test('only matched scope and base may elide rows; live metadata, receipt and terminal changes are never cached',()=>{
  const delta=historyDeltas(), view=(status='running',token='a')=>({
    jobs:[{id:'j',status}],talkRequests:[{id:'r'}],requests:[],messages:[],
    worker:{status},historyRead:{token}
  });
  const first=delta('a',null,view());
  const same=delta('a',first.revision,view('running','b'));
  assert.equal(same.jobs.length,0);assert.equal(same.talkRequests.length,0);
  assert.equal(same.historyRead.token,'b');assert.equal(same.jobRevisions[0].id,'j');
  const changed=delta('a',same.revision,view('done'));
  assert.equal(changed.jobs[0].status,'done');assert.equal(changed.talkRequests.length,0);
  assert.equal(delta('b',first.revision,view()).jobs.length,1);
  assert.equal(historyDeltas()('a',first.revision,view()).jobs.length,1);
});
test('cold offsets survive restart, never store event content and are invalidated by append or corruption',t=>{
  const {workersDir,stateDir}=fixture(t);
  const j=updateJob(createJob(workersDir,{worker:'w',task:'private'}),{status:'done'});
  appendJobEvent(j,{type:'text',text:'private'});
  let reads=0;
  function make(){return historyCursors(stateDir,j=>{reads++;return jobEventCursor(j);});}
  let read=make();
  assert.equal(read(j).eventOffset,1);read.flush();
  const f=join(stateDir,'history-cursors-v1.json');
  assert.equal(readFileSync(f,'utf8').includes('private'),false);
  read=make();assert.equal(read(j).eventOffset,1);assert.equal(reads,1);
  appendJobEvent(j,{type:'text',text:'after'});
  assert.equal(read(j).eventOffset,2);assert.equal(reads,2);read.flush();
  writeFileSync(f,'[["bad",0]]');read=make();
  assert.equal(read(j).eventOffset,2);assert.equal(reads,3);read.flush();
  read({...j,status:'running'});read({...j,status:'running'});assert.equal(reads,5);
});
test('compact index reads only the requested worker, follows replacement and removes invalid files',async t=>{
  const {workersDir}=fixture(t);
  let clock=100;
  const a=createJob(workersDir,{worker:'w',task:'secret'}),b=createJob(workersDir,{worker:'other',task:'other'});
  const scan=createDirectoryJobs(workersDir,{watchChanges:true,clock:()=>clock});
  t.after(()=>scan.close());
  const [w,other]=await Promise.all([scan.forWorker('w'),scan.forWorker('other')]);
  assert.equal(w.length,1);assert.equal(w[0].task,undefined);assert.equal(other[0].id,b.id);
  assert.equal(scan.materialize(w[0]).task,'secret');
  updateJob(a,{status:'done',fullOutput:'updated'});
  assert.equal((await scan.find(a.id)).fullOutput,'updated');
  writeFileSync(a.jobFile,'{');clock+=60001;
  assert.equal((await scan.forWorker('w')).length,0);
  assert.equal(await scan.find('../outside'),null);
});
test('full adapter: read acknowledgement never swallows a later event, scroll is read-only and live grants still apply',async t=>{
  const {workersDir,stateDir}=fixture(t),worker='w', principalId='phone_fixture';
  let status='idle',lookups=0;
  const grants={[principalId]:{role:'operator',actor:'fixture'}};
  const adapter=createFactoryAdapter({workersDir,stateDir,persistHistory:true,grants,
    registry:()=>{lookups++;return [{name:worker,status}];}});
  t.after(()=>adapter.close());
  const command=(action,input)=>{
    const body=validateAction(action,input);
    return adapter.execute({id:randomUUID(),action,body,digest:commandDigest(action,body),role:'operator',principalId,expiresAt:Date.now()+30000});
  };
  const detail=opts=>command('worker.detail',{worker,...opts});
  for(let i=0;i<62;i++)updateJob(createJob(workersDir,{worker,task:'old'}),{status:'done',summary:'s'});
  const j=updateJob(createJob(workersDir,{worker,kind:'talk',task:'fixture'}),{status:'done',fullOutput:'answer'});
  appendJobEvent(j,{type:'text',text:'answer'});
  const first=await detail({page:'head',readHistory:true});
  assert.equal(first.jobs.length,60);assert.ok(first.next);assert.ok(first.historyRead.token);
  const old=await detail({page:first.next});
  assert.equal(old.jobs.length,3);assert.equal(old.historyRead,null);assert.equal(old.next,null);
  assert.equal(readWebJobReadState(workersDir).size,0);
  status='working';
  const same=await detail({page:'head',readHistory:true,base:first.revision});
  assert.equal(same.worker.status,'working');assert.equal(same.jobs.length,0);assert.equal(lookups,3);
  appendJobEvent(j,{type:'text',text:'unseen'});
  const ack=await command('read.mark',{worker,tokens:[first.historyRead.token],compact:true});
  assert.deepEqual(ack.acknowledged,[first.historyRead.revision]);assert.equal(lookups,4);
  assert.equal(buildWorkerJobUnreadSummary(workersDir,[j]).byJob.get(j.id).unreadEvents,1);
  createWebTalkRequest(workersDir,{worker,message:'fresh'});
  const next=await detail({page:'head',readHistory:true,base:same.revision});
  assert.equal(next.talkRequests[0].message,'fresh');assert.notEqual(next.historyRead.revision,first.historyRead.revision);
  assert.equal((await detail({})).jobs.length,30);
  grants[principalId].revoked=true;
  await assert.rejects(detail({page:'head',base:first.revision}),/LOCAL_GRANT_DENIED/);
});
test('light kernel directory still reads worker and active lane live; default and remote APIs keep job metadata',async t=>{
  const {workersDir}=fixture(t);
  const j=updateJob(createJob(workersDir,{worker:'w',kind:'talk',task:'test'}),{status:'done',summary:'hi'});
  let status='idle';
  const list=()=>[{name:'w',status,activeJobId:status==='working'?j.id:null}];
  const kernel={workersDir,listWorkers:list,listAllWorkers:list};
  const server=createUnifiedKernelServer({kernel,secret:randomBytes(32).toString('hex')});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const get=async(light=false,query='')=>(await (await fetch('http://127.0.0.1:'+server.address().port+'/api/workers'+query,
    {headers:light?{'x-ox-roster':'live-only'}:{}})).json()).workers[0];
  assert.equal((await get()).lastTalkReply.jobId,j.id);
  assert.equal((await get(true)).lastTalkReply,undefined);
  status='working';assert.equal((await get(true)).activeJobId,j.id);
  assert.equal((await get(true,'?includeRemote=1')).lastTalkReply.jobId,j.id);
});
