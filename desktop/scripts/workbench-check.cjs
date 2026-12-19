'use strict';
// Developer-only GUI acceptance runner. The archived production main and its preload/renderer are
// loaded unchanged by the matching Electron runtime. No CDP, public server, or real model sends.
const path = require('node:path'), os = require('node:os'), fs = require('node:fs');
const { spawnSync }=require('node:child_process');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-workbench-test-'));
const target=path.resolve(process.argv[2] || path.join(__dirname,'..'));
try {
  const env={...process.env,TMP:tmp,TEMP:tmp,TMPDIR:tmp,OX_DESK_FIXTURE_NODE:process.execPath}; delete env.ELECTRON_RUN_AS_NODE;
  for(const leg of ['create','reopen']){
    if(leg==='reopen')require('./check-usage-fixture.cjs').seed(tmp);
    const r=spawnSync(require('electron'),[path.join(__dirname,'workbench-driver.cjs'),target,tmp,leg],{
      env,cwd:tmp,stdio:'inherit',shell:false,windowsHide:true,timeout:90000});
    if(r.status!==0)throw Error('Workbench check failed: '+leg);
  }
  console.log('PASS: sequential product windows reattached to the same service/record; return-to-source/MRU after close and reopen, archive/restore, paste and inline images, Markdown links, folder consent, guest isolation, usage charts, compact units and raw API totals, employee paging, cancel/restart and history recovery. No real model sends.');
} finally {
  if(path.dirname(tmp)===path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('ox-workbench-test-'))
    try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:12,retryDelay:300});}catch{}
}
