import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {pathToFileURL} from 'node:url';import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {captureHubRequest} from './cloudflare-runtime.mjs';
import {createMobileHub,initialState} from './hub.mjs';
import {createConnector} from './connector.mjs';
import {createFactoryAdapter} from './factory-adapter.mjs';
import {hash,token} from './protocol.mjs';
import {listWebTalkRequests} from '../web-talk.mjs';

// Optional OX_TEST_OLD_MOBILE = unmodified, local baseline source directory (never its live endpoint).
async function run(t,hubFactory,connectorFactory,adapterFactory,expected,oldHub=false){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-quota-mix-')),workersDir=path.join(dir,'workers');
  fs.mkdirSync(workersDir);t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const principalId='quota_fixture_viewer',deviceId='quota_device_one',credential=token(),code=token(),origin='https://quota.test.invalid';
  const state=initialState({principalId,deviceId,deviceName:'test',deviceSecret:credential,pairingCode:code});state.invitations[hash(code)].role='viewer';
  const writer='quota_fixture_writer',code2=token();state.invitations[hash(code2)]={principalId:writer,role:'operator',devices:[deviceId],expiresAt:Date.now()+60000};
  const hub=hubFactory({origin,stateStore:{read:()=>state,write:()=>{}}});t.after(()=>hub.server.removeAllListeners());
  const send=async(url,options={})=>{
    const req=new Request(url,options);const out=await captureHubRequest(hub,req,Buffer.from(await req.arrayBuffer()),'127.0.0.1');
    return new Response(out.body,{status:out.status,headers:out.headers});
  };
  const grants={[principalId]:{actor:'test',role:'viewer'},[writer]:{actor:'用户',role:'operator'}};let quotaCalls=0,finishQuota,entered,block;
  const adapter=adapterFactory({workersDir,stateDir:path.join(dir,'adapter'),registry:async()=>[{id:'quota_fixture_worker',name:'quota_fixture_worker',backend:'codex',status:'idle'}],grants,
    factoryFetch:async u=>({ok:true,json:async()=>u.pathname==='/api/tokens'?{totals:{},workers:[]}:{days:[]}}),
    accountQuota:async()=>{quotaCalls++;entered?.();if(block)await block;return {schema:1,checkedAt:Date.now(),accounts:[{provider:'codex',state:'available',windows:[{kind:'week',remainingPercent:72.25}]}]};}});
  const conn=connectorFactory({hub:origin,credential,stateDir:path.join(dir,'connector'),adapter,fetchImpl:send});t.after(()=>conn.close());
  await conn.cycle();
  const raw=await send(origin+'/api/state');assert.equal(raw.status,401);
  const login=await send(origin+'/api/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({code,name:'quota fixture'})});assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0],me=await (await send(origin+'/api/me',{headers:{cookie}})).json();
  const post=(body,id=randomUUID(),device=deviceId,csrf=me.csrf)=>send(origin+'/api/commands',{method:'POST',headers:{cookie,origin,'x-ox-csrf':csrf,'content-type':'application/json'},body:JSON.stringify({id,deviceId:device,action:'usage.read',body,createdAt:Date.now()})});
  const get=async path=>(await send(origin+path,{headers:{cookie}})).json();
  const directory=await get('/api/state');assert.equal(directory.devices[0].accountQuota===true,expected);
  assert.equal((await post({section:'accountQuota'},randomUUID(),deviceId,'wrong')).status,403);
  async function receipt(id,who=cookie){
    for(let i=0;i<20;i++){await conn.cycle();const r=await (await send(origin+'/api/commands/'+id,{headers:{cookie:who}})).json();if(['done','failed'].includes(r.command?.state))return r.command.result;await sleep(20);}
    throw Error('no receipt');
  }
  async function normalTalk(){
    const login2=await send(origin+'/api/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({code:code2,name:'fixture writer'})});
    const ck=login2.headers.get('set-cookie').split(';')[0],auth=await (await send(origin+'/api/me',{headers:{cookie:ck}})).json(),id=randomUUID();
    const sent=await send(origin+'/api/commands',{method:'POST',headers:{cookie:ck,origin,'x-ox-csrf':auth.csrf,'content-type':'application/json'},body:JSON.stringify({id,deviceId,action:'talk.send',createdAt:Date.now(),body:{worker:'quota_fixture_worker',message:'fixture only',mode:'queue',attachmentIds:[]}})});
    assert.equal(sent.status,202);assert.equal((await receipt(id,ck)).ok,true);
    assert.equal(listWebTalkRequests(workersDir,{worker:'quota_fixture_worker'}).length,1);
  }
  const quotaId=randomUUID(),tokenId=randomUUID(),args={section:'accountQuota',refresh:false};
  if(!expected){
    const denied=await post(args,quotaId);assert.equal(denied.status,oldHub?400:409);assert.equal((await denied.json()).error,oldHub?'UNKNOWN_FIELD':'ACCOUNT_QUOTA_UNSUPPORTED');
    assert.equal((await post({days:7},tokenId)).status,202);assert.ok((await receipt(tokenId)).data.report);await normalTalk();assert.equal(quotaCalls,0);return;
  }
  assert.equal((await post(args,randomUUID(),'quota_device_other')).status,403);
  // Independent slow reads: a held quota must not stall heartbeat/Token traffic (or employee messaging).
  const started=new Promise(y=>entered=y);block=new Promise(y=>finishQuota=y);
  assert.equal((await post(args,quotaId)).status,202);await conn.cycle();await started;
  try{assert.equal((await post({days:7},tokenId)).status,202);assert.ok((await receipt(tokenId)).data.report);await normalTalk();}
  finally{finishQuota();}
  const r=await receipt(quotaId);assert.equal(r.ok,true);assert.equal(r.data.accounts[0].windows[0].remainingPercent,72.25);
  const after=await get('/api/state');assert.deepEqual(after.commands,[]);assert.doesNotMatch(JSON.stringify(after),/remainingPercent/);
  grants[principalId].revoked=true;await conn.cycle({forceSnapshot:true});
  assert.equal((await post(args)).status,403);assert.equal((await send(origin+'/api/commands/'+quotaId,{headers:{cookie}})).status,404);assert.equal(quotaCalls,1);
}
test('paired viewer end-to-end via in-memory CF transport: exact scope, no public snapshot/outbox values, independent reads, revocation',t=>run(t,createMobileHub,createConnector,createFactoryAdapter,true));
const old=process.env.OX_TEST_OLD_MOBILE;
test('installed old Hub + new Connector: unsupported quota never queues; Token keeps working',{skip:!old},async t=>{
  const m=await import(pathToFileURL(path.join(old,'hub.mjs')));await run(t,m.createMobileHub,createConnector,createFactoryAdapter,false,true);
});
test('new Hub + installed old Connector: negotiates no quota; Token keeps working',{skip:!old},async t=>{
  const c=await import(pathToFileURL(path.join(old,'connector.mjs'))),a=await import(pathToFileURL(path.join(old,'factory-adapter.mjs')));
  await run(t,createMobileHub,c.createConnector,a.createFactoryAdapter,false);
});
