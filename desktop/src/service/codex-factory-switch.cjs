'use strict';
// A local, operator-initiated migration. The durable queue holds only destination,
// opaque record IDs, display labels and outcome codes. No prompts or login files.
const fs=require('node:fs'),{randomUUID}=require('node:crypto');
const {keys,fail,messages}=require('../core/errors.cjs');
const {valid}=require('../core/codex-accounts.cjs');
const {stamp,verifyTarget,sessionBinding,commitSession}=require('../core/codex-transfer.cjs');
const store=require('../core/codex-follow.cjs');
const {localRoster,employeeAction}=require('./employee-account-transfer.cjs');
const {DirectEmployee}=require('../core/direct-employee.cjs');
const host=require('./codex-transfer-host.cjs');
const later=()=>new Promise(resolve=>setImmediate(resolve));
const reason=e=>e?.code==='noBranchHistory'?messages.codexFactoryHistory:
  (/^codex[A-Z]/.test(e?.code)&&Object.hasOwn(messages,e.code)?messages[e.code]:messages.codexFactoryRetry);
const entries=accounts=>{
  const {items,defaultId}=accounts.list();
  // "default" is the CLI home, not a worker gateway. A factory-wide selection
  // must be usable on both sides, unlike the new-session-only preference.
  return {items:items.filter(a=>a.id==='factory'||!a.builtin&&!a.external).map(({id,label})=>({id,label})),defaultId};
};
function describe(db,accounts,scope){
  const {items,defaultId}=entries(accounts),p=store.plan(db);
  const expected=stamp('factory',scope,p?.epoch,defaultId,items.map(x=>x.id));
  return {...store.summary(db),expected,items};
}
// Coalesce concurrent status reads, but never reuse a response for a later
// pre-commit check. The kernel assembles one expensive job index per request.
function sharedDirect(base){
  let group;
  return {
    reset:()=>{group=null;},
    route:(...x)=>base.route(...x),matchesWorker:(...x)=>base.matchesWorker(...x),
    async request(route,url){
      if(!url.startsWith('/status?worker='))return base.request(route,url);
      if(!group||group.port!==route.port||group.secret!==route.secret){
        group={port:route.port,secret:route.secret,read:base.request(route,'/status',undefined,{timeoutMs:15000})};
      }
      const {code,value}=await group.read;
      if(code!==200||value?.version!==2||!Array.isArray(value.workers))fail('coreUnavailable');
      const name=decodeURIComponent(url.split('=')[1]),w=value.workers.find(x=>x.worker===name);
      if(!w)return {code:404};
      return {code,value:{...w,version:2,canSend:value.canSend}};
    }
  };
}
function factorySwitch(opts){
  const {withDb,accounts,changed=()=>{},verify=verifyTarget}=opts;
  const read=fn=>withDb(fn,false),write=fn=>withDb(fn,true),owner=randomUUID();
  let timer,active,closed=false,cached,watch,watchTimer,starting=false,backoff=0;
  const conflicts=new Map();
  const roster=async minimal=>{
    try{return await localRoster(opts,minimal);}
    catch{fail('codexFactorySource');}
  };
  async function status(i={}){
    keys(i,[]);
    const {scope}=await roster(true);
    return read(db=>describe(db,accounts,scope));
  }
  function schedule(ms=0){
    if(closed||opts.auto===false)return;
    clearTimeout(timer);
    timer=setTimeout(()=>{timer=null;void pump().catch(()=>schedule(12000));},ms);
    timer.unref?.();
  }
  function observeFile(file){
    if(!opts.monitor||!file||watch?.file===file||closed)return;
    if(watch)fs.unwatchFile(watch.file,watch.listener);
    const listener=()=>{
      clearTimeout(watchTimer);
      watchTimer=setTimeout(()=>resume().catch(()=>{}),800);watchTimer.unref?.();
    };
    watch={file,listener};
    fs.watchFile(file,{interval:5000,persistent:false},listener);
  }
  function check(db,p){
    const cur=store.plan(db);
    if(closed||cur?.epoch!==p.epoch||cur.owner!==owner)fail('codexFactoryChanged');
  }
  async function authenticate(target){
    const v=await verify(accounts,{accountId:target},null);
    if(v.account.id!==target||v.account.external||!/^[a-f0-9]{64}$/.test(v.key))fail('codexLoginUnverified');
    // Do not discard a live default CLI thread when the two builtins refer to
    // the exact same principal. No credential is read or passed to the UI.
    let sameDefault=false;
    if(target==='factory'){
      try{sameDefault=(await verify(accounts,{accountId:'default'},null)).key===v.key;}catch{}
    }
    return {...v,sameDefault};
  }
  async function start(i){
    keys(i,['accountId','expected']);
    if(!valid(i.accountId)||typeof i.expected!=='string'||!/^[a-f0-9]{64}$/.test(i.expected))fail('invalid');
    if(starting||closed)fail('busy');
    starting=true;
    try{
      const before=await status({});
      if(i.expected!==before.expected)fail('codexFactoryChanged');
      if(!before.items.some(a=>a.id===i.accountId))fail('codexSwitchTarget');
      const v=await authenticate(i.accountId);
      const initial=await roster(false);
      if(i.accountId!=='factory'&&initial.workers.some(w=>w.follow&&w.accountId!==i.accountId)){
        try{await (opts.ensureHost||host.ensureHost)(i.accountId,v.key);}
        catch{fail('codexSwitchHost');}
      }
      const snapshot=await roster(false);
      if(closed||snapshot.scope!==initial.scope||accounts.resolve(i.accountId).home!==v.account.home)fail('codexFactoryChanged');
      // Persist the desired account and queue before any worker is touched.
      // Nothing is submitted to an AI. A failed login never changes defaults.
      const old=accounts.selection();
      let wrote=false,epoch;
      try{
        epoch=write(db=>store.atomic(db,()=>{
          if(describe(db,accounts,snapshot.scope).expected!==i.expected)fail('codexFactoryChanged');
          const id=store.begin(db,{...snapshot,target:i.accountId,principal:v.key});
          if(old!==i.accountId){wrote=true;accounts.setDefault(i.accountId);}
          return id;
        }));
      }catch(e){
        if(wrote)try{if(accounts.selection()===i.accountId)accounts.setDefault(old);}catch{}
        throw e;
      }
      cached={epoch,v,until:Date.now()+60000};
      conflicts.clear();backoff=0;observeFile(snapshot.main);
      const out=read(db=>describe(db,accounts,snapshot.scope));
      if(out.running)schedule();
      return out;
    }finally{starting=false;}
  }
  function mark(p,t,state,e){
    write(db=>{
      check(db,p);
      const row=db.prepare('SELECT state FROM codex_factory_progress WHERE kind=? AND id=?').get(t.kind,t.id);
      if(row?.state==='waiting')store.progress(db,p.epoch,t.kind,t.id,state,e?reason(e):null);
    });
  }
  function handle(p,t,e){
    if(closed||e?.code==='codexSwitchBusy'||e?.errcode===5)return;
    if(e?.code==='codexFactoryChanged')throw e;
    if(e?.code==='codexSwitchChanged'||e?.code==='busy'){
      const retries=(conflicts.get(t.id)||0)+1;conflicts.set(t.id,retries);
      if(retries<=2)return;
    }
    mark(p,t,'failed',e);
  }
  async function sessions(p,items,v){
    if(!items.length)return;
    const catalog=accounts.list();
    for(let k=0;k<items.length;k+=6){
      await later();
      write(db=>{
        check(db,p);
        for(const t of items.slice(k,k+6)){
          try{
            const b=sessionBinding(db,catalog,t.id);
            if(!b.follow){store.progress(db,p.epoch,t.kind,t.id,'pinned');continue;}
            if(!b.canSwitch){
              if(db.prepare('SELECT archived FROM sessions WHERE id=?').get(t.id)?.archived)
                db.prepare("DELETE FROM codex_factory_progress WHERE kind='session' AND id=?").run(t.id);
              continue;
            }
            commitSession(db,catalog,{kind:'session',id:t.id,expected:b.expected,accountId:p.target},v.key,
              {epoch:p.epoch,follow:true,bulk:true,sameDefault:v.sameDefault});
          }catch(e){handle(p,t,e);}
        }
      });
    }
    changed({type:'accounts.factoryChanged'});
  }
  async function employees(p,items,v){
    if(!items.length)return;
    const direct=sharedDirect(opts.direct||new DirectEmployee(opts.dir));
    const prepare=opts.prepare||host.batchPrepare();
    const guard=()=>read(db=>check(db,p));
    const batch={...opts,policy:p,follow:true,bulk:true,staged:true,direct,guard,prepare,verify:async()=>v,changed:()=>{}};
    // Preparation, CAS, and readback require separate status snapshots. The
    // kernel builds a whole-factory job index for each, even for one employee.
    async function phase(tasks,limit){
      direct.reset();
      const next=[];
      for(let i=0;i<tasks.length;i+=limit){
        guard();
        await Promise.all(tasks.slice(i,i+limit).map(async({t,run})=>{
          try{
            const result=await run();
            if(typeof result==='function')next.push({t,run:result});
            else mark(p,t,result.follow?'applied':'pinned');
          }catch(e){handle(p,t,e);}
        }));
      }
      return next;
    }
    for(let k=0;k<items.length;k+=24){
      const recent={jobs:new Map()};
      const ready=await phase(items.slice(k,k+24).map(t=>({t,run:()=>employeeAction({...batch,recent},
        {kind:'employee',id:t.id,expected:stamp(p.epoch,t.id),accountId:p.target},true)})),4);
      const saved=await phase(ready,24);
      await phase(saved,12);
    }
    changed({type:'library.directoryChanged'});
  }
  async function pass(){
    if(closed)return;
    const p=write(db=>store.atomic(db,()=>{
      const cur=store.plan(db);
      if(!cur||!store.pending(db).length)return null;
      const lease=db.prepare('UPDATE codex_factory_policy SET owner=?,expires=? WHERE slot=1 AND (owner IS NULL OR owner=? OR expires<?)').run(owner,Date.now()+45000,owner,Date.now());
      return lease.changes?cur:null;
    }));
    if(!p)return;
    const heartbeat=setInterval(()=>{try{write(db=>db.prepare('UPDATE codex_factory_policy SET expires=? WHERE epoch=? AND owner=?').run(Date.now()+45000,p.epoch,owner));}catch{}},12000);
    heartbeat.unref?.();
    try{
      const todo=read(store.pending);
      let v;
      try{
        if((await roster(true)).scope!==p.scope)fail('codexFactorySource');
        if(cached?.epoch===p.epoch&&cached.until>Date.now())v=cached.v;
        else{v=await authenticate(p.target);cached={epoch:p.epoch,v,until:Date.now()+60000};}
        if(v.key!==p.principal||accounts.resolve(p.target).home!==v.account.home)fail('codexLoginChanged');
      }catch(e){
        write(db=>{check(db,p);db.prepare("UPDATE codex_factory_progress SET state='failed',reason=? WHERE state='waiting'").run(reason(e));db.prepare("UPDATE codex_factory_policy SET updated=?").run(Date.now());});
        return;
      }
      await sessions(p,todo.filter(t=>t.kind==='session'),v);
      await employees(p,todo.filter(t=>t.kind==='employee'),v);
    }finally{
      clearInterval(heartbeat);release();
    }
  }
  function release(){
    try{write(db=>db.prepare('UPDATE codex_factory_policy SET owner=NULL,expires=NULL WHERE owner=?').run(owner));}catch{}
  }
  function pump(){
    if(active)return active;
    active=pass().finally(()=>{
      active=null;
      if(!closed&&read(store.summary).running)schedule(Math.min(12000,2000*++backoff));
    });
    return active;
  }
  async function resume(){
    if(closed)return;
    const p=read(store.plan);if(!p)return;
    if(read(store.summary).running)schedule();
    const snap=await roster(false);
    if(closed||p.scope!==snap.scope)return;
    observeFile(snap.main);
    const count=write(db=>store.atomic(db,()=>{
      store.guard(db,p.epoch);
      return store.addWorkers(db,snap.workers,p.target);
    }));
    if(count)schedule();
  }
  function close(){
    closed=true;clearTimeout(timer);clearTimeout(watchTimer);
    if(watch)fs.unwatchFile(watch.file,watch.listener);
    if(active)release();
  }
  return {status,start,resume,pump,close,running:()=>read(store.summary).running};
}
module.exports={factorySwitch};
