import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationWindow } from './conversation-window.mjs';
import { createFactoryAdapter } from './factory-adapter.mjs';
import { commandDigest, validateAction } from './protocol.mjs';
import { appendJobEvent, createJob, updateJob } from '../jobs.mjs';

test('mobile foreground, background and final result keep the original job through a steer storm', async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'ox-steer-window-'));
  t.after(() => rmSync(tmp, {recursive:true, force:true}));
  const workersDir = join(tmp, 'workers'), worker = 'fixture';
  const raw='Steer accepted for active AGY session '+randomUUID();
  let directoryText=raw;
  const adapter = createFactoryAdapter({ workersDir, stateDir:join(tmp, 'connector'),
    registry:()=>[{name:worker,status:'busy',backend:'agy',lastTalkReply:{contentPreview:directoryText}}], grants:{mobile_fixture:{actor:worker, role:'viewer'}} });
  const run=(action,input)=>{const body=validateAction(action,input);return adapter.execute({id:randomUUID(),role:'viewer',principalId:'mobile_fixture',action,body,
    expiresAt:Date.now()+30000,digest:commandDigest(action,body)});};
  let n=0;
  function job(patch){return updateJob(createJob(workersDir,{worker,kind:'talk',project:'talk',task:'fixture'}),
    {createdAt:new Date(1700000000000+n++*1000).toISOString(),...patch});}
  const parent=job({status:'running'});
  appendJobEvent(parent,{type:'text',text:'真实进展'});
  for(let i=0;i<40;i++){
    const j=job({status:'done',turns:0,deliveryMode:'steer',queuedBehind:parent.id,summary:raw,fullOutput:raw});
    appendJobEvent(parent,{type:'steer',text:'补充 '+i,queuedJobId:j.id});
  }
  for(const preview of [true,false]){
    const detail=await run('worker.detail',{worker,...(preview?{preview:true}:{})});
    assert.equal(detail.worker.lastTalkReply.contentPreview,'插话已送达');
    assert.equal(detail.jobs.length,30);assert.equal(new Set(detail.jobs.map(j=>j.id)).size,30);
    const p=detail.jobs.find(j=>j.id===parent.id);
    assert.equal(p.reply,'真实进展');assert.equal(p.publicConversation[0].text,'真实进展');
    assert.equal(p.publicConversation.length,preview?12:41);
    const end=detail.jobs.at(-1);assert.equal(end.reply,'已送达');assert.equal(end.summary,'已送达');
    assert.equal(end.actualDelivery,'injected');assert.equal(end.queuedBehind,parent.id);
    assert.equal((await run('job.detail',{jobId:end.id})).reply,'已送达');
  }
  updateJob(parent,{status:'done',turns:1,summary:'摘要',fullOutput:'最终答复（不是摘要）'});
  const finished=await run('worker.detail',{worker});
  assert.equal(finished.jobs.find(j=>j.id===parent.id)?.reply,'最终答复（不是摘要）');
  // A real independent model turn talking ABOUT this notification is not a receipt.
  const real=job({status:'done',turns:1,deliveryMode:'steer',fullOutput:raw,summary:raw});
  assert.equal((await run('job.detail',{jobId:real.id})).reply,raw);
  directoryText='说明：'+raw;assert.equal((await adapter.snapshot()).workers[0].lastTalkReply.contentPreview,directoryText);
});

test('independent running job is pinned even without a receipt link; other workers cannot be pulled by a reference',()=>{
  const all=Array.from({length:40},(_,i)=>({id:String(i),worker:'A',status:i===0?'running':'done'}));
  all[0].queuedBehind='previous';
  all[1].worker='B';all[39].queuedBehind='1';all[39].deliveryMode='steer';
  const {jobs}=conversationWindow(all);assert.equal(jobs[0].id,'0');assert.equal(jobs.length,30);
  assert(!jobs.some(j=>j.id==='1'));assert.equal(jobs.at(-1).id,'39');
});
