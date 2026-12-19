'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {openRuntime}=require('../src/core/runtime.cjs'),{SessionStore}=require('../src/core/store.cjs'),{EmployeeBridge}=require('../src/core/employee-bridge.cjs');
const {ChatImages,hash}=require('../src/core/chat-images.cjs'),{Library}=require('../src/core/library.cjs');
const {chatImageResponse,keyFor}=require('../src/workspace/chat-image-response.cjs');
const data='iVBORw0KGgoAAAANSUhEUgAAAAkAAAAGCAIAAACepSOSAAAAD0lEQVR4nGMoxA0YBpEcAHipR4Mu8h22AAAAAElFTkSuQmCC',png=Buffer.from(data,'base64');
const tmp=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'ox-chat-images-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true,maxRetries:5}));return d;};
const stage=(s,scope)=>s.stage({scope,mimeType:'image/png',name:'截图.png',data});
test('image-only turn passes real raster to adapter; same-operation duplicate, scope, tool boundary and reopening exact history',async t=>{
  const d=tmp(t),runs=[],native=randomUUID();let wake;const finished=new Promise(r=>wake=r);
  let r=openRuntime(d,{scan:async()=>[{id:'codex',found:true,file:'fixture'}],check:async()=>{},run:async o=>{
    runs.push(o);assert(fs.readFileSync(o.images[0].path).equals(png));o.onBind(native);return '看到了';
  },changed:()=>{if(runs.length)wake();}});let closed=false;t.after(()=>{if(!closed)r.close();});
  const a=r.create({providerId:'codex',title:'A'}),b=r.create({providerId:'codex',title:'B'}),scope='session:'+a.id;
  const pic=await stage(r.media,scope),other=await stage(r.media,scope);
  assert.deepEqual(r.media.drafts(scope).attachments.map(x=>x.id),[pic.id,other.id]);
  assert.equal((await r.media.discard({scope:'session:'+b.id,id:other.id})).removed,false);
  assert.equal((await r.media.discard({scope,id:other.id})).removed,true);
  const send={sessionId:a.id,operationId:randomUUID(),text:'',attachmentIds:[pic.id]};
  assert.throws(()=>r.send({...send,sessionId:b.id},{operator:true}),{code:'chatImageScope'});
  assert.throws(()=>r.send(send),{code:'denied'});assert.equal(r.send(send,{operator:true}).duplicate,false);
  assert.equal(r.send(send,{operator:true}).duplicate,true);
  assert.throws(()=>r.send({...send,text:'changed'},{operator:true}),{code:'conflict'});
  await finished;assert.equal(runs.length,1);assert.equal((await r.media.discard({scope,id:pic.id})).removed,false);
  const hist=r.get({id:a.id}).turns;assert.equal(hist[0].answer,'看到了');assert.deepEqual(hist[0].attachments,[pic]);assert(!JSON.stringify(hist).includes(data));
  r.close();r=openRuntime(d);assert.deepEqual(r.get({id:a.id}).turns[0].attachments,[pic]);assert.equal(r.store.raw(a.id).native_id,native);
  assert.deepEqual(r.media.drafts(scope),{attachments:[]});
  assert.equal(keyFor(pic.url,'POST'),null);const response=await chatImageResponse(keyFor(pic.url,'GET'),(_,id)=>r.media.source(id));
  assert.equal(response.status,200);assert(Buffer.from(await response.arrayBuffer()).equals(png));
  await assert.rejects(r.media.stage({scope,name:'X',mimeType:'image/jpeg',data}),{code:'chatImageInvalid'});
  const s=r.create({providerId:'zcode',title:'无视觉'}),p=await stage(r.media,'session:'+s.id);
  assert.throws(()=>r.send({sessionId:s.id,text:'',operationId:randomUUID(),attachmentIds:[p.id]},{operator:true}),{code:'chatImageUnsupported'});
  r.close();closed=true;
});
test('employee talk uploads raw bytes only on send; no text needed; preflight failure retains draft, lost final receipt never resends',async t=>{
  const d=tmp(t),s=new SessionStore(':memory:');t.after(()=>s.close());
  const media=s.media=new ChatImages(d,s),e={id:'a'.repeat(64),name:'测试',providerId:'codex'},scope='library:'+e.id;
  const claimed='timg_demo_0123456789abcdef',pic=await stage(media,scope);let uploads=0,posts=0,failUpload=true,posted;
  const req=async(route,b,ms,mime)=>{
    if(route==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
    if(route==='/api/workers')return {code:200,value:{workers:[{name:e.name,backend:'codex'}]}};
    if(route.startsWith('/api/talk-attachments?')){uploads++;assert(b.equals(png));assert.equal(mime,'image/png');
      return failUpload?{code:400,value:{}}:{code:201,value:{ok:true,attachment:{id:claimed,mimeType:mime,size:b.length}}};}
    posts++;posted=b;throw Error('lost reply after submit');
  };
  const bridge=new EmployeeBridge(s,{listener:async()=>d,request:req}),input={id:e.id,operationId:randomUUID(),text:'',mode:'steer',attachmentIds:[pic.id]};
  await assert.rejects(bridge.talk(d,e,input),{code:'chatImageUpload'});assert.equal(posts,0);assert.equal(media.drafts(scope).attachments.length,1);
  failUpload=false;
  assert.equal((await bridge.talk(d,e,input)).status,'unknown');assert.equal(posts,1);assert.deepEqual(posted.attachmentIds,[claimed]);assert.equal(posted.mode,'steer');assert.equal(posted.message,'');
  assert.equal((await bridge.talk(d,e,input)).status,'unknown');assert.equal(posts,1);assert.equal(uploads,2);
  fs.writeFileSync(path.join(d,'web-talk-requests.jsonl'),JSON.stringify({type:'request',from:posted.from,message:'',mode:'steer',worker:e.name,id:'wtalk_test',attachments:[{id:claimed}]})+'\n');
  assert.equal(await bridge.recover(d,e,bridge.op(input.operationId)),'wtalk_test');
});
test('real factory-shaped public history: input stays on the prompt, only returned owner-bound reply inline; same projection on live, source switch invalidates',async t=>{
  const d=tmp(t),w=path.join(d,'one','.pi','workers'),jobs=path.join(w,'jobs'),dir=path.join(w,'attachments','web-talk');fs.mkdirSync(jobs,{recursive:true});fs.mkdirSync(dir,{recursive:true});
  const id='20261129001000-w-abc',worker='测试',p='timg_test_a123456789abcdef',a='timg_test_b123456789abcdef',fake='timg_test_c123456789abcdef';
  const mark=id=>'![回复图片](/api/talk-attachments/'+id+'/content)';
  const make=(id,extra)=>{const m={id,name:'示例.png',mimeType:'image/png',storageName:id+'.png',size:png.length,sha256:hash(png),...extra};fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify(m));fs.writeFileSync(path.join(dir,id+'.png'),png);return m;};
  const input=make(p,{requestId:'wtalk_bound'});make(a,{replyTo:{worker,jobId:id},requestId:'reply:'+id});make(fake,{replyTo:{worker:'其他',jobId:id},requestId:'reply:'+id});
  const job={id,worker,backend:'codex',status:'done',kind:'talk',createdAt:new Date().toISOString(),task:'',attachments:[input],fullOutput:'图示：\n'+mark(a)+'\n'+mark(fake)+'\n~~~md\n'+mark(fake)+'\n~~~'};
  fs.writeFileSync(path.join(jobs,id+'.json'),JSON.stringify(job));const lib=new Library(d,{roots:[]});await lib.choose(w);
  const who=(await lib.list()).items[0].id,h=(await lib.get({id:who})).messages;
  assert.equal(h.length,2);assert.equal(h[0].role,'user');assert.equal(h[0].attachments.length,1);assert.equal(h[1].role,'assistant');assert.equal(h[1].attachments.length,1);
  assert.notEqual(h[0].attachments[0].id,h[1].attachments[0].id);assert.equal(h[1].text,'图示：\n~~~md\n'+mark(fake)+'\n~~~');
  assert.equal(h[1].attachments[0].afterLine,1);
  assert.deepEqual((await lib.live({id:who,jobs:[id]})).groups[0].messages,h);
  const key=h[1].attachments[0].id,get=()=>chatImageResponse(key,(_,k)=>lib.chatPictures().source(lib.root,k));let res=await get();assert.equal(res.status,200);assert(Buffer.from(await res.arrayBuffer()).equals(png));
  fs.writeFileSync(path.join(jobs,id+'.json'),JSON.stringify({...job,fullOutput:'撤回'}));assert.equal((await get()).status,404);
  const other=path.join(d,'two','.pi','workers');fs.mkdirSync(path.join(other,'jobs'),{recursive:true});await lib.choose(other);assert.equal((await get()).status,404);
});
test('live progress reply images and steer child-job reply images render inline while preserving worker/job isolation',async t=>{
  const d=tmp(t),w=path.join(d,'one','.pi','workers'),jobs=path.join(w,'jobs'),dir=path.join(w,'attachments','web-talk');
  fs.mkdirSync(jobs,{recursive:true});fs.mkdirSync(dir,{recursive:true});
  const parentId='20261130102658-_-yxsjrx',steerId='20261130155345-_-d18ip0',otherJobId='20261130110000-_-other1';
  const worker='小火龙',imgDirect='timg_live_a123456789abcdef',imgSteer='timg_live_b123456789abcdef',imgOtherWorker='timg_live_c123456789abcdef',imgNonSteer='timg_live_d123456789abcdef';
  const mark=id=>'![回复图片](/api/talk-attachments/'+id+'/content)';
  const make=(id,extra)=>{const m={id,name:'效果图.png',mimeType:'image/png',storageName:id+'.png',size:png.length,sha256:hash(png),...extra};fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify(m));fs.writeFileSync(path.join(dir,id+'.png'),png);return m;};
  make(imgDirect,{replyTo:{worker,jobId:parentId},requestId:'reply:'+parentId});
  make(imgSteer,{replyTo:{worker,jobId:steerId},requestId:'reply:'+steerId});
  make(imgOtherWorker,{replyTo:{worker:'其他',jobId:steerId},requestId:'reply:'+steerId});
  make(imgNonSteer,{replyTo:{worker,jobId:otherJobId},requestId:'reply:'+otherJobId});
  const parentJob={id:parentId,worker,backend:'agy',status:'running',kind:'talk',createdAt:'2026-11-30T10:26:58.000Z',task:'画客厅',fullOutput:''};
  const steerJob={id:steerId,worker,backend:'agy',status:'done',kind:'talk',deliveryMode:'steer',createdAt:'2026-11-30T15:53:45.000Z',finishedAt:'2026-11-30T16:52:08.000Z',task:'做点装饰',summary:'Steer accepted for active AGY session abc123',fullOutput:'Steer accepted for active AGY session abc123'};
  const nonSteerJob={id:otherJobId,worker,backend:'agy',status:'done',kind:'talk',deliveryMode:'queue',createdAt:'2026-11-30T11:00:00.000Z',finishedAt:'2026-11-30T11:05:00.000Z',task:'别的任务',fullOutput:'完成'};
  fs.writeFileSync(path.join(jobs,parentId+'.json'),JSON.stringify(parentJob));
  fs.writeFileSync(path.join(jobs,steerId+'.json'),JSON.stringify(steerJob));
  fs.writeFileSync(path.join(jobs,otherJobId+'.json'),JSON.stringify(nonSteerJob));
  const blocks=[
    {id:parentId+':94',type:'steer',queuedJobId:steerId,time:'2026-11-30T15:53:46.000Z',text:'做点装饰'},
    {id:parentId+':96',type:'text',time:'2026-11-30T15:57:27.000Z',text:'先看效果图：\n'+mark(imgDirect)+'\n'+mark(imgSteer)+'\n'+mark(imgOtherWorker)+'\n'+mark(imgNonSteer)+'\n底部说明'}
  ];
  const lib=new Library(d,{roots:[],publicBlocks:async(_r,j)=>j.id===parentId?blocks:[]});await lib.choose(w);
  const who=(await lib.list()).items[0].id;
  const live=(await lib.live({id:who,jobs:[parentId]})).groups[0];
  const prog=live.messages.find(m=>m.kind==='progress');
  assert(prog,'expected progress message');
  assert.equal(prog.attachments.length,2,'direct + steer reply images should render; other-worker & non-steer must be rejected');
  assert.equal(prog.text,'先看效果图：\n底部说明');
  assert.equal(prog.attachments[0].afterLine,1);
  assert.equal(prog.attachments[1].afterLine,1);
  for(const att of prog.attachments){
    const res=await chatImageResponse(att.id,(_,k)=>lib.chatPictures().source(lib.root,k));
    assert.equal(res.status,200);
    assert(Buffer.from(await res.arrayBuffer()).equals(png));
  }
  // Once parent finishes, steer-bound reply image in fullOutput remains viewable, and disappears if retracted
  const doneParent={...parentJob,status:'done',finishedAt:'2026-11-30T17:00:00.000Z',fullOutput:'成品：\n'+mark(imgSteer)};
  fs.writeFileSync(path.join(jobs,parentId+'.json'),JSON.stringify(doneParent));
  const settled=(await lib.live({id:who,jobs:[parentId]})).groups[0];
  const finalMsg=settled.messages.find(m=>m.id===parentId+':a');
  assert.equal(finalMsg.attachments.length,1);
  const resDone=await chatImageResponse(finalMsg.attachments[0].id,(_,k)=>lib.chatPictures().source(lib.root,k));
  assert.equal(resDone.status,200);
  fs.writeFileSync(path.join(jobs,parentId+'.json'),JSON.stringify({...doneParent,fullOutput:'已撤回'}));
  assert.equal((await chatImageResponse(finalMsg.attachments[0].id,(_,k)=>lib.chatPictures().source(lib.root,k))).status,404);
  assert.equal((await chatImageResponse(prog.attachments[1].id,(_,k)=>lib.chatPictures().source(lib.root,k))).status,404);
});
test('CLI adapters receive real image input on fresh and resume, never base64 on argv',async()=>{
  const {argsFor}=require('../src/core/codex.cjs'),{prepare}=require('../src/core/line-turn.cjs');
  const p=path.join(os.tmpdir(),'fixture.png');
  for(const n of [null,randomUUID()]){const a=argsFor(n,null,[{path:p}]);assert(a.includes('--image='+p));assert.equal(a.at(-1),'-');if(n)assert(a.includes(n));}
  const r=await prepare({row:{id:'claude'},cwd:os.tmpdir(),nativeId:null,text:'问',images:[{type:'image',mimeType:'image/png',data}]});
  const msg=JSON.parse(r.stdin);assert.equal(msg.message.content[0].source.data,data);assert.equal(msg.message.content[1].text,'问');assert(!r.args.join(' ').includes(data));assert.equal(r.args[r.args.indexOf('--input-format')+1],'stream-json');
});
