'use strict';
// Real local kernel, writable scratch registry + SQLite profile, fake Codex.
// No agent account, personal history, mobile connection or model request.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto'),{pathToFileURL}=require('node:url');
const {digest,norm}=require('../src/core/library.cjs');
const {openBusiness}=require('../src/service/business.cjs');
const {codexAccounts}=require('../src/core/codex-accounts.cjs');
const {DirectEmployee}=require('../src/core/direct-employee.cjs');
const {accountTransferRoutes}=require('../src/service/account-transfer-routes.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
  if(!process.argv[2])throw Error('Supply unified-kernel-server.mjs directory');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-codex-fleet-'));
  const dir=path.join(tmp,'desktop'),root=path.join(tmp,'.pi/workers'),factoryHome=path.join(tmp,'factory');
  for(const d of [dir,path.join(root,'jobs'),path.join(tmp,'.pi/service'),factoryHome])fs.mkdirSync(d,{recursive:true});
  const mainFile=process.env.OX_FACTORY_MAIN_SESSION_FILE=path.join(tmp,'.pi/service/main.jsonl');
  const workerId=name=>digest(digest(norm(root))+'\0'+name),origin='ws://127.0.0.1:49151';
  const names=['甲','乙','丙','丁','戊','己','庚','辛','壬','癸','排队','固定','失败','竞态'];
  function hire(name,backend='codex'){
    const data={id:name,workerId:name,backend,model:'gpt-6.2-astra',thinking:'high',codexServerUrl:origin,codexThreadId:randomUUID(),codexThreadInitialized:true,status:'idle'};
    fs.appendFileSync(mainFile,JSON.stringify({type:'custom',customType:'ox-worker-hire',data})+'\n');
  }
  for(const name of names)hire(name);
  hire('其他','agy');
  const load=n=>import(pathToFileURL(path.join(process.argv[2],n)).href);
  const {createUnifiedEmployeeKernel}=await load('unified-employee-kernel.mjs'),{createUnifiedKernelServer}=await load('unified-kernel-server.mjs');
  const calls=[];let release,releaseSecond;
  const held=new Promise(r=>release=r),heldSecond=new Promise(r=>releaseSecond=r);
  const kernel=createUnifiedEmployeeKernel({workersDir:root,defaultCwd:tmp,enablePollers:false,injectUnreadInbox:false,acquireResourceSlot:async()=>()=>{},
    backends:{codex:{run:async({worker,task,additionalContext})=>{
      calls.push({worker:worker.id,task,link:worker.codexServerUrl,ctx:additionalContext||''});
      if(task==='hold')await held;if(task==='last-queued')await heldSecond;
      return {exitCode:0,output:'done:'+task};
    }}}});
  const secret=randomBytes(32).toString('hex'),server=createUnifiedKernelServer({kernel,secret,allowLoopbackMobileApi:false});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  fs.writeFileSync(path.join(dir,'employee-kernel.json'),JSON.stringify({root,secret,port:server.address().port,version:2,workers:'*',workersDir:root,cwd:tmp}));
  fs.writeFileSync(path.join(dir,'factory-source.json'),JSON.stringify({root}));
  const accounts=codexAccounts({home:tmp,factoryHome});accounts.create('second','账号 2');
  const biz=openBusiness(dir,{isolated:true,runtimeOptions:{accounts,scan:async()=>[]}});
  const emit=(worker,task)=>kernel.submit({worker,task,operationId:randomUUID(),mode:'queue'});
  const wait=async fn=>{for(let n=0;n<400;n++){if(fn())return;await delay(15);}throw Error('fixture timeout');};
  const finished=job=>wait(()=>kernel.getJob(job.id).status==='done');
  const direct=new DirectEmployee(dir);let indices=0,verifyCount=0,prepares=0,hostOffline=true,failure=true,race=true,late;
  const http=direct.request.bind(direct);
  direct.request=(cfg,url,...args)=>{if(url.startsWith('/status'))indices++;return http(cfg,url,...args);};
  const lifecycle={};
  const routes=accountTransferRoutes({dir,accounts,lifecycle,direct,business:biz.dispatch,legacyConnected:()=>true,auto:false,
    verify:async(a,i)=>{verifyCount++;return {account:a.resolve(i.accountId),key:(i.accountId==='second'?'9':'1').repeat(64)};},
    ensureHost:async()=>{if(hostOffline)throw Error('offline');},
    prepare:async({account,worker,origin:original})=>{
      prepares++;
      if(worker.id==='失败'&&failure)throw Error('private fixture error');
      if(worker.id==='竞态'&&race){race=false;late=emit('竞态','hold');await wait(()=>calls.some(x=>x.worker==='竞态'&&x.task==='hold'));}
      return {url:account.id==='factory'?original:'codex-account:'+account.id,threadId:randomUUID()};
    }});
  const status=()=>routes['accounts.factoryStatus']({});
  const change=async accountId=>routes['accounts.switchFactory']({accountId,expected:(await status()).expected});
  const bind=name=>routes['accounts.binding']({kind:'employee',id:workerId(name)});
  const follow=async(name,value)=>routes['accounts.setFollow']({kind:'employee',id:workerId(name),expected:(await bind(name)).expected,follow:value});
  const link=name=>kernel.getWorker(name).codexServerUrl;
  try{
    await Promise.all(names.map(name=>finished(emit(name,'prior-'+name))));
    assert.equal((await follow('固定',false)).follow,false);
    const busy=emit('排队','hold'),queued=emit('排队','last-queued');
    await wait(()=>calls.some(x=>x.worker==='排队'&&x.task==='hold'));
    await assert.rejects(change('second'),{code:'codexSwitchHost'});
    assert.equal(accounts.selection(),'default');assert.equal((await status()).accountId,null);
    hostOffline=false;indices=0;verifyCount=0;
    const plan=await change('second');assert.equal(plan.pinned,1);assert.equal(plan.waiting,13);
    await lifecycle.pump();
    const first=await status();
    assert.equal(indices,3);assert.equal(verifyCount,1);
    assert.deepEqual([first.applied,first.waiting,first.failed,first.pinned],[10,2,1,1]);
    assert.equal(calls.length,names.length+2);assert(!JSON.stringify(first).includes('private fixture'));
    for(const name of names.slice(0,10))assert.equal(link(name),'codex-account:second');
    for(const name of ['排队','竞态','失败','固定','其他'])assert.equal(link(name),origin);
    release();await Promise.all([finished(busy),finished(late)]);await wait(()=>calls.some(x=>x.task==='last-queued'));
    await lifecycle.pump();assert.equal(link('竞态'),'codex-account:second');assert.equal(link('排队'),origin);
    releaseSecond();await finished(queued);await lifecycle.pump();
    assert.equal(link('排队'),'codex-account:second');assert.equal((await status()).waiting,0);
    await finished(emit('排队','continue'));const msg=calls.at(-1);
    assert.match(msg.ctx,/done:last-queued/);assert(!msg.ctx.includes('prior-甲'));assert.equal(msg.link,'codex-account:second');
    await finished(emit('排队','again'));assert(!calls.at(-1).ctx);
    const previous=prepares;failure=false;await change('second');await lifecycle.pump();
    assert.equal(prepares,previous+1);assert.equal((await status()).failed,0);
    const pinned=await follow('固定',true);assert(pinned.follow);assert.equal(link('固定'),'codex-account:second');
    assert.equal((await status()).pinned,0);
    hire('新增');kernel.listWorkers();await finished(emit('新增','first'));
    await lifecycle.resume();await lifecycle.pump();assert.equal(link('新增'),'codex-account:second');
    await change('factory');await lifecycle.pump();assert.equal((await status()).failed,0);
    assert.equal((await status()).applied,15);
    for(const name of names)assert.equal(link(name),origin);
    assert.equal(accounts.selection(),'factory');
    console.log('PASS unified kernel: 15 Codex employees; 3 shared status snapshots, 1 login check per initial wave; in-flight + queue + race, pin/follow, no replay, retry, new hire, switch back.');
  }finally{
    release();releaseSecond();lifecycle.close();biz.close();await new Promise(r=>server.close(r));await kernel.close({force:true});
    if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('ox-codex-fleet-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6});
  }
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
