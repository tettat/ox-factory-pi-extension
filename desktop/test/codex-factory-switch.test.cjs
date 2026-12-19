'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {openBusiness}=require('../src/service/business.cjs');
const {codexAccounts}=require('../src/core/codex-accounts.cjs');
const {accountTransferRoutes}=require('../src/service/account-transfer-routes.cjs');
const {verifyTarget}=require('../src/core/codex-transfer.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){
  for(let n=0;n<300;n++){const r=await fn();if(r)return r;await delay(20);}
  throw Error('fixture timeout');
}
function fixture(t,legacy=false){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'ox-factory-account-test-')),dir=path.join(home,'workspace-v1');
  const factoryHome=path.join(home,'factory');
  fs.mkdirSync(factoryHome);
  const accounts=codexAccounts({home,factoryHome});
  accounts.create('second','账号 2');accounts.create('empty','未登录');accounts.create('other','账号 3');
  const attempts=[],state={},life={};
  const scan=async()=>[{id:'codex',found:true,file:'fake'}];
  const identify=async(_row,p)=>{
    if(p.id==='empty')return {state:'login'};
    if(state.pause&&p.id==='second')await state.pause;
    return {state:'available',key:({second:state.replace?'4':'2',other:'3'}[p.id]||'1').repeat(64)};
  };
  const runtimeOptions={scan,accounts,identifyAccount:identify,check:async()=>{},run:async input=>{
    attempts.push({text:input.text,old:input.nativeId,account:input.row.account?.id});
    input.onBind(input.nativeId||randomUUID());if(input.text==='hold')await state.hold;return 'fixture reply '+attempts.length;
  }};
  let biz;const open=()=>biz=openBusiness(dir,{isolated:true,runtimeOptions});open();
  const business=(...args)=>biz.dispatch(...args);
  const routes=accountTransferRoutes({dir,business,accounts,lifecycle:life,legacyConnected:()=>legacy,
    verify:(a,i,prev)=>verifyTarget(a,i,prev,{scan,identify})});
  const status=()=>routes['accounts.factoryStatus']({});
  const target=async(accountId,expected)=>routes['accounts.switchFactory']({accountId,expected:expected??(await status()).expected});
  const binding=id=>routes['accounts.binding']({kind:'session',id});
  const follow=async(id,value,expected)=>routes['accounts.setFollow']({kind:'session',id,follow:value,expected:expected??(await binding(id)).expected});
  const create=async(input={})=>(await business('create',{providerId:'codex',title:'fixture',...input})).id;
  const get=id=>business('get',{id});
  async function send(id,text){
    await business('send',{sessionId:id,operationId:randomUUID(),text});
    return until(async()=>{const r=(await get(id)).turns.at(-1);return r?.state!=='running'&&r;});
  }
  const done=()=>until(async()=>{const s=await status();return !s.running&&s;});
  t.after(()=>{life.close();biz.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:5});});
  return {home,dir,accounts,attempts,business,state,routes,create,status,target,binding,follow,get,send,done,life,
    restart(){biz.close();open();}};
}
for(const old of [false,true]){
  test('factory switch: inherit, pin, disable, unpin, no replay or timestamp churn, legacy='+old,async t=>{
    const f=fixture(t,old);
    const x=await f.create(),y=await f.create(),z=await f.create({codexAccount:'default'}),a=await f.create();
    await f.business('archive',{id:a,archived:true});await f.create({providerId:'agy'});
    await f.send(x,'keep this');const prior=await f.get(x);
    const prev=await f.binding(x);
    assert(prev.follow);assert(!(await f.binding(z)).follow);
    assert.equal((await f.follow(y,false)).follow,false);
    const eligible=await f.status();assert.equal(eligible.accountId,null);assert(!eligible.items.some(i=>i.id==='default'));
    await assert.rejects(f.target('empty'),{code:'codexSwitchLogin'});
    assert.equal(f.accounts.selection(),'default');assert.equal((await f.status()).accountId,null);
    await f.target('second');
    const r=await f.done();
    assert.deepEqual([r.applied,r.pinned,r.failed,r.accountId],[1,2,0,'second']);
    assert.equal(f.attempts.length,1);
    assert.equal((await f.get(x)).session.updatedAt,prior.session.updatedAt);
    assert.equal((await f.binding(x)).accountId,'second');
    assert.equal((await f.binding(y)).accountId,'default');assert.equal((await f.binding(a)).accountId,'default');
    assert.equal((await f.binding(z)).accountId,'default');
    assert.equal(f.accounts.selection(),'second');
    await assert.rejects(f.target('factory',eligible.expected),{code:'codexFactoryChanged'});
    await assert.rejects(f.follow(x,false,prev.expected),{code:'codexSwitchChanged'});
    const after=await f.send(x,'next');
    assert.equal(after.state,'completed');assert.equal(f.attempts[1].old,null);assert.equal(f.attempts[1].account,'second');
    assert.match(f.attempts[1].text,/keep this/);assert.match(f.attempts[1].text,/fixture reply 1/);
    const inherited=await f.create(),pinned=await f.create({codexAccount:'second'});
    assert.equal((await f.binding(inherited)).accountId,'second');assert((await f.binding(inherited)).follow);
    assert(!(await f.binding(pinned)).follow);
    assert.equal((await f.follow(y,true)).accountId,'second');
    const single=await f.routes['accounts.switch']({kind:'session',id:y,expected:(await f.binding(y)).expected,accountId:'other'});
    assert.equal(single.follow,false);
    await f.target('factory');const end=await f.done();assert.equal(end.failed,0);
    assert.equal((await f.binding(inherited)).accountId,'factory');
    assert.equal((await f.binding(pinned)).accountId,'second');
    assert.equal((await f.binding(y)).accountId,'other');
    assert.equal((await f.binding(x)).accountId,'factory');
    assert.equal(f.attempts.length,2);
    f.restart();assert.equal((await f.binding(pinned)).follow,false);assert.equal((await f.status()).accountId,'factory');
  });
}
test('pends until idle and uses the most recent requested target without resending',async t=>{
  const f=fixture(t),x=await f.create(),y=await f.create();
  let release;f.state.hold=new Promise(r=>release=r);
  const sent=f.send(x,'hold');await until(()=>f.attempts.length===1);
  await f.target('second');
  await until(async()=>{const s=await f.status();return s.waiting===1&&s.applied===1;});
  assert.equal((await f.binding(x)).accountId,'default');assert.equal((await f.binding(y)).accountId,'second');
  await assert.rejects(f.follow(x,false),{code:'codexSwitchBusy'});
  await f.target('other');
  await until(async()=>(await f.binding(y)).accountId==='other');
  release();assert.equal((await sent).state,'completed');
  const end=await f.done();assert.equal(end.applied,2);assert.equal(f.attempts.length,1);
  await f.send(x,'new task');
  assert.equal(f.attempts[1].account,'other');assert.match(f.attempts[1].text,/fixture reply 1/);
});
test('rejects invalid inputs, stale target changes, unauthenticated channels and invalid defaults',async t=>{
  const f=fixture(t),x=await f.create();
  const {expected}=await f.status();
  await assert.rejects(f.target('../bad',expected),{code:'invalid'});
  await assert.rejects(f.target('default',expected),{code:'codexSwitchTarget'});
  await assert.rejects(f.follow(x,'yes'),{code:'invalid'});
  await assert.rejects(f.business('agent.tools.call',{name:'accounts.switchFactory',input:{accountId:'second',expected}}));
  await assert.rejects(f.business('phone.sessions',{method:'accounts.switchFactory',body:{accountId:'second',expected}}));
  let release;f.state.pause=new Promise(r=>release=r);
  const changing=f.target('second',expected);
  await delay(25);f.accounts.setDefault('other');release();
  await assert.rejects(changing,{code:'codexFactoryChanged'});
  assert.equal((await f.binding(x)).accountId,'default');assert.equal(f.accounts.selection(),'other');
  await f.target('second');await f.done();
  f.state.replace=true;await assert.rejects(f.target('second'),{code:'codexLoginChanged'});
  assert.equal(f.attempts.length,0);
  const serial=JSON.stringify(await f.status());
  assert(!/principal|native_id|threadId|credential|fixture reply|workspace-v1/.test(serial));
});
test('durable queue resumes after restart; unchanged bindings do not overwrite live history',async t=>{
  const f=fixture(t,true),x=await f.create();
  await f.send(x,'first');
  const s=await f.target('second');assert(s.running);f.life.close();
  f.restart();
  const end=await f.done();assert.equal(end.applied,1);
  await f.send(x,'second');assert.equal(f.attempts.length,2);assert.equal(f.attempts[1].account,'second');
  await f.business('accounts.switchFactory',{accountId:'second',expected:(await f.status()).expected});
  await f.done();await f.send(x,'third');assert(f.attempts[2].old);assert.equal(f.attempts[2].text,'third');
});
test('independent employee questions inherit the selected default; a branch of a pinned conversation keeps its explicit account',async t=>{
  const f=fixture(t,true);
  await f.target('second');await f.done();
  const rt=require('../src/core/runtime.cjs').openRuntime(path.join(f.home,'branching'),{accounts:f.accounts,scan:async()=>[]});
  const messages=[{role:'user',text:'history',time:1},{role:'assistant',text:'answer',time:2}];
  try{
    const session={id:randomUUID(),providerId:'codex',title:'employee'};
    const x=rt.branch({session,messages});
    assert.equal(x.codexAccount,'second');
    const parent=rt.create({providerId:'codex',title:'explicit',codexAccount:'other'});
    assert.equal(rt.branch({session:parent,messages,inheritSettings:true}).codexAccount,'other');
    const legacy=await f.create({codexAccount:'default'});
    const db=new (require('node:sqlite').DatabaseSync)(path.join(f.dir,'desktop.sqlite'));
    try{db.prepare("UPDATE sessions SET context='[]',codex_account=NULL WHERE id=?").run(legacy);}finally{db.close();}
    const result=f.life.branched({id:legacy,providerId:'codex'});
    assert.equal(result.codexAccount,'second');assert.equal((await f.binding(legacy)).follow,true);
    assert.equal(f.attempts.length,0);
  }finally{rt.close();}
});
