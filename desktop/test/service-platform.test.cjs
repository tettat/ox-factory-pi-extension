'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),{randomUUID,randomBytes}=require('node:crypto');
const {openBusiness}=require('../src/service/business.cjs'),conn=require('../src/service/channel.cjs'),{localOrigin,qr}=require('../src/service/factory-status.cjs');
const {restore}=require('../src/workspace/window-frame.cjs'),{allowedUrl,guestBounds}=require('../src/workspace/browser.cjs');
const {Files}=require('../src/workspace/files.cjs'),{FrontBus}=require('../src/tools/front-bus.cjs');
const {EmployeeBridge}=require('../src/core/employee-bridge.cjs');
const {SessionStore}=require('../src/core/store.cjs');
const delay=n=>new Promise(r=>setTimeout(r,n));
function opts(t,extra={}){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-tools-')),dir=path.join(tmp,'workspace-v1');
  let host;const events=[],approved=[];
  host=openBusiness(dir,{isolated:true,changed:v=>{events.push(v);if(v.type==='approval')setImmediate(()=>{approved.push(v.name);host.dispatch('native.approval',{requestId:v.requestId,ok:true});});
    if(v.type==='ui.command')setImmediate(()=>host.dispatch('workspace.reply',{requestId:v.requestId,ok:true}));},...extra});
  t.after(()=>{host.close();fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5});});
  return {host,dir,tmp,events,approved,call:(name,input={},agent=false)=>host.dispatch(agent?'agent.tools.call':'tools.call',{name,input})};
}
const display=h=>h.dispatch('workspace.publish',{activeTabId:'workbench',tabs:[{id:'workbench',kind:'workbench',title:'工作台'}]});
test('separate local IPC: unauthenticated commands and another role key are not accepted; good peer can reconnect',async t=>{
  const key=randomBytes(32),dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-pipe-')),file=conn.address(dir,key);
  const calls=[];const server=await conn.listen({file,key,handle:async(n,v)=>{calls.push(n);return v;}});
  t.after(async()=>{await server.close();fs.rmSync(dir,{recursive:true,force:true});});
  const bad=net.connect(file);await new Promise(r=>{bad.on('connect',()=>bad.write('{"method":"send","id":1}\n'));bad.on('close',r);bad.on('error',()=>{});});assert.equal(calls.length,0);
  await assert.rejects(conn.connect({file,key:randomBytes(32)}));assert.equal(calls.length,0);
  for(let i=0;i<2;i++){const c=await conn.connect({file,key});assert.equal(await c.call('read','safe'),'safe');c.close();}
  assert.deepEqual(calls,['read','read']);
});
test('guarded restart: detach does not abort a running turn, no auto replay, exact result after reattach',async t=>{
  let finish,starts=0,stops=0;const {host,call}=opts(t,{shutdown:()=>stops++,runtimeOptions:{
    scan:async()=>[{id:'codex',found:true,file:'synthetic',adapter:'chat'}],check:async()=>({}),
    run:async({onBind,signal})=>{starts++;onBind(randomUUID());return new Promise(r=>{finish=()=>{assert(!signal.aborted);r('合成结果');};});}}});
  const s=await call('sessions.create',{providerId:'codex',title:'fixture'}),req={sessionId:s.id,operationId:randomUUID(),text:'fixture'};
  await call('sessions.send',req);for(let i=0;!finish&&i<15;i++)await delay(10);
  assert.equal((await host.dispatch('health')).nativeRunning,1);await assert.rejects(host.dispatch('stopIdle'),{code:'coreBusy'});assert.equal(stops,0);
  host.gone();await display(host);finish();await delay(25);assert.equal((await call('sessions.get',{id:s.id})).turns[0].answer,'合成结果');
  assert((await call('sessions.send',req)).duplicate);assert.equal(starts,1);assert((await host.dispatch('stopIdle')).stopped);assert.equal(stops,1);
});
test('single tool registry for agents and plugins: validate, propose, enable, hot reload, stop and approve code changes',async t=>{
  const {host,call,tmp,approved,events}=opts(t);await display(host);
  const m={schemaVersion:1,id:'quick-tabs',name:'标签',capabilities:['ui.read'],commands:{list:[{tool:'ui.state',input:{}}]},
    contributes:{pages:[{id:'home',title:'窗口',actions:[{id:'list',title:'查看标签'}]}],message:{prefix:'预览：'}}};
  assert.equal((await call('plugins.propose',{manifest:m},true)).enabled,false);
  assert((await call('plugins.enable',{id:m.id},true)).enabled);assert.deepEqual(approved,['plugins.enable']);
  assert.equal((await call('plugins.run',{id:m.id,action:'list'},true)).result.tabs.length,1);
  const before=events.filter(e=>e.type==='plugins.changed').length;
  const f=path.join(tmp,'plugins',m.id,'plugin.json');fs.writeFileSync(f,JSON.stringify({...m,name:'我的标签'}));
  const end=Date.now()+3000;while(Date.now()<end&&events.filter(e=>e.type==='plugins.changed').length===before)await delay(40);
  assert(events.filter(e=>e.type==='plugins.changed').length>before,'watcher notifies without a rescan button');
  assert((await call('plugins.list')).plugins.find(p=>p.id===m.id).enabled);
  const expanded={...m,capabilities:['ui.read','ui.control'],commands:{open:[{tool:'ui.tab.open',input:{kind:'workbench'}}]},contributes:{pages:[{id:'home',title:'打开',actions:[{id:'open',title:'打开'}]}]}};
  fs.writeFileSync(f,JSON.stringify(expanded));const updated=(await call('plugins.list')).plugins.find(p=>p.id===m.id);assert(!updated.enabled&&updated.needsApproval);
  await assert.rejects(call('plugins.run',{id:m.id,action:'open'}),{code:'denied'});
  await call('plugins.enable',{id:m.id});assert((await call('plugins.run',{id:m.id,action:'open'})).result.applied);
  await call('plugins.disable',{id:m.id});await assert.rejects(call('plugins.run',{id:m.id,action:'open'}));
  await assert.rejects(call('plugins.propose',{manifest:{...m,id:'../tmp'}}));await assert.rejects(call('plugins.propose',{manifest:{...m,commands:{p:[{tool:'stopIdle',input:{}}]}}}));
  await assert.rejects(call('native.approval',{requestId:'x',ok:true},true));host.gone();await assert.rejects(call('ui.tab.open',{kind:'workbench'},true),{code:'noWindow'});
});
test('callAI uses selected native adapter, isolated session, scoped result and durable operation identity',async t=>{
  let starts=0;const {call,host,approved}=opts(t,{runtimeOptions:{scan:async()=>[{id:'codex',found:true,adapter:'chat',file:'synthetic'}],check:async()=>({}),
    run:async({onBind,model,text})=>{starts++;assert.equal(model,'fixture-model');onBind(randomUUID());return '回答：'+text;}}});
  await display(host);const req={providerId:'codex',model:'fixture-model',prompt:'测试',operationId:randomUUID()};
  const a=await call('callAI',req,true);const b=await call('callAI',req,true);assert.deepEqual(a,b);
  await delay(20);const result=await call('ai.result',{operationId:req.operationId},true);assert.equal(result.state,'completed');assert.equal(result.answer,'回答：测试');
  assert.equal(starts,1);assert(approved.includes('callAI'));await assert.rejects(call('ai.result',{operationId:req.operationId}),{code:'notFound'});
  await assert.rejects(call('callAI',{...req,prompt:'other'},true),{code:'conflict'});assert.equal(starts,1);
});
test('renderer cannot confirm its own native permission; closing window clears pending operations',async()=>{
  let event;const b=new FrontBus(v=>{event=v;});b.publish({activeTabId:'x',tabs:[]});const p=b.ask('approval','files.read',{});
  assert.equal(b.reply({requestId:event.requestId,ok:true},'renderer'),false);b.gone();await assert.rejects(p,{code:'noWindow'});assert.equal(b.snapshot().connected,false);
});
test('file browser is read-only, confined to selected folder, no traversal or credential file preview',async t=>{
  const dir=fs.mkdtempSync(path.join(__dirname,'public-demo-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.writeFileSync(path.join(dir,'notes.md'),'hello');fs.writeFileSync(path.join(dir,'.env'),'test');
  const f=new Files(),{rootId}=await f.grant(dir);assert.deepEqual((await f.list({rootId,path:''})).entries.map(v=>v.name),['notes.md']);
  assert.equal((await f.read({rootId,path:'notes.md'})).text,'hello');
  for(const p of ['../notes.md','.env','x\\y','x:ads','token.key'])await assert.rejects(f.read({rootId,path:p}));
});
test('multi-display window restore; browser panel stays in client area; QR encodes only a locally bound private origin',()=>{
  const monitors=[{x:0,y:0,width:1600,height:900},{x:-1920,y:0,width:1920,height:1080}];
  assert.deepEqual(restore({bounds:{x:-1400,y:75,width:1250,height:780},maximized:true},monitors),{x:-1400,y:75,width:1250,height:780,maximized:true});
  const moved=restore({bounds:{x:-1500,y:90,width:1550,height:1100}},[monitors[0]]);assert(moved.x===0&&moved.height===900);
  assert(allowedUrl('https://example.com/'));for(const u of ['http://example.com','file:///C:/tmp','javascript:1','https://localhost','https://127.0.0.1','https://10.0.0.2','https://u:p@example.com','oxdesk://app/index.html'])assert(!allowedUrl(u));
  assert.deepEqual(guestBounds({x:50,y:10,width:3000,height:2000},[900,700]),{x:50,y:36,width:850,height:664});
  const o='http://192.168.12.5:8443',c={address:'192.168.12.5',port:8443,transport:'http',origin:o},ifs={wifi:[{address:c.address,internal:false}]};
  assert.equal(localOrigin(c,ifs),o);assert.equal(localOrigin({...c,origin:'https://bad.test'},ifs),null);assert.equal(localOrigin(c,{}),null);
  const q=qr(o);assert.equal(q.origin,o);assert(q.modules.length>=21&&q.modules.every(r=>r.length===q.modules.length&&/^[01]+$/.test(r)));
});
test('new desktop talk sends explicitly queue or steer; a legacy auto choice defaults to queue, never replays',async t=>{
  const store=new SessionStore(':memory:');t.after(()=>store.close());const sent=[];const bridge=new EmployeeBridge(store,{request:async(_route,body)=>{
    sent.push(body);return {code:202,value:{ok:true,request:{id:'wtalk_abc',worker:'demo',status:'pending'}}};}});
  bridge.roster=async()=>[{name:'demo'}];const e={id:'worker',name:'demo'};
  for(const mode of [undefined,'auto','steer','queue']){const i={id:e.id,text:'hi',operationId:randomUUID(),...(mode?{mode}:{})};await bridge.talk('unused',e,i);await bridge.talk('unused',e,i);}
  assert.deepEqual(sent.map(v=>v.mode),['queue','queue','steer','queue']);
});
