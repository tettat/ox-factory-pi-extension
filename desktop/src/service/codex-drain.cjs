'use strict';
// Compatibility only: the pre-.11 background core cannot drain its own
// waiting items. If the user quits the UI mid-transfer, finish that queue
// on its existing authenticated pipe. Never launch or restart the core.
const path=require('node:path'),fs=require('node:fs');
const {spawn}=require('node:child_process');
const {legacyBuild,accountTransferRoutes}=require('./account-transfer-routes.cjs');
function launch(){
  const cp=spawn(process.execPath,['--factory-drain-accounts-v1'],{detached:true,windowsHide:true,stdio:'ignore',shell:false,cwd:path.dirname(process.execPath)});
  cp.on('error',()=>{});cp.unref();
}
async function drain(profile,peer,wait=ms=>new Promise(r=>setTimeout(r,ms))){
  const h=await peer.call('health');
  if(h?.api!==1||!legacyBuild(h.build))return;
  const lifecycle={};
  accountTransferRoutes({dir:path.join(profile,'workspace-v1'),business:(...args)=>peer.call(...args),auto:false,lifecycle,legacyConnected:()=>true});
  try{
    while(lifecycle.running()){
      if((await peer.call('health')).instance!==h.instance)return;
      await lifecycle.pump();
      if(lifecycle.running())await wait(7000);
    }
  }finally{lifecycle.close();}
}
async function run(app){
  if(!app.isPackaged)return;
  const profile=path.join(app.getPath('appData'),'OxFactoryDesktopPreview'),work=path.join(profile,'account-drain');
  fs.mkdirSync(work,{recursive:true,mode:0o700});app.setPath('userData',work);app.disableHardwareAcceleration();
  if(!app.requestSingleInstanceLock())return;
  app.on('window-all-closed',()=>{});await app.whenReady();
  const ch=require('./channel.cjs'),key=ch.keyFor(profile,require('./profile-key.cjs'));
  const peer=await ch.connect({file:ch.address(profile,key),key});
  try{await drain(profile,peer);}finally{peer.close();}
}
module.exports={run,launch,drain};
