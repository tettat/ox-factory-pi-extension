// Local-only worker. Match the factory usage ledger, but compute just the
// dates on screen. Never build a historical job/transcript index or price table.
import { realpathSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { Fault } from './protocol.mjs';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { zeroTokens, normalizeTokens, addTokens, hasTokens } from '../token-usage.mjs';
import { usageDate, readUsageJournal } from '../token-usage-journal.mjs';
import { readJobUsageEvents } from '../job-usage-events.mjs';
const stat=file=>lstatSync(file,{throwIfNoEntry:false});
function directory(root,name,required=false){
  const dir=join(root,name),s=stat(dir);
  if(!s&&!required)return null;
  if(!s?.isDirectory()||s.isSymbolicLink()||relative(dir,realpathSync(dir)))throw Error('source');
  return dir;
}
function fileInfo(file){
  if(!file)return null;
  const s=stat(file);
  if(s&&(!s.isFile()||s.isSymbolicLink()))throw Error('source');
  return s;
}
function timeline(end,n){
  const base=Date.parse(end+'T00:00:00Z');
  return Array.from({length:n},(_,i)=>new Date(base-(n-1-i)*86400000).toISOString().slice(0,10));
}
function sessionUsage(folder,dates){
  const byWorker=new Map();
  if(!folder)return byWorker;
  for(const name of readdirSync(folder)){
    if(!/^[^\\/:]+\.jsonl$/u.test(name))continue;
    const file=join(folder,name);
    if(!fileInfo(file))continue;
    const rows=[];
    for(const line of readFileSync(file,'utf8').split('\n')){
      if(!line.includes('"assistant"'))continue;
      let v;try{v=JSON.parse(line);}catch{continue;}
      const u=v?.message?.usage||v?.usage;
      if(v?.type!=='message'||v.message?.role!=='assistant'||!u||typeof u!=='object')continue;
      const time=v.timestamp||v.time||v.message?.timestamp;
      if(!time||!Number.isFinite(new Date(time).getTime()))continue;
      const date=usageDate(time);
      if(dates.has(date))rows.push({time:new Date(time).getTime(),date,usage:normalizeTokens(u)});
    }
    byWorker.set(name.slice(0,-6),{file,rows});
  }
  return byWorker;
}
function readWindow(root,date,days,end){
  if(![7,30].includes(days)||![date,end].every(d=>/^\d{4}-\d\d-\d\d$/.test(d))||relative(resolve(root),realpathSync(root)))throw Error('request');
  const range=timeline(end,days),dates=new Map([...range,date].map(d=>[d,new Map()]));
  const start=Date.parse((date<range[0]?date:range[0])+'T00:00:00+08:00');
  const jobs=directory(root,'jobs',true),journals=directory(root,'token-usage'),events=directory(root,'events');
  const sessions=sessionUsage(directory(root,'sessions'),dates);
  const sessionWorkers=new Set(),jobWorkers=new Set();
  function add(d,worker,u,fromSession=false){
    const workers=dates.get(d);if(!workers)return;
    if(d===date&&hasTokens(u))(fromSession?sessionWorkers:jobWorkers).add(worker);
    if(!workers.has(worker))workers.set(worker,zeroTokens());
    addTokens(workers.get(worker),u);
  }
  let scanned=0,skipped=0;
  for(const name of readdirSync(jobs)){
    if(!/^[a-zA-Z0-9_-]+\.json$/.test(name))continue;
    const id=name.slice(0,-5),file=join(jobs,name),jf=journals&&join(journals,id+'.jsonl'),ef=events&&join(events,id+'.jsonl');
    const j=fileInfo(file);if(!j)continue;
    const journal=fileInfo(jf);
    // Old jobs may receive new checkpoints after midnight. Never filter solely
    // on a start date. Include recently changed orphan event logs as well.
    if(j.mtimeMs<start&&(!journal||journal.mtimeMs<start)&&
       (journal?.size||!(fileInfo(ef)?.mtimeMs>=start)))continue;
    let job;try{job=JSON.parse(readFileSync(file,'utf8'));}catch{skipped++;continue;}
    if(job?.id!==id||typeof job.worker!=='string'||!job.worker||job.worker.length>128){skipped++;continue;}
    const worker=job.worker;
    const from=new Date(job.startedAt||job.createdAt).getTime(),to=job.finishedAt?new Date(job.finishedAt).getTime():Infinity;
    const entries=sessions.get(worker);
    const covered=row=>row.time>=from&&row.time<=to;
    scanned++;
    let rows=journal?.size?readUsageJournal(jf).snapshots:[];
    if(!rows.length&&fileInfo(ef)){
      // Ignore eventFile supplied by JSON. The only eligible file is this
      // job's sibling under the trusted local factory's own events directory.
      rows=readJobUsageEvents({...job,eventFile:ef}).snapshots;
    }
    if(rows.length){
      if(entries&&typeof job.sessionFile==='string'&&job.sessionFile.replaceAll('\\','/').toLowerCase()===entries.file.replaceAll('\\','/').toLowerCase()){
        for(const row of entries.rows)if(covered(row))row.inJob=true;
      }
      for(const row of rows){
        const d=usageDate(row.time);
        if(!job.sessionFile&&entries?.rows.some(r=>r.date===d))continue;
        add(d,worker,row.delta);
      }
    }else if(!entries?.rows.some(covered)){
      const u=normalizeTokens(job);
      if(hasTokens(u))add(usageDate(job.startedAt||job.createdAt||job.finishedAt),worker,u);
    }
  }
  for(const [worker,s] of sessions)for(const row of s.rows)if(!row.inJob)add(row.date,worker,row.usage,true);
  const total=d=>{const sum=zeroTokens();for(const u of dates.get(d).values())addTokens(sum,u);return sum;};
  const workers=Array.from(new Set([...dates.get(date).keys(),...sessions.keys()]),worker=>{
    const reported=dates.get(date).get(worker)||zeroTokens();
    return {worker,reported,source:jobWorkers.has(worker)?'job':sessionWorkers.has(worker)?'session':'none'};
  }).sort((a,b)=>b.reported.totalTokens-a.reported.totalTokens||a.worker.localeCompare(b.worker,'zh-Hans-CN'));
  if(skipped&&!scanned&&!sessions.size)throw Error('unavailable');
  const generatedAt=new Date().toISOString();
  return {report:{date,workers,totals:total(date),generatedAt,warningCount:skipped},trend:{generatedAt,days:range.map(d=>({date:d,...total(d)}))}};
}

// One bounded worker per cache miss, never on the connector's heartbeat thread.
// The root is always from the local Connector configuration, not the command.
if (parentPort && workerData?.mobileUsage === true) {
  const {root,date,days,end}=workerData;
  try { parentPort.postMessage(readWindow(root,date,days,end)); }
  catch { parentPort.postMessage(null); }
}

export function readLocalUsage({workersDir,date,days,end=usageDate()}) {
  return new Promise((accept,reject) => {
    let worker,timer,done=false;
    function finish(value) {
      if(done)return;
      done=true;
      clearTimeout(timer);
      worker?.terminate().catch(()=>{});
      if(value?.report && value?.trend)accept(value);
      else reject(new Fault('FACTORY_UNAVAILABLE',503));
    }
    try {
      worker=new Worker(new URL(import.meta.url), {
        workerData:{mobileUsage:true,root:resolve(workersDir),date,days,end},
        execArgv:[],resourceLimits:{maxOldGenerationSizeMb:256}
      });
      worker.once('message',finish);
      worker.once('error',()=>finish(null));
      worker.once('exit',()=>finish(null));
      // A cold monthly ledger can take longer on a busy disk. Leave headroom
      // for receipt delivery inside Android's 100 s / Hub's 120 s deadline.
      timer=setTimeout(()=>finish(null),days===30?70000:40000);
    } catch { finish(null); }
  });
}
