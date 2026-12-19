'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {SessionStore}=require('../src/core/store.cjs'),{Promotions}=require('../src/core/promotion.cjs');
test('user request for new employee uses admin flow, no phantom session, no privileges written, no retry of an uncertain post',async t=>{
  const store=new SessionStore(':memory:');t.after(()=>store.close());
  const lib={root:'fixture-source',async init(){}},ctx={store};let writes=0,drop=false,roster=[],approved=0;
  const api=new Promotions(ctx,lib,{verified:async()=>true,request:async(route,p)=>{
    if(route==='/api/workers')return {code:200,value:{workers:roster}};
    assert.equal(route,'/api/main-agent/talk');writes++;if(drop)throw Error('offline');
    return {code:202,value:{ok:true,request:{id:'mtalk_synth_123',target:'main-agent',message:p.message}}};
  }});
  const req={name:'合成体验员',role:'tester',providerId:'codex',operationId:randomUUID()},ok=async()=>{approved++;};
  await assert.rejects(api.recruit(req,async()=>{throw Error('cancelled')}));assert.equal(writes,0);
  const a=await api.recruit(req,ok);assert.equal(a.state,'requested');assert.equal(a.requestId,'mtalk_synth_123');
  assert.deepEqual(await api.recruit(req,ok),a);assert.equal(writes,1);assert.equal(approved,1);
  await assert.rejects(api.recruit({...req,name:'不同名字'},ok),{code:'conflict'});assert.equal(store.list().items.length,0);
  roster=[{name:'已存在'}];await assert.rejects(api.recruit({...req,name:'已存在',operationId:randomUUID()},ok),{code:'duplicateEmployee'});
  const other={...req,name:'合成二号',operationId:randomUUID()};drop=true;assert.equal((await api.recruit(other,ok)).state,'unknown');
  assert.equal((await api.recruit(other,ok)).state,'unknown');assert.equal(writes,2);
});

test('session promotion submits a reference-only application through the configured V2 reviewer',async t=>{
  const store=new SessionStore(':memory:');t.after(()=>store.close());
  const lib={root:'fixture-source',generation:0,async init(){}};
  const route={version:2,port:18791};let reviewer='Codex',writes=0,approvals=0,reply=true,online=true;
  const legacy=()=>assert.fail('must not route a V2 request through legacy');
  const direct={route:async(root,name)=>{assert.equal(root,lib.root);return !name||name===reviewer?route:null},
    onboardingReviewer:async()=>reviewer,
    request:async(r,endpoint,body)=>{
      assert.equal(r,route);
      if(endpoint==='/status')return {code:200,value:{canSend:online,workers:[{name:'Codex'},{name:'已存在'}]}};
      assert.equal(endpoint,'/talk');writes++;
      assert.equal(body.worker,'Codex');assert.equal(body.mode,'queue');assert.equal(body.project,'employee-onboarding');
      assert.match(body.text,/桌面会话引用/);assert.match(body.text,/不能保留原会话/);
      assert(!body.text.includes('标题不要外泄'));
      if(!reply)throw Error('lost response');
      return {code:202,value:{worker:'Codex',jobId:'20261212023000-_-promote',status:'accepted'}};
    }
  };
  const api=new Promotions({store},lib,{direct,verified:legacy,request:legacy});
  const input=()=>({name:'候选员工',role:'programmer',operationId:randomUUID(),sessionId:store.create({providerId:'codex',title:'标题不要外泄'}).id});
  const approve=async()=>{approvals++;};const one=input();
  await assert.rejects(api.request(one,async()=>{throw Error('cancelled')}),/cancelled/);assert.equal(writes,0);
  assert.equal((await api.request(one,approve)).state,'requested');
  assert.equal((await api.request(one,approve)).requestId,'20261212023000-_-promote');
  assert.equal(writes,1);assert.equal(approvals,1);
  await assert.rejects(api.request({...input(),name:'已存在'},approve),{code:'duplicateEmployee'});
  await assert.rejects(api.request(input(),async()=>{lib.generation++;}),{code:'factorySourceChanged'});
  online=false;await assert.rejects(api.request(input(),approve),{code:'onboardingUnavailable'});
  reviewer=null;await assert.rejects(api.request(input(),approve),{code:'onboardingReviewerMissing'});
  reviewer='Codex';online=true;reply=false;
  const two=input();assert.equal((await api.request(two,approve)).state,'unknown');
  assert.equal((await api.request(two,approve)).state,'unknown');
  assert.equal(writes,2);
});
