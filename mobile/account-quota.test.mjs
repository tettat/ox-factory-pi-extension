import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {codexWindows,agyWindows,glmWindows,kimiWindows,createQuotaService,providers,AUTO_TTL,MANUAL_TTL} from './account-quota-values.mjs';
import {factorySocket,readGlm} from './account-quota-local.mjs';
import {createFactoryAdapter} from './factory-adapter.mjs';
import {validateAction,commandDigest} from './protocol.mjs';
import {readQuota} from '../codex-quota-monitor.mjs';
const t0=1796976000000, tmp=t=>{const dir=mkdtempSync(join(tmpdir(),'quota-unit-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
test('quota and Token sections are mutually exclusive; no dynamic URL/path/CLI/account selector',()=>{
  assert.deepEqual(validateAction('usage.read',{days:7}),{days:7});
  assert.deepEqual(validateAction('usage.read',{section:'accountQuota'}),{section:'accountQuota',refresh:false});
  for(const b of [{section:null},{section:'other'},{refresh:true},{section:'accountQuota',days:7},{section:'accountQuota',date:'2026-12-11'},{section:'accountQuota',refresh:'1'},{section:'accountQuota',file:'/private'}, {section:'accountQuota',provider:'agy'}]) assert.throws(()=>validateAction('usage.read',b));
});
test('strict windows, actual zero, missing resets, bad units and safe group labels',()=>{
  const codex=codexWindows({limits:{'secret@private.example':{primary:{usedPercent:100,windowDurationMins:300,resetsAt:t0/1000},secondary:{resetsAt:t0}}}});
  assert.deepEqual(codex.map(w=>[w.kind,w.remainingPercent,w.resetAt]),[['5h',0,t0],['secondary',null,t0]]);
  assert.doesNotMatch(JSON.stringify(codex),/private|secret/);
  const agy=agyWindows({command:{data:{groups:[{name:'secret label',buckets:[{window:'weekly',remaining_fraction:1},{window:'5h',remaining_fraction:null},{window:'weekly',remaining_fraction:0.12,reset_time:new Date(t0).toISOString()},{disabled:true,remaining_fraction:0},{reset_time:'1970-01-01T00:00:00Z',remaining_fraction:0}]}]}}});
  assert.deepEqual(agy.map(w=>[w.remainingPercent,w.resetAt]),[[100,null],[null,null],[12,t0]]);assert.doesNotMatch(JSON.stringify(agy),/secret/);
  assert.deepEqual(kimiWindows({code:0,data:{quota:{usages:{limit5h:{usedRatio:0},limit7d:{usedRatio:'0'}}}}}).map(w=>w.remainingPercent),[100,null]);
  assert.equal(glmWindows({code:200,data:{limits:[{percentage:-1,unit:3}]}})[0].remainingPercent,null);
});
test('one factory Codex row; bounded local cache and singleflight even on manual refresh',async()=>{
  let time=t0,hits=0;const readers=Object.fromEntries(providers.map(k=>[k,async()=>{hits++;await Promise.resolve();
    if(k==='glm')throw Object.assign(Error('credential not for transport'),{code:'QUOTA_LOGIN_REQUIRED'});
    if(k==='kimi')throw Error('PRIVATE_ERROR');
    return [{kind:'week',remainingPercent:0,resetAt:t0+1000,group:'',minutes:10080}];}]));
  const get=createQuotaService({readers,now:()=>time});assert.equal(hits,0);
  const [a,b]=await Promise.all([get(),get(true)]);assert.deepEqual(a,b);assert.equal(hits,4);assert.equal(a.accounts.filter(x=>x.provider==='codex').length,1);
  assert.deepEqual(a.accounts.map(x=>x.state),['available','available','login','unavailable']);assert.deepEqual(a.accounts[2].windows,[]);
  assert.doesNotMatch(JSON.stringify(a),/credential|PRIVATE_ERROR/);time+=MANUAL_TTL-1;await get(true);assert.equal(hits,4);
  time++;await get();assert.equal(hits,4);await get(true);assert.equal(hits,8);time+=AUTO_TTL;await get();assert.equal(hits,12);
});
test('factory Codex is one fixed loopback socket; safe failure does not switch to desktop',()=>{
  assert.equal(factorySocket({OX_CODEX_ISOLATED_URL:'ws://127.0.0.1:6552',OX_CODEX_APP_SERVER_URL:'ws://127.0.0.1:6553'}),'ws://127.0.0.1:6552/');
  assert.equal(factorySocket({},'ws://localhost:53212'),'ws://127.0.0.1:53212/');
  assert.equal(factorySocket({OX_CODEX_ISOLATED_URL:'ws://127.0.0.1:53213'},'ws://127.0.0.1:53212'),'ws://127.0.0.1:53212/');
  assert.throws(()=>factorySocket({},'ws://untrusted.example:53212'));
  for(const u of ['ws://remote.example:3456','wss://127.0.0.1:5555','ws://u:p@127.0.0.1:6552','ws://127.0.0.1:6552/?token=abcdef'])assert.throws(()=>factorySocket({OX_CODEX_ISOLATED_URL:u}));
});
test('Codex RPC has no thread or turn calls; auth, forbidden and unsupported are distinct and redacted',async()=>{
  for(const [message,code] of [['401 Unauthorized','QUOTA_LOGIN_REQUIRED'],['403 forbidden','QUOTA_ACCESS_DENIED'],['unknown method','QUOTA_UNAVAILABLE']]){
    const methods=[];
    const open=()=>{const s={close(){},send(raw){const v=JSON.parse(raw);methods.push(v.method);if(!v.id)return;
      queueMicrotask(()=>s.onmessage({data:JSON.stringify(v.id===1?{id:1,result:{}}:{id:2,error:{code:-32600,message:message+' private account details'}})}));}};
      queueMicrotask(()=>s.onopen());return s;};
    await assert.rejects(readQuota('ws://127.0.0.1:9988',2000,open),e=>e.code===code&&!e.message.includes('private'));
    assert.deepEqual(methods,['initialize','initialized','account/rateLimits/read']);
  }
});
test('GLM consults only the active authorized official Coding Plan profile, no redirect/key on the wire',async t=>{
  const dir=join(tmp(t),'.pi','workers'),cfg=join(dir,'config');mkdirSync(cfg,{recursive:true});
  const file=join(cfg,'zcode-provider.json'),secret='synthetic.credential';
  const set=(url,key)=>writeFileSync(file,JSON.stringify({config:{defaultModelSelection:{providerId:'one'},providerConfigRules:{providerRules:[{providerId:'other',config:{}},{providerId:'one',config:{api:{baseUrl:url},access:{apiKey:key}}}]}}}));
  const url='https://open.bigmodel.cn/api/coding/paas/v4';let calls=0;
  set('https://untrusted.invalid/test',secret);await assert.rejects(readGlm(dir,async()=>{calls++}));assert.equal(calls,0);
  set(url,'');await assert.rejects(readGlm(dir),{code:'QUOTA_LOGIN_REQUIRED'});
  set(url,secret);const windows=await readGlm(dir,async(u,o)=>{calls++;assert.equal(u,'https://open.bigmodel.cn/api/monitor/usage/quota/limit');assert.equal(o.redirect,'error');assert.equal(o.headers.authorization,secret);return Response.json({success:true,data:{limits:[{type:'TOKENS_LIMIT',unit:3,percentage:20,nextResetTime:t0,credential:secret}]}});});
  assert.equal(windows[0].remainingPercent,80);assert.doesNotMatch(JSON.stringify(windows),/synthetic|credential/);
  await assert.rejects(readGlm(dir,async()=>new Response('',{status:401})),{code:'QUOTA_LOGIN_REQUIRED'});
  await assert.rejects(readGlm(dir,async()=>new Response('',{status:403})),{code:'QUOTA_ACCESS_DENIED'});
  await assert.rejects(readGlm(dir,async()=>new Response('',{status:503})),{code:'QUOTA_UNAVAILABLE'});
});
test('cached quota cannot bypass current local grant; directory snapshots and ordinary Token reads never call providers',async t=>{
  const dir=tmp(t),workersDir=join(dir,'workers');mkdirSync(workersDir);const principalId='quota_owner';const grants={[principalId]:{actor:'user',role:'viewer'}};let queries=0;
  const adapter=createFactoryAdapter({workersDir,stateDir:join(dir,'state'),registry:async()=>[],grants,
    factoryFetch:async url=>({ok:true,json:async()=>url.pathname==='/api/tokens'?{workers:[],totals:{}}:{days:[]}}),
    accountQuota:async refresh=>{queries++;return {schema:1,checkedAt:t0,accounts:[],refresh};}});
  const call=(body)=>adapter.execute({id:randomUUID(),principalId,role:'viewer',action:'usage.read',body,digest:commandDigest('usage.read',validateAction('usage.read',body)),expiresAt:Date.now()+60000});
  const snapshot=await adapter.snapshot();assert.ok(snapshot.capabilities.includes('account-quota-v1'));assert.equal(queries,0);assert.doesNotMatch(JSON.stringify(snapshot),/remainingPercent/);
  await call({days:7});assert.equal(queries,0);assert.equal((await call({section:'accountQuota',refresh:true})).refresh,true);
  grants[principalId].revoked=true;await assert.rejects(call({section:'accountQuota'}),{code:'LOCAL_GRANT_DENIED'});assert.equal(queries,1);
});
