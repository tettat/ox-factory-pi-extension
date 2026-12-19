'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {openBusiness}=require('../src/service/business.cjs');
const {codexAccounts}=require('../src/core/codex-accounts.cjs');
const {accountTransferRoutes}=require('../src/service/account-transfer-routes.cjs');
const {verifyTarget,handoff}=require('../src/core/codex-transfer.cjs');
const {DeskError}=require('../src/core/errors.cjs');
function fixture(t,legacy=false){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'ox-codex-swap-')),dir=path.join(home,'workspace-v1');
  const accounts=codexAccounts({home,factoryHome:path.join(home,'factory')});
  accounts.create('work','工作');accounts.create('empty','没登录');accounts.create('same','同一登录');
  const attempts=[],ops=[],state={};
  const scan=async()=>[{id:'codex',found:true,file:'fake'}];
  const identify=async(_row,profile)=>{if(profile.id==='empty')return {state:'login'};if(state.wait&&profile.id==='work')await state.wait;
    return {state:'available',key:(profile.id==='work'?(state.swapped?'3':'2'):'1').repeat(64)};};
  const runtimeOptions={scan,accounts,identifyAccount:identify,check:async()=>{},run:async input=>{
    attempts.push({text:input.text,source:input.nativeId,target:input.row.account?.id});input.onBind(input.nativeId||randomUUID());
    if(input.text==='已耗尽的任务')throw new DeskError('providerBusy');
    if(state.hold)await state.hold;
    return '答复 '+attempts.length;
  }};
  const open=()=>openBusiness(dir,{isolated:true,runtimeOptions});
  let biz=open();const business=(...x)=>biz.dispatch(...x);
  const routes=accountTransferRoutes({dir,business,accounts,changed:()=>{},legacyConnected:()=>legacy,verify:(a,i,prev)=>verifyTarget(a,i,prev,{scan,identify})});
  async function send(id,text){
    const operationId=randomUUID();ops.push(operationId);await business('send',{sessionId:id,operationId,text});
    for(let i=0;i<100;i++){
      const r=(await business('get',{id})).turns.at(-1);if(r.state!=='running')return r;
      await new Promise(r=>setTimeout(r,10));
    }
    throw Error('fixture timeout');
  }
  const binding=id=>routes['accounts.binding']({kind:'session',id});
  const change=(id,expected,accountId='work')=>routes['accounts.switch']({kind:'session',id,expected,accountId});
  t.after(()=>{biz.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:6});});
  return {accounts,attempts,business,state,binding,change,send,ops,restart(){biz.close();biz=open();}};
}
for(const legacy of [false,true]){
  test('quota exhaustion -> switch -> new native thread -> resume -> switch back, same history and other session untouched; legacy='+legacy,async t=>{
    const f=fixture(t,legacy);
    const {id}=await f.business('create',{title:'保持这个名字',providerId:'codex',model:'gpt-6.2-astra',effort:'high'});
    const other=await f.business('create',{title:'隔离',providerId:'codex'});
    await f.send(id,'计划 ABC-982');const failed=await f.send(id,'已耗尽的任务');assert.equal(failed.state,'failed');
    const prev=await f.binding(id);assert.equal(prev.accountId,'default');
    await assert.rejects(f.change(id,prev.expected,'same'),{code:'codexSameLogin'});
    await assert.rejects(f.change(id,prev.expected,'empty'),{code:'codexSwitchLogin'});
    const next=await f.change(id,prev.expected);assert.equal(next.accountId,'work');
    assert.equal(f.attempts.length,2);assert.equal(f.accounts.selection(),'default');
    await assert.rejects(f.change(id,prev.expected),{code:'codexSwitchChanged'});
    assert.equal((await f.binding(other.id)).accountId,'default');
    const repeat=await f.business('send',{sessionId:id,text:'已耗尽的任务',operationId:f.ops[1]});assert(repeat.duplicate);
    f.restart();
    const after=await f.business('get',{id});assert.equal(after.session.title,'保持这个名字');assert.equal(after.session.effort,'high');assert.equal(after.session.model,'gpt-6.2-astra');assert.equal(after.turns.length,2);
    assert.equal((await f.send(id,'继续')).state,'completed');
    const sent=f.attempts.at(-1);assert.equal(sent.target,'work');assert.equal(sent.source,null);assert.match(sent.text,/ABC-982/);assert.match(sent.text,/未完成，勿自动重试/);assert.match(sent.text,/当前用户消息：\n继续$/);
    await f.send(id,'第二轮');assert.ok(f.attempts.at(-1).source);assert.equal(f.attempts.at(-1).text,'第二轮');
    const again=await f.binding(id);await f.change(id,again.expected,'default');
    await f.send(id,'切回');assert.equal(f.attempts.at(-1).source,null);assert.match(f.attempts.at(-1).text,/第二轮/);
    assert.equal((await f.business('get',{id})).turns.length,5);assert.equal(f.attempts.length,5);
  });
}
test('busy session, changed record during verification, invalid scope, stale login and unprivileged calls fail closed',async t=>{
  const f=fixture(t);const {id}=await f.business('create',{title:'fixture',providerId:'codex'});
  const first=await f.binding(id);let unlock;f.state.hold=new Promise(r=>unlock=r);
  const sending=f.send(id,'running');assert.equal((await f.binding(id)).canSwitch,false);
  await assert.rejects(f.change(id,first.expected),{code:'codexSwitchBusy'});unlock();await sending;
  const second=await f.binding(id);let resume;f.state.wait=new Promise(r=>resume=r);
  const changing=f.change(id,second.expected);
  await f.send(id,'race');resume();await assert.rejects(changing,{code:'codexSwitchChanged'});
  const fresh=await f.binding(id);assert.equal(fresh.accountId,'default');
  await assert.rejects(f.change(id,fresh.expected,'../home'),{code:'invalid'});
  await assert.rejects(f.business('agent.tools.call',{name:'accounts.switch',input:{kind:'session',id,expected:fresh.expected,accountId:'work'}}));
  await f.change(id,fresh.expected);f.state.swapped=true;assert.equal((await f.send(id,'do not send')).state,'failed');assert.equal(f.attempts.length,2);
});
test('handoff ignores tool and delivery events, redacts credentials and favors recent messages',()=>{
  const text=handoff([{role:'assistant',text:'x'.repeat(30000)},{role:'tool',text:'INTERNAL'},{role:'assistant',text:'Steer accepted for active turn 1234'},{role:'user',text:'password: SOME_SECRET'},{role:'assistant',text:'RECENT'}],1000);
  assert.match(text,/RECENT/);assert.doesNotMatch(text,/SOME_SECRET|INTERNAL|Steer accepted/);assert(text.length<1200);
});
test('employee thread setup checks the live principal first and never sends a turn or reuses an old thread',async t=>{
  const {prepare}=require('../src/service/codex-transfer-host.cjs'),route=require('../src/core/codex-account-route.cjs');
  const calls=[],origin='ws://127.0.0.1:45001',threadId=randomUUID(),account={type:'fixture',id:'owner'};
  const real=globalThis.WebSocket;
  t.after(()=>{globalThis.WebSocket=real;});
  globalThis.WebSocket=class {
    constructor(url){assert.equal(url,origin);queueMicrotask(()=>this.onopen());}
    send(data){
      const {id,method,params}=JSON.parse(data);calls.push(method);
      if(method==='initialized')return;
      if(method==='account/read')assert.equal(params.refreshToken,false);
      if(method==='thread/start'){assert.equal(params.ephemeral,false);assert.equal(params.model,'demo');assert(!params.input);}
      const result=method==='account/read'?{account}:method==='thread/start'?{thread:{id:threadId}}:{};
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
    }
    close(){}
  };
  const input={account:{id:'factory'},key:route.identityKey(account),origin,worker:{model:'demo',codexThreadId:randomUUID()},cwd:os.tmpdir()};
  await assert.rejects(prepare({...input,key:'0'.repeat(64)}),{code:'codexLoginChanged'});
  assert.deepEqual(calls.splice(0),['initialize','initialized','account/read']);
  assert.deepEqual(await prepare(input),{url:origin,threadId});
  assert.deepEqual(calls.splice(0),['initialize','initialized','account/read','thread/start']);
  await assert.rejects(prepare({...input,worker:{...input.worker,codexThreadId:threadId}}),/no new thread/);
  await assert.rejects(prepare({...input,origin:'ws://example.com:45001'}),{code:'codexSwitchTarget'});
});
