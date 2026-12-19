'use strict';
const {app,nativeImage}=require('electron'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {listen,keyFor,address}=require('./channel.cjs'),{openBusiness}=require('./business.cjs');
function testHome(){
  if(app.isPackaged||!process.defaultApp||!app.commandLine.hasSwitch('ox-test-home'))return null;
  const base=app.commandLine.getSwitchValue('ox-test-home'),tmp=fs.realpathSync(os.tmpdir());
  if(!base||fs.realpathSync(base)!==base||!/^(?:ox-(?:workbench-test|core-check)|oxdesk-portrait-read)-[a-z0-9]+$/i.test(path.basename(base))||
     (tmp!==base&&path.dirname(base)!==tmp))throw Error('invalid isolated test root');
  return base;
}
function thumbnail(bytes){
  const image=nativeImage.createFromBuffer(bytes),{width,height}=image.getSize(),side=Math.min(width,height);if(!side)return null;
  return image.crop({x:Math.floor((width-side)/2),y:Math.floor((height-side)/2),width:side,height:side})
    .resize({width:64,height:64,quality:'good'}).toPNG();
}
function boot(){
  const profile=path.join(testHome()||app.getPath('appData'),'OxFactoryDesktopPreview');fs.mkdirSync(profile,{recursive:true,mode:0o700});
  // Keep the historical profile lock: an old alpha cannot open its SQLite store
  // and mark an independent, still-running native turn as interrupted.
  app.setPath('userData',profile);app.setPath('sessionData',path.join(profile,'core-chromium'));app.disableHardwareAcceleration();
  if(!app.requestSingleInstanceLock()){app.exit(0);return;}
  app.on('window-all-closed',()=>{});let server,agents,connectors,host;
  app.whenReady().then(async()=>{
    const key=keyFor(profile,require('./profile-key.cjs'));
    host=openBusiness(path.join(profile,'workspace-v1'),{thumbnail,changed:v=>server?.notify(v),onMirrorDirty:v=>connectors?.notify(v),onApprovalsChanged:approvals=>connectors?.notify({type:'approvalsChanged',approvals}),onAgentEvent:v=>agents?.notify(v),shutdown:()=>{
      // stopIdle has sealed all writes and verified zero native turns. Flush response, close
      // SQLite, release the old writer lock and finally disconnect the UI. No process tree kills.
      setTimeout(async()=>{try{await connectors?.close();await agents?.close();host.close();host=null;app.releaseSingleInstanceLock();await server.close();}finally{app.quit();}},75);
    }});
    const agentKey=keyFor(profile,require('./profile-key.cjs'),'agent');
    agents=await listen({file:address(profile,agentKey),key:agentKey,handle:(n,i)=>{
      if(n==='tools.list')return host.dispatch(n);if(n==='tools.call')return host.dispatch('agent.tools.call',i);
      require('../core/errors.cjs').fail('denied');
    }});
    const connectorKey=keyFor(profile,require('./profile-key.cjs'),'connector');
    connectors=await listen({file:address(profile,connectorKey),key:connectorKey,handle:(n,i,ctx)=>{
      if(n==='mirror.ping')return {ok:true,api:1};
      if(n==='phone.sessions')return host.dispatch('phone.sessions',i);
      if(n==='approvals.list')return host.dispatch('approvals.list',{});
      if(n==='approvals.reply')return host.dispatch('approvals.reply',i);
      if(n==='mirror.call')return host.dispatch('mirror.call',{...(i&&typeof i==='object'&&!Array.isArray(i)?i:{}),connectorId:ctx.clientId});
      if(n==='mirror.release')return host.dispatch('mirror.release',{...(i&&typeof i==='object'&&!Array.isArray(i)?i:{}),connectorId:ctx.clientId});
      require('../core/errors.cjs').fail('denied');
    },onClientClose:clientId=>{
      void host?.dispatch('mirror.connectorDisconnect',{connectorId:clientId}).catch(()=>{});
    }});
    server=await listen({file:address(profile,key),key,handle:host.dispatch,onEmpty:()=>host?.gone()});
    // Test-owned scratch daemons self-retire if a test runner crashes before teardown.
    if(testHome()){const timer=setTimeout(()=>host?.dispatch('stopIdle').catch(()=>{}),90000);timer.unref();}
  }).catch(()=>app.exit(1));
  app.on('will-quit',()=>{host?.close();});
}
module.exports={boot,thumbnail,testHome};
