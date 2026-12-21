import {watch} from 'node:fs';
import {join} from 'node:path';
import {readJson,writeJson} from './store.mjs';

// Local hints do not authorize either channel. Each connection still obtains a
// one-use ticket and the relay continues to check the unmodified lease.
export function smartLink(stateDir) {
  const file = join(stateDir,'smart-link.json');
  const enabled = readJson(join(stateDir,'smart-enabled.json'),null)?.enabled === true;
  const demand = {browser:0,desktop:0};
  let hotUntil=0, warmUntil=0, lastWrite=0, budget=0, supported=false, stats={};
  const save = () => {
    if (!enabled) return;
    lastWrite=Date.now();
    try { writeJson(file,{at:lastWrite,enabled:supported,...demand,...stats,budget,hotUntil,warmUntil}); } catch {}
  };
  const event = ({topic}) => {
    const now=Date.now();
    if (topic==='interest') warmUntil=now+55000;
    if (topic==='commands' || topic==='wake-desktop' || topic==='wake-browser') hotUntil=now+60000;
    if (topic==='wake-desktop' || topic==='wake-browser') {
      supported=true; demand[topic.slice(5)]=now+60000; save();
    }
  };
  const update = (reply,online) => {
    if (!enabled) return;
    const now=Date.now(), before=supported;
    supported=!!reply.relayDemand;
    budget=[1,2].includes(reply.linkBudget)?reply.linkBudget:0;
    const old=stats.transport;
    stats={transport:online?'wss':'https',day:reply.linkEstimate?.day,estimatedHubRequests:reply.linkEstimate?.units};
    const sql=reply.linkEstimate?.sql;
    if(Number.isSafeInteger(sql?.rows)&&sql.rows>=0){
      const counts={};
      for(const name of ['heartbeat','snapshot','receipt','lease','offline','deviceTools','relay','command','other']){
        const c=sql.counts?.[name];
        if(Number.isSafeInteger(c?.commits)&&c.commits>=0&&Number.isSafeInteger(c.rows)&&c.rows>=0)counts[name]={commits:c.commits,rows:c.rows};
      }
      stats.estimatedHubSql={rows:sql.rows,counts};
    }
    if (reply.commands.length) hotUntil=now+60000;
    let wake=false;
    for (const k of ['browser','desktop']) {
      const ms=reply.relayDemand?.[k];
      if (Number.isFinite(ms) && ms>0) {
        const until=now+Math.min(ms,60000);
        if (until>demand[k]+1000) { demand[k]=until; wake=true; }
      }
    }
    if (wake || before!==supported || old!==stats.transport || now-lastWrite>=15000) save();
  };
  const interval=()=>!enabled?2500:Date.now()<hotUntil?[1600,2500,3900][budget]:
    Date.now()<warmUntil?[3000,4500,6500][budget]:11000;
  return {enabled,event,update,interval};
}

export function relayGate(connectorDir,kind) {
  let retain=0, lastStatus=0;
  const awake=() => {
    if (!connectorDir) return true;
    const now=Date.now();
    if (retain>now) return true;
    let link;
    try { link=readJson(join(connectorDir,'smart-link.json'),null); } catch { return true; }
    // A downgrade or failure of the control process must not lock out the user.
    if (!link?.enabled || now-link.at>75000 || link.at>now+2000) return true;
    return link[kind]>now && link[kind]<=now+65000;
  };
  const touch=()=>{retain=Date.now()+45000;};
  const wait=async(signal,status)=>{
    while(!signal?.aborted && !awake()){
      if(Date.now()-lastStatus>10000){status('sleeping');lastStatus=Date.now();}
      // The state writer uses atomic replacement, so watch the directory, not
      // a disappearing inode. A timer covers dropped filesystem events.
      await new Promise(resolve=>{
        let watcher,timer,done=false;
        const finish=()=>{
          if(done)return;
          done=true;
          clearTimeout(timer);watcher?.close();
          signal?.removeEventListener('abort',finish);
          resolve();
        };
        try {
          watcher=watch(connectorDir,(_event,file)=>{if(!file || file==='smart-link.json')finish();});
          watcher.once('error',finish);
          timer=setTimeout(finish,3500);
        } catch { timer=setTimeout(finish,500); }
        signal?.addEventListener('abort',finish,{once:true});
        if(signal?.aborted || awake())finish();
      });
    }
    return !signal?.aborted;
  };
  return {awake,wait,touch};
}
