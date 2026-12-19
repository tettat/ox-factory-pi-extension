'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const P=require('../src/core/employee-preview.cjs'),{Library,sourceInfo}=require('../src/core/library.cjs');
const {EmployeeBridge}=require('../src/core/employee-bridge.cjs');
const A='2026-01-01T10:00:00.000Z',B='2026-01-01T11:00:00.000Z',C='2026-01-01T12:00:00.000Z';
function fixture(t){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'oxdesk-emp-preview-')),source=name=>{
    const r=path.join(tmp,name,'.pi','workers');fs.mkdirSync(path.join(r,'jobs'),{recursive:true});fs.mkdirSync(path.join(r,'sessions'));return r;};
  t.after(()=>{if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('oxdesk-emp-preview-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8});});
  return {tmp,source,write:(r,j)=>fs.writeFileSync(path.join(r,'jobs',j.id+'.json'),JSON.stringify(j))};
}
const aJob=(o={})=>({id:'job_1',kind:'talk',worker:'甲',status:'done',createdAt:A,finishedAt:B,task:'提问甲',fullOutput:'**结果甲**\n第二行',...o});
test('employee excerpts use compact public content and actual dates, never Unix-epoch placeholders or transport acknowledgements',()=>{
  for(const x of [null,'',undefined,0,1,-1,NaN,Infinity,'0','n/a','1970-01-01'])assert.equal(P.time(x),0);
  assert.equal(P.time(A),Date.parse(A));assert.equal(P.time(Date.parse(A)/1000),Date.parse(A));
  assert.equal(P.excerpt('## **结果**\n[文档](https://example.test/a)\n![图](https://example.test/b)'),'结果 文档 [图片]');
  assert.equal(P.fromJob(aJob()).text,'结果甲 第二行');
  assert.equal(P.fromJob(aJob({status:'running',reasoning:'SECRET',fullOutput:'PRIVATE BUFFER'})).text,'提问甲');
  assert.equal(P.fromJob(aJob({status:'failed',error:'SECRET ERROR'})).text,'提问甲');
  assert.equal(P.fromJob(aJob({fullOutput:'Steer accepted for active turn 1234-abcd'})).text,'提问甲');
  assert.equal(P.fromJob(aJob({task:'',status:'queued',attachments:[{id:'timg_abc_0123456789abcdef'}]})).text,'[图片]');
  assert.equal(P.fromJob(aJob({kind:'maintenance',project:'talk'})),null);
  assert.equal(P.fromJob(aJob({kind:'message',project:'private-mail'})),null);
  assert.equal(P.fromPublicBlock({kind:'reasoning',jobId:'j1',text:'private',time:Date.parse(C)}),null);
  assert.equal(Array.from(P.excerpt('🐆'.repeat(160))).length,100);
});
test('verified fast roster reuses one existing request, excludes remote and nonpublic rows',async()=>{
  const r=path.join(os.tmpdir(),'fixture-a'),urls=[];
  const h=new EmployeeBridge({},{listener:async()=>r,request:async url=>{
    urls.push(url);if(url==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
    assert.equal(url,'/api/workers');
    return {code:200,value:{workers:[
      {name:'甲',lastInteractionAt:C,privateInbox:'SENSITIVE',lastTalkReply:{jobId:'job_1',status:'done',updatedAt:B,contentPreview:'**结果**'}},
      {name:'乙',lastTalkReply:{jobId:'job_2',status:'failed',contentPreview:'SENSITIVE'}},{name:'甲',deviceId:'other',lastInteractionAt:B}
    ]}};
  }});
  const rows=await h.roster(r);assert.equal(rows.length,2);assert.equal(rows[0].lastTalkReply.contentPreview,'结果');assert.equal(rows[0].lastInteractionAt,Date.parse(C));
  assert(!JSON.stringify(rows).includes('SENSITIVE'));await h.roster(r);assert.deepEqual(urls,['/api/health','/api/workers']);
});
test('operator directory and search get the newest public message without opening history; private cache, no-op refresh, same-name sources',async t=>{
  const f=fixture(t),a=f.source('a'),b=f.source('b'),events=[];
  for(const r of [a,b])fs.writeFileSync(path.join(r,'sessions','无记录.jsonl'),'THIS FILE IS NEVER READ');
  f.write(a,aJob({id:'question_later',createdAt:B,status:'running',task:'较晚发出的问',fullOutput:'SECRET'}));
  f.write(a,aJob({finishedAt:C}));
  f.write(a,aJob({id:'not_public',kind:'maintenance',createdAt:C,task:'SECRET'}));
  f.write(b,aJob({fullOutput:'乙设备结果'}));const lib=new Library(f.tmp,{roots:[],directoryChanged:e=>events.push(e)});
  const operator=()=>lib.list({query:'甲'},{previews:true});await lib.choose(a);
  assert.equal((await operator()).items[0].lastMessagePreview,'结果甲 第二行');
  const blank=(await lib.list({query:'无记录'},{previews:true})).items[0];assert.equal(blank.updatedAt,null);assert(!Object.hasOwn(blank,'lastMessagePreview'));
  assert(!Object.hasOwn((await lib.list({query:'甲'})).items[0],'lastMessagePreview'));
  await lib.directory.writing;const disk=fs.readFileSync(path.join(f.tmp,'employee-directory-v1.json'),'utf8');
  for(const s of ['结果甲','较晚发出的问','SECRET','lastMessagePreview'])assert(!disk.includes(s));
  assert(events.length>0&&events.every(e=>e.sourceId===sourceInfo(a).sourceId&&Object.keys(e).length===2));
  const count=events.length;lib.usage=0;await lib.load();assert.equal(events.length,count);
  f.write(a,aJob({id:'follow_up',createdAt:'2026-01-01T14:00:00Z',status:'queued',task:'最新问题'}));lib.usage=0;await lib.load();
  assert.equal((await operator()).items[0].lastMessagePreview,'最新问题');
  await lib.choose(b);assert.equal((await operator()).items[0].lastMessagePreview,'乙设备结果');await lib.directory.writing;
});
test('a late fast roster cannot leak into a newly selected source; fast reply vs subject and no-history',async t=>{
  const f=fixture(t),a=f.source('a'),b=f.source('b'),events=[];let unlock,entered;
  const pending=new Promise(res=>unlock=res),started=new Promise(res=>entered=res);
  const lib=new Library(f.tmp,{roots:[],directoryChanged:e=>events.push(e),roster:async r=>{
    if(r===a){entered();return pending;}return [{name:'甲',lastInteractionAt:C,lastTalkReply:{jobId:'b1',updatedAt:B,status:'done',contentPreview:'B 公开回复'}},{name:'空'}];
  }});
  await lib.choose(a);const old=lib.list({},{previews:true});const rejection=assert.rejects(old,{code:'conflict'});await started;
  await lib.choose(b);const out=await lib.list({},{previews:true});assert.equal(out.items.find(x=>x.title==='甲').lastMessagePreview,'B 公开回复');assert.equal(out.items.find(x=>x.title==='空').updatedAt,null);
  unlock([{name:'甲',lastTalkReply:{jobId:'a1',status:'done',updatedAt:C,contentPreview:'A 过期'}}]);await rejection;await lib.load();
  assert.equal((await lib.list({query:'甲'},{previews:true})).items[0].lastMessagePreview,'B 公开回复');assert(events.every(e=>e.sourceId===sourceInfo(b).sourceId));await lib.directory.writing;
});
test('employee detail exposes configured model first, most recently started public job model offline, never substitutes backend',async t=>{
  const f=fixture(t),a=f.source('a');f.write(a,aJob({id:'old',model:'old-model',createdAt:A,finishedAt:C}));
  f.write(a,aJob({id:'new',model:'recent-model',createdAt:B,finishedAt:B}));
  f.write(a,aJob({id:'hidden',model:'do-not-show',kind:'maintenance',createdAt:C}));
  let configured='configured-model';const lib=new Library(f.tmp,{roots:[],roster:async()=>[{name:'甲',backend:'codex',model:configured},{name:'空',backend:'codex',model:'default'}]});
  await lib.choose(a);const detail=async title=>{await lib.load();const row=(await lib.list({query:title})).items[0],s=(await lib.get({id:row.id})).session;
    assert.equal(s.model,row.model);assert.equal(s.modelSource,row.modelSource);return [s.model,s.modelSource];};
  assert.deepEqual(await detail('甲'),['configured-model','configured']);configured=null;lib.usage=0;
  assert.deepEqual(await detail('甲'),['recent-model','recent']);assert.deepEqual(await detail('空'),[undefined,undefined]);await lib.directory.writing;
});
test('already-observed public live text updates directory without additional transcript requests; metadata tool never gets snippets',async t=>{
  const f=fixture(t),a=f.source('a');f.write(a,aJob({status:'running',finishedAt:null,fullOutput:null}));
  let reads=0;const lib=new Library(f.tmp,{roots:[],publicBlocks:async()=>{reads++;return [
    {id:'job_1:1',type:'text',time:B,text:'新公开进展'},{id:'job_1:2',type:'reasoning',time:C,text:'不要展示'}
  ];}});await lib.choose(a);await lib.load();
  const id=(await lib.list({},{previews:true})).items[0].id;assert.equal(reads,0);
  await lib.live({id,jobs:['job_1']});lib.usage=0;await lib.load();assert.equal((await lib.list({},{previews:true})).items[0].lastMessagePreview,'新公开进展');assert.equal(reads,1);
  f.write(a,aJob({finishedAt:C,fullOutput:'最终回答'}));lib.usage=0;await lib.load();assert.equal((await lib.list({},{previews:true})).items[0].lastMessagePreview,'最终回答');
  await lib.directory.writing;const {openBusiness}=require('../src/service/business.cjs');const h=openBusiness(f.tmp,{isolated:true});
  try{await h.dispatch('library.choose',a);await h.dispatch('library.get',{id});
    assert.equal((await h.dispatch('library.list',{})).items[0].lastMessagePreview,'最终回答');
    const v=await h.dispatch('tools.call',{name:'employees.list',input:{}});assert(!Object.hasOwn(v.items[0],'lastMessagePreview'));
    await assert.rejects(h.dispatch('agent.tools.call',{name:'employees.list',input:{}}),{code:'noWindow'});
  }finally{h.close();}
});
