import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { getWorkerRegistrySnapshot } from './worker-registry-snapshot.mjs';
import { createAgyPilotKernel } from './agy-pilot-kernel.mjs';
import { readJob } from './jobs.mjs';
import { readPublicConversation } from './public-conversation.mjs';

const ticket=/^[0-9a-f]{64}$/i, operation=/^[0-9a-f-]{36}$/i;
function send(res,code,data) { res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'}); res.end(JSON.stringify(data)); }
async function input(req) {
  const chunks=[];let size=0;
  for await(const c of req){ if((size+=c.length)>120000)throw Error('请求过大');chunks.push(c); }
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!body||!operation.test(body.operationId)||typeof body.text!=='string'||!body.text.trim()||!['queue','steer'].includes(body.mode))throw Error('无效的请求');
  return body;
}
function publicReceipt(job) {
  return {jobId:job.id,status:({queued:'accepted',running:'processing',done:job.steerDelivery==='confirmed'?'delivered':'completed',
    failed:'failed',stale:'failed',aborted:'cancelled'})[job.status]||'unknown'};
}
export function createDesktopEmployeeServer({worker,workersDir,secret,kernel,assertExclusive,getProfile=()=>worker}) {
  if (!ticket.test(secret||''))throw Error('凭据格式无效');
  const expected=Buffer.from('Bearer '+secret);
  return createServer(async(req,res)=>{
    const supplied=Buffer.from(req.headers.authorization||'');
    if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return send(res,401,{error:'未授权'});
    if(req.headers.origin)return send(res,403,{error:'此入口不接受浏览器请求'});
    try {
      const url=new URL(req.url,'http://localhost');
      if(url.pathname==='/status'&&req.method==='GET'){
        let canSend=true;try {assertExclusive();} catch {canSend=false;}
        const profile=getProfile() || worker;
        const avatar=typeof profile.avatar==='string' && /^\/api\/avatars\/[\w.-]+\.(?:png|jpe?g|webp|gif|svg)$/i.test(profile.avatar) && !profile.avatar.includes('..') ? profile.avatar : undefined;
        return send(res,200,{worker:worker.id,backend:worker.backend,model:worker.model,online:true,canSend,
          ...(avatar?{avatar}:{}),...(typeof profile.displayName==='string'?{displayName:profile.displayName}:{})});
      }
      if(url.pathname==='/talk'&&req.method==='POST'){
        assertExclusive();
        const body=await input(req); const job=kernel.submit({operationId:body.operationId,task:body.text,mode:body.mode});
        return send(res,202,publicReceipt(job));
      }
      if(url.pathname==='/receipt'&&req.method==='GET'&&operation.test(url.searchParams.get('operationId')||'')){
        const job=kernel.status(url.searchParams.get('operationId'));
        return job?send(res,200,publicReceipt(job)):send(res,404,{error:'无此任务'});
      }
      const id=url.searchParams.get('id')||'';
      if(url.pathname==='/speech'&&req.method==='GET'&&/^[\w-]{1,160}$/.test(id)){
        const file=join(workersDir,'jobs',id+'.json');
        let job;try{job=readJob(file);}catch{}
        if(job?.worker!==worker.id||resolve(job.eventFile)!==resolve(workersDir,'events',id+'.jsonl'))return send(res,404,{error:'无此任务'});
        return send(res,200,readPublicConversation(job,{page:true,tail:true,limit:20}));
      }
      return send(res,404,{error:'无此入口'});
    }catch(e){send(res,409,{error:e.message});}
  });
}

export function assertLegacyWriterStopped(file,{read=readFileSync,signal=process.kill}={}) {
  // No Pi calls or reload: a live legacy writer is a hard conflict. Never
  // send a signal other than 0, which merely checks process existence.
  const {piPid,supervisorPid}=JSON.parse(read(file,'utf8').replace(/^\uFEFF/,''));
  for(const pid of [piPid,supervisorPid]){
    if(!Number.isSafeInteger(pid)||pid<=0)throw Error('旧服务记录不明确，不能接管原生会话');
    try {signal(pid,0);}
    catch(e){if(e.code==='ESRCH')continue;throw e;}
    throw Error('旧工厂仍在线，原生会话不允许双写');
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const file=process.argv[2];if(!file)throw Error('用法: node desktop-employee-kernel.mjs <本机启动配置>');
    const c=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    if(c.version!==1||!ticket.test(c.secret||'')||!Number.isInteger(c.port)||c.port<1024||c.port>65535)throw Error('启动配置无效');
    const dir=resolve(c.workersDir),legacy=join(dir,'..','service','pi-process.json');
    const worker=getWorkerRegistrySnapshot(dir).get(c.worker);
    if(!worker||worker.remote||worker.status==='fired')throw Error('员工不可接管');
    const tryExclusive=()=>{
      const current=getWorkerRegistrySnapshot(dir).get(c.worker);
      if(!current||current.status==='fired'||['backend','model','thinking','agyConversationId','agyCwd','agySessionInitialized'].some(k=>current[k]!==worker[k]))throw Error('原员工绑定已变化，禁止接管');
      // Per-employee grey rollout: the live legacy scheduler must have formally
      // paused this employee before it may coexist with the new desktop route.
      if(c.legacyPaused===true&&current.status==='vacation')return;
      assertLegacyWriterStopped(legacy);
    };
    tryExclusive();
    const kernel=createAgyPilotKernel({stateDir:dir,worker,productionFence:{worker:worker.id,assertExclusive:tryExclusive}});
    const server=createDesktopEmployeeServer({worker,workersDir:dir,secret:c.secret,kernel,assertExclusive:tryExclusive,
      getProfile:()=>getWorkerRegistrySnapshot(dir).get(c.worker)});
    server.once('error',e=>{console.error(e.message);kernel.close();process.exitCode=1;});
    server.listen(c.port,'127.0.0.1',()=>console.log(JSON.stringify({worker:c.worker,port:c.port,ready:true})));
    for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>server.close(()=>{try{kernel.close();}catch(e){console.error(e.message);}}));
  }catch(e){console.error(e.message);process.exitCode=1;}
}
