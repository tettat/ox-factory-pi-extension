'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {Library}=require('../src/core/library.cjs'),{EmployeeBridge}=require('../src/core/employee-bridge.cjs');
const {mergeSpeech,createDeskController}=require('../renderer/state.js');
const time=n=>new Date(1700000000000+n*1000).toISOString();
test('read-only public turn survives a delivered steer; original, injection, later block, final retain their identities',async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'oxdesk-live-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,'.pi','workers');
  for(const n of ['jobs','events'])await fs.mkdir(path.join(root,n),{recursive:true});
  const job=(id,task,sec,status='running')=>({id,task,worker:'demo',kind:'talk',createdAt:time(sec),status,eventFile:path.join(root,'events',id+'.jsonl')});
  async function save(j){await fs.writeFile(path.join(root,'jobs',j.id+'.json'),JSON.stringify(j));}
  const main=job('parent','original',1),child={...job('injection','change',3,'done'),fullOutput:'Steer accepted for active turn fixture',finishedAt:time(4)};
  await save(main);await save(child);await fs.writeFile(main.eventFile,'');await save({...job('other','hidden',5),worker:'another'});
  let events=[{id:'parent:0',type:'text',text:'before',time:time(2)},
    {id:'parent:1',type:'steer',queuedJobId:child.id,text:'change',time:time(3)}];
  const routes=[],b=new EmployeeBridge({db:null},{listener:async()=>root,request:async(route,body)=>{
    assert.equal(body,undefined);routes.push(route);
    if(route==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
    assert.match(route,/^\/api\/jobs\/parent\?conversation=1&(?:tail=1|offset=\d+)$/);
    return {code:200,value:{id:'parent',blocks:events,nextOffset:events.length}};
  }});
  const lib=new Library(tmp,{roots:[root],publicBlocks:(r,j)=>b.publicBlocks(r,j)});
  const demo=(await lib.list()).items.find(e=>e.title==='demo');
  const h=await lib.get({id:demo.id,limit:1});assert.deepEqual(h.watchJobs,['parent']);assert(!h.messages.some(m=>m.text.includes('Steer accepted')));
  const live=()=>lib.live({id:demo.id,jobs:h.watchJobs});
  let rows=mergeSpeech(h.messages,(await live()).groups);
  assert.deepEqual(rows.map(m=>m.text),['original','before','change']);
  assert.equal(rows.at(-1).streamId,'parent');
  assert.deepEqual((await lib.live({id:demo.id,jobs:['missing','parent']})).groups.map(g=>g.active),[false,true]);
  events.push({id:'parent:2',type:'thinking',text:'private'},{id:'parent:3',type:'tool_result',text:'private'},
    {id:'parent:4',type:'text',text:'after',time:time(6)});
  rows=mergeSpeech(rows,(await live()).groups);assert.deepEqual(rows.map(m=>m.text),['original','before','change','after']);
  events.at(-1).text+=' more';rows=mergeSpeech(rows,(await live()).groups);
  assert.deepEqual(rows.map(m=>m.text),['original','before','change','after more']);
  assert.strictEqual(mergeSpeech(rows,(await live()).groups),rows);
  await save({...main,status:'done',finishedAt:time(10),fullOutput:'actual final'});
  rows=mergeSpeech(rows,(await live()).groups);assert.deepEqual(rows.map(m=>m.text),['original','change','actual final']);
  assert.equal(rows.at(-1).time,Date.parse(time(10)));assert.equal((await lib.get({id:demo.id,limit:1})).messages.at(-1).id,'parent:a');
  const calls=routes.length;await assert.rejects(lib.live({id:demo.id,jobs:['other']}));await assert.rejects(lib.live({id:demo.id,jobs:['../other']}));
  await save({...main,eventFile:path.join(tmp,'elsewhere')});await live();assert.equal(routes.length,calls);
});
test('terminal receipt or empty result is not a final answer and completion only folds its own speech',()=>{
  const {project}=require('../src/core/live-talk.cjs');
  const job={id:'p',task:'question',createdAt:time(1),status:'running'};
  const blocks=[{id:'p:0',time:time(2),type:'text',text:'A'},{id:'p:1',time:time(3),type:'steer',text:'B',queuedJobId:'s'}];
  const child={...job,id:'s',task:'B',createdAt:time(3),status:'done',summary:'Steer accepted for active turn fixture'};
  let list=mergeSpeech([],[project(child),project(job,blocks)]);
  assert.deepEqual(list.map(m=>m.text),['question','A','B']);assert.equal(list[2].streamId,'p');
  list=mergeSpeech(list,[project({...job,status:'interrupted'},blocks),project({...job,id:'other'},[{id:'other:0',time:time(4),type:'text',text:'C'}])]);
  assert(list.some(m=>m.text==='A'));assert(list.some(m=>m.text==='C'));
  list=mergeSpeech(list,[project({...job,status:'done',fullOutput:'D',finishedAt:time(6)},blocks)]);
  assert.deepEqual(list.filter(m=>m.role==='assistant').map(m=>m.text),['C','D']);
  assert.equal(list.filter(m=>m.text==='B').length,1);
});
test('visible employee view follows the parent with NO outstanding receipt, stops when the turn ends',async t=>{
  let phase=0,calls=0;const ok=value=>({ok:true,value}),empty=async()=>ok([]),e={id:'worker',title:'demo',providerId:'codex'};
  const q={id:'p:q',role:'user',text:'question',time:1,jobId:'p'},final={id:'p:a',role:'assistant',text:'done',kind:'final',time:6,jobId:'p'};
  const bridge={version:1,providers:{list:empty,check:empty},sessions:{list:async()=>ok({items:[]}),get:empty,send:empty,create:empty,onChange:()=>()=>{}},
    library:{list:async()=>ok({items:[e],source:{connected:true},next:null}),status:async()=>ok({online:true,canSend:true,receipts:[]}),
      get:async()=>ok({session:e,messages:phase===2?[q,final]:[q],watchJobs:phase===2?[]:['p']}),
      live:async()=>{calls++;return ok({groups:[{id:'p',active:phase!==2,final:phase===2,messages:phase===2?[q,final]:[q,
        {id:'p:public:0',streamId:'p',kind:'progress',role:'assistant',text:'before',time:2},
        {id:'s:q',streamId:'p',kind:'steer',role:'user',text:'interrupt',time:3},...(phase?[{id:'p:public:2',streamId:'p',kind:'progress',role:'assistant',text:'after',time:4}]:[])]}]});}}};
  let visible=true;const c=createDeskController({bridge,isVisible:()=>visible});t.after(()=>c.destroy());
  async function until(fn){const end=Date.now()+4500;while(Date.now()<end){if(fn())return;await new Promise(r=>setTimeout(r,25));}assert.fail('no update');}
  await c.init();await c.selectLibrarySession('worker');await until(()=>c.getSnapshot().libraryMessages.some(r=>r.kind==='steer'));
  visible=false;c.syncVisibleReceipts();const count=calls;phase=1;await new Promise(r=>setTimeout(r,1700));assert.equal(calls,count);
  visible=true;c.syncVisibleReceipts();await until(()=>c.getSnapshot().libraryMessages.some(m=>m.text==='after'));
  phase=2;await until(()=>c.getSnapshot().libraryMessages.some(m=>m.id==='p:a'));assert(!c.getSnapshot().libraryMessages.some(m=>m.kind==='progress'));
});
