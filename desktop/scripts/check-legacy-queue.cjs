'use strict';
// Integration harness, never packaged. Use only a trusted existing checkout's Web implementation.
// Real HTTP and legacy queue format, an entirely synthetic factory and NO live employee/CLI/model.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{pathToFileURL}=require('node:url');
const {SessionStore}=require('../src/core/store.cjs'),{Library}=require('../src/core/library.cjs'),{EmployeeBridge}=require('../src/core/employee-bridge.cjs');
async function main(){
  const src=process.argv[2];if(!src||!path.isAbsolute(src))throw Error('absolute trusted checkout required');
  const mod=f=>import(pathToFileURL(path.join(src,'factory-extension',f)).href);
  const base=path.resolve(os.tmpdir()),tmp=fs.mkdtempSync(path.join(base,'oxdesk-legacy-e2e-')),oldCwd=process.cwd();
  const dir=path.join(tmp,'desktop'),root=path.join(tmp,'non-production','.pi','workers'),name='合成员工',mainFile=path.join(tmp,'mock-registry.jsonl');
  let s,server;
  try{
    for(const c of ['jobs','sessions'])fs.mkdirSync(path.join(root,c),{recursive:true});fs.mkdirSync(dir);
    fs.writeFileSync(path.join(root,'sessions',name+'.jsonl'),'');
    fs.writeFileSync(mainFile,JSON.stringify({type:'custom',customType:'ox-worker-hire',data:{workerId:name,displayName:name,backend:'codex'}})+'\n');
    const job=(id,task,answer,status='done')=>fs.writeFileSync(path.join(root,'jobs',id+'.json'),JSON.stringify({
      id,kind:'talk',worker:name,project:'talk',backend:'codex',task,fullOutput:answer,summary:answer,status,
      createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:01:00Z',finishedAt:status==='done'?'2026-01-01T00:01:00Z':undefined}));
    job('prior','旧 Web 中已有的演示提问','演示原回复');
    // Do not inherit an operator's real factory, agent, Hub or home configuration.
    for(const k of Object.keys(process.env))if(/^(?:OX_|PI_|CODEX_|CLAUDE_|KIMI_|AGY_|ZCODE_|HUB_|MOBILE_|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)/i.test(k))delete process.env[k];
    Object.assign(process.env,{HOME:tmp,USERPROFILE:tmp,APPDATA:tmp,LOCALAPPDATA:tmp,OX_FACTORY_MAIN_SESSION_FILE:mainFile});
    process.chdir(tmp);
    const fetchLocal=globalThis.fetch;let origin;
    globalThis.fetch=(url,opts)=>{if(!origin||new URL(url).origin!==origin)throw Error('external network blocked in fixture');return fetchLocal(url,opts);};
    const {buildRouter}=await mod('web-server.mjs'),legacy=await mod('web-talk.mjs');
    server=http.createServer(buildRouter({workersDir:root}));await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    origin='http://127.0.0.1:'+server.address().port;let posts=0;
    const request=async(route,body)=>{if(body)posts++;const r=await fetch(origin+route,{method:body?'POST':'GET',headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined,redirect:'error'});
      return {code:r.status,value:await r.json()};};
    const options={listener:async()=>root,request};
    const db=path.join(dir,'desktop.sqlite');s=new SessionStore(db);let bridge=new EmployeeBridge(s,options);
    const l=new Library(dir,{roots:[root],roster:r=>bridge.roster(r)});const {items}=await l.list(),e=await l.employee(items.find(i=>i.title===name).id);
    assert((await l.get({id:e.id})).messages.some(m=>m.text==='演示原回复'));assert((await bridge.status(root,e)).canSend);
    const msg={id:e.id,operationId:randomUUID(),text:'来自桌面的合成测试'},input={id:e.id,operationId:msg.operationId};
    const ack=await bridge.talk(root,e,msg);assert.equal(ack.status,'pending');assert(ack.requestId);
    const page=await request('/api/workers/'+encodeURIComponent(name)+'/talk-history');
    assert.equal(page.code,200);assert(page.value.items.some(i=>i.type==='request'&&i.request.id===ack.requestId&&i.request.message===msg.text));
    s.close();s=new SessionStore(db);bridge=new EmployeeBridge(s,options);assert.equal((await bridge.talk(root,e,msg)).requestId,ack.requestId);assert.equal(posts,1);
    assert.equal(legacy.getWebTalkRequest(root,ack.requestId).from,'desktop:'+msg.operationId);
    // Stand in for the scheduler/AI only; do not start Pi or a vendor tool to consume this request.
    const jobId='desktop-queue-result';legacy.claimWebTalkRequest(root,{requestId:ack.requestId,claimedBy:'synthetic-consumer'});
    job(jobId,msg.text,'','running');legacy.acceptWebTalkRequest(root,{requestId:ack.requestId,jobId,deliveryMode:'queue',placement:'queue'});
    assert.equal((await bridge.receipt(root,e,input)).status,'processing');job(jobId,msg.text,'来自原员工队列的合成回复');
    assert.equal((await bridge.receipt(root,e,input)).status,'completed');l.usage=0;
    assert((await l.get({id:e.id})).messages.some(m=>m.text==='来自原员工队列的合成回复'));
    assert.equal(posts,1);assert(!fs.existsSync(path.join(root,'web-job-read.jsonl')));
    console.log('PASS: actual legacy Web router ↔ desktop; same worker, Web sees desktop submission, original receipt survives restart, both sides see the public answer. 1 fixture POST, 0 production writes, 0 model calls.');
  }finally{
    s?.close();if(server){const closed=new Promise(r=>server.close(r));server.closeAllConnections();await closed;}
    process.chdir(oldCwd);if(path.dirname(tmp)===base&&path.basename(tmp).startsWith('oxdesk-legacy-e2e-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
}
main().catch(e=>{console.error('Legacy fixture failed:',e.message);process.exitCode=1;});
