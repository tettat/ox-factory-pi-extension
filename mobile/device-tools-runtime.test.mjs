import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createJob,updateJob} from '../jobs.mjs';
import {createWebTalkRequest,acceptWebTalkRequest} from '../web-talk.mjs';
import {setPhoneAccess,phoneAccessForWorker,phoneAccessFile} from './device-tools-access.mjs';
import {createCodexPhoneRuntime,resolveCodexPhoneInvocation} from './device-tools-runtime.mjs';
import {writeJson} from './store.mjs';

const tid='01234567-89ab-cdef-0123-456789abcdef';
const source={kind:'android',deviceId:'phone_trusted_1234',name:'test phone',hubOrigin:'https://paired.example'};
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'ox-phone-runtime-')),dir=join(root,'.pi/workers');mkdirSync(dir,{recursive:true});
  t.after(()=>{assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep+'ox-phone-runtime-'));rmSync(root,{recursive:true,force:true});});
  const configFile=join(root,'.pi/mobile-cloudflare/connector-config.json');
  const config={workersDir:dir,hub:source.hubOrigin,credential:'c'.repeat(43),stateDir:join(root,'connector-state')};writeJson(configFile,config);
  const job=createJob(dir,{worker:'fixture',task:'synthetic runtime'});
  updateJob(job,{status:'running',ownerPid:process.pid,heartbeatAt:new Date().toISOString(),codexThreadId:tid,codexTurnId:'actual_turn_1234'});
  const grant=(actions=['calendar.list','calendar.events','calendar.create'])=>setPhoneAccess(dir,{actor:'user',worker:'fixture',connectorConfig:configFile,actions});
  const accepted=(j,s)=>{const request=createWebTalkRequest(dir,{worker:'fixture',from:'test',message:'synthetic request'},{trustedSourceDevice:s});acceptWebTalkRequest(dir,{requestId:request.id,jobId:j.id,deliveryMode:j.deliveryMode || 'queue'});return request;};
  const calls=[];
  const fetchImpl=async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return new Response(JSON.stringify({ok:true,command:{state:'queued'}}));};
  const runtime=()=>createCodexPhoneRuntime({workersDir:dir,threadId:tid,fetchImpl});
  const request={operationId:'runtime_operation_1234',createdAt:Date.now(),action:'calendar.list',body:{}};
  return {root,dir,job,config,configFile,grant,accepted,calls,fetchImpl,runtime,request};
}
test('real thread binding joins accepted request by jobId, not newest employee request',async t=>{
  const f=fixture(t);f.grant();f.accepted(f.job,source);
  createWebTalkRequest(f.dir,{worker:'fixture',message:'newer pending message'},{trustedSourceDevice:{...source,deviceId:'phone_unrelated_1234'}});
  const actual=resolveCodexPhoneInvocation(f.dir,tid);assert.equal(actual.jobId,f.job.id);assert.deepEqual(actual.sourceDevice,source);
  await f.runtime().execute('call',f.request);assert.equal(f.calls[0].body.deviceId,source.deviceId);
  const saved=readFileSync(join(f.dir,'phone-tools-operations',f.request.operationId+'.json'),'utf8');
  assert.ok(!saved.includes(f.config.credential));assert.ok(!saved.includes('phone_trusted'));assert.ok(!saved.includes('body'));
});

