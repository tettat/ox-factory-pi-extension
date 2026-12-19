'use strict';
// Real employee CLI and channel, isolated store, synthetic native turns; never connect to the production profile.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto'),{execFile}=require('node:child_process'),exec=require('node:util').promisify(execFile),assert=require('node:assert/strict');
const {openBusiness}=require('../src/service/business.cjs'),ch=require('../src/service/channel.cjs'),vault=require('../src/service/profile-key.cjs');
(async()=>{const home=fs.mkdtempSync(path.join(os.tmpdir(),'ox-employee-flow-')),profile=path.join(home,'OxFactoryDesktopPreview'),ops=[];fs.mkdirSync(profile);
 const biz=openBusiness(path.join(profile,'workspace'),{isolated:true,runtimeOptions:{scan:async()=>[{id:'codex',file:'test-only',found:true}],check:async()=>{},run:async({onBind,signal})=>{onBind(randomUUID());await new Promise(resolve=>{if(signal.aborted)resolve();else signal.addEventListener('abort',resolve,{once:true})});return '测试已结束';}}});
 const k=ch.keyFor(profile,vault,'agent'),srv=await ch.listen({file:ch.address(profile,k),key:k,handle:(n,i)=>{assert.equal(n,'tools.call');ops.push(i.name);return biz.dispatch('agent.tools.call',i);}});
 const cli=process.argv[2]||path.join(__dirname,'desktop-tools.cjs');
 const go=async(name,input)=>JSON.parse((await exec(process.execPath,[cli,'call',name,'--json',JSON.stringify(input)],{env:{...process.env,APPDATA:home},windowsHide:true,shell:false,timeout:30000,maxBuffer:1024*1024})).stdout);
 try{const guide=await biz.dispatch('tools.call',{name:'flows.guide',input:{}}),graph=structuredClone(guide.exampleGraph);graph.title='夹具流程';graph.owner='r_dev_session';const fake={id:'fixture',sourceId:'local',name:'测试'};const bindings=Object.fromEntries(graph.roles.filter(x=>x.kind==='binding').map(x=>[x.id,fake]));
  const t=await biz.dispatch('tools.call',{name:'flows.save',input:{graph}});await biz.dispatch('tools.call',{name:'flows.publish',input:{id:t.id}});
  const req={templateId:t.id,input:'测试',bindings,operationId:randomUUID()};const r=await go('flows.start',req);assert.ok(['running','queued'].includes(r.state));assert.equal((await go('flows.start',req)).id,r.id);assert.equal((await go('flows.runs',{templateId:t.id})).items.length,1);
  const stop={runId:r.id,operationId:randomUUID()};assert.equal((await go('flows.stop',stop)).state,'stopped');assert.equal((await go('flows.stop',stop)).state,'stopped');assert.equal((await biz.dispatch('tools.call',{name:'flows.run',input:{id:r.id}})).state,'stopped');
  const newer=await go('flows.start',{...req,operationId:randomUUID()});await go('flows.stop',{runId:newer.id,operationId:randomUUID()});
  const list={templateId:t.id,limit:1}, head=await go('flows.runs',list);
  assert.equal(head.items[0].id,newer.id);assert.ok(head.nextCursor);
  const older=await go('flows.runs',{...list,cursor:head.nextCursor});
  assert.equal(older.items[0].id,r.id);assert.equal(older.nextCursor,null);assert.equal((await go('flows.run',{id:older.items[0].id})).state,'stopped');
  console.log(JSON.stringify({realEmployeeIpc:true,employeeCalls:ops,state:'stopped',duplicateStartRuns:1,historyPages:2,operatorWindow:false,realBusinessTasksStarted:0}));
 }finally{await srv.close();biz.close();await new Promise(r=>setTimeout(r,50));await fs.promises.rm(home,{recursive:true,force:true,maxRetries:6,retryDelay:200});}
})().catch(e=>{console.error(e.code||e.message);process.exitCode=1});
