'use strict';
const {openRuntime}=require('../core/runtime.cjs'),{Library}=require('../core/library.cjs');
const {EmployeeBridge}=require('../core/employee-bridge.cjs'),{register}=require('../core/zcode-local.cjs');
const {DirectEmployee}=require('../core/direct-employee.cjs');
const {fail,keys}=require('../core/errors.cjs'),factory=require('./factory-status.cjs');
const {Registry}=require('../tools/registry.cjs');
const mutating=new Set(['send','toolSessionSend','create','archive','configureSession','setEffort','library.talk','library.receipt','library.markRead','library.choose','library.branch','library.modelSwitch','library.queueControl','configure','tools.call','agent.tools.call','files.grant','workspace.configureFileAccess','native.fileAccess','chatImages.stage','chatImages.discard','projectHome.add']);
function openBusiness(dir,{changed=()=>{},onMirrorDirty=()=>{},onApprovalsChanged=()=>{},onAgentEvent=()=>{},thumbnail,isolated=false,runtimeOptions,shutdown=()=>{},confirmFileAccess,fileAccessOptions,bridgeOptions,listener,request,unreadMinMs,now}={}){
  const rt=openRuntime(dir,{...runtimeOptions,changed,askAgyOnce:async(sessionId,{command,cwd})=>{
    const active=()=>tools.bus.snapshot().activeTabId==='session:'+sessionId;
    if(!active())return false;
    try{await tools.bus.ask('approval','agy.commandOnce',{label:'允许此 AGY 会话执行一次命令？',capabilities:['仅本次请求'],detail:'工作目录：'+cwd+'\n\n命令：\n'+command});return active();}catch{return false;}
  }}),bridgeOpts={...(listener?{listener}:{}),...(request?{request}:{}),...(isolated?{}:{direct:new DirectEmployee(dir)}),...bridgeOptions},bridge=new EmployeeBridge(rt.store,bridgeOpts);
  const lib=new Library(dir,{directoryChanged:changed,unreadMinMs,now,...(isolated?{roots:[]}:{}),...(!isolated||Object.keys(bridgeOpts).length?{bridge,thumbnail}:{})});
  const phoneSessions=require('./phone-sessions.cjs').createPhoneSessions(rt,lib);
  const instance=require('node:crypto').randomUUID();
  const accountLifecycle={};
  const accountRoutes=require('./account-transfer-routes.cjs').accountTransferRoutes({
    dir,business:dispatch,accounts:rt.accounts,withDb:fn=>fn(rt.store.db),changed,lifecycle:accountLifecycle,monitor:!isolated,
    verify:(a,i,previous)=>require('../core/codex-transfer.cjs').verifyTarget(a,i,previous,{scan:runtimeOptions?.scan,identify:runtimeOptions?.identifyAccount})});
  const usage=new (require('../core/usage.cjs').Usage)(rt,lib,bridge,{changed}),promotions=new (require('../core/promotion.cjs').Promotions)(rt,lib,bridge);
  const {Coordinator}=require('../flows/coordinator.cjs'),{LocalFlowDriver}=require('../flows/local-driver.cjs');
  const projects=new (require('../core/project-directory.cjs').ProjectDirectory)(lib);
  const projectApps=new (require('../core/project-apps.cjs').ProjectApps)(projects,{changed});
  const connectors=input=>require('../core/connector-directory.cjs').connectorDirectory(lib,bridge,input);
  const flows=new Coordinator({db:rt.store.db,driver:new LocalFlowDriver({rt,lib,bridge,connectors}),changed});
  const tools=new Registry({dir,rt,dispatch,changed,onApprovalsChanged,usage,promotions,flows,confirmFileAccess,fileAccessOptions,projects,projectApps,connectors});
  const longChat=new (require('../core/long-chat.cjs').LongChat)();
  let draining=false,mutations=0;
  async function dispatch(name,i){
    if(draining)fail('busy');
    if(name==='stopIdle'){
      if(mutations||longChat.transfers.size||rt.activeCount()!==0)fail('coreBusy');
      // No further submission can enter after this synchronous check. Never signal an agent by PID.
      draining=true;shutdown();return {stopped:true};
    }
    const write=mutating.has(name)||['accounts.switch','accounts.setFollow','accounts.switchFactory'].includes(name)||name==='phone.sessions'&&['create','branch','send'].includes(i?.method);if(write)mutations++;
    try{
      if(name.startsWith('chatText.'))return await longChat.handle(name.slice(9),i,dispatch);
      if(name==='tools.list')return tools.catalog();
      if(name==='tools.call'||name==='agent.tools.call')return await tools.run(i,name==='tools.call'?'ui':'agent');
      if(name==='workspace.publish')return tools.bus.publish(i);
      if(name==='workspace.reply'||name==='native.approval')return tools.bus.reply(i,name==='workspace.reply'?'renderer':'native');
      if(name==='phone.sessions')return await phoneSessions(i);
      if(name==='approvals.list')return {approvals:tools.bus.listApprovals()};
      if(name==='approvals.reply'){
        keys(i,['requestId','ok']);
        if(!require('../core/errors.cjs').uuid(i.requestId)||typeof i.ok!=='boolean')fail('invalid');
        const resolved=tools.bus.listApprovals().some(a=>a.requestId===i.requestId) &&
          tools.bus.reply({requestId:i.requestId,ok:i.ok},'native');
        return {resolved,requestId:i.requestId,ok:i.ok};
      }
      if(name==='mirror.dirty'){
        if(i&&typeof i==='object'&&typeof i.peer==='string'&&typeof i.view==='string'){
          try{onMirrorDirty({type:'mirrorDirty',peer:i.peer,view:i.view});}catch{}
        }
        return {ok:true};
      }
      if(name==='browser.cdp.pushEvent'){
        if(i&&typeof i==='object'){try{onAgentEvent({type:'browser.cdp.event',...i});}catch{}}
        return {ok:true};
      }
      if(name==='mirror.call'){
        try{return await tools.bus.ask('native.command','mirror.call',i);}
        catch(e){if(e?.code==='noWindow')fail('mirrorOffline');throw e;}
      }
      if(name==='mirror.release'){
        try{return await tools.bus.ask('native.command','mirror.release',i);}
        catch(e){if(e?.code==='noWindow')return {released:true};throw e;}
      }
      if(name==='mirror.connectorDisconnect'){
        try{return await tools.bus.ask('native.command','mirror.connectorDisconnect',i);}
        catch(e){if(e?.code==='noWindow')return {released:true};throw e;}
      }
      if(name==='workspace.fileAccess')return tools.files.fileAccess(i);
      if(name==='workspace.configureFileAccess')return await tools.files.configureFileAccess(i);
      if(name==='native.fileAccess')return tools.files.setFileAccess(i);
      if(name==='files.grant')return await tools.files.grant(i);
      if(name==='files.largeSource')return await tools.largeImages.get(i);
      if(name==='projectHome.add')return await projects.homes.add(i);
      if(name==='projectHome.image')return await projects.homes.image(i);
      if(name==='files.imageInfo'){if(!require('../core/errors.cjs').uuid(i))return null;return await tools.files.imageInfo(i);}
      if(name==='files.imageChunk'){
        keys(i,['id','stamp','offset']);if(!require('../core/errors.cjs').uuid(i.id)||typeof i.stamp!=='string'||i.stamp.length>512||!Number.isSafeInteger(i.offset)||i.offset<0||i.offset>=24*1024*1024)return null;
        return await tools.files.imageChunk(i);
      }
      if(name==='files.image'){if(!require('../core/errors.cjs').uuid(i))return null;return await tools.files.image(i);}
      if(['chatImages.stage','chatImages.discard','chatImages.drafts'].includes(name)){
        if(!require('../core/chat-images.cjs').scopeOK(i?.scope))fail('invalid');
        if(i.scope.startsWith('session:'))rt.store.raw(i.scope.slice(8));else await lib.employee(i.scope.slice(8),{known:true});
        if(name==='chatImages.drafts'){keys(i,['scope']);return rt.media.drafts(i.scope);}
        return await rt.media[name.slice(11)](i);
      }
      if(name==='chatImages.source'){
        if(!require('../core/errors.cjs').uuid(i))return null;
        const r=rt.media.source(i);
        if(r?.scope.startsWith('library:')){try{await lib.employee(r.scope.slice(8),{known:true});}catch{return null;}}
        return r||await lib.chatPictures().source(lib.root,i);
      }
      // Private main-process PDF ticket source. It is intentionally not in the tool catalog
      // or preload surface; the host can request only metadata or bounded ticket chunks.
      if(name==='files.pdfSource')return await tools.files.pdfSource(i);
      if(name==='send'||name==='toolSessionSend')return rt.send(i,{operator:name==='send'});
      if(['providers','check','models','list','get','create','archive','configureSession','setEffort'].includes(name))return await rt[name](i);
      if(name==='service.status')return await factory.status(lib,bridge,rt);
      if(name==='accounts.profiles'){keys(i||{},[]);return rt.accounts.list();}
      if(Object.hasOwn(accountRoutes,name))return await accountRoutes[name](i);
      if(name==='accounts.setDefault'){keys(i,['id']);return rt.accounts.setDefault(i.id);}
      if(name==='accounts.profileQuota')return rt.profileQuota(i);
      if(name==='accounts.quota'){await lib.init().catch(()=>{});return await rt.accountQuota(i,isolated?null:lib.root);}
      if(name==='service.pair'){await lib.init();return factory.qr(await factory.lan(lib.root));}
      if(name==='health')return {api:1,build:require('../../package.json').version,instance,nativeRunning:rt.activeCount(),employeeDirect:true};
      if(name==='avatar'){if(typeof i!=='string'||!/^[a-f0-9]{64}$/.test(i))return null;const b=await lib.avatar(i);return b?b.toString('base64'):null;}
      if(name==='library.list'||name==='library.directory')return await lib.list(i,{previews:name==='library.list'});
      if(['library.get','library.live','library.assignedTasks','library.assignedTaskDetail','library.refreshUnread','library.markRead'].includes(name))return await lib[name.slice(8)](i);
      if(name==='library.choose'){if(typeof i!=='string'&&i!==null)fail('invalid');return await lib.choose(i);}
      if(name==='configure'){if(typeof i!=='string'||isolated)fail('invalid');await register(dir,i);return {configured:true};}
      if(name==='library.branch'){keys(i,['id']);return rt.branch(await lib.get({id:i.id,limit:12}));}
      if(['library.status','library.talk','library.receipt','library.modelSwitchStatus','library.modelSwitch','library.queueControl'].includes(name)){
        const n=name.slice(8);if(n==='status')keys(i,['id']);const e=await lib.employee(i?.id,{known:true});
        if(e.root!==lib.root)fail('conflict');const r=await bridge[n](e.root,e,i);
        if(n==='status')return {...r,receipts:bridge.unresolved(e.id)};
        if(n==='talk'||['completed','delivered'].includes(r.status)||r?.record?.status==='done')lib.usage=0;return r;
      }
      fail('unsupported');
    }finally{if(write)mutations--;}
  }
  void accountLifecycle.resume().catch(()=>{});
  return {dispatch,gone:()=>{longChat.clear();tools.gone();},close:()=>{accountLifecycle.close();projectApps.close();longChat.clear();usage.close();tools.close();rt.close();}};
}
module.exports={openBusiness};
