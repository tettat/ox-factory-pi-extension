import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { buildRouter } from '../web-server.mjs';
import { createJob, updateJob } from '../jobs.mjs';
import { writeNotificationSettings } from '../notifications.mjs';
import { readWorkerAttention, workerAttention, decorateWorkerAttention, setWorkerAttention } from '../worker-attention.mjs';
const registry = new Map(['Boss', 'Alice', 'Bob'].map(n => [n, { status: 'idle' }]));
test('manager defaults mute, explicit follow overrides, reset restores default, real unread retained', () => {
 const dir=mkdtempSync(join(tmpdir(),'factory-attention-'));
 try {
  assert.equal(workerAttention(readWorkerAttention(dir),'Alice').effectiveAttention,'follow');
  setWorkerAttention(dir,{worker:'Alice',manager:'Boss'},registry);
  assert.equal(workerAttention(readWorkerAttention(dir),'Alice').effectiveAttention,'mute');
  let view=decorateWorkerAttention(readWorkerAttention(dir),{name:'Alice',unreadCount:9});assert.equal(view.humanUnreadCount,0);assert.equal(view.unreadCount,9);
  setWorkerAttention(dir,{worker:'Alice',attention:'follow'},registry);
  assert.equal(workerAttention(readWorkerAttention(dir),'Alice').manager,'Boss');assert.equal(workerAttention(readWorkerAttention(dir),'Alice').effectiveAttention,'follow');
  setWorkerAttention(dir,{worker:'Alice',attention:'collapse'},registry);assert.equal(workerAttention(readWorkerAttention(dir),'Alice').effectiveAttention,'collapse');
  setWorkerAttention(dir,{worker:'Alice',manager:null},registry);assert.equal(workerAttention(readWorkerAttention(dir),'Alice').effectiveAttention,'collapse');
  setWorkerAttention(dir,{worker:'Alice',attention:'auto'},registry);assert.equal(workerAttention(readWorkerAttention(dir),'Alice').effectiveAttention,'follow');
 } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('self management, cycles, missing names, remote ids and invalid attention are rejected without writing',()=>{
 const dir=mkdtempSync(join(tmpdir(),'factory-attention-invalid-'));
 try {
  setWorkerAttention(dir,{worker:'Alice',manager:'Boss'},registry);
  for(const input of [{worker:'Boss',manager:'Alice'},{worker:'Bob',manager:'Bob'},{worker:'Bob',manager:'missing'},{worker:'remote:device:Alice',attention:'follow'},{worker:'Bob',attention:'bad'}])assert.throws(()=>setWorkerAttention(dir,input,registry));
  assert.equal(readWorkerAttention(dir).size,1);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
test('API validates origin and cycle, changes no original job read state, notifies only followed employees',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'factory-attention-api-')),file=join(dir,'main.jsonl'),prev=process.env.OX_FACTORY_MAIN_SESSION_FILE;
 writeFileSync(file,[...registry.keys()].map(workerId=>JSON.stringify({type:'custom',customType:'ox-worker-hire',data:{workerId,backend:'codex',role:'programmer'}})).join('\n'));
 process.env.OX_FACTORY_MAIN_SESSION_FILE=file;
 const server=createServer(buildRouter({workersDir:dir}));
 try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
  const patch=(body,origin=base)=>fetch(base+'/api/worker-attention',{method:'PATCH',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
  assert.equal((await patch({worker:'Alice',manager:'Boss'},null)).status,403);
  assert.equal((await patch({worker:'Alice',manager:'Boss'},'https://evil.example')).status,403);
  assert.equal((await patch({worker:'Alice',manager:'Boss'})).status,200);
  const job=createJob(dir,{worker:'Alice',kind:'talk',task:'test'});
  updateJob(job,{status:'done',finishedAt:new Date().toISOString(),summary:'结果'});
  writeNotificationSettings(dir,{enabled:true,jobTerminal:{enabled:true,statuses:['done']}});
  const muted=await(await fetch(base+'/api/notifications')).json();assert.equal(muted.notifications.length,0);
  const roster=await(await fetch(base+'/api/workers')).json();
  const alice=roster.workers.find(w=>w.name==='Alice');assert.equal(alice.manager,'Boss');assert.equal(alice.effectiveAttention,'mute');assert.equal(alice.humanUnreadCount,0);
  const detail=await(await fetch(base+'/api/workers/Alice')).json();assert.equal(detail.manager,'Boss');assert.equal(detail.effectiveAttention,'mute');
  assert.equal((await patch({worker:'Boss',manager:'Alice'})).status,400);
  assert.equal((await patch({worker:'Alice',attention:'follow'})).status,200);
  const data=await(await fetch(base+'/api/worker-attention')).json();let a=data.workers.find(w=>w.worker==='Alice');assert.equal(a.manager,'Boss');assert.equal(a.effectiveAttention,'follow');
  const followed=await(await fetch(base+'/api/notifications')).json();assert.equal(followed.notifications.length,1);
 }finally{await new Promise(r=>server.close(r));if(prev===undefined)delete process.env.OX_FACTORY_MAIN_SESSION_FILE;else process.env.OX_FACTORY_MAIN_SESSION_FILE=prev;rmSync(dir,{recursive:true,force:true});}
});
