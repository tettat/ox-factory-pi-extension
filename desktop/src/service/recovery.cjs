'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFile}=require('node:child_process');
const {fail}=require('../core/errors.cjs');
const names=['web','pi','codex','supervisor','netlify'];
const states=new Set(['online','started','offline','failed','unresponsive','port-conflict','duplicate','disabled','external']);
function isFactory(root){
  try{
    const real=fs.realpathSync(root);
    if(path.relative(root,real)!==''||real.startsWith('\\\\'))return false;
    return ['factory-env.ps1','factory-maintenance.ps1','factory-supervisor.ps1','pi-service.mjs']
      .every(name=>fs.lstatSync(path.join(real,name)).isFile())&&fs.lstatSync(path.join(real,'.pi','workers')).isDirectory();
  }catch{return false;}
}
function findFactoryRoot(appDir,{hint=process.env.OX_FACTORY_HOME,valid=isFactory}={}){
  // Native installer/launcher hint or an ancestor of the selected program. Never accept
  // a path from the renderer, a project document, or a user-selected history directory.
  if(hint&&path.isAbsolute(hint)&&valid(path.resolve(hint)))return path.resolve(hint);
  if(!path.isAbsolute(appDir))return null;
  for(let i=0,dir=path.resolve(appDir);i<10;i++){
    if(valid(dir))return dir;const parent=path.dirname(dir);if(parent===dir)break;dir=parent;
  }
  return null;
}
function cleanReport(raw){
  if(raw?.busy===true)return {busy:true,components:{}};
  if(!raw?.components||typeof raw.components!=='object')fail('factoryRecoveryFailed');
  return {busy:false,components:Object.fromEntries(names.map(k=>[k,states.has(raw.components[k])?raw.components[k]:'failed']))};
}
function powershell(root,script){
  const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise((resolve,reject)=>{
    execFile(exe,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-Root',root],
      {cwd:root,shell:false,windowsHide:true,timeout:60000,maxBuffer:512*1024,encoding:'utf8'},(e,output)=>{
        if(e){try{fail('factoryRecoveryFailed');}catch(x){reject(x);}return;}
        try{resolve(cleanReport(JSON.parse(output.trim())));}catch{try{fail('factoryRecoveryFailed');}catch(x){reject(x);}}
      });
  });
}
function createRecovery({manager,appDir,script,enabled=process.platform==='win32',rootOf=findFactoryRoot,run=powershell}={}){
  let active;
  return function recover(){
    if(!enabled)fail('unsupported');
    if(active)return active;
    const root=rootOf(appDir);if(!root)fail('factoryRecoveryMissing');
    const core=Promise.resolve().then(()=>manager.start()).then(()=> 'online',()=> 'failed');
    active=Promise.all([core,run(root,script)]).then(([core,result])=>({...result,components:{...result.components,core}}))
      .finally(()=>{active=null;});
    return active;
  };
}
module.exports={findFactoryRoot,cleanReport,createRecovery};
