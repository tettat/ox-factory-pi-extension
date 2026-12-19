'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');
const {runAgyAcp,commandDetail,classify}=require('../src/core/agy-acp.cjs');
const cwd=()=>fs.realpathSync(os.tmpdir());
function run(mode,opts={}){return runAgyAcp({row:{id:'agy',file:process.execPath,prefix:[path.join(__dirname,'fixtures','agy-chat.cjs'),mode]},cwd:cwd(),
  text:'synthetic input',model:'test-model',signal:new AbortController().signal,onBind:()=>{},setupMs:5000,idleMs:2500,...opts});}
test('new and resumed ordinary AGY session bind once; thoughts and other native IDs never enter public answer',async()=>{
  let bound,usage;assert.equal(await run('plain',{onBind:id=>{bound=id;},onUsage:u=>{usage=u;}}),'答复');assert.equal(usage.input,9);
  let resumed;assert.equal(await run('plain',{nativeId:bound,onBind:id=>{resumed=id;}}),'答复');assert.equal(resumed,bound);
  await assert.rejects(run('wrong',{nativeId:bound}),{code:'binding'});
});
test('explicit command approval chooses only allow_once, and denial is a failed (not completed) turn with only public partial output',async()=>{
  let n=0;assert.equal(await run('allow',{askOnce:async o=>{n++;assert.equal(o.command,'echo simulated');assert.equal(o.cwd,cwd());return true;}}),'前文已允许');assert.equal(n,1);
  for(const [mode,askOnce] of [['deny',async()=>false],['deny',undefined],['read-only',async()=>{throw Error('unreachable');}]]){
    await assert.rejects(run(mode,{askOnce}),e=>e.code==='toolNotApproved'&&e.partialAnswer==='前文');}
});
test('active AGY output renews the inactivity watchdog; silent disconnect does not retry; aborted request terminates',async()=>{
  assert.equal(await run('slow',{idleMs:178}),'AAAAA');
  await assert.rejects(run('silent',{idleMs:165}),e=>e.code==='timedOut'&&e.partialAnswer==='已收到');
  const c=new AbortController();c.abort();await assert.rejects(run('plain',{signal:c.signal}),{code:'interrupted'});
});
test('never submit an unreviewable command; classify vendor notices without logging their content',()=>{
  const x=v=>commandDetail({kind:'execute',rawInput:v},cwd());
  for(const v of [{}, {command:'echo a\nother'}, {command:'x'.repeat(1900)}, {cmd:'one',command:'two'}, {command:'x',cwd:'..'}, {command:'x',cwd:path.dirname(cwd())},{command:'ok',env:{TEST:'not shown'}}])assert.equal(x(v),null);
  assert.equal(classify('RESOURCE_EXHAUSTED'),'providerBusy');assert.equal(classify('UNAUTHENTICATED'),'login');assert.equal(classify('secret detail here'),'cli');
});
test('vision-capable ACP receives image blocks; text-only ACP refuses before prompting',async()=>{
  const images=[{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAkAAAAGCAIAAACepSOSAAAAD0lEQVR4nGMoxA0YBpEcAHipR4Mu8h22AAAAAElFTkSuQmCC'}];
  assert.equal(await run('vision',{images}),'收到图片');
  await assert.rejects(run('plain',{images}),{code:'chatImageUnsupported'});
});
test('one-shot native approval belongs to a foreground human send only, never a plugin/tool or background tab',async t=>{
  const {openBusiness}=require('../src/service/business.cjs'),{DeskError}=require('../src/core/errors.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ox-agy-gates-'));
  const approvals=[];const h=openBusiness(path.join(root,'workspace-v1'),{isolated:true,changed:v=>{
    if(v.type==='approval'){approvals.push(v);setImmediate(()=>h.dispatch('native.approval',{requestId:v.requestId,ok:true}));}},
    runtimeOptions:{scan:async()=>[{id:'agy',name:'AGY',found:true,file:'synthetic',adapter:'chat'}],check:async()=>({}),
      run:async({askOnce,onBind,nativeId,cwd})=>{onBind(nativeId||randomUUID());
        if(!await askOnce?.({command:'example-command',cwd})){const e=new DeskError('toolNotApproved');e.partialAnswer='仅公开部分';throw e;}
        return '合成答复';}}});t.after(()=>{h.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:5});});
  const sess=await h.dispatch('create',{providerId:'agy',title:'Synthetic'});
  const tab='session:'+sess.id,setTab=activeTabId=>h.dispatch('workspace.publish',{activeTabId,tabs:[{kind:'session',id:tab,title:'Synthetic'},{kind:'workbench',id:'workbench',title:'home'}]});
  const send=async(route)=>{const operationId=randomUUID(),input={sessionId:sess.id,operationId,text:'test'};
    if(route==='tool')await h.dispatch('tools.call',{name:'sessions.send',input});else await h.dispatch('send',input);
    for(let j=0;j<100;j++){const s=await h.dispatch('get',{id:sess.id});const turn=s.turns.find(p=>p.operationId===operationId);if(turn&&turn.state!=='running')return turn;await new Promise(r=>setTimeout(r,12));}throw Error('fixture stuck');};
  await setTab(tab);assert.equal((await send('human')).state,'completed');assert.equal(approvals.length,1);assert.equal(approvals[0].name,'agy.commandOnce');
  const tool=await send('tool');assert.equal(tool.state,'failed');assert.equal(tool.error.code,'toolNotApproved');assert.equal(tool.answer,'仅公开部分');
  await setTab('workbench');assert.equal((await send('human')).error.code,'toolNotApproved');assert.equal(approvals.length,1);
});
