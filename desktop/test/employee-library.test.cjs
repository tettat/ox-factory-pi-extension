'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {Library}=require('../src/core/library.cjs'),{EmployeeBridge}=require('../src/core/employee-bridge.cjs'),{SessionStore}=require('../src/core/store.cjs');
function fixture(t){const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'oxdesk-employees-')),dir=path.join(tmp,'desktop'),a=path.join(tmp,'one','.pi','workers'),b=path.join(tmp,'two','.pi','workers');
  const cleanup=[];t.after(()=>{for(const fn of cleanup)fn();fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6});});fs.mkdirSync(dir);
  const job=(w,id,date,kind='talk')=>fs.writeFileSync(path.join(w,'jobs',id+'.json'),JSON.stringify({id,worker:'蓝',kind,createdAt:date,finishedAt:date,status:'done',task:'Q'+id,fullOutput:'A'+id,codexThreadId:randomUUID(),reasoning:'private-thought',eventFile:'never-follow.json'}));
  for(const w of [a,b]){fs.mkdirSync(path.join(w,'jobs'),{recursive:true});fs.mkdirSync(path.join(w,'sessions'));job(w,'j1','2025-01-01');job(w,'j2','2025-01-02');job(w,'nonchat','2025-01-09','maintenance');fs.writeFileSync(path.join(w,'jobs','partial.json'),'{');fs.writeFileSync(path.join(w,'sessions','蓝.jsonl'),'private-raw');}
  const l=new Library(dir,{roots:[]});return {dir,a,b,l,job,cleanup};}
