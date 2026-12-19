'use strict';
const path=require('node:path'),fs=require('node:fs'),{spawn}=require('node:child_process');
const {fail,uuid}=require('../core/errors.cjs'),route=require('../core/codex-account-route.cjs');
const {codexAccounts}=require('../core/codex-accounts.cjs');
const {inspect,serve}=require('./codex-profile-server.cjs');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),pending=new Map();
const loopback=url=>typeof url==='string'&&/^ws:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(url)&&Number(new URL(url).port)>=1024;
async function start(alias,expected){
  if(!route.alias('codex-account:'+alias))fail('codexSwitchTarget');
  const dir=route.folder(alias),file=path.join(dir,'gateway.json');
  const ready=async()=>{
    if(!fs.existsSync(file))return false;
    const live=route.readRoute(alias);
    if(live.identity!==expected)fail('codexLoginChanged');
    const status=await inspect(live.url,live.key,1800);
    if(status.open&&status.principal!==expected)fail('codexLoginChanged');
    return status.open;
  };
  if(await ready())return;
  const args=process.defaultApp?[path.resolve(__dirname,'../..')]:[];
  args.push('--factory-account-v1='+alias);
  const cp=spawn(process.execPath,args,{cwd:path.dirname(process.execPath),detached:true,stdio:'ignore',windowsHide:true,shell:false});
  let exited=false;cp.once('error',()=>{exited=true;});cp.once('exit',()=>{exited=true;});cp.unref();
  const end=Date.now()+24500;
  while(Date.now()<end){
    await delay(300);
    if(await ready())return;
    if(exited&&!fs.existsSync(path.join(dir,'service-launch.lock')))break;
  }
  fail('codexSwitchHost');
}
function ensureHost(id,key){
  if(!pending.has(id))pending.set(id,start(id,key).finally(()=>pending.delete(id)));
  return pending.get(id);
}
// Launch independently of the GUI, just like codex-accounts serve. Credentials
// never pass through the command line or the renderer. No default login fallback.
async function runHost(app,id){
  if(!route.alias('codex-account:'+id))throw Error('alias');
  const folder=route.folder(id),user=path.join(folder,'host-runtime');
  fs.mkdirSync(user,{recursive:true,mode:0o700});app.setPath('userData',user);app.disableHardwareAcceleration();
  app.on('window-all-closed',()=>{});await app.whenReady();
  const ctrl=new AbortController();app.once('before-quit',()=>ctrl.abort());
  const a=codexAccounts(),profile=a.resolve(id);
  if(profile.external)throw Error('external');
  const row=(await require('../core/providers.cjs').discover()).find(x=>x.id==='codex'&&x.found);
  if(!row)throw Error('missing');
  const who=await require('../core/codex-identity.cjs').identity(row,profile);
  if(!who.key||who.state!=='available')throw Error('not signed in');
  a.pin(id,who.key);
  await serve(row,profile,{signal:ctrl.signal,expected:who.key});
}
// Decrypt the app-server descriptor once per short batch, not once per employee.
// Never retain the route outside that batch; every connection checks account/read.
function batchPrepare(){
  const routes=new Map();
  return input=>prepare(input,routes);
}
async function prepare({account,key,origin,worker,cwd},routes=new Map()){
  const named=account.id!=='factory';let url=origin;
  let ws;
  if(named){
    if(account.external||account.id==='default')fail('codexSwitchTarget');
    if(!routes.has(account.id))routes.set(account.id,ensureHost(account.id,key).then(()=>route.readRoute(account.id)));
    const endpoint=await routes.get(account.id);
    if(endpoint.identity!==key)fail('codexLoginChanged');
    ws=new WebSocket(endpoint.url,{headers:{Authorization:'Bearer '+endpoint.key}});
    url='codex-account:'+account.id;
  }else if(!loopback(url))fail('codexSwitchTarget');
  else ws=new WebSocket(url);
  try{
    return await new Promise((resolve,reject)=>{
      const end=setTimeout(()=>reject(Error('deadline')),10000);
      const finish=(err,result)=>{clearTimeout(end);if(err)reject(err);else resolve(result);};
      const send=(method,id,params)=>ws.send(JSON.stringify({method,id,params}));
      ws.onerror=ws.onclose=()=>finish(Error('host'));
      ws.onopen=()=>send('initialize',1,{clientInfo:{name:'ox_account_transfer',version:'1'},capabilities:{experimentalApi:true}});
      ws.onmessage=e=>{try{
        const m=JSON.parse(e.data);if(![1,2,3].includes(m.id)||m.method)return;
        if(m.error)return finish(Error('rpc'));
        if(m.id===1){send('initialized');send('account/read',2,{refreshToken:false});}
        if(m.id===2){
          if(!key||route.identityKey(m.result?.account)!==key)return finish(new (require('../core/errors.cjs').DeskError)('codexLoginChanged'));
          // No turn/start or prompt. The kernel supplies the employee handbook,
          // existing permissions and the public handoff when the next message arrives.
          send('thread/start',3,{cwd,model:worker.model||null,ephemeral:false,approvalPolicy:worker.codexApprovalPolicy||'never',sandbox:worker.codexSandbox||'workspace-write'});
        }
        if(m.id===3){
          const threadId=m.result?.thread?.id;
          if(!uuid(threadId)||threadId===worker.codexThreadId)return finish(Error('no new thread'));
          finish(null,{threadId,url});
        }
      }catch(err){finish(err);}};
    });
  }finally{try{ws.close();}catch{}}
}
module.exports={runHost,prepare,batchPrepare,loopback,ensureHost};
