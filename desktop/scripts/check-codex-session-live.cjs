'use strict';
// Opt-in only; normal tests/builds must not log in, spend inference, or touch the operator's desktop sessions.
const {openRuntime}=require('../src/core/runtime.cjs'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto'),assert=require('node:assert/strict');
async function main(){
  if(process.argv[2]!=='--live')throw Error('Pass --live to use the installed, already signed-in Codex CLI for two short test replies.');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'oxdesk-codex-live-')),marker='LAB-'+randomUUID().slice(0,8);
  let rt=openRuntime(tmp);const timeout=125000;
  async function turn(id,text){
    const op=randomUUID();rt.send({sessionId:id,operationId:op,text},{operator:true});const end=Date.now()+timeout;
    while(Date.now()<end){const t=rt.get({id}).turns.find(t=>t.operationId===op);if(t&&t.state!=='running')return t;await new Promise(r=>setTimeout(r,140));}
    throw Error('test turn timed out');
  }
  try{
    const cat=await rt.models({id:'codex'});assert.equal(cat.catalogSource,'live');
    const picked=cat.items.find(x=>x.id===cat.defaultModel);assert(picked,'no advertised default');
    const low=picked.effortLevels.includes('low')?'low':picked.defaultEffort,high=picked.effortLevels.includes('high')?'high':picked.defaultEffort;
    const s=rt.create({providerId:'codex',model:null,effort:low,title:'客户端验收（隔离）'});
    const a=await turn(s.id,'记住校验词 '+marker+'。请只回复这个词，不使用工具。');assert.equal(a.state,'completed',a.error?.code);assert(a.answer.toUpperCase().includes(marker.toUpperCase()));
    const native=rt.store.raw(s.id).native_id;assert(native);
    rt.configureSession({id:s.id,model:'oxdesk-unavailable-test-model'});const bad=await turn(s.id,'只回复 OK，不使用工具。');
    assert.equal(bad.error?.code,'codexModelUnavailable');assert.equal(rt.store.raw(s.id).native_id,native);
    rt.configureSession({id:s.id,model:null,effort:high});rt.close();rt=openRuntime(tmp);
    assert.equal(rt.get({id:s.id}).session.effort,high);
    const resumed=await turn(s.id,'只回复第一条消息中的校验词，不使用工具。');
    assert.equal(resumed.state,'completed',resumed.error?.code);assert(resumed.answer.toUpperCase().includes(marker.toUpperCase()),'original context not recalled');
    assert.equal(rt.store.raw(s.id).native_id,native);assert.equal(rt.get({id:s.id}).turns.length,3,'no automatic replay');
    // ID belongs only to the test above. Never enumerate other transcripts or include paths/IDs in the receipt.
    const observed=nativeEfforts(native);if(observed.length){assert(observed.some(x=>x.effort===low));assert(observed.some(x=>x.effort===high));}
    console.log(JSON.stringify({firstReply:true,modelRejected:bad.error.code,defaultModel:picked.id,efforts:[low,high],
      nativeEvidence:observed,sameThreadAfterReopen:true,contextRecalled:true,noReplay:true}));
  }finally{rt.close();const base=fs.realpathSync(os.tmpdir()),target=fs.realpathSync(tmp);
    if(path.dirname(target)===base&&path.basename(target).startsWith('oxdesk-codex-live-'))fs.rmSync(target,{recursive:true,force:true,maxRetries:6,retryDelay:150});}
}
function nativeEfforts(id){
  const {DatabaseSync}=require('node:sqlite'),home=path.join(os.homedir(),'.codex'),file=path.join(home,'state_5.sqlite');
  if(!fs.existsSync(file))return [];let db;
  try{
    db=new DatabaseSync(file,{readOnly:true});const row=db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(id);
    if(!row?.rollout_path)return [];
    const root=fs.realpathSync(path.join(home,'sessions')),p=fs.realpathSync(row.rollout_path),rel=path.relative(root,p);
    if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||!path.basename(p).endsWith(id+'.jsonl')||fs.statSync(p).size>6*1024*1024)return [];
    const out=[];for(const line of fs.readFileSync(p,'utf8').split(/\r?\n/)){let o;try{o=JSON.parse(line);}catch{continue;}
      if(o.type==='turn_context'&&typeof o.payload?.effort==='string')out.push({model:o.payload.model,effort:o.payload.effort});}return out;
  }catch{return [];}finally{db?.close();}
}
main().catch(e=>{console.error('Codex live test: '+e.message);process.exitCode=1;});
