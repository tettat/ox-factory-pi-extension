'use strict';
// Independent scratch factory on loopback, real unified kernel + desktop service.
// Real auth and registry transactions, deterministic local fake provider. No live jobs.
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict'),os=require('node:os');
const {randomUUID,randomBytes}=require('node:crypto'),{pathToFileURL}=require('node:url');
const {workerName,digest,norm}=require('../src/core/library.cjs');
const {codexAccounts}=require('../src/core/codex-accounts.cjs');
const {accountTransferRoutes}=require('../src/service/account-transfer-routes.cjs');
const {openBusiness}=require('../src/service/business.cjs');
async function main(){
  if(!process.argv[2])throw Error('Pass the directory with unified-kernel-server.mjs');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-employee-transfer-'));
  const root=path.join(tmp,'.pi/workers'),dir=path.join(tmp,'desktop'),name='换号测试',alias='second',origin='ws://127.0.0.1:49150';
  for(const sub of [dir,path.join(root,'jobs'),path.join(tmp,'.pi/service'),path.join(tmp,'.ox-factory-codex')])fs.mkdirSync(sub,{recursive:true});
  const mainFile=process.env.OX_FACTORY_MAIN_SESSION_FILE=path.join(tmp,'.pi/service/main.jsonl');
  const previous=randomUUID(),w={id:name,workerId:name,backend:'codex',model:'gpt-6.2-astra',thinking:'high',codexServerUrl:origin,codexThreadId:previous,codexThreadInitialized:true,status:'idle'};
  fs.writeFileSync(mainFile,JSON.stringify({type:'custom',customType:'ox-worker-hire',data:w})+'\n');
  const secret=randomBytes(32).toString('hex'),id=digest(digest(norm(root))+'\0'+name),calls=[],save=(n,obj)=>fs.writeFileSync(path.join(dir,n),JSON.stringify(obj));
  const load=f=>import(pathToFileURL(path.join(process.argv[2],f)).href);
  const {createUnifiedEmployeeKernel}=await load('unified-employee-kernel.mjs'),{createUnifiedKernelServer}=await load('unified-kernel-server.mjs');
  let unblock,release,start;const waiting=new Promise(r=>start=r),blocked=new Promise(r=>unblock=r);
  const kernel=createUnifiedEmployeeKernel({workersDir:root,defaultCwd:tmp,enablePollers:false,injectUnreadInbox:false,acquireResourceSlot:async()=>()=>{},
    backends:{codex:{run:async({worker,task,additionalContext})=>{
      calls.push({route:worker.codexServerUrl,thread:worker.codexThreadId,task,additionalContext});
      if(task==='hold'){start();await blocked;}
      return {exitCode:0,output:'测试结果-'+task};
    }}}});
  const server=createUnifiedKernelServer({kernel,secret,allowLoopbackMobileApi:false});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const cfg={root,secret,port:server.address().port,version:2,workers:'*',workersDir:root,cwd:tmp};
  save('employee-kernel.json',cfg);save('factory-source.json',{root});
  const accounts=codexAccounts({home:tmp,factoryHome:path.join(tmp,'.ox-factory-codex')});accounts.create(alias,'账号 2');
  const biz=openBusiness(dir,{isolated:true,runtimeOptions:{scan:async()=>[],accounts}});
  const emit=task=>kernel.submit({worker:name,task,operationId:randomUUID()});
  const finish=async job=>{for(let j=0;j<150;j++){const v=kernel.getJob(job.id);if(v.status==='done')return;if(v.status==='failed')throw Error('fixture failed');await new Promise(r=>setTimeout(r,20));}throw Error('fixture deadline');};
  let refuse=false,changeDuringPrepare=false;
  const routes=accountTransferRoutes({dir,business:biz.dispatch,accounts,legacyConnected:()=>true,
    verify:async(a,i)=>({account:a.resolve(i.accountId),key:'9'.repeat(64)}),
    prepare:async({account,origin:original})=>{if(refuse)throw Error('host offline');
      if(changeDuringPrepare){release=emit('hold');await waiting;}
      return {url:account.id==='factory'?original:'codex-account:'+account.id,threadId:randomUUID()};}});
  const before=()=>routes['accounts.binding']({kind:'employee',id});
  const switchTo=(expected,accountId=alias)=>routes['accounts.switch']({kind:'employee',id,accountId,expected});
  try{
    assert(workerName(name));await finish(emit('旧会话编号-ZZ09'));
    const init=await before();assert.equal(init.accountId,'factory');assert(init.canSwitch);
    refuse=true;await assert.rejects(switchTo(init.expected),{code:'codexSwitchHost'});assert.equal(kernel.getWorker(name).codexThreadId,previous);refuse=false;
    changeDuringPrepare=true;
    await assert.rejects(switchTo(init.expected),{code:'codexSwitchBusy'});assert.equal(kernel.getWorker(name).codexThreadId,previous);
    unblock();await finish(release);changeDuringPrepare=false;
    const change=await switchTo((await before()).expected);assert.equal(change.accountId,alias);
    assert.equal(calls.length,2);assert.equal(kernel.getWorker(name).codexServerUrl,'codex-account:second');
    await assert.rejects(switchTo(init.expected),{code:'codexSwitchChanged'});
    await finish(emit('新账号继续'));assert.equal(calls.length,3);assert.equal(calls[2].route,'codex-account:second');assert.notEqual(calls[2].thread,previous);assert.match(calls[2].additionalContext,/旧会话编号-ZZ09/);
    await finish(emit('新账号第二次'));assert(!calls[3].additionalContext);assert.equal(calls[2].thread,calls[3].thread);
    await switchTo((await before()).expected,'factory');assert.equal(kernel.getWorker(name).codexServerUrl,origin);
    await finish(emit('返回原账号'));assert.equal(calls.length,5);assert.equal(calls[4].route,origin);assert.match(calls[4].additionalContext,/新账号第二次/);
    console.log('PASS unified kernel: host failure + concurrent work rejected, one employee, no replay, recent speech handed over once in both directions, unchanged default');
  }finally{
    unblock();biz.close();await new Promise(r=>server.close(r));await kernel.close({force:true});
    if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('ox-employee-transfer-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6});
  }
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
