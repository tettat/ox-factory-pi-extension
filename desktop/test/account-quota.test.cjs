'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {mkdtemp,rm}=require('node:fs/promises'),{tmpdir}=require('node:os'),path=require('node:path');
const q=require('../src/service/account-quota.cjs');
const at='2026-12-10T07:27:02.000Z';
test('normalizes each supplier without treating blank or epoch windows as zero',()=>{
  assert.deepEqual(q.codexWindows({rateLimits:{primary:{usedPercent:25,windowDurationMins:10080,resetsAt:Date.parse(at)/1000},secondary:null}}),
    [{label:'7 天',group:'codex',remainingPercent:75,resetAt:at}]);
  assert.deepEqual(q.agyWindows({command:{data:{groups:[{name:'Gemini Models',buckets:[
    {window:'weekly',remaining_fraction:.58,reset_time:at},{window:'5h',remaining_fraction:1,reset_time:'1970-01-01T00:00:00Z'}
  ]}]}}}),[{label:'每周',group:'Gemini Models',remainingPercent:58,resetAt:at}]);
  assert.equal(q.kimiWindows({code:0,data:{quota:{usages:{limit7d:{usedRatio:.0005,resetAt:at}}}}})[0].remainingPercent,99.95);
  assert.equal(q.glmWindows({code:200,data:{limits:[{percentage:34,type:'TOKENS_LIMIT',unit:3,nextResetTime:Date.parse(at)}]}})[0].remainingPercent,66);
  assert.deepEqual(q.codexWindows({rateLimits:{primary:{usedPercent:null}}}),[]);
});
test('reads only the selected official coding-plan credential and never paygo or custom hosts',()=>{
  const make=baseUrl=>({config:{defaultModelSelection:{providerId:'selected'},providerConfigRules:{providerRules:[
    {providerId:'selected',config:{api:{baseUrl},access:{apiKey:'fixture.test_value'}}}
  ]}}});
  assert.equal(q.glmCredential(make('https://open.bigmodel.cn/api/coding/paas/v4/')).endpoint,'https://open.bigmodel.cn/api/monitor/usage/quota/limit');
  assert.equal(q.glmCredential(make('https://open.bigmodel.cn/api/paas/v4')),null);
  assert.equal(q.glmCredential(make('https://example.invalid/api/coding/paas/v4')),null);
});
test('slow/unavailable provider does not falsify other results and polling coalesces',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'ox-quota-test-'));t.after(()=>rm(home,{recursive:true,force:true}));
  let clock=Date.parse(at),reads=0;
  const quota=q.createAccountQuota({home,cwd:home,now:()=>clock,discover:async()=>['agy','kimi','codex'].map(id=>({id,file:'fixture'})),
    run:async(_file,args)=>{assert.deepEqual(args,['usage','--json']);reads++;return {ok:false};},
    codex:async()=>[{label:'5 小时',group:'',remainingPercent:82,resetAt:at}],kimi:async()=>{throw Object.assign(Error('private'),{code:'login'});}});
  const [x,y]=await Promise.all([quota({refresh:true}),quota({refresh:true})]);assert.equal(reads,1);assert.deepEqual(x,y);
  const a=Object.fromEntries(x.accounts.map(z=>[z.provider,z]));
  assert.equal(a.codex.state,'available');assert.equal(a.agy.state,'unavailable');assert.equal(a.kimi.state,'login');assert.equal(a.pi.state,'noUnifiedQuota');assert(!JSON.stringify(x).includes('private'));
  await quota({refresh:true});assert.equal(reads,1);clock+=12001;await quota({refresh:true});assert.equal(reads,2);
});
test('Codex compares actual binary versions, not PATH order or npm shims',async()=>{
  const {discover}=require('../src/core/providers.cjs');
  const a='C:\\old\\codex.exe',b='C:\\new\\codex.exe',c='C:\\newer\\codex.exe';
  const files=new Map([[a,'0.153.4'],[b,'0.169.0-alpha.9'],[c,'0.169.0-alpha.11.1']]),checks=[];
  const rows=await discover({env:{PATH:'C:\\old;C:\\new;C:\\newer'},platform:'win32',arch:'x64',home:'C:\\home',cwd:'C:\\work',
    find:async f=>files.has(f)?f:null,readDirs:async()=>[],versionOf:async f=>{checks.push(f);return files.get(f);}});
  assert.equal(rows.find(x=>x.id==='codex').file,c);assert.equal(checks.length,3);
});
