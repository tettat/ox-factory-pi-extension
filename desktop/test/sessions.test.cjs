'use strict';
const { test } = require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');const {tmpdir}=require('node:os');const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {SessionStore}=require('../src/core/store.cjs');const {openRuntime}=require('../src/core/runtime.cjs');
function tmp(t){const d=mkdtempSync(path.join(tmpdir(),'ox-session-test-'));t.after(()=>rmSync(d,{recursive:true,force:true,maxRetries:5}));return d;}
function basic(t){const s=new SessionStore(':memory:');t.after(()=>s.close());return s;}
const make=(s,title='一个会话')=>s.create({providerId:'codex',title});
const request=(id,text='公开的测试文字')=>({sessionId:id,operationId:randomUUID(),text});
test('named sessions are independent, paged, and duplicate operations are idempotent',t=>{
  const s=basic(t), a=make(s), b=make(s,'另一个'), input=request(a.id);
  assert.equal(s.reserve(input).fresh,true);assert.equal(s.reserve(input).fresh,false);
  assert.throws(()=>s.reserve({...input,text:'different'}),{code:'conflict'});
  assert.throws(()=>s.reserve({...input,sessionId:b.id}),{code:'conflict'});
  assert.throws(()=>s.reserve(request(a.id)),{code:'busy'});
  s.launching(a.id);s.bind(a.id,randomUUID());s.finish(a.id,input.operationId,'测试回复',null);
  const i2=request(a.id,'第二轮');s.reserve(i2);s.finish(a.id,i2.operationId,null,'cli');
  const p=s.get({id:a.id,limit:1});assert.equal(p.turns[0].state,'failed');assert.equal(p.turns[0].error.code,'cli');
  const old=s.get({id:a.id,beforeSeq:p.nextBeforeSeq,limit:1});assert.equal(old.turns[0].answer,'测试回复');
  assert.equal(old.nextBeforeSeq,null);assert(!JSON.stringify(p).includes('native_id'));assert.deepEqual(s.get({id:b.id}).turns,[]);
  const one=s.list({limit:1}),two=s.list({limit:1,before:one.next});assert.notEqual(one.items[0].id,two.items[0].id);
  assert.equal(two.next,null);
});
test('archive is an exact reversible filter, preserves turns/native binding, and does not stop a running turn',t=>{
  const s=basic(t),a=make(s,'待归档'),native=randomUUID(),input=request(a.id,'保留这条消息');
  s.reserve(input);s.launching(a.id);s.bind(a.id,native);
  const archived=s.archive({id:a.id,archived:true});
  assert.equal(archived.id,a.id);assert.equal(archived.archived,true);
  assert.equal(s.list().items.some(x=>x.id===a.id),false);
  assert.equal(s.list({archived:true}).items.find(x=>x.id===a.id).archived,true);
  assert.equal(s.raw(a.id).native_id,native);
  s.finish(a.id,input.operationId,'模拟回复',null);
  const before=s.get({id:a.id});
  assert.equal(before.turns[0].answer,'模拟回复');
  const restored=s.archive({id:a.id,archived:false});
  assert.equal(restored.archived,false);assert.equal(restored.updatedAt,before.session.updatedAt);
  assert.deepEqual(s.get({id:a.id}).turns,before.turns);
  assert.equal(s.list().items.find(x=>x.id===a.id).id,a.id);
  for(const bad of [{id:a.id,archived:1},{id:'bad',archived:true},{id:a.id}])assert.throws(()=>s.archive(bad),{code:'invalid'});
});
test('native binding cannot be replaced, borrowed by another session, or provided by the UI',t=>{
  const s=basic(t),a=make(s),b=make(s),tid=randomUUID();s.bind(a.id,tid);s.bind(a.id,tid);
  assert.throws(()=>s.bind(a.id,randomUUID()),{code:'binding'});assert.throws(()=>s.bind(b.id,tid),{code:'binding'});
  assert.throws(()=>s.create({providerId:'codex',title:'x',nativeId:tid}),{code:'invalid'});
  assert.throws(()=>s.get({id:'../private'}),{code:'invalid'});
});
test('on restart unfinished turns are interrupted, never replayed; an unknown launched binding blocks silent new sessions',t=>{
  const file=path.join(tmp(t),'db');let s=new SessionStore(file);const a=make(s),b=make(s),ka=request(a.id),kb=request(b.id),tid=randomUUID();
  s.reserve(ka);s.launching(a.id);s.reserve(kb);s.launching(b.id);s.bind(b.id,tid);s.close();
  s=new SessionStore(file);try{
    assert.equal(s.get({id:a.id}).turns[0].state,'interrupted');assert.equal(s.reserve(ka).fresh,false);
    assert.throws(()=>s.reserve(request(a.id)),{code:'binding'});
    assert.equal(s.reserve(request(b.id)).session.native_id,tid);
  }finally{s.close();}
});
test('validation, no queue when busy, unsupported adapters never run',t=>{
  const s=basic(t),a=make(s);
  assert.throws(()=>s.create({providerId:'unregistered',title:'x'}),{code:'unsupported'});
  assert.equal(make(s,'  ').title,'新会话');
  for(const title of [17,'x'.repeat(81)])assert.throws(()=>make(s,title),{code:'invalid'});
  for(const x of [{text:'  '},{command:'x'},{operationId:'not-an-id'}])
    assert.throws(()=>s.reserve({...request(a.id),...x}),{code:'invalid'});
  assert.throws(()=>s.get({id:a.id,limit:10000}),{code:'invalid'});
  for(let i=0;i<3;i++)s.reserve(request(make(s).id));
  assert.throws(()=>s.reserve(request(a.id)),{code:'busy'});
});
test('runtime accepts immediately, finishes only on real adapter success, reopens exact native id on restart (fixture)',async t=>{
  const dir=tmp(t),native=randomUUID(),used=[];let finish,ping;
  const row={id:'codex',name:'Codex',found:true,kind:'native',file:'fixture',adapter:'chat'};
  const opts={scan:async()=>[row],check:async()=>({ready:true}),changed:()=>{if(finish)ping?.();},
    run:async({nativeId,onBind})=>{used.push(nativeId);onBind(native);return new Promise(r=>{finish=()=>r('样例回复');});}};
  let rt=openRuntime(dir,opts);const s=make(rt),msg=request(s.id);
  try{
    assert(!rt.send(msg).duplicate);assert(rt.send(msg).duplicate);
    assert.equal(rt.get({id:s.id}).turns[0].state,'running');
    await new Promise(r=>setImmediate(r));const done=new Promise(r=>{ping=r;});finish();await done;
    assert.equal(rt.get({id:s.id}).turns[0].answer,'样例回复');
    rt.close();finish=null;rt=openRuntime(dir,opts);rt.send(request(s.id));await new Promise(r=>setImmediate(r));
    const next=new Promise(r=>{ping=r;});finish();await next;
    assert.deepEqual(used,[null,native]); assert.equal(rt.get({id:s.id}).turns.length,2);
  }finally{rt.close();}
});
test('launch never auto starts agents; missing provider has a useful result, without consuming a native binding',async t=>{
  let started=0;const rt=openRuntime(tmp(t),{scan:async()=>[],run:async()=>{started++;}});
  try{await rt.providers();const s=make(rt);assert.equal(started,0);rt.send(request(s.id));await new Promise(r=>setImmediate(r));
    const turn=rt.get({id:s.id}).turns[0];assert.equal(turn.error.code,'missing');assert.equal(turn.state,'failed');
    assert.equal(rt.send(request(s.id,'重试')).duplicate,false);assert.equal(started,0);
  }finally{rt.close();}
});
test('design mock exposes async contract and never returns real providers or data',async()=>{
  const {makeMock}=await import('../ui-contract/mock.mjs');const d=makeMock({delay:2});let notices=0;const off=d.sessions.onChange(()=>notices++);
  const s=(await d.sessions.create({providerId:'codex',title:'样例'})).value;
  const m=request(s.id);assert((await d.sessions.send(m)).ok);assert((await d.sessions.send(m)).value.duplicate);
  await new Promise(r=>setTimeout(r,15));off();
  assert.equal((await d.sessions.get({id:s.id})).value.turns[0].state,'completed');assert.equal(notices,3);
  assert((await makeMock({scenario:'missing'}).providers.list()).value.every(p=>!p.found));
});