test('wait reads an owned receipt without re-submitting and still checks live job/grant',async t=>{
  const f=fixture(t);f.grant();f.accepted(f.job,source);await f.runtime().execute('call',f.request);
  const routes=[];
  const runtime=createCodexPhoneRuntime({workersDir:f.dir,threadId:tid,fetchImpl:async url=>{routes.push(url);return new Response(JSON.stringify({command:{state:'done',result:{ok:true,data:{}}}}));}});
  assert.equal((await runtime.execute('wait',{operationId:f.request.operationId})).command.state,'done');
  assert.deepEqual(routes,[source.hubOrigin+'/connector/device-tools/result']);
  await assert.rejects(runtime.execute('wait',{operationId:'unowned_operation_1'}),/OPERATION_NOT_OWNED/);
  f.grant([]);await assert.rejects(runtime.execute('wait',{operationId:f.request.operationId}),/LOCAL_DENIED/);
});
test('no active identity, ambiguous jobs, ended jobs and stale heartbeats fail closed',t=>{
  const f=fixture(t);
  assert.throws(()=>resolveCodexPhoneInvocation(f.dir,''),/RUNTIME_ID_REQUIRED/);
  assert.throws(()=>resolveCodexPhoneInvocation(f.dir,tid.replace('01234567','11111111')),/JOB_NOT_ACTIVE/);
  for(const patch of [{heartbeatAt:'2000-01-01T00:00:00Z'},{heartbeatAt:new Date(Date.now()+60000).toISOString()},{ownerPid:null},{status:'done'}]) {
    updateJob(f.job,{status:'running',ownerPid:process.pid,heartbeatAt:new Date().toISOString(),...patch});
    assert.throws(()=>resolveCodexPhoneInvocation(f.dir,tid),/JOB_NOT_ACTIVE/);
  }
  updateJob(f.job,{status:'running',heartbeatAt:new Date().toISOString()});
  const second=createJob(f.dir,{worker:'different-worker',task:'not newest fallback'});
  updateJob(second,{status:'running',codexThreadId:tid});assert.throws(()=>resolveCodexPhoneInvocation(f.dir,tid),/JOB_NOT_ACTIVE/);
});
test('employee cannot grant itself access; no grant means no credential/network use',async t=>{
  const f=fixture(t);
  assert.throws(()=>setPhoneAccess(f.dir,{actor:'fixture',worker:'fixture',connectorConfig:f.configFile,actions:['calendar.list']}),/ADMIN_REQUIRED/);
  assert.equal(existsSync(phoneAccessFile(f.dir)),false);
  await assert.rejects(f.runtime().execute('list'),/LOCAL_DENIED/);assert.equal(f.calls.length,0);
  f.grant(['calendar.list']);assert.deepEqual(phoneAccessForWorker(f.dir,'fixture').actions,['calendar.list']);
  await assert.rejects(f.runtime().execute('call',{...f.request,action:'calendar.create'}),/LOCAL_DENIED/);assert.equal(f.calls.length,0);
});
test('model cannot set identity, source, hub, credential or request config',async t=>{
  const f=fixture(t);f.grant();
  for(const key of ['worker','threadId','jobId','sourceDevice','hub','credential','connectorConfig']) await assert.rejects(f.runtime().execute('call',{...f.request,[key]:'spoof'}),/ARGUMENTS_INVALID/);
  await assert.rejects(f.runtime().execute('call',f.request),/TARGET_REQUIRED/);assert.equal(f.calls.length,0);
});
test('PC-origin job must explicitly target, and uses only the admin-selected Hub',async t=>{
  const f=fixture(t);f.grant();await f.runtime().execute('call',{...f.request,deviceId:'phone_explicit_1234'});
  assert.equal(f.calls[0].url,source.hubOrigin+'/connector/device-tools/call');assert.equal(f.calls[0].body.deviceId,'phone_explicit_1234');
});
test('same-source delivered steer works, mixed or unfinished steer never changes target',t=>{
  const f=fixture(t);f.accepted(f.job,source);
  const steer=createJob(f.dir,{worker:'fixture',task:'synthetic steer'});updateJob(steer,{deliveryMode:'steer',queuedBehind:f.job.id,status:'done'});f.accepted(steer,source);
  assert.deepEqual(resolveCodexPhoneInvocation(f.dir,tid).sourceDevice,source);
  updateJob(steer,{status:'running'});assert.throws(()=>resolveCodexPhoneInvocation(f.dir,tid),/SOURCE_AMBIGUOUS/);
  updateJob(steer,{status:'done',sourceDevice:{...source,deviceId:'phone_other_1234'}});assert.throws(()=>resolveCodexPhoneInvocation(f.dir,tid),/SOURCE_AMBIGUOUS/);
});
test('foreign phone source does not forward the authorized connector credential',async t=>{
  const f=fixture(t);f.grant();f.accepted(f.job,{...source,hubOrigin:'https://foreign.example'});
  await assert.rejects(f.runtime().execute('call',f.request),/HUB_NOT_CONFIGURED/);assert.equal(f.calls.length,0);
});
test('another known Hub is not automatically granted',async t=>{
  const f=fixture(t);f.grant();writeJson(join(f.root,'.pi/mobile-netlify/connector-config.json'),{...f.config,hub:'https://other.example',credential:'d'.repeat(43)});
  f.accepted(f.job,{...source,hubOrigin:'https://other.example'});
  await assert.rejects(f.runtime().execute('call',f.request),/HUB_NOT_AUTHORIZED/);assert.equal(f.calls.length,0);
});
test('explicitly approved source ingress follows trusted origin without changing PC default',async t=>{
  const f=fixture(t),other=join(f.root,'.pi/mobile-netlify/connector-config.json');
  writeJson(other,{...f.config,hub:'https://other.example',credential:'d'.repeat(43)});
  setPhoneAccess(f.dir,{actor:'user',worker:'fixture',connectorConfig:f.configFile,sourceConnectorConfigs:[other],actions:['calendar.list']});
  f.accepted(f.job,{...source,hubOrigin:'https://other.example'});
  await f.runtime().execute('call',f.request);
  assert.equal(f.calls[0].url,'https://other.example/connector/device-tools/call');
  assert.equal(phoneAccessForWorker(f.dir,'fixture').connectorConfig,f.configFile);
});
test('stable retries allowed; changed body, unowned result, other task and changed turn denied',async t=>{
  const f=fixture(t);f.grant();const call={...f.request,deviceId:source.deviceId};
  await f.runtime().execute('call',call);await f.runtime().execute('call',call);
  await assert.rejects(f.runtime().execute('call',{...call,createdAt:call.createdAt+1}),/OPERATION_CONFLICT/);
  await assert.rejects(f.runtime().execute('result',{operationId:'unknown_operation'}),/OPERATION_NOT_OWNED/);
  await f.runtime().execute('result',{operationId:call.operationId});await f.runtime().execute('ack',{operationId:call.operationId});
  updateJob(f.job,{codexTurnId:'different_turn'});
  await assert.rejects(f.runtime().execute('result',{operationId:call.operationId}),/OPERATION_NOT_OWNED/);assert.equal(f.calls.length,4);
});
test('permission revocation denies later calls and expired grants stay denied',async t=>{
  const f=fixture(t);f.grant();await f.runtime().execute('list');f.grant([]);
  await assert.rejects(f.runtime().execute('list'),/LOCAL_DENIED/);
  f.grant();assert.doesNotThrow(()=>phoneAccessForWorker(f.dir,'fixture',Date.now()+1e12));
  setPhoneAccess(f.dir,{actor:'user',worker:'fixture',connectorConfig:f.configFile,actions:['calendar.list'],expiresAt:Date.now()+5000});
  assert.throws(()=>phoneAccessForWorker(f.dir,'fixture',Date.now()+10000),/LOCAL_DENIED/);
});
test('job changes during resolution fail before transport',async t=>{
  const f=fixture(t);f.grant();let count=0;
  const runtime=createCodexPhoneRuntime({workersDir:f.dir,threadId:tid,fetchImpl:f.fetchImpl,lookup:(...args)=>{const value=resolveCodexPhoneInvocation(...args);if(++count===1)updateJob(f.job,{status:'done'});return value;}});
  await assert.rejects(runtime.execute('list'),/JOB_NOT_ACTIVE/);assert.equal(f.calls.length,0);
});
