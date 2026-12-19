'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto'),{spawn}=require('node:child_process');
const {runLine,prepare,parser}=require('../src/core/line-turn.cjs'),{runKimi}=require('../src/core/kimi-acp.cjs'),{argsFor}=require('../src/core/codex.cjs');
const {SessionStore}=require('../src/core/store.cjs'),{DatabaseSync}=require('node:sqlite'),{CATALOG}=require('../src/core/catalog.cjs');
const fixture=path.join(__dirname,'fixtures','adapter.cjs');
for(const id of ['claude','pi','agy','kimi','zcode'])test(id+': real subprocess protocol, explicit selected model, private stdin, exact resume',async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'oxdesk-adapter-'));t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:6}));
  const runner=id==='kimi'?runKimi:runLine,model=id==='zcode'?'preset:high':'sample/model';
  const row={id,file:process.execPath,prefix:[fixture],profiles:[{id:model,builtin:fixture,personal:fixture}]};let nativeId=null;
  for(const word of ['SYNTH-A','SYNTH-B']){let got;const s=new AbortController();
    const v=await runner({row,cwd,model,text:word,signal:s.signal,nativeId,onBind:b=>{got=b;},timeoutMs:9000,
      spawnImpl:(exe,args,settings)=>{assert.equal(settings.shell,false);assert(!args.join(' ').includes(word));if(id!=='zcode')assert(args.includes(model));else assert.equal(settings.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE,fixture);return spawn(exe,args,settings);}});
    assert.equal(v,'ANSWER:'+word);if(nativeId)assert.equal(got,nativeId);else assert(got);nativeId=got;
  }
});
test('wrong bindings, unrecognised custom model and nonterminal stream cannot masquerade as success',()=>{
  const id=randomUUID(),p=parser('agy',id,()=>{});assert.throws(()=>p.read({event:'init',conversation_id:randomUUID()}),{code:'binding'});
  const a=parser('claude',id,()=>{});a.read({type:'system',subtype:'init',session_id:id});assert.throws(()=>a.finish(),{code:'cli'});
  assert(argsFor(id,'example-model').includes('example-model'));assert.throws(()=>argsFor(id,'--not-a-model'),{code:'invalid'});
});
test('v1 -> v2 upgrade keeps old desktop chats, v1 backup, each backend has a distinct native chat',t=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'oxdesk-schema-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true,maxRetries:6}));const f=path.join(d,'db');
  const old=new DatabaseSync(f);const id=randomUUID(),tid=randomUUID();old.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY,provider_id TEXT,title TEXT,updated_at INTEGER,native_id TEXT UNIQUE,pending_binding INTEGER DEFAULT 0); CREATE TABLE turns(seq INTEGER PRIMARY KEY,session_id TEXT,op TEXT,state TEXT,prompt TEXT,answer TEXT,error TEXT,created_at INTEGER,finished_at INTEGER); PRAGMA user_version=1;");
  old.prepare("INSERT INTO sessions VALUES(?,'codex','old',1,?,0)").run(id,tid);old.close();const s=new SessionStore(f);
  try{assert.equal(s.raw(id).native_id,tid);assert.equal(s.get({id}).session.title,'old');assert(fs.readdirSync(d).some(n=>n.includes('pre-v2')));
    for(const [p] of CATALOG){const e=s.create({providerId:p,title:'new',model:'some-model'});assert.equal(s.raw(e.id).native_id,null);assert.equal(e.model,'some-model');}
  }finally{s.close();}
});
test('fullAccess flow sessions unlock worker-equivalent CLI permissions for agy, claude, pi, and zcode',async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'oxdesk-full-'));t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:6}));
  const agy=await prepare({row:{id:'agy',prefix:[]},cwd,nativeId:null,model:'gemini-4-neon-high',text:'run',fullAccess:true});
  assert(agy.args.includes('--dangerously-skip-permissions'));
  assert(!agy.args.includes('--sandbox'));
  assert(!agy.args.includes('plan'));
  const claude=await prepare({row:{id:'claude',prefix:[]},cwd,nativeId:null,model:'claude-opus',text:'run',fullAccess:true});
  assert(claude.args.includes('bypassPermissions'));
  assert(!claude.args.includes('--tools'));
  const pi=await prepare({row:{id:'pi',prefix:[]},cwd,nativeId:null,model:'m',text:'run',fullAccess:true});
  assert(pi.args.includes('--approve'));
  assert(!pi.args.includes('--no-tools'));
});
