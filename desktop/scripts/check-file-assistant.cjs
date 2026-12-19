'use strict';
const {spawnSync}=require('node:child_process'),path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const dest=path.resolve(process.argv[2]||path.join(__dirname,'..')),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-workbench-test-'));
try{
  const env={...process.env,TEMP:tmp,TMP:tmp,TMPDIR:tmp};delete env.ELECTRON_RUN_AS_NODE;
  const r=spawnSync(require('electron'),[path.join(__dirname,'file-assistant-window.cjs'),dest,tmp],{env,windowsHide:true,stdio:'inherit',shell:false,cwd:tmp,timeout:85000});
  if(r.error||r.status!==0)throw Error('File action acceptance failed');
}finally{if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('ox-workbench-test-'))try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:12,retryDelay:300});}catch{}}
