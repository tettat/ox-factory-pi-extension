'use strict';
const { test }=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream'),{randomUUID}=require('node:crypto');
const {argsFor,runCodex}=require('../src/core/codex.cjs');
const make=(events,{id=null,onBind=()=>{},code=0}={})=>{
  const c=new EventEmitter();for(const k of ['stdin','stdout','stderr'])c[k]=new PassThrough();let args,options,content='';
  c.stdin.on('data',b=>{content+=b;});c.kill=()=>true;
  const promise=runCodex({exe:'local.exe',cwd:'isolated',text:'--not-an-arg && echo',nativeId:id,signal:new AbortController().signal,onBind,
    spawnImpl:(_f,a,o)=>{args=a;options=o;return c;}});
  setImmediate(()=>{c.stderr.end('sensitive stderr');c.stdout.end(events.map(e=>typeof e==='string'?e:JSON.stringify(e)).join('\n')+'\n');setImmediate(()=>c.emit('close',code));});
  return {promise,args,options,get content(){return content;}};
};
test('only fixed argv, stdin prompt and stdout protocol; multiple assistant messages are preserved',async()=>{
  const id=randomUUID(),seen=[],res=make([{type:'thread.started',thread_id:id},{type:'item.completed',item:{type:'agent_message',text:'a'}},
    {type:'item.completed',item:{type:'agent_message',text:'b'}},{type:'turn.completed'}],{onBind:x=>seen.push(x)});
  assert.equal(await res.promise,'a\n\nb');assert.deepEqual(seen,[id]);assert.equal(res.options.shell,false);
  assert(!res.args.some(x=>x.includes('not-an-arg')));assert.equal(res.content,'--not-an-arg && echo');assert(argsFor(id).includes('resume'));
  assert.throws(()=>argsFor('--last'),{code:'binding'});
});
test('wrong native ID, unbound finish, malformed stream and incomplete nonzero runs never look successful',async()=>{
  const id=randomUUID();
  await assert.rejects(make([{type:'thread.started',thread_id:randomUUID()}],{id}).promise,{code:'binding'});
  await assert.rejects(make([{type:'turn.completed'}]).promise,{code:'cli'});
  await assert.rejects(make(['not json']).promise,{code:'cli'});
  await assert.rejects(make([{type:'thread.started',thread_id:id}],{code:1}).promise,{code:'cli'});
});
test('fullAccess flow sessions grant danger-full-access, shell_tool, and full env inheritance while ignoring broken user config',()=>{
  const def=argsFor(null,'gpt-6-astra');
  assert(def.includes('sandbox_mode="read-only"'));
  assert(def.includes('shell_tool'));
  const full=argsFor(null,'gpt-6-astra',[],{fullAccess:true});
  assert(full.includes('--ignore-user-config'));
  assert(full.includes('sandbox_mode="danger-full-access"'));
  assert(full.includes('shell_environment_policy.inherit="all"'));
  assert(!full.includes('shell_tool'));
  assert(!full.includes('web_search="disabled"'));
  const resumed=argsFor(randomUUID(),null,[],{fullAccess:true});
  assert(resumed.includes('resume'));
  assert(resumed.includes('--ignore-user-config'));
  assert(resumed.includes('sandbox_mode="danger-full-access"'));
});
test('upstream model/effort errors are actionable but raw diagnostics stay private; a transient notice is not a failed turn',async()=>{
  const id=randomUUID(),start={type:'thread.started',thread_id:id},bad=JSON.stringify({status:400,error:{code:'model_not_found',subreason:'model_not_in_accessible_catalog',message:'private fixture'}});
  await assert.rejects(make([start,{type:'error',message:bad},{type:'turn.failed',error:{message:bad}}],{code:1}).promise,e=>e.code==='codexModelUnavailable'&&!e.message.includes('private fixture'));
  await assert.rejects(make([start,{type:'turn.failed',error:{message:'Unsupported value: reasoning.effort'}}],{code:1}).promise,{code:'codexEffortUnavailable'});
  assert.equal(await make([start,{type:'error',message:'retrying'},{type:'item.completed',item:{type:'agent_message',text:'OK'}},{type:'turn.completed'}]).promise,'OK');
});
