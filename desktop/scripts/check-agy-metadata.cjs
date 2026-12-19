'use strict';
// Opt-in installed CLI metadata handshake in a new test directory. The transport guard
// forbids session/prompt; no model call, existing user session or command approval.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),{spawn}=require('node:child_process');
const {runAgyAcp}=require('../src/core/agy-acp.cjs'),{DeskError}=require('../src/core/errors.cjs');
async function main(){
  if(process.platform!=='win32'||process.argv[2]!=='--installed')throw Error('Pass --installed on Windows to check AGY');
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'ox-agy-metadata-')),exe=path.join(process.env.LOCALAPPDATA,'agy','bin','agy.exe');
  let id,launches=0,hadPlan=false;
  try{for(const resumed of [false,true]){
    const expected=resumed?id:null;let seen=false;
    try{await runAgyAcp({cwd,row:{file:exe},nativeId:expected,model:process.argv[3]||null,text:'NEVER SEND',signal:new AbortController().signal,
      spawnImpl:(f,a,o)=>{const cp=spawn(f,a,o),write=cp.stdin.write.bind(cp.stdin);
        cp.stdin.write=(s,...rest)=>{const m=JSON.parse(s);
          if(!['initialize','session/new','session/resume','session/load','session/set_mode','session/set_model','session/set_config_option'].includes(m.method)){
            cp.kill();throw Error('Non-metadata operation blocked');}
          if(m.method==='session/set_mode'&&m.params.modeId==='plan')hadPlan=true;return write(s,...rest);};return cp;},
      onBind:v=>{if(expected&&expected!==v)throw Error('Incorrect binding');id=v;seen=true;throw new DeskError('cancelled');},onLaunch:()=>{launches++;throw Error('not permitted');}});
    }catch(e){if(!(e instanceof DeskError)||e.code!=='cancelled'||!seen)throw e;}
  }if(launches)throw Error('Unexpected model launch');console.log('PASS: installed AGY created an isolated binding and resumed the very same ID; requested plan mode: '+hadPlan+'; model prompts: 0.');}
  finally{try{fs.rmdirSync(cwd);}catch{/* only remove empty, test-owned directory */}}
}
main().catch(e=>{console.error('AGY compatibility check: '+(e.code||'failed'));process.exitCode=1;});
