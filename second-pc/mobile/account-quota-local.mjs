// Local trusted Connector only. No caller supplies a host, port, path, CLI argument or provider secret.
// Kimi and GLM use the same read-only endpoints/profile selection as desktop/service/account-quota.cjs.
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createServer} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import WebSocket from 'ws';
import {readQuota} from '../factory-extension/codex-quota-monitor.mjs';
import {createQuotaService,agyWindows,codexWindows,kimiWindows,glmWindows} from './account-quota-values.mjs';

const runFile=promisify(execFile), MB=1024*1024;
const problem=code=>Object.assign(new Error(code),{code});
const unavailable=()=>problem('QUOTA_UNAVAILABLE'), login=()=>problem('QUOTA_LOGIN_REQUIRED'), absent=()=>problem('QUOTA_NOT_CONFIGURED');
const denied=()=>problem('QUOTA_ACCESS_DENIED');
const needsLogin=s=>/not (?:logged in|authenticated)|\b(?:unauthenticated|unauthorized)\b|(?:please|must) (?:log|sign) in|login required|authentication required|未登录|请先登录/i.test(String(s??'').slice(0,16384));
function checkBody(b) {
  if([403,'403','PERMISSION_DENIED','FORBIDDEN'].includes(b?.code))throw denied();
  if([401,'401','UNAUTHENTICATED','UNAUTHORIZED'].includes(b?.code)||needsLogin(b?.message)||needsLogin(b?.error?.message)||needsLogin(b?.command?.error?.message))throw login();
  return b;
}
export function factorySocket(env=process.env,configured){
  const u=new URL(configured??(env.OX_CODEX_ISOLATED_URL||env.OX_CODEX_APP_SERVER_URL||'ws://127.0.0.1:48179'));
  if(u.protocol!=='ws:'||!['127.0.0.1','[::1]','localhost'].includes(u.hostname)||!u.port||u.pathname!=='/'||u.username||u.password||u.search||u.hash)throw unavailable();
  if(u.hostname==='localhost')u.hostname='127.0.0.1';
  return u.href;
}
function childEnv(env){
  const allow=new Set('PATH SYSTEMROOT WINDIR SYSTEMDRIVE USERPROFILE USERNAME APPDATA LOCALAPPDATA PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) COMSPEC HOMEDRIVE HOMEPATH HOME TMP TEMP TMPDIR LANG LC_ALL HTTP_PROXY HTTPS_PROXY NO_PROXY ALL_PROXY SSL_CERT_FILE SSL_CERT_DIR'.split(' '));
  return Object.fromEntries(Object.entries(env).filter(([k])=>allow.has(k.toUpperCase())));
}
async function binary(name,home,env) {
  const win=process.platform==='win32', base=name+(win?'.exe':'');
  const candidates=[];
  if(name==='agy'&&path.isAbsolute(env.OX_AGY_COMMAND||''))candidates.push(env.OX_AGY_COMMAND);
  if(name==='agy'&&win&&env.LOCALAPPDATA)candidates.push(path.join(env.LOCALAPPDATA,'agy','bin',base));
  if(name==='kimi')candidates.push(path.join(home,'.kimi-code','bin',base));
  const key=Object.keys(env).find(k=>k.toLowerCase()==='path');
  for(const dir of (env[key]||'').split(path.delimiter))if(dir&&path.isAbsolute(dir))candidates.push(path.join(dir,base));
  for(const file of candidates){
    if(win&&(!/^[A-Za-z]:[\\/]/.test(file)||!file.toLowerCase().endsWith('.exe')))continue;
    try{if((await fs.stat(file)).isFile())return file;}catch{}
  }
  throw absent();
}
const endpoints=new Map([
  ['https://open.bigmodel.cn/api/coding/paas/v4','https://open.bigmodel.cn/api/monitor/usage/quota/limit'],
  ['https://api.z.ai/api/coding/paas/v4','https://api.z.ai/api/monitor/usage/quota/limit']
]);
async function responseJson(r){
  if(!r.ok){await r.body?.cancel();throw r.status===401?login():r.status===403?denied():unavailable();}
  const rd=r.body?.getReader();if(!rd)throw unavailable();let n=0;const a=[];
  try{for(;;){const {done,value}=await rd.read();if(done)break;n+=value.byteLength;if(n>MB){await rd.cancel();throw unavailable();}a.push(value);}}finally{rd.releaseLock();}
  return checkBody(JSON.parse(Buffer.concat(a).toString('utf8')));
}
export async function readGlm(root,request=fetch){
  if(!path.isAbsolute(root)||path.basename(root)!=='workers'||path.basename(path.dirname(root))!=='.pi')throw absent();
  const f=path.join(root,'config','zcode-provider.json');
  let handle;
  try{
    if(path.relative(f,await fs.realpath(f))!==''||!(await fs.lstat(f)).isFile())throw unavailable();
    handle=await fs.open(f,'r');
    if((await handle.stat()).size>65536)throw unavailable();
    const cfg=JSON.parse(await handle.readFile('utf8')).config, selected=cfg?.defaultModelSelection?.providerId;
    const rule=typeof selected==='string'&&cfg?.providerConfigRules?.providerRules?.find(x=>x.providerId===selected&&x.enabled!==false)?.config;
    if(!rule)throw absent();
    const endpoint=typeof rule.api?.baseUrl==='string'&&endpoints.get(rule.api.baseUrl.replace(/\/+$/,''));
    if(!endpoint)throw unavailable(); // Custom or proxy endpoints must never receive the key.
    const key=rule.access?.apiKey;if(!key)throw login();
    if(typeof key!=='string'||key.length>300||!/^[-\w]+\.[-\w]+$/.test(key))throw unavailable();
    return glmWindows(await responseJson(await request(endpoint,{headers:{authorization:key},redirect:'error',signal:AbortSignal.timeout(8000)})));
  }catch(e){if(e.code==='ENOENT')throw absent();throw e;}finally{await handle?.close();}
}
function pickPort(){return new Promise((yes,no)=>{const s=createServer();s.once('error',no);s.listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(e=>e?no(e):yes(n));});});}
// Never proxy a loopback bearer request via HTTP(S)_PROXY or follow redirects.
function kimiUsage(port,bearer,signal){
  return new Promise((yes,no)=>{
    const req=http.get({hostname:'127.0.0.1',port,path:'/api/v1/oauth/usage',agent:false,signal,headers:bearer?{authorization:'Bearer '+bearer}:{}},res=>{
      const a=[];let n=0;res.on('error',no);
      res.on('data',b=>{n+=b.length;if(n>MB){res.destroy();no(unavailable());}else a.push(b);});
      res.on('end',()=>{try{
        if(res.statusCode!==200)throw res.statusCode===401?login():res.statusCode===403?denied():unavailable();
        yes(checkBody(JSON.parse(Buffer.concat(a).toString('utf8'))));
      }catch(e){no(e);}});
    });req.once('error',no);
  });
}
async function readKimi(file,home,env){
  const port=await pickPort(),signal=AbortSignal.timeout(9500);
  const p=spawn(file,['web','--host','127.0.0.1','--no-open','--port',String(port)],{cwd:home,env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});
  let boot='',ended=false;const append=b=>{boot=(boot+String(b)).slice(-16384);};
  p.stdout.on('data',append);p.stderr.on('data',append);p.once('close',()=>{ended=true});p.once('error',()=>{ended=true});
  try{
    while(!signal.aborted&&!ended){
      await sleep(125);
      // Some versions omit the startup URL and serve a read-only loopback usage GET
      // without a bearer. Never attach a token before THIS child confirms the port.
      const ownPort=new RegExp('(?:127\\.0\\.0\\.1|localhost):'+port+'\\b','i').test(boot);
      const bearer=ownPort?(/[?&#]token=([A-Za-z0-9_.-]+)/i.exec(boot)?.[1]??/(?:bearer|access) token\s*:\s*([A-Za-z0-9_.-]+)/i.exec(boot)?.[1]):undefined;
      try{return kimiWindows(await kimiUsage(port,bearer,signal));}
      catch(e){if(['ECONNREFUSED','ECONNRESET','EPIPE'].includes(e.code))continue;throw e;}
    }
    throw needsLogin(boot)?login():unavailable();
  }finally{boot='';p.stdout.off('data',append);p.stderr.off('data',append);if(!ended)p.kill();}
}
export function createLocalAccountQuota({workersDir,now=Date.now,env=process.env,home=homedir(),factoryQuotaUrl}){
  const cleanEnv=childEnv(env);
  return createQuotaService({now,readers:{
    // Factory only. Never add a desktop Codex row or fall back to a different person's login.
    codex:async()=>codexWindows(await readQuota(factorySocket(env,factoryQuotaUrl),8000,u=>new WebSocket(u,{agent:false,followRedirects:false,maxPayload:MB}))),
    agy:async()=>{
      const file=await binary('agy',home,env);
      try{const r=await runFile(file,['usage','--json'],{cwd:home,env:cleanEnv,shell:false,windowsHide:true,timeout:10000,maxBuffer:MB,encoding:'utf8'});
        return agyWindows(checkBody(JSON.parse(r.stdout)));
      }catch(e){if(needsLogin(e.stderr)||needsLogin(e.stdout))throw login();throw e;}
    },
    glm:()=>readGlm(workersDir),
    kimi:async()=>readKimi(await binary('kimi',home,env),home,cleanEnv)
  }});
}
