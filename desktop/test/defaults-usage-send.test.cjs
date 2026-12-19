'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {openRuntime}=require('../src/core/runtime.cjs'),{SessionStore}=require('../src/core/store.cjs'),{EmployeeBridge}=require('../src/core/employee-bridge.cjs'),{Usage,local,range,record}=require('../src/core/usage.cjs'),{Promotions}=require('../src/core/promotion.cjs');
const msg=(id,text='测试消息')=>({sessionId:id,operationId:randomUUID(),text}),delay=ms=>new Promise(res=>setTimeout(res,ms));
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-default-fixture-')),calls=[];
  const opts={scan:async()=>['codex','claude'].map(id=>({id,name:id,found:true,adapter:'chat',file:'mock'})),check:async()=>{},
    run:async o=>{calls.push(o);o.onBind(o.nativeId||randomUUID());o.onUsage({input:9,cached:2,output:4});return o.text.startsWith('为下面')?'「小标题」':'固定答复';}};
  const rt=openRuntime(dir,opts);t.after(()=>{rt.close();fs.rmSync(dir,{recursive:true,force:true});});return {rt,calls,dir};}
test('optional name, persisted per-purpose choices; disabling titles incurs no extra call; explicit choice wins',async t=>{
  const {rt,calls,dir}=fixture(t),p=rt.store.prefs;assert.equal(rt.create({}).title,'新会话');assert.equal(rt.create({}).model,null);
  p.set({purpose:'session',providerId:'claude',model:'test-model'});p.set({purpose:'image',providerId:'codex',model:'image-choice'});
  const s=rt.create({title:'   '});assert.equal(s.providerId,'claude');assert.equal(s.model,'test-model');
  assert.equal(rt.create({providerId:'codex'}).model,null);assert.equal(rt.create({model:null}).model,null);
  rt.send(msg(s.id));await eventually(()=>rt.activeCount()===0);assert.equal(calls.length,1);assert.equal(rt.get({id:s.id}).session.title,'新会话');
  assert.deepEqual(p.resolve({purpose:'image'}),{providerId:'codex',model:'image-choice'});assert.equal(p.get().imageAdapter,false);
  // Read objective persistence without opening a second live session writer.
  const {DatabaseSync}=require('node:sqlite'),read=new DatabaseSync(path.join(dir,'desktop.sqlite'),{readOnly:true});
  assert.equal(read.prepare("SELECT model FROM model_defaults WHERE purpose='image'").get().model,'image-choice');read.close();
  assert.throws(()=>p.set({purpose:'title',providerId:'bad'}));p.set({purpose:'session',providerId:null});assert.equal(p.resolve({purpose:'session'}),null);
});
async function eventually(check){for(let i=0;i<100;i++){if(check())return;await delay(5);}assert(check());}
test('opt-in title after first turn, hidden single helper, title tokens reported without double counting',async t=>{
  const {rt,calls}=fixture(t),p=rt.store.prefs;p.set({purpose:'title',providerId:'claude',model:'fixture-title'});
  const s=rt.create({});assert.equal(calls.length,0);rt.send(msg(s.id));await eventually(()=>rt.activeCount()===0);
  assert.equal(rt.get({id:s.id}).session.title,'「小标题」');assert.equal(rt.list({}).items.length,1);assert.equal(calls[1].model,'fixture-title');
  rt.send(msg(s.id,'续聊'));await eventually(()=>rt.activeCount()===0);assert.equal(calls.length,3);
  const u=new Usage(rt,{root:null,init:async()=>{}},{}),v=await u.read({});assert.equal(v.desktop.totalTurns,3);assert.equal(v.desktop.measuredTurns,3);
  assert.deepEqual(v.desktop.totals,{input:27,cached:6,output:12,total:39});assert.equal(v.factory.available,false);assert.equal(record(rt.store.db,randomUUID(),{input:'42',output:0}),false);
  assert.throws(()=>range('2024-02-30'));await assert.rejects(u.read({days:90}));
});
test('only verified aggregate GETs, single flight, unknown and measured zero stay distinct',async t=>{
  const {rt}=fixture(t),lib={root:'fake',init:async()=>{}},hits=[],v={inputTokens:8,cachedInputTokens:2,outputTokens:2,totalTokens:10};
  const u=new Usage(rt,lib,{verified:async root=>root==='fake',request:async route=>{hits.push(route);await delay(8);
    return {code:200,value:route.includes('trend')?{days:[{date:'2026-01-02',...v}]}:{totals:v,workers:[{worker:'甲',source:'none',reported:v},{worker:'乙',reported:{totalTokens:0}}]}};}});
  const q={days:2,date:'2026-01-02'};const [a,b]=await Promise.all([u.read(q),u.read(q)]);assert.deepEqual(a,b);assert.equal(hits.length,2);assert.equal(a.factory.totals.total,10);
  assert.equal(a.factory.workers[0].total,null);assert.equal(a.factory.workers[1].total,0);await u.read(q);assert.equal(hits.length,2);
  lib.root=null;assert.equal((await u.read(q)).factory.available,false);assert.equal(local(new Date(2026,0,2)),'2026-01-02');
});
test('employee state: cold concurrent opens perform ONE owner/health/roster read; failed cold read cannot authorize send',async t=>{
  const s=new SessionStore(':memory:');t.after(()=>s.close());let n=0,list=0,health=0,valid=true;
  const root=path.resolve('fixture-test-only'),b=new EmployeeBridge(s,{listener:async()=>{n++;await delay(4);return valid?root:path.resolve('wrong');},request:async r=>{
    if(r==='/api/health'){health++;return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};}assert.equal(r,'/api/workers');list++;await delay(4);return {code:200,value:{workers:[{name:'甲'},{name:'乙'}]}};}});
  const states=await Promise.all(Array.from({length:14},(_,i)=>b.status(root,{name:i%2?'甲':'乙'})));
  assert(states.every(s=>s.canSend));assert.deepEqual([n,health,list],[1,1,1]);
  valid=false;assert.equal(await b.verified(root,true),false);assert.equal((await b.status(root,{name:'甲'})).canSend,false);
  const id='a'.repeat(64);await assert.rejects(b.talk(root,{id,name:'甲'},{id,mode:'steer',operationId:randomUUID(),text:'不投递'}),{code:'denied'});
});
test('promotion is consented, isolated, idempotent and never equates a receipt with hiring',async t=>{
  const {rt}=fixture(t),lib={root:'fake',init:async()=>{}},s=rt.create({title:'私密草稿'}),input={sessionId:s.id,operationId:randomUUID(),name:'甲',role:'reviewer'};
  let writes=0,roster=[],lost=false,valid=true;const api=new Promotions(rt,lib,{verified:async()=>valid,request:async (r,b)=>{
    if(r==='/api/workers')return {code:200,value:{workers:roster}};assert.equal(r,'/api/main-agent/talk');writes++;assert(!b.message.includes('私密草稿'));if(lost)throw Error('lost');
    return {code:202,value:{ok:true,request:{id:'mtalk_1234_abcdef',target:'main-agent',message:b.message}}};}});
  assert.equal(api.get({sessionId:s.id}).state,'none');await assert.rejects(api.request(input,async()=>{throw Error('operator cancelled');}));assert.equal(writes,0);
  roster=[{name:'甲'}];await assert.rejects(api.request(input,async()=>{}),{code:'duplicateEmployee'});roster=[];
  assert.equal((await api.request(input,async()=>{})).state,'requested');assert.equal((await api.request(input,()=>assert.fail())).state,'requested');assert.equal(writes,1);
  await assert.rejects(api.request({...input,operationId:randomUUID()},async()=>{}),{code:'conflict'});assert.equal(rt.get({id:s.id}).session.title,'私密草稿');
  const other={...input,name:'乙',sessionId:rt.create({}).id,operationId:randomUUID()};valid=false;await assert.rejects(api.request(other,async()=>{}));valid=true;lost=true;
  assert.equal((await api.request(other,async()=>{})).state,'unknown');await api.request(other,()=>assert.fail());assert.equal(writes,2);
});
