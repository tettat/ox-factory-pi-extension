'use strict';
const { spawn }=require('node:child_process');
const { createServer }=require('node:net');
const fs=require('node:fs/promises'),path=require('node:path');
const {homedir}=require('node:os');
const {setTimeout:sleep}=require('node:timers/promises');
const {cliEnv,probe}=require('../core/providers.cjs');
const {keys,fail,DeskError}=require('../core/errors.cjs');
const bounded=(s,n=80)=>typeof s==='string'?s.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,n):'';
const reset=value=>{
  const n=typeof value==='number'?value<1e12?value*1000:value:typeof value==='string'?Date.parse(value):NaN;
  return Number.isFinite(n)&&n>1e12&&n<4e12?new Date(n).toISOString():null;
};
function window(label,ratio,time,group=''){
  if(typeof ratio!=='number'||!Number.isFinite(ratio)||ratio<0||ratio>1)return null;
  return {label:bounded(label),group:bounded(group),remainingPercent:Math.round(ratio*10000)/100,resetAt:reset(time)};
}
function codexWindows(data){
  const by=Object.entries(data?.rateLimitsByLimitId||{codex:data?.rateLimits}).slice(0,16);
  return by.flatMap(([key,set])=>['primary','secondary'].map((kind,i)=>{
    const v=set?.[kind],m=v?.windowDurationMins;
    const label=m===10080?'7 天':m===300?'5 小时':Number.isSafeInteger(m)&&m>0?m+' 分钟':i?'第二窗口':'主窗口';
    return window(label,typeof v?.usedPercent==='number'?1-v.usedPercent/100:NaN,v?.resetsAt,set?.limitName||key);
  }).filter(Boolean));
}
function agyWindows(data){
  return (Array.isArray(data?.command?.data?.groups)?data.command.data.groups:[]).slice(0,12).flatMap(g=>
    (Array.isArray(g?.buckets)?g.buckets:[]).slice(0,6).flatMap(b=>{
      const t=reset(b?.reset_time);if(!t||b?.disabled===true)return []; // epoch sentinel is not a quota window
      const w=window(b.window==='weekly'?'每周':b.window==='5h'?'5 小时':b.name,b.remaining_fraction,t,g.name);
      return w?[w]:[];
    }));
}
function kimiWindows(body){
  if(body?.code!==0)return [];
  const data=body?.data?.quota?.usages||{};
  const labels={limit5h:'5 小时',limit7d:'7 天',limitMonthly:'月度',limitMonth:'月度'};
  return Object.entries(labels).flatMap(([key,label])=>{
    const row=data[key],w=window(label,typeof row?.usedRatio==='number'?1-row.usedRatio:NaN,row?.resetAt);
    return w?[w]:[];
  });
}
function glmWindows(body){
  if(body?.success!==true&&body?.code!==200)return [];
  const labels={3:'5 小时',6:'每周'};
  return (Array.isArray(body?.data?.limits)?body.data.limits:[]).slice(0,12).flatMap(x=>{
    const w=window(labels[x.unit]||'套餐窗口',typeof x.percentage==='number'?1-x.percentage/100:NaN,x.nextResetTime,x.type==='TOKENS_LIMIT'?'模型':x.type==='TIME_LIMIT'?'工具':'');
    return w?[w]:[];
  });
}
function readCodex(row,cwd,homeDir,{launch=spawn,timeout=6500}={}){
  return new Promise((ok,no)=>{
    let c,t,done=false,buf='',size=0;
    const end=(e,v)=>{if(done)return;done=true;clearTimeout(t);try{c?.stdin.end();c?.kill();}catch{}e?no(e):ok(v);};
    const send=m=>c.stdin.write(JSON.stringify(m)+'\n');
    try{
      const env=cliEnv();if(homeDir){env.CODEX_HOME=homeDir;env.CODEX_SQLITE_HOME=homeDir;}
      c=launch(row.file,[...require('../core/codex-accounts.cjs').loginArgs(row.account),'app-server','--listen','stdio://'],{windowsHide:true,shell:false,cwd,env,stdio:['pipe','pipe','pipe']});
      t=setTimeout(()=>end(new DeskError('timedOut')),timeout);t.unref?.();
      c.once('error',()=>end(new DeskError('missing')));c.once('close',()=>end(new DeskError('internal')));
      c.stdin.on('error',()=>end(new DeskError('internal')));c.stderr.resume();
      c.stdout.setEncoding('utf8');c.stdout.on('data',s=>{
        if(done)return;size+=Buffer.byteLength(s);if(size>1024*1024)return end(new DeskError('limit'));buf+=s;
        let at;while(!done&&(at=buf.indexOf('\n'))>=0){
          const line=buf.slice(0,at);buf=buf.slice(at+1);let m;
          try{m=JSON.parse(line);}catch{continue;}
          if(![1,2].includes(m?.id))continue;
          if(m.error){const auth=/not authenticated|requires.*(?:chatgpt|login)|not logged in/i.test(String(m.error.message||''));
            return end(new DeskError(auth?'login':'unsupported'));}
          if(m.id===1){send({method:'initialized'});send({id:2,method:'account/rateLimits/read'});}
          else end(null,codexWindows(m.result));
        }
      });
      send({id:1,method:'initialize',params:{clientInfo:{name:'ox_desktop_quota',version:'1'},capabilities:{experimentalApi:true}}});
    }catch{end(new DeskError('internal'));}
  });
}
async function json(response){
  if([401,403].includes(response.status)){await response.body?.cancel();fail('login');}
  if(!response.ok){await response.body?.cancel();fail('unsupported');}
  if(!response.body)fail('unsupported');
  const stream=response.body.getReader(),parts=[];
  try{let size=0;for(;;){const {value,done}=await stream.read();if(done)break;
    size+=value.length;if(size>1024*1024){await stream.cancel();fail('limit');}parts.push(Buffer.from(value));}
  }finally{stream.releaseLock();}
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
async function localPort(){
  return new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
}
async function readKimi(row,cwd,{launch=spawn,request=fetch,pickPort=localPort}={}){
  const port=await pickPort(),origin='http://127.0.0.1:'+port;
  const c=launch(row.file,[...(row.prefix||[]),'web','--host','127.0.0.1','--no-open','--port',String(port)],
    {windowsHide:true,shell:false,cwd,env:cliEnv(),stdio:['ignore','pipe','pipe']});
  let ended=false,boot='';c.on('error',()=>ended=true);c.on('close',()=>ended=true);
  for(const s of [c.stdout,c.stderr])s.on('data',b=>{boot=(boot+String(b)).slice(-16384);});
  const signal=AbortSignal.timeout(8500);
  try{
    for(let i=0;!ended&&!signal.aborted;i++){
      await sleep(250);
      const token=/[?&#]token=([A-Za-z0-9_.-]+)/i.exec(boot)?.[1]??/(?:bearer|access) token\s*:\s*([A-Za-z0-9_.-]+)/i.exec(boot)?.[1];
      let r;try{r=await request(origin+'/api/v1/oauth/usage',{redirect:'error',signal,headers:token?{authorization:'Bearer '+token}:{}});}catch{continue;}
      if((r.status===401||r.status===403)&&!token&&i<5){await r.body?.cancel();continue;}
      return kimiWindows(await json(r));
    }
    fail('timedOut');
  }finally{boot='';if(!ended)c.kill();}
}
const codingEndpoints=new Map([
  ['https://open.bigmodel.cn/api/coding/paas/v4','https://open.bigmodel.cn/api/monitor/usage/quota/limit'],
  ['https://api.z.ai/api/coding/paas/v4','https://api.z.ai/api/monitor/usage/quota/limit']
]);
function glmCredential(profile){
  const rules=profile?.config?.providerConfigRules?.providerRules;
  const selected=profile?.config?.defaultModelSelection?.providerId;
  if(!Array.isArray(rules)||typeof selected!=='string')return null;
  const c=rules.find(r=>r.providerId===selected&&r.enabled!==false)?.config;
  const base=c?.api?.baseUrl,secret=c?.access?.apiKey;
  if(typeof base!=='string'||typeof secret!=='string'||!/^[-\w]+\.[-\w]+$/.test(secret)||secret.length>300)return null;
  const endpoint=codingEndpoints.get(base.replace(/\/+$/,''));
  return endpoint?{endpoint,secret}:null;
}
async function readGlm(row,_cwd,{request=fetch}={}){
  const f=row?.profiles?.[0]?.personal;if(!f)fail('unsupported');
  const st=await fs.lstat(f);if(!st.isFile()||st.size>65536)fail('unsupported');
  const c=glmCredential(JSON.parse(await fs.readFile(f,'utf8')));if(!c)fail('unsupported');
  return glmWindows(await json(await request(c.endpoint,{redirect:'error',headers:{authorization:c.secret},signal:AbortSignal.timeout(7000)})));
}
async function factoryGlm(root){
  if(typeof root!=='string'||!path.isAbsolute(root)||path.basename(root)!=='workers'||path.basename(path.dirname(root))!=='.pi')return null;
  const f=path.join(root,'config','zcode-provider.json');
  try{
    if(path.relative(f,await fs.realpath(f))!==''||!(await fs.lstat(f)).isFile())return null;
    return {id:'zcode',profiles:[{personal:f}]};
  }catch{return null;}
}
function createAccountQuota({discover,cwd,home=homedir(),now=Date.now,run=probe,codex=readCodex,kimi=readKimi,glm=readGlm,listCodexProfiles,readCodexProfileQuota}){
  let cache=null,pending=null;
  return async function accountQuota(input={},root=null){
    keys(input,['refresh']);if(input.refresh!==undefined&&typeof input.refresh!=='boolean')fail('invalid');
    let profiles=null;
    try{if(listCodexProfiles&&readCodexProfileQuota)profiles=listCodexProfiles().slice(0,16);}catch{/* Local profile metadata must not block other providers. */}
    const profileKey=JSON.stringify(profiles?.map(({id,label})=>[id,label])??null);
    if(pending?.root===root&&pending.profileKey===profileKey)return pending.promise;
    if(cache?.root===root&&cache.profileKey===profileKey&&now()-cache.value.observedAt<(input.refresh?12000:60000))return cache.value;
    async function collect(){
      const rows=await discover().catch(()=>[]),factoryZcode=await factoryGlm(root);
      const find=id=>id==='zcode'&&factoryZcode?factoryZcode:rows.find(r=>r.id===id&&r.file);
      const at=now(),factoryHome=path.join(home,'.ox-factory-codex'),hasFactory=await fs.stat(factoryHome).then(s=>s.isDirectory(),()=>false);
      const tasks=[
        ...(profiles?[]:[['codex','Codex · 桌面登录','desktop',()=>codex(find('codex'),cwd)],
          ...(hasFactory?[['codex','Codex · 工厂登录','factory',()=>codex(find('codex'),cwd,factoryHome)]]:[])]),
        ['agy','Google Antigravity','device',async()=>{const p=find('agy');const r=await run(p.file,['usage','--json'],cwd);if(!r.ok)fail('unsupported');return agyWindows(JSON.parse(r.out));}],
        ['kimi','Kimi Code','device',()=>kimi(find('kimi'),home)],
        ['zcode','GLM Coding Plan','device',()=>glm(find('zcode'),cwd)]
      ];
      const providerQuota=Promise.all(tasks.map(async ([provider,label,scope,fetcher])=>{
        const base={provider,label,scope,asOf:at,windows:[]};
        if(!find(provider))return {...base,state:'unconfigured'};
        try{const windows=await fetcher();return {...base,state:windows.length?'available':'unavailable',windows};}
        catch(e){return {...base,state:e?.code==='login'?'login':'unavailable'};}
      }));
      const named=[];
      if(profiles){
        let idx=0;
        await Promise.all(Array.from({length:Math.min(3,profiles.length)},async()=>{
          while(idx<profiles.length){
            const i=idx++,p=profiles[i];
            const base={provider:'codex',profileId:p.id,label:bounded(p.label),scope:p.id==='factory'?'factory':p.id==='default'?'desktop':'profile',asOf:at,windows:[]};
            if(!find('codex')){named[i]={...base,state:'unconfigured'};continue;}
            try{
              const quota=await readCodexProfileQuota(p.id);
              const windows=(Array.isArray(quota?.windows)?quota.windows:[]).flatMap(w=>{
                if(typeof w?.remaining!=='number')return [];
                const win=window(w.label,w.remaining/100,w.resetAt,w.group);
                return win?[win]:[];
              });
              named[i]={...base,state:quota?.state==='login'?'login':quota?.state==='available'&&windows.length?'available':'unavailable',windows:quota?.state==='available'?windows:[]};
            }catch{named[i]={...base,state:'unavailable'};}
          }
        }));
      }
      const accounts=[...named,...await providerQuota,{provider:'pi',label:'Pi · 各自供应商',scope:'device',state:'noUnifiedQuota',asOf:at,windows:[]}];
      // Never return emails, raw provider responses, reset-credit IDs or credentials.
      return {observedAt:at,accounts};
    }
    const current={root,profileKey,promise:null};pending=current;
    current.promise=collect().then(x=>{if(pending===current)cache={root,profileKey,value:x};return x;}).finally(()=>{if(pending===current)pending=null;});
    return current.promise;
  };
}
module.exports={createAccountQuota,codexWindows,agyWindows,kimiWindows,glmWindows,glmCredential,readCodex,readKimi,readGlm};
