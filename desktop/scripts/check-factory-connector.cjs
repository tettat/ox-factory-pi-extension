'use strict';
// Use the factory's real connector CLI but a synthetic registry. The only live action is
// ui.state (no drafts or file contents); don't print even the user's tab names in test output.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process'),assert=require('node:assert/strict');
const {manifest}=require('./factory-connector-manifest.cjs');
const [factory,desktopCli]=process.argv.slice(2),registry=fs.mkdtempSync(path.join(os.tmpdir(),'ox-desk-connector-check-'));
try{
  const candidate=path.join(registry,'fixture.json');fs.writeFileSync(candidate,JSON.stringify(manifest(path.resolve(desktopCli))),{flag:'wx'});
  const run=(...args)=>spawnSync(process.execPath,[path.resolve(factory),...args,'--workers-dir',registry],{windowsHide:true,encoding:'utf8',timeout:20000});
  const attempt=run('propose','--manifest',candidate);assert.equal(attempt.status,0);const proposed=JSON.parse(attempt.stdout);assert.equal(proposed.state,'draft');
  const state=()=>run('run','--id','desktop-client','--action','state');assert.notEqual(state().status,0);
  const ok=run('enable','--id','desktop-client','--sha256',proposed.sha256);assert.equal(ok.status,0);assert.equal(JSON.parse(ok.stdout).state,'ready');
  const live=state();assert.equal(live.status,0);const result=JSON.parse(live.stdout);assert(result.connected&&Array.isArray(result.tabs));
  assert(!Object.hasOwn(result,'drafts')&&result.tabs.every(t=>Object.keys(t).every(k=>['id','kind','title'].includes(k))));
  const bad=run('run','--id','desktop-client','--action','open-page','--json','{"page":"files"}');assert.notEqual(bad.status,0);
  console.log(JSON.stringify({isolatedRegistry:true,refusedBeforeApproval:true,reviewedReadFromActualWindow:true,operations:4,outOfScopePageRejected:true}));
}finally{if(path.dirname(registry)===os.tmpdir()&&path.basename(registry).startsWith('ox-desk-connector-check-'))fs.rmSync(registry,{recursive:true,force:true,maxRetries:3});}
