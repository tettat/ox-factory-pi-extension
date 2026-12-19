#!/usr/bin/env node
// Read-only account polling. Never starts threads/turns, redeems resets, or spends credits.
import { appendFileSync, mkdirSync, openSync, closeSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function quotaSnapshot(result, now = new Date()) {
  const limits = result.rateLimitsByLimitId || { codex:result.rateLimits };
  return { at:now.toISOString(), ordinaryUsageAllowed:result.ordinaryUsageAllowed,
    limits:Object.fromEntries(Object.entries(limits).filter(([,r])=>r).map(([id,r])=>[id,{
      planType:r.planType, primary:r.primary, secondary:r.secondary,
      credits:r.credits, spendControlReached:r.spendControlReached,
      rateLimitReachedType:r.rateLimitReachedType
    }])), availableResets:result.rateLimitResetCredits?.availableCount ?? null };
}

export function readQuota(url, timeoutMs = 12000, open = u => new WebSocket(u)) {
  return new Promise((resolve, reject)=>{
    const ws = open(url);
    let finished = false;
    const finish = (error, value)=>{
      if(finished)return;finished=true;clearTimeout(timer);
      try{ws.close();}catch{}
      error ? reject(error) : resolve(value);
    };
    const timer=setTimeout(()=>finish(Error('quota read timed out')),timeoutMs);
    ws.onopen=()=>ws.send(JSON.stringify({id:1,method:'initialize',params:{
      clientInfo:{name:'factory-readonly-quota-monitor',version:'1.0.0'},
      capabilities:{experimentalApi:true}
    }}));
    ws.onmessage=e=>{
      let r;try{r=JSON.parse(e.data);}catch{return;}
      if(r.id!==1 && r.id!==2)return;
      if(r.error){
        const msg=String(r.error.message||'');
        const denied=Number(r.error.code)===403||/\b403\b|permission denied|forbidden/i.test(msg);
        const login=Number(r.error.code)===401||/\b401\b|unauthenticated|unauthorized|not (?:logged in|authenticated)|requires? (?:a |an )?(?:chatgpt|login)|sign in|authentication required/i.test(msg);
        return finish(Object.assign(Error('quota RPC failed'),{code:denied?'QUOTA_ACCESS_DENIED':login?'QUOTA_LOGIN_REQUIRED':'QUOTA_UNAVAILABLE'}));
      }
      if(r.id===1){
        ws.send(JSON.stringify({method:'initialized'}));
        ws.send(JSON.stringify({id:2,method:'account/rateLimits/read'}));
      }else {try{finish(null,quotaSnapshot(r.result));}catch{finish(Error('invalid quota response'));}}
    };
    ws.onerror=()=>finish(Error('quota websocket connection failed'));
    ws.onclose=()=>{if(!finished)finish(Error('quota websocket closed'));};
  });
}

async function main(){
  const args=process.argv.slice(2),get=(key,fallback)=>args.includes(key)?args[args.indexOf(key)+1]:fallback;
  const url=get('--url',process.env.OX_CODEX_ISOLATED_URL || 'ws://127.0.0.1:48179');
  if(args.includes('--once')){console.log(JSON.stringify(await readQuota(url)));return;}
  const dir=resolve(get('--state','.pi/service/quota-monitor'));mkdirSync(dir,{recursive:true});
  const lock=join(dir,'monitor.lock'),log=join(dir,'snapshots.jsonl'),status=join(dir,'status.json');
  const interval=Number(get('--interval-seconds','60')),hours=Number(get('--hours','48'));
  if(!Number.isFinite(interval)||interval<30||!Number.isFinite(hours)||hours<=0||hours>168)throw Error('invalid polling duration');
  // Do not interfere with a live collector; only remove our own stale lock.
  try{const old=JSON.parse(readFileSync(lock,'utf8'));if(!Number.isInteger(old.pid)||old.pid<=0)throw Error('invalid monitor lock');
    let alive=true;try{process.kill(old.pid,0);}catch(e){if(e.code==='ESRCH')alive=false;else throw e;}
    if(alive)throw Error('quota monitor already running');unlinkSync(lock);
  }catch(e){if(e.code!=='ENOENT')throw e;}
  const fd=openSync(lock,'wx');writeFileSync(fd,JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));closeSync(fd);
  const cleanup=()=>{try{if(JSON.parse(readFileSync(lock,'utf8')).pid===process.pid)unlinkSync(lock);}catch{}};
  process.on('exit',cleanup);process.on('SIGINT',()=>process.exit(0));process.on('SIGTERM',()=>process.exit(0));
  const until=Date.now()+hours*3600000;let previous=null;
  while(Date.now()<until){
    let record;
    try{
      const snapshot=await readQuota(url),changes=[];
      for(const [id,r] of Object.entries(snapshot.limits)){
        const prior=previous?.limits[id];
        if(prior?.primary && r.primary){
          const delta=r.primary.usedPercent-prior.primary.usedPercent;
          const sameWindow=Math.abs((r.primary.resetsAt||0)-(prior.primary.resetsAt||0))<300;
          if(delta!==0 || !sameWindow)changes.push({id,usedPercentDelta:delta,sameWindow});
        }
      }
      record={ok:true,...snapshot,changes};previous=snapshot;
    }catch{record={ok:false,at:new Date().toISOString(),error:'官方额度读取失败，等待下一次采样'};}
    appendFileSync(log,JSON.stringify(record)+'\n');
    writeFileSync(status,JSON.stringify({pid:process.pid,endsAt:new Date(until).toISOString(),...record},null,2));
    await new Promise(r=>setTimeout(r,interval*1000));
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
