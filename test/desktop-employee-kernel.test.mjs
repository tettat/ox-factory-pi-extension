import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {assertLegacyWriterStopped,createDesktopEmployeeServer} from '../desktop-employee-kernel.mjs';
import {createAgyPilotKernel} from '../agy-pilot-kernel.mjs';

test('pure process-existence check never stops Pi or requires it to acknowledge',()=>{
  const read=()=>JSON.stringify({piPid:41,supervisorPid:42});
  assert.throws(()=>assertLegacyWriterStopped('fake',{read,signal:(pid,sig)=>{assert.equal(sig,0);assert.equal(pid,41);}}),/双写/);
  assert.doesNotThrow(()=>assertLegacyWriterStopped('fake',{read,signal:(_pid,sig)=>{assert.equal(sig,0);throw Object.assign(Error(),{code:'ESRCH'});}}));
});
test('direct desktop request, idempotent turn and public reply without Web or Pi',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ox-direct-desktop-')),secret=randomBytes(32).toString('hex');
  const worker={id:'合成博基米',backend:'agy',model:'gemini-4-neon-xhigh',thinking:'xhigh',agyConversationId:randomUUID(),agySessionInitialized:true,agyCwd:dir,avatar:'/api/avatars/bokimi.png'};
  let turns=0, exclusive=true;
  const kernel=createAgyPilotKernel({stateDir:dir,worker,run:({conversationId},emit)=>{
    assert.equal(conversationId,worker.agyConversationId);turns++;
    emit({type:'thinking',text:'private'});emit({type:'text',text:'独立内核回复'});return {exitCode:0,output:'独立内核回复'};
  }});
  const server=createDesktopEmployeeServer({worker,workersDir:dir,secret,kernel,assertExclusive:()=>{if(!exclusive)throw Error('collision');}});
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));kernel.close();rmSync(dir,{recursive:true,force:true});});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port,h={authorization:'Bearer '+secret,'content-type':'application/json'};
  assert.equal((await fetch(url+'/status')).status,401);
  assert.equal((await fetch(url+'/status',{headers:{...h,origin:'https://example.test'}})).status,403);
  const status=await (await fetch(url+'/status',{headers:h})).json();
  assert.equal(status.canSend,true);assert.equal(status.avatar,worker.avatar);
  const operationId=randomUUID(), body=JSON.stringify({operationId,text:'续上',mode:'queue'});
  const a=await fetch(url+'/talk',{method:'POST',headers:h,body});assert.equal(a.status,202);
  const first=await a.json();const j=await kernel.wait(operationId);assert.equal(first.jobId,j.id);
  const b=await (await fetch(url+'/talk',{method:'POST',headers:h,body})).json();assert.equal(b.jobId,j.id);assert.equal(turns,1);
  const r=await (await fetch(url+'/receipt?operationId='+operationId,{headers:h})).json();assert.equal(r.status,'completed');
  const speech=await (await fetch(url+'/speech?id='+j.id,{headers:h})).json();
  assert.deepEqual(speech.blocks.map(x=>x.text),['独立内核回复']);
  exclusive=false;
  assert.equal((await fetch(url+'/talk',{method:'POST',headers:h,body})).status,409);
  assert.equal(turns,1);
});
