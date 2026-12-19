'use strict';
// This native operator boundary never accepts a command, profile, executable or arguments
// from a document, plugin or renderer. Paths only become working directories or Explorer selections.
const path=require('node:path'),{execFile}=require('node:child_process');
const {statLocal}=require('./files.cjs'),{fail,keys}=require('../core/errors.cjs');
const LAUNCH="$ErrorActionPreference='Stop';$exe=[Diagnostics.Process]::GetCurrentProcess().MainModule.FileName;Start-Process -FilePath $exe -WorkingDirectory ([Environment]::CurrentDirectory) -ArgumentList '-NoLogo','-NoProfile','-NoExit' -WindowStyle Normal -ErrorAction Stop";
async function openLocation(input,{shell,platform=process.platform,launch=execFile,verify=statLocal,systemRoot=process.env.SystemRoot}={}){
  keys(input,['target','where']);if(platform!=='win32'||!['folder','terminal'].includes(input.where))fail('unsupported');
  const target=input.target,st=await verify(target,{allowBroad:true,operatorRead:true}),dir=st.isDirectory()?target:path.win32.dirname(target);
  if(!(await verify(dir,{allowBroad:true,operatorRead:true})).isDirectory())fail('nativeLocationFailed');
  if(input.where==='folder'){
    try{if(st.isFile())shell.showItemInFolder(target);else if(await shell.openPath(dir))fail('nativeLocationFailed');}catch{fail('nativeLocationFailed');}
  }else{
    if(typeof systemRoot!=='string'||!/^[A-Za-z]:[\\/]/.test(systemRoot))fail('nativeLocationFailed');
    const exe=path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    await new Promise((resolve,reject)=>launch(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',LAUNCH],
      {cwd:dir,shell:false,windowsHide:true,timeout:6500,maxBuffer:8192,encoding:'utf8'},err=>err?reject(err):resolve())).catch(()=>fail('nativeLocationFailed'));
  }
  return true;
}
module.exports={openLocation};
