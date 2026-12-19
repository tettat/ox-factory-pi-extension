'use strict';
const fs=require('node:fs'),net=require('node:net'),path=require('node:path'),{spawn}=require('node:child_process'),{randomBytes,createHash}=require('node:crypto');
const {profileEnv,loginArgs}=require('../core/codex-accounts.cjs'),{cliEnv}=require('../core/providers.cjs'),route=require('../core/codex-account-route.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function port(){const s=net.createServer();await new Promise((ok,no)=>{s.once('error',no);s.listen(0,'127.0.0.1',ok)});const n=s.address().port;await new Promise(r=>s.close(r));return n;}
function inspect(url,key,timeout=2500){
 return new Promise(resolve=>{let done=false,w,t;
  const finish=(open,principal)=>{if(done)return;done=true;clearTimeout(t);try{w?.close();}catch{}resolve({open,principal:principal||null});};
  try{w=key?new WebSocket(url,{headers:{Authorization:'Bearer '+key}}):new WebSocket(url);
    t=setTimeout(()=>finish(false),timeout);w.onerror=()=>finish(false);w.onclose=()=>finish(false);
    w.onopen=()=>{if(!key)return finish(true);w.send(JSON.stringify({id:1,method:'initialize',params:{clientInfo:{name:'ox_account_service',version:'1'},capabilities:{experimentalApi:true}}}));};
    w.onmessage=e=>{try{const m=JSON.parse(e.data);if(m.id===1&&!m.error){w.send(JSON.stringify({method:'initialized'}));w.send(JSON.stringify({id:2,method:'account/read',params:{refreshToken:false}}));}
        else if(m.id===2){finish(true,route.identityKey(m.result?.account));}else if(m.error){finish(true);}}catch{finish(false)}};
  }catch{finish(false);}
 });
}
function alive(pid){if(!Number.isInteger(pid)||pid<1)return true;try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}
async function serve(row,p,opts={}){
 if(!p||p.external||!route.alias('codex-account:'+p.id))throw Error('仅可托管独立命名账号');
 const dir=route.folder(p.id,opts.home),lock=path.join(dir,'service-launch.lock'),stamp=randomBytes(16).toString('hex');
 // A power loss can leave a lease behind. Serialize reclamation, and only
 // retire a lease whose verified owner is gone. Never signal another process.
 if(fs.existsSync(lock)){
   const guard=lock+'.recover';const fd=fs.openSync(guard,'wx',0o600);
   try{
     if(fs.existsSync(lock)){
       const stat=fs.lstatSync(lock);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024)throw Error('账号服务租约异常');
       const old=JSON.parse(fs.readFileSync(lock,'utf8'));
       if(/^[a-f0-9]{32}$/.test(old.stamp)&&!alive(old.owner))fs.unlinkSync(lock);
     }
   }finally{fs.closeSync(fd);fs.unlinkSync(guard);}
 }
 try{fs.writeFileSync(lock,JSON.stringify({owner:process.pid,stamp}),{flag:'wx',mode:0o600});}
 catch(e){if(e.code==='EEXIST')throw Error('此账号服务已启动或上次未正常退出；不会重复启动');throw e;}
 try{return await serveExclusive(row,p,opts);}finally{try{if(JSON.parse(fs.readFileSync(lock,'utf8')).stamp===stamp)fs.unlinkSync(lock);}catch{}}
}
async function serveExclusive(row,p,{home,signal,onReady=()=>{},expected,launch=spawn}={}){
 if(signal?.aborted)throw Error('已取消启动');
 const dir=route.folder(p.id,home),file=path.join(dir,'gateway.json');
 if(fs.existsSync(file)){
   const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8192)throw Error('账号服务记录异常');
   const record=JSON.parse(fs.readFileSync(file,'utf8'));
   if(record.id!==p.id||alive(record.owner)||alive(record.pid))throw Error('已有账号服务或进程未退出；不会重复启动');
   // The per-profile launch lock excludes another owner while retiring stale state.
   const stale=file+'.stale-'+randomBytes(8).toString('hex');fs.renameSync(file,stale);
   const moved=JSON.parse(fs.readFileSync(stale,'utf8'));if(moved.stamp!==record.stamp){try{fs.linkSync(stale,file)}finally{fs.unlinkSync(stale)}throw Error('服务状态已变化，请重试');}
   fs.unlinkSync(stale);
 }
 const number=await port(),url='ws://127.0.0.1:'+number,key=randomBytes(32).toString('hex');
 const child=launch(row.file,[...loginArgs(p),'app-server','--listen',url,'--ws-auth','capability-token','--ws-token-sha256',createHash('sha256').update(key).digest('hex')],
  {cwd:p.home,env:profileEnv(cliEnv(),p),shell:false,windowsHide:true,stdio:'ignore'});
 let ended=false,clean=()=>{};
 const exit=new Promise(r=>{child.once('close',()=>{ended=true;r();});child.once('error',()=>{ended=true;r();});});
 const stop=()=>{if(!ended)child.kill();};signal?.addEventListener('abort',stop,{once:true});
 try{
   let found;const until=Date.now()+12000;
   do{if(ended||signal?.aborted)throw Error('账号服务未启动');found=await inspect(url,key);if(found.open)break;await sleep(160);}while(Date.now()<until);
   if(!found?.open||!found.principal||expected&&expected!==found.principal)throw Error('未登录或账号身份不匹配；没有注册该服务');
   if((await inspect(url,null)).open)throw Error('此 CLI 未执行连接鉴权，拒绝接入');
   route.pin(dir,found.principal);clean=route.persist(dir,p.id,number,key,found.principal,child.pid);
   onReady({account:p.id,workerBinding:'codex-account:'+p.id});await exit;
 }finally{signal?.removeEventListener('abort',stop);clean();stop();await exit;}
}
module.exports={serve,inspect};
