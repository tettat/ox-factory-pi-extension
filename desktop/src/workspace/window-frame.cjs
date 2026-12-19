'use strict';
const fs=require('node:fs'),path=require('node:path');
const num=n=>Number.isInteger(n)&&Math.abs(n)<=100000;
function restore(saved,areas){
  const primary=areas[0]||{x:0,y:0,width:1280,height:800};
  const r=saved?.bounds;
  if(!r||!['x','y','width','height'].every(k=>num(r[k]))||r.width<540||r.height<420)
    return {width:Math.min(1120,primary.width),height:Math.min(790,primary.height),maximized:false};
  const overlap=a=>Math.max(0,Math.min(r.x+r.width,a.x+a.width)-Math.max(r.x,a.x))*Math.max(0,Math.min(r.y+r.height,a.y+a.height)-Math.max(r.y,a.y));
  const area=areas.reduce((best,a)=>overlap(a)>overlap(best)?a:best,primary);
  const width=Math.min(r.width,area.width),height=Math.min(r.height,area.height);
  return {width,height,x:Math.min(Math.max(area.x,r.x),area.x+area.width-width),y:Math.min(Math.max(area.y,r.y),area.y+area.height-height),maximized:saved.maximized===true};
}
function frame(profile,screen){
  const file=path.join(profile,'window-frame-v1.json');let last=null,timer;
  try{if(fs.lstatSync(file).isFile()&&fs.statSync(file).size<=2048)last=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
  const state=restore(last,[screen.getPrimaryDisplay().workArea,...screen.getAllDisplays().map(d=>d.workArea)]);
  return {state,apply(win){
    if(!last?.bounds)return;
    // Windows fractional-DPI rounding may add 1–2 DIP on reconstruction.
    const {maximized,...target}=state;let requested={...target};
    for(let i=0;i<3;i++){
      const current=win.getNormalBounds();if(['width','height','x','y'].every(k=>Math.abs(target[k]-current[k])<=1))break;
      for(const k of ['width','height','x','y'])requested[k]+=target[k]-current[k];
      requested.width=Math.max(540,requested.width);requested.height=Math.max(420,requested.height);win.setBounds(requested);
    }
  },track(win){
    const capture=()=>{if(win.isDestroyed()||win.isMinimized()||win.isFullScreen())return;
      const bounds=win.getNormalBounds();for(const k of ['width','height','x','y'])if(last?.bounds&&Math.abs(last.bounds[k]-bounds[k])<=2)bounds[k]=last.bounds[k];
      last={bounds,maximized:win.isMaximized()};};
    const write=()=>{clearTimeout(timer);if(!last)return;
      const temp=file+'.'+process.pid+'.tmp';try{fs.writeFileSync(temp,JSON.stringify(last),{mode:0o600});fs.renameSync(temp,file);}catch{}};
    function changed(){capture();clearTimeout(timer);timer=setTimeout(write,250);timer.unref();}
    for(const event of ['move','resize','maximize','unmaximize'])win.on(event,changed);
    win.on('close',()=>{capture();write();});
  }};
}
module.exports={restore,frame};
