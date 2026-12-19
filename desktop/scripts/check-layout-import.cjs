'use strict';
const path=require('node:path'),os=require('node:os'),fs=require('node:fs'),{spawnSync}=require('node:child_process'),assert=require('node:assert/strict');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-layout-import-')),id='library:'+'b'.repeat(64),input=JSON.stringify({v:1,tabs:[{kind:'library',id,title:'fixture'}],activeTabId:id,drafts:{[id]:'non-production draft'}});
try{
  const profile=path.join(dir,'OxFactoryDesktopPreview'),name='window-handoff-'+'a'.repeat(32)+'.dpapi';fs.mkdirSync(profile);fs.writeFileSync(path.join(profile,name),require('./legacy-protect.cjs').dpapi(Buffer.from(input),true));
  for(const mode of ['--fixture','--verify-fixture']){
    const r=spawnSync(require('electron'),[path.join(__dirname,'seed-legacy-layout.cjs'),mode,name,dir],{encoding:'utf8',windowsHide:true,timeout:18000});
    assert.equal(r.status,0,r.error?.message||r.stderr);assert(r.stdout.includes('private layout verified'));
  }
  console.log('PASS: independent desktop processes, OS-encrypted handoff, no plaintext draft file.');
}finally{if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('ox-layout-import-'))fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});}