test('source-bound employee, read-only public history pagination, offline and an independent branch',async t=>{
  const {dir,a,b,l}=fixture(t);assert.equal((await l.list()).source.connected,false);
  await l.choose(a);const v=await l.list({limit:1}),id=v.items[0].id,snap=await l.get({id,limit:1});
  assert.equal(v.items.length,1);assert.equal(v.items[0].providerId,'codex');assert.deepEqual(snap.messages.map(m=>m.text),['Qj2','Aj2']);
  assert(!JSON.stringify(snap).includes(a));assert(!JSON.stringify(snap).includes('private'));assert.deepEqual((await l.get({id,before:snap.nextBefore})).messages.map(m=>m.text),['Qj1','Aj1']);
  const store=new SessionStore(path.join(dir,'db'));const s=store.branch(snap);assert.notEqual(s.id,id);assert.equal(store.raw(s.id).native_id,null);assert.equal(store.get({id:s.id}).turns[0].answer,'Aj2');store.close();
  const again=new Library(dir,{roots:[]});assert.equal((await again.list()).items[0].id,id);
  await l.choose(b);assert.notEqual((await l.list()).items[0].id,id);await assert.rejects(l.get({id}),{code:'notFound'});
  assert.deepEqual(fs.readdirSync(a).sort(),['jobs','sessions']);
});
test('talk goes to original local worker only, duplicate clicks once, poll is not a new send',async t=>{
  const {dir,a,b,l,cleanup}=fixture(t);await l.choose(a);const e=await l.employee((await l.list()).items[0].id);
  const store=new SessionStore(path.join(dir,'db'));cleanup.push(()=>store.close());let posts=0,sent,root=a;
  const bridge=new EmployeeBridge(store,{listener:async()=>root,request:async (url,body)=>{
    if(url==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
    if(url==='/api/workers')return {code:200,value:{workers:[{name:'蓝',backend:'codex'},{name:'外地',remote:true}]}};
    if(url==='/api/talk/'+encodeURIComponent('蓝')){posts++;sent=body;await new Promise(r=>setTimeout(r,3));return {code:202,value:{ok:true,request:{worker:'蓝',status:'pending',id:'wtalk_test'}}};}
    assert.equal(url,'/api/talk-requests/wtalk_test');return {code:200,value:{request:{worker:'蓝',id:'wtalk_test',from:sent.from,status:'accepted',jobId:'j2'}}};}});
  const msg={id:e.id,operationId:randomUUID(),text:'hello'};root=b;
  await assert.rejects(bridge.talk(a,e,msg),{code:'denied'});assert.equal(posts,0);root=a;
  await Promise.all([bridge.talk(a,e,msg),bridge.talk(a,e,msg)]);assert.equal(posts,1);assert.equal(sent.message,msg.text);assert.equal(sent.from,'desktop:'+msg.operationId);
  await assert.rejects(bridge.talk(a,e,{...msg,text:'different'}),{code:'conflict'});
  const receipt=await bridge.receipt(a,e,{id:e.id,operationId:msg.operationId});
  assert.equal(receipt.status,'completed');assert.equal(receipt.jobId,'j2');assert.equal(posts,1);
});
test('choosing a source returns an opaque scope and distinguishes cancellation from a real switch',async t=>{
  const {a,b,l}=fixture(t);const first=await l.choose(a);assert.equal(first.changed,true);assert.match(first.sourceId,/^[a-f0-9]{24}$/);
  const cancel=await l.choose(null);assert.equal(cancel.changed,false);assert.equal(cancel.sourceId,first.sourceId);assert.equal((await l.choose(a)).changed,false);
  const next=await l.choose(b);assert.equal(next.changed,true);assert.notEqual(next.sourceId,first.sourceId);assert.equal((await l.list()).source.sourceId,next.sourceId);
});
test('a directly routed employee never uses old Web, including when the new kernel goes offline',async t=>{
  const {a,dir,l,cleanup}=fixture(t);await l.choose(a);const e=await l.employee((await l.list()).items[0].id);
  const db=new SessionStore(path.join(dir,'direct-employee.db'));cleanup.push(()=>db.close());
  let online=true,posts=0,old=0;
  const direct={route:async(root,name)=>root===a&&name===e.name?{worker:e.name}:null,
    request:async(_route,url)=>{if(!online)throw Error('offline');
      if(url==='/status')return {code:200,value:{worker:e.name,canSend:true}};
      if(url==='/talk'){posts++;return {code:202,value:{jobId:'direct-job',status:'accepted'}};}
      assert.match(url,/^\/receipt\?/);return {code:200,value:{jobId:'direct-job',status:'completed'}};
    }};
  const b=new EmployeeBridge(db,{direct,listener:async()=>{old++;return a;},request:async()=>{old++;throw Error('old Web must not be used');}});
  const msg={id:e.id,operationId:randomUUID(),text:'direct'};
  assert.equal((await b.talk(a,e,msg)).jobId,'direct-job');
  await b.talk(a,e,msg);
  assert.equal((await b.receipt(a,e,msg && {id:msg.id,operationId:msg.operationId})).status,'completed');
  online=false;
  assert.equal((await b.status(a,e)).canSend,false);
  await assert.rejects(b.talk(a,e,{...msg,operationId:randomUUID()}),{code:'coreUnavailable'});
  assert.equal(posts,1);assert.equal(old,0);
});
test('direct employee keeps avatar and name from the roster, and can get the avatar without old Web',async t=>{
  const {a,dir,cleanup}=fixture(t),db=new SessionStore(path.join(dir,'portraits-direct.db'));cleanup.push(()=>db.close());
  let reachable=true, directAvatar, oldOnline=true;
  const b=new EmployeeBridge(db,{listener:async()=>oldOnline?a:null,request:async route=>{
    if(route==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
    return {code:200,value:{workers:[{name:'蓝',backend:'agy',avatar:'/api/avatars/old.png',displayName:'蓝先生'}]}};
  },direct:{route:async()=>({worker:'蓝'}),request:async()=>{
    if(!reachable)throw Error('offline');
    return {code:200,value:{worker:'蓝',backend:'agy',model:'neon',...(directAvatar?{avatar:directAvatar}:{})}};
  }}});
  let row=(await b.roster(a,true))[0];assert.equal(row.avatar,'/api/avatars/old.png');assert.equal(row.displayName,'蓝先生');
  reachable=false;row=(await b.roster(a,true))[0];assert.equal(row.avatar,'/api/avatars/old.png');assert.equal((await b.status(a,{name:'蓝'})).canSend,false);
  reachable=true;oldOnline=false;directAvatar='/api/avatars/new.png';
  assert.equal((await b.roster(a,true))[0].avatar,directAvatar);
});
test('first desktop page can find job-only employees even with an offline roster',async t=>{
  const {dir,a}=fixture(t),library=new Library(dir,{roots:[],roster:async()=>[]});
  for(const f of fs.readdirSync(path.join(a,'sessions')))fs.unlinkSync(path.join(a,'sessions',f));
  await library.choose(a);const page=await library.list({query:'蓝'});
  assert.equal(page.items.length,1);assert.equal(page.items[0].title,'蓝');
  await library.directory.writing;
});
test('known legacy talk limit preserves the draft before POST; an upgraded source receives the same operation in full',async t=>{
  const {dir,a,l,cleanup}=fixture(t);await l.choose(a);const e=await l.employee((await l.list()).items[0].id);
  const store=new SessionStore(path.join(dir,'legacy-length.db'));cleanup.push(()=>store.close());
  const msg={id:e.id,operationId:randomUUID(),text:'中🙂'.repeat(7000)};let upgraded=false,posts=0;
  const bridge=new EmployeeBridge(store,{listener:async()=>a,request:async(url,body)=>{
    if(url==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true,workerTalkLongText:upgraded}}};
    if(url==='/api/workers')return {code:200,value:{workers:[{name:e.name,backend:'codex'}]}};
    assert.equal(body.message,msg.text);posts++;return {code:202,value:{ok:true,request:{worker:e.name,status:'pending',id:'wtalk_length'}}};
  }});
  await assert.rejects(bridge.talk(a,e,msg),{code:'chatTextUpstreamLimit'});
  assert.equal(posts,0);assert(!bridge.op(msg.operationId));upgraded=true;
  assert.equal((await bridge.talk(a,e,msg)).requestId,'wtalk_length');assert.equal(posts,1);
});
test('lost receipt across desktop restart: recover the exact tagged request, never repeat POST',async t=>{
  const {dir,a,l}=fixture(t);await l.choose(a);const e=await l.employee((await l.list()).items[0].id);
  const file=path.join(dir,'db'),msg={id:e.id,operationId:randomUUID(),text:'synthetic'};let posts=0;
  const transport={listener:async()=>a,request:async(url,body)=>{
    if(url.endsWith('health'))return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
    if(url.endsWith('workers'))return {code:200,value:{workers:[{name:e.name}]}};
    if(body){posts++;fs.writeFileSync(path.join(a,'web-talk-requests.jsonl'),JSON.stringify({type:'request',worker:e.name,id:'wtalk_recovered',from:body.from,message:body.message,mode:body.mode})+'\n');throw Error('reply lost');}
    return {code:200,value:{request:{worker:e.name,id:'wtalk_recovered',from:'desktop:'+msg.operationId,status:'accepted'}}};}};
  let store=new SessionStore(file),b=new EmployeeBridge(store,transport);assert.equal((await b.talk(a,e,msg)).status,'unknown');store.close();
  store=new SessionStore(file);try{b=new EmployeeBridge(store,transport);assert.equal(b.unresolved(e.id)[0].operationId,msg.operationId);
    assert.equal((await b.talk(a,e,msg)).status,'unknown');
    const v=await b.receipt(a,e,{id:e.id,operationId:msg.operationId});assert.equal(v.status,'accepted');assert.equal(v.requestId,'wtalk_recovered');assert.equal(posts,1);
  }finally{store.close();}
});
test('follow a bound original job without hitting Web again; a steer delivery is not a new answer',async t=>{
  const {dir,a,l,cleanup}=fixture(t);await l.choose(a);const e=await l.employee((await l.list()).items[0].id);
  const db=new SessionStore(path.join(dir,'db'));cleanup.push(()=>db.close());
  const msg={id:e.id,operationId:randomUUID(),text:'steer'},f=path.join(a,'jobs','j2.json');
  const write=(status,fullOutput)=>fs.writeFileSync(f,JSON.stringify({id:'j2',kind:'talk',worker:e.name,status,fullOutput}));
  let reads=0,posts=0;
  const b=new EmployeeBridge(db,{listener:async()=>a,request:async(u,body)=>{
    if(u.endsWith('/health'))return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
    if(u.endsWith('/workers'))return {code:200,value:{workers:[{name:e.name}]}};
    const request={id:'wtalk_steer',worker:e.name,from:'desktop:'+msg.operationId,status:body?'pending':'accepted',jobId:'j2'};
    if(body)posts++;else reads++;return {code:body?202:200,value:{ok:true,request}};
  }});
  write('running','');await b.talk(a,e,msg);const input={id:e.id,operationId:msg.operationId};
  assert.equal((await b.receipt(a,e,input)).status,'processing');assert.equal(reads,1);
  write('done','Steer accepted for active turn '+randomUUID());assert.equal((await b.receipt(a,e,input)).status,'delivered');
  assert.equal(b.unresolved(e.id).length,0);assert.equal(reads,1);assert.equal(posts,1);
});
