import { readdir } from 'node:fs/promises';
import { watch, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { BudgetCache } from './budget-cache.mjs';
import { readJob } from './jobs.mjs';
// One index per consumer (PC status or mobile). It owns no workers, authorizations or file handles
// for messages. Keep only sortable metadata for old jobs. Bodies are read from
// the authoritative job file on demand, never from a phone-supplied path.
const compact = ({fullOutput,summary,error,id,worker,createdAt,updatedAt,finishedAt,status,kind,project,displayChannel,
  deliveryMode,queuedBehind,jobFile,eventFile}) => ({hasReply: Boolean((fullOutput||summary||error)?.trim()),id,worker,createdAt,updatedAt,finishedAt,
  status,kind,project,displayChannel,deliveryMode,queuedBehind,jobFile,eventFile});
function stamp(file) {
  const s=lstatSync(file,{throwIfNoEntry:false,bigint:true});
  return s?.isFile() ? [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':') : '';
}
const compare=(a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||'')) ||
  (a.id<b.id?-1:a.id>b.id?1:0);
function safeRead(file) {
  try { return readJob(file); }
  catch(e){if(e.code==='ERR_JOB_CORRUPT'||e.code==='ENOENT')return null;throw e;}
}
export function createDirectoryJobs(workersDir,{watchChanges=false,clock=Date.now}={}) {
  const dir=join(workersDir,'jobs'), marker=join(dir,'.job-list-version');
  const files=new Map(),dirty=new Set(),hot=new BudgetCache({maxEntries:512,maxBytes:48*1024*1024});
  let ordered=[],byWorker=new Map(),byId=new Map(),watcher,flight,version,lastDeep=-Infinity,rebuild=true,closed=false;
  function watchDir(){
    if(!watchChanges||watcher||closed)return;
    try {
      if(!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory())return;
      watcher=watch(dir,{persistent:false},(_,name)=>{
        if(!name)rebuild=true;
        else if(name.endsWith('.json') && !/[\\/]/.test(name))dirty.add(name);
      });
      const current=watcher;
      watcher.on('error',()=>{rebuild=true;current.close();if(watcher===current)watcher=undefined;});
      watcher.on('close',()=>{if(watcher===current)watcher=undefined;rebuild=true;});
    } catch {rebuild=true;}
  }
  function touch(name) {
    const file=join(dir,name),key=stamp(file);
    if(key && files.get(name)?.key===key)return false;
    const job=key && safeRead(file);
    hot.delete(file);
    if(!job)return files.delete(name);
    files.set(name,{key,meta:compact(job)});
    return true;
  }
  function materialize(meta) {
    const file=meta.jobFile, key=stamp(file);
    if(!key)return null;
    const cached=hot.get(file);
    if(cached?.key===key && cached.job.id===meta.id && cached.job.worker===meta.worker)return cached.job;
    const job=safeRead(file);
    if(!job || job.id!==meta.id || job.worker!==meta.worker)return null;
    hot.set(file,{key,job});
    return job;
  }
  async function refresh(){
    watchDir();
    await yieldTurn(); // deliver watcher callbacks after an atomic replacement
    const at=clock(), before=stamp(marker);
    const deep=rebuild||!watcher||at<lastDeep||at-lastDeep>=60000 || (version!==before&&!dirty.size);
    let names=[...dirty];dirty.clear();rebuild=false;
    if(deep){
      const listing=await readdir(dir).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
      names=[...new Set([...listing.filter(n=>n.endsWith('.json')),...files.keys()])];
      lastDeep=at;
    }
    let changed=deep, slice=performance.now();
    for(const name of names){
      if(touch(name))changed=true;
      if(performance.now()-slice>=8){await yieldTurn();slice=performance.now();}
    }
    // Changes arriving while the initial scan yielded are not lost.
    const during=[...dirty];dirty.clear();
    for(const name of during){
      if(touch(name))changed=true;
      if(performance.now()-slice>=8){await yieldTurn();slice=performance.now();}
    }
    if(changed){
      const index=new Map();
      ordered=Array.from(files.values(),r=>r.meta).sort(compare);
      for(const j of ordered){
        if(!index.has(j.worker))index.set(j.worker,[]);
        index.get(j.worker).push(j);
      }
      byWorker=index;
      byId=new Map(ordered.map(j=>[j.id,j]));
    }
    version=before;
  }
  function ensure(){
    return flight??=refresh().catch(e=>{rebuild=true;throw e;}).finally(()=>{flight=null;});
  }
  async function scan(){
    await ensure();
    const recent=ordered.slice(-1000), result=[],previews=new Map();
    for(const m of recent){
      if(!m.hasReply || !(m.kind==='talk'||m.project==='talk'||m.displayChannel==='talk'))continue;
      const time=j=>j.updatedAt||j.finishedAt||j.createdAt||'';
      if(!previews.has(m.worker)||time(m)>=time(previews.get(m.worker)))previews.set(m.worker,m);
    }
    let slice=performance.now();
    // Only 100 full job cards travel to the directory. Older rows are needed
    // solely for unread offsets and the latest reply per employee.
    for(let i=recent.length-1;i>=0;i--){
      const m=recent[i];
      let row=m;
      if(!watchChanges||i>=recent.length-100 || previews.get(m.worker)===m){
        row=materialize(m);
        if(!row)continue;
      }
      result.push(row);
      if(performance.now()-slice>=8){await yieldTurn();slice=performance.now();}
    }
    return result.reverse();
  }
  scan.recent=async limit=>{await ensure();return ordered.slice(-limit);};
  scan.forWorker=async worker=>{await ensure();return byWorker.get(worker)||[];};
  scan.find=async id=>{await ensure();const m=byId.get(id);return m ? materialize(m) : null;};
  scan.materialize=materialize;
  scan.belongs=meta=>{
    const key=stamp(meta.jobFile);
    if(!key)return false;
    const current=files.get(meta.id+'.json');
    if(current?.key===key && current.meta===meta)return true;
    return Boolean(materialize(meta));
  };
  scan.close=()=>{closed=true;watcher?.close();watcher=undefined;};
  return scan;
}
