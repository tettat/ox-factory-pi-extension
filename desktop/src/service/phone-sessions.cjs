'use strict';
// This surface shares the already-open desktop runtime; never open another SQLite writer or forward arbitrary IPC.
const {keys,fail,uuid,integer}=require('../core/errors.cjs');
const {norm,digest,workerName}=require('../core/library.cjs');
const {hasProvider}=require('../core/catalog.cjs');
const METHODS=Object.freeze(['info','list','providers','get','text','create','branch','send']);
const PREVIEW=4096, CHUNK=16384;
function createPhoneSessions(rt,lib){
  function visible(id){
    if(!uuid(id))fail('invalid');
    if(rt.store.db.prepare('SELECT 1 FROM title_jobs WHERE helper=?').get(id))fail('notFound');
    return rt.store.raw(id);
  }
  return async function handle(input){
    keys(input,['method','body','workersDir','principal']);
    const {method,body:b,workersDir,principal}=input;
    if(!METHODS.includes(method)||typeof workersDir!=='string'||typeof principal!=='string'||!principal||principal.length>512)fail('denied');
    await lib.init();
    const root=lib.root;
    const same=()=>{if(!root||root!==lib.root||norm(root)!==norm(workersDir))fail('denied');};
    same();
    if(method==='info'){keys(b,[]);return {version:1};}
    if(method==='providers'){keys(b,[]);return {items:(await rt.providers()).filter(p=>p.found).map(({id,name})=>({id,name}))};}
    if(method==='list'){
      keys(b,['before','limit']);const limit=b.limit??30;
      if(!integer(limit,1,50))fail('invalid');
      return rt.list({limit,...(b.before?{before:b.before}:{})});
    }
    function once(op,parts){
      if(!uuid(op))fail('invalid');
      return {op:digest(JSON.stringify([norm(root),principal,op])),fingerprint:digest(JSON.stringify([method,...parts]))};
    }
    if(method==='create'){
      keys(b,['operationId','providerId','title']);const {title,providerId}=b;
      if(providerId!==undefined&&!hasProvider(providerId)||title!==undefined&&(typeof title!=='string'||title.length>80))fail('invalid');
      const req=once(b.operationId,[providerId??null,title?.trim()||'']);
      return {session:rt.create({title,providerId},req)};
    }
    if(method==='get'){
      keys(b,['id','beforeSeq','limit']);visible(b.id);
      const limit=b.limit??12;if(!integer(limit,1,20))fail('invalid');
      const {session,turns,nextBeforeSeq}=rt.get({...b,limit});
      return {session,nextBeforeSeq,turns:turns.map(({seq,state,prompt,answer,error,createdAt,finishedAt})=>({
        seq,state,prompt:prompt?.slice(0,PREVIEW)||'',answer:answer?.slice(0,PREVIEW)||'',promptLength:prompt?.length||0,
        answerLength:answer?.length||0,error:error?.message||'',createdAt,finishedAt}))};
    }
    if(method==='text'){
      keys(b,['id','seq','field','offset']);visible(b.id);
      if(!integer(b.seq,1,Number.MAX_SAFE_INTEGER)||!['prompt','answer'].includes(b.field)||!integer(b.offset,0,Number.MAX_SAFE_INTEGER))fail('invalid');
      const row=rt.store.db.prepare('SELECT prompt,answer FROM turns WHERE session_id=? AND seq=?').get(b.id,b.seq);
      if(!row)fail('notFound');const v=row[b.field]||'';
      if(b.offset>v.length)fail('conflict');
      return {text:v.slice(b.offset,b.offset+CHUNK),length:v.length};
    }
    if(method==='send'){
      keys(b,['id','operationId','text']);visible(b.id);
      if(typeof b.text!=='string'||!b.text.trim()||Buffer.byteLength(b.text)>1024*1024)fail('invalid');
      // No employee dispatch, arbitrary tools, shell, permission escalation, or hidden attachment references.
      return rt.send({sessionId:b.id,operationId:b.operationId,text:b.text});
    }
    keys(b,['operationId','id','worker']);
    if((b.id!==undefined)===(b.worker!==undefined))fail('invalid');
    if(b.worker!==undefined&&!workerName(b.worker))fail('invalid');
    if(b.id!==undefined&&!uuid(b.id))fail('invalid');
    const req=once(b.operationId,[b.id||null,b.worker||null]);
    const old=rt.store.replayCreation(req);if(old)return {session:old};
    let snapshot;
    if(b.id){
      visible(b.id);
      const {session,turns}=rt.get({id:b.id,limit:12});
      const messages=turns.flatMap(t=>[{role:'user',text:t.prompt,time:t.createdAt},{role:'assistant',text:t.answer,time:t.finishedAt||t.createdAt}]);
      snapshot={session,messages,inheritSettings:true};
    }else{
      const id=digest(digest(norm(root))+'\0'+b.worker);
      const e=await lib.employee(id,{known:true});same();if(e.name!==b.worker||norm(e.root)!==norm(root))fail('denied');
      const {session,messages,watchJobs}=await lib.get({id,limit:12});same();
      const map=new Map(messages.map(m=>[m.id,m]));
      if(watchJobs?.length){const {groups}=await lib.live({id,jobs:watchJobs});same();for(const g of groups)for(const m of g.messages)map.set(m.id,m);}
      snapshot={session,messages:[...map.values()].sort((a,b)=>a.time-b.time||Number(a.role!=='user')-Number(b.role!=='user'))};
    }
    snapshot.messages=snapshot.messages.filter(m=>['user','assistant'].includes(m.role)&&typeof m.text==='string'&&m.text.trim());
    if(!snapshot.messages.length)fail('noBranchHistory');
    return {session:rt.branch(snapshot,req)};
  };
}
module.exports={createPhoneSessions,METHODS};
