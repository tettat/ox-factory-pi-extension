'use strict';
const {DeskError}=require('../core/errors.cjs');
// Detached Chromium views have no compositor hit-test surface. Temporarily
// lend the existing guest a never-shown native host, without loading another
// page, creating another renderer, or activating the operator's window.
const leases=new WeakMap();
async function captureFrame(wc,rect){
  let timer;
  try{
    const image=await Promise.race([wc.capturePage(rect,{stayHidden:true,stayAwake:true}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new DeskError('browserFrameUnavailable')),4500);})]);
    if(!image||image.isEmpty())throw new DeskError('browserFrameUnavailable');
    return image;
  }finally{clearTimeout(timer);}
}
async function withTabSurface(browsers,id,v,work){
  const win=browsers.win,wc=v.webContents;
  if(browsers.visible===id&&win&&!win.isDestroyed()&&win.isVisible()&&!win.isMinimized())return work();
  let lease=leases.get(v);
  if(!lease){
    const {BaseWindow}=require('electron'),old=v.getBounds();
    const width=Math.max(1,old.width||1024),height=Math.max(1,old.height||768);
    const host=new BaseWindow({show:false,focusable:false,skipTaskbar:true,paintWhenInitiallyHidden:true,width,height});
    lease={host,old,users:0};leases.set(v,lease);
    try{host.contentView.addChildView(v);v.setBounds({x:0,y:0,width,height});lease.ready=new Promise(r=>setTimeout(r,100));}
    catch(e){leases.delete(v);host.destroy();throw e;}
  }
  lease.users++;
  try{await lease.ready;return await work();}finally{
    if(--lease.users===0){
      leases.delete(v);
      try{
        if(!lease.host.isDestroyed()&&lease.host.contentView.children.includes(v)){
          lease.host.contentView.removeChildView(v);
          if(!wc.isDestroyed()&&browsers.tabs.get(id)===v){
            if(browsers.visible===id&&win&&!win.isDestroyed())win.contentView.addChildView(v);
            v.setBounds(lease.old);
          }
        }
      }finally{if(!lease.host.isDestroyed())lease.host.destroy();}
    }
  }
}
module.exports={withTabSurface,captureFrame};
