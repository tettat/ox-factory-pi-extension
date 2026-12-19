'use strict';
// Two fresh desktop-runtime processes; default = isolated child-process protocol fixture.
// With --live the two prompts go to the user's normally signed-in provider. Never run in npm test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { openRuntime } = require('../src/core/runtime.cjs');
const { runCodex } = require('../src/core/codex.cjs');
async function leg(mode, n, dir, word) {
  const live = mode === 'live';
  const fixture = path.join(__dirname, '..', 'test', 'fixtures', 'cli.cjs');
  const provider = {id:'codex',name:'Codex',found:true,kind:'native',file:'fixture',adapter:'chat'};
  let complete; const finished = new Promise(r=>{ complete=r; });
  const rt = openRuntime(dir, {
    ...(live ? {} : {
      scan:async()=>[provider],check:async()=>({ready:true}),
      run:params=>runCodex({...params,spawnImpl:(_exe,args,opts)=>spawn(process.execPath,[fixture,...args],opts)})
    }),
    changed:e=>{if (e.operationId) {
      const last=rt.get({id:e.sessionId,limit:1}).turns[0]; if(last?.state!=='running') complete(last);
    }}
  });
  try {
    const rows=rt.list().items;
    assert.equal(rows.length, n===1 ? 0 : 1);
    const id = n===1 ? rt.create({providerId:'codex',title:'测试会话（合成数据）'}).id : rows[0].id;
    const expected = n===1 ? 'READY' : word;
    const text = n===1 ? '请记住这是虚构测试代号 '+word+'。仅回复 READY，不使用工具。' : '仅回复上一轮提到的虚构测试代号，不使用工具。';
    const {duplicate}=rt.send({sessionId:id,operationId:randomUUID(),text}); assert.equal(duplicate,false);
    const turn=await finished;
    assert.equal(turn.state,'completed',turn.error?.code || 'no completion');
    assert(turn.answer.includes(expected),'provider did not recall synthetic marker');
    assert.equal(rt.get({id}).turns.length,n);
  } finally {rt.close();}
}
if (process.argv[2]==='--leg') {
  leg(process.argv[3],Number(process.argv[4]),process.argv[5],process.argv[6]).catch(e=>{console.error('Leg failed:',e.code || e.message);process.exitCode=1;});
} else {
  if(process.argv.length>3 || (process.argv[2]!==undefined && process.argv[2]!=='--live')) throw Error('Expected no arguments (fixture) or --live.');
  const mode=process.argv[2]==='--live' ? 'live' : 'fixture';
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-desktop-restart-'));
  try {
    const word='PAPER-'+randomUUID().slice(0,8).toUpperCase();
    for(const n of [1,2]){
      const p=spawnSync(process.execPath,[__filename,'--leg',mode,String(n),dir,word],{cwd:dir,stdio:'inherit',shell:false,windowsHide:true,timeout:185000});
      assert.equal(p.status,0,mode+' leg '+n+' failed');
    }
    console.log('PASS ('+mode+'): separate processes, saved history, native resume, second answer recalled synthetic marker.');
  } finally {
    if(path.dirname(dir)===path.resolve(os.tmpdir()) && path.basename(dir).startsWith('ox-desktop-restart-'))
      fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:100});
  }
}
