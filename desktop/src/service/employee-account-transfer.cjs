'use strict';
const path=require('node:path'),{pathToFileURL}=require('node:url');
const {fail,DeskError,uuid}=require('../core/errors.cjs');
const {plain,sourceAt,digest,norm,workerName}=require('../core/library.cjs');
const {validate,descriptor,stamp,check,handoff,verifyTarget}=require('../core/codex-transfer.cjs');
const {DirectEmployee}=require('../core/direct-employee.cjs');
const {readText}=require('../core/long-chat.cjs');
const host=require('./codex-transfer-host.cjs');
const {alias}=require('../core/codex-account-route.cjs');
const liveTalk=require('../core/live-talk.cjs');
const fs=require('node:fs/promises');
const registry=()=>import(pathToFileURL(path.basename(path.resolve(__dirname,'../..'))==='app.asar'?
  path.resolve(__dirname,'../../../factory-tools/worker-registry-snapshot.mjs'):path.resolve(__dirname,'../../../worker-registry-snapshot.mjs')).href);
function follows(w){
  return typeof w.codexFollowFactory==='boolean'?w.codexFollowFactory:!w.codexAccountRevision&&!alias(w.codexServerUrl);
}
async function localRoster({dir,direct=new DirectEmployee(dir),registry:provided},scopeOnly=false){
  let cfg;
  try{cfg=await plain(path.join(dir,'factory-source.json'),8192);}
  catch(e){if(e.code==='ENOENT')return {scope:'',workers:[]};throw e;}
  const root=await sourceAt(cfg.root),route=await direct.route(root);
  if(route?.version!==2||!route.workersDir||norm(route.workersDir)!==norm(root))fail('codexFactorySource');
  const scope=digest(norm(root));
  if(scopeOnly)return {scope,root};
  const api=provided||await registry(),workers=[];
  const records=api.getWorkerRegistrySnapshot(root),overrides=api.readWorkerOverrides(root);
  for(const [name,record] of records){
    const w={...record,...overrides[name]};
    if(!workerName(name)||!direct.matchesWorker(route,name)||w.remote||w.deviceId||w.fired||w.status==='fired'||w.backend!=='codex')continue;
    workers.push({id:digest(scope+'\0'+name),label:String(w.displayName||name).slice(0,96),follow:follows(w),accountId:alias(w.codexServerUrl)||'factory'});
  }
  return {scope,workers,root,main:api.findMainSessionFile?.(root)};
}
async function source(dir,id,direct,api){
  // Only the local operator's configured factory is eligible, never a root or
  // server supplied by a web page, foreign device, employee or plugin.
  const cfg=await plain(path.join(dir,'factory-source.json'),8192),root=await sourceAt(cfg.root);
  const route=await direct.route(root);
  if(route?.version!==2||!route.workersDir||norm(route.workersDir)!==norm(root))fail('codexSwitchUnsupported');
  const ns=digest(norm(root));
  const entry=[...api.getWorkerRegistrySnapshot(root)].find(([key])=>workerName(key)&&digest(ns+'\0'+key)===id);
  if(!entry||!direct.matchesWorker(route,entry[0]))fail('codexSwitchUnsupported');
  const [name,record]=entry,raw=api.readWorkerOverrides(root)[name]||{},w={...record,...raw};
  if(w.remote||w.deviceId||w.fired||w.status==='fired'||w.backend!=='codex'||!uuid(w.codexThreadId))fail('codexSwitchUnsupported');
  const accountId=alias(w.codexServerUrl)||'factory';
  const origin=accountId==='factory'?w.codexServerUrl:w.codexPreviousFactoryUrl;
  if(accountId==='factory'&&!host.loopback(origin))fail('codexSwitchUnsupported');
  return {root,name,route,w,raw,accountId,origin};
}
// Reattach only aliases previously chosen for local employees. Opening an
// account list, or just having a saved login, never starts a model server.
async function restoreEmployeeHosts(dir){
  const direct=new DirectEmployee(dir),cfg=await plain(path.join(dir,'factory-source.json'),8192),root=await sourceAt(cfg.root);
  const route=await direct.route(root);if(route?.version!==2||!route.workersDir||norm(route.workersDir)!==norm(root))return;
  const api=await registry(),seen=new Set(),accounts=require('../core/codex-accounts.cjs').codexAccounts();
  for(const [name,entry] of Object.entries(api.readWorkerOverrides(root))){
    if(!uuid(entry?.codexAccountRevision)||!direct.matchesWorker(route,name))continue;
    try{
      const id=alias(entry.codexServerUrl);
      if(!id||seen.has(id)||!api.getWorkerRegistrySnapshot(root).has(name))continue;
      const managed=accounts.resolve(id);if(managed.external)continue;
      const pin=await plain(path.join(require('../core/codex-account-route.cjs').folder(id),'identity.json'),8192);
      if(!/^[a-f0-9]{64}$/.test(pin.key))continue;
      seen.add(id);await host.ensureHost(id,pin.key);
    }catch{/* An unavailable alias must never be routed to a different account. */}
  }
}
async function observe(direct,t){
  const q='?worker='+encodeURIComponent(t.name);
  const [model,status]=await Promise.all([direct.request(t.route,'/model-switch'+q),direct.request(t.route,'/status'+q)]);
  const s=status.value,m=model.value;
  if(model.code!==200||status.code!==200||m?.worker!==t.name||s?.worker!==t.name||s?.canSend!==true||s?.version!==2)fail('coreUnavailable');
  if(m.backend!=='codex'||s.backend!=='codex'||!s.codexBound||s.model!==t.w.model)fail('codexSwitchChanged');
  return {busy:!!(s.activeJobId||s.queueLength||s.status==='working'||m.pending),latest:s.lastInteractionAt??null};
}
function describe(t,id,state,accounts,policy){
  // The factory's original local endpoint, and only switchable, managed aliases.
  const items=accounts.list().items.filter(a=>a.id===t.accountId||a.id==='factory'&&host.loopback(t.origin)||!a.builtin&&!a.external);
  const expected=stamp('employee',id,t.w.codexThreadId,t.w.codexServerUrl,t.w.model,t.w.thinking,t.w.modelSwitchHandoff,state.latest,t.w.codexAccountRevision,t.w.codexFollowFactory,policy?.epoch);
  return {...descriptor({items},t.accountId,expected,state.busy),follow:follows(t.w),factoryAccountId:policy?.target??null};
}
async function latestPublic(t,history,recent){
  // Library maintains a short directory cache. A quota failure followed by
  // immediate handoff must also see the last message that missed that cache.
  const jobdir=path.join(t.root,'jobs');
  const list=()=>fs.readdir(jobdir).then(files=>files.filter(x=>/^\d{14}-[\w-]+\.json$/.test(x)).sort().reverse().slice(0,48));
  const files=recent?[...await (recent.files??=list())]:await list();
  for(const job of history.watchJobs||[])if(liveTalk.validId(job))files.push(job+'.json');
  const rows=new Map(history.messages.map(m=>[m.id,m]));
  const todo=[...new Set(files)];
  await Promise.all(Array.from({length:4},async()=>{
    while(todo.length){
      const file=todo.pop();let j;
      try{
        const load=()=>plain(path.join(jobdir,file),8*1024*1024);
        if(recent&&!recent.jobs.has(file))recent.jobs.set(file,load());
        j=await (recent?recent.jobs.get(file):load());
      }catch{continue;}
      if(j.worker!==t.name||j.id+'.json'!==file||!liveTalk.isTalk(j))continue;
      if(liveTalk.active(j.status))fail('codexSwitchBusy');
      for(const r of liveTalk.project(j).messages){
        if(!rows.has(r.id)||r.role==='assistant')rows.set(r.id,r);
      }
    }
  }));
  return [...rows.values()].sort((a,b)=>a.time-b.time||Number(a.role!=='user')-Number(b.role!=='user'));
}
async function employeeAction(opts,i,write){
  validate(i,write);if(i.kind!=='employee')fail('invalid');
  const {dir,accounts,business,changed=()=>{},direct=new DirectEmployee(dir),verify=verifyTarget,prepare=host.prepare}=opts;
  const api=opts.registry||await registry(),t=await source(dir,i.id,direct,api);
  const {follow=false,policy,guard=()=>{},bulk=false}=opts;
  if(policy&&policy.scope!==digest(norm(t.root)))fail('codexFactorySource');
  const beforeState=await observe(direct,t);
  const before=describe(t,i.id,beforeState,accounts,policy);
  if(!write)return before;
  if(bulk){
    if(!before.follow)return before;
    i={...i,expected:before.expected};
  }
  check(before,i);
  if(follow&&policy&&i.accountId!==policy.target)fail('codexFactoryChanged');
  const mode={codexFollowFactory:follow,codexAccountRevision:require('node:crypto').randomUUID()};
  const save=(current,patch)=>api.saveWorkerOverride(t.root,t.name,patch,prior=>{
    guard();
    if(stamp(prior)!==stamp(current.raw))fail('codexSwitchChanged');
  });
  if(before.accountId===i.accountId){
    if(before.follow===follow)return before;
    save(t,mode);
    return describe({...t,w:{...t.w,...mode}},i.id,beforeState,accounts,policy);
  }
  const verified=await verify(accounts,i,follow?null:before.accountId);
  if(follow&&policy&&verified.key!==policy.principal)fail('codexLoginChanged');
  // A newly hired employee can already be live on the kernel while the
  // desktop directory is still on the previous snapshot. Only a missing row
  // may fall back to public jobs from this same authenticated local source.
  let history;
  try{history=await readText(business,'library.get',{id:i.id,limit:24});}
  catch(e){if(e.code!=='notFound')throw e;}
  if(history&&(history.session?.id!==i.id||!['codex','unknown'].includes(history.session.providerId)))fail('codexSwitchChanged');
  history??={messages:[]};
  const text=handoff(await latestPublic(t,history,opts.recent),16000)||t.w.modelSwitchHandoff||'';
  if(!text&&t.w.codexThreadInitialized!==false)fail('noBranchHistory');
  guard();
  let next;
  try{next=await prepare({...verified,worker:t.w,origin:t.origin,cwd:t.route.cwd||path.resolve(t.root,'../..')});}
  catch(e){if(e instanceof DeskError)throw e;fail('codexSwitchHost');}
  if(!uuid(next?.threadId)||t.w.codexThreadId===next.threadId||next.url!==(i.accountId==='factory'?t.origin:'codex-account:'+i.accountId))fail('codexSwitchHost');
  async function commit(){
    const current=await source(dir,i.id,direct,api);
    if(t.root!==current.root||t.name!==current.name||t.route.port!==current.route.port||t.route.secret!==current.route.secret)fail('codexSwitchChanged');
    const status=await observe(direct,current);
    check(describe(current,i.id,status,accounts,policy),i);
    const patch={codexServerUrl:next.url,codexThreadId:next.threadId,codexThreadInitialized:false,
      codexPreviousFactoryUrl:t.origin,...mode,
      codexPreviousBindings:[...(Array.isArray(current.raw.codexPreviousBindings)?current.raw.codexPreviousBindings:[]).slice(-31),
        {accountId:t.accountId,threadId:t.w.codexThreadId,at:Date.now()}],
      modelSwitchHandoff:text||null};
    // Compare the old binding again inside the kernel writer's cross-process lock.
    save(current,patch);
    const saved={...current,accountId:i.accountId,w:{...current.w,...patch}};
    // A fresh /status causes the unified kernel to refresh its in-memory
    // registry. Never resend a task or replay a commit after a lost reply.
    return async()=>{
      let after;
      try{after=await observe(direct,saved);}catch{fail('codexSwitchPending');}
      changed({type:'library.directoryChanged'});
      return describe(saved,i.id,after,accounts,policy);
    };
  }
  if(opts.staged)return commit;
  return (await commit())();
}
module.exports={employeeAction,restoreEmployeeHosts,localRoster};
