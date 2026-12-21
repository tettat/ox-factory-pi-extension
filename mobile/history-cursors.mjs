import { statSync } from 'node:fs';
import { join } from 'node:path';
import { jobEventCursor } from '../web-job-read.mjs';
import { readJson, writeJson } from './store.mjs';
import { hash } from './protocol.mjs';

// A disposable checkpoint for terminal event counts only. No event content,
// file paths, credentials, read flags, or access decisions are persisted.
export function historyCursors(stateDir, compute=jobEventCursor) {
  if(!stateDir)return compute;
  const file=join(stateDir,'history-cursors-v1.json'), rows=new Map(), limit=8192;
  let timer, changed=false;
  try {
    if(statSync(file,{throwIfNoEntry:false})?.size < 4*1024*1024) {
      const saved=readJson(file,[]);
      for(const [id,key,count,time,check] of saved.slice(-limit)){
        if(typeof id!=='string'||typeof key!=='string'||!Number.isSafeInteger(count)||count<0||
          (time!==null&&typeof time!=='string')||hash(JSON.stringify([id,key,count,time]))!==check)continue;
        rows.set(id,{key,cursor:{eventOffset:count,lastEventAt:time}});
      }
    }
  }catch{rows.clear();}
  function flush(){
    clearTimeout(timer);timer=null;
    if(!changed)return;
    try{
      writeJson(file,Array.from(rows,([id,{key,cursor}])=>{
        const row=[id,key,cursor.eventOffset,cursor.lastEventAt];
        return [...row,hash(JSON.stringify(row))];
      }));
      changed=false;
    }catch{/* Read-only storage must never fail a conversation. */}
  }
  function version(j){
    const stat=statSync(j.eventFile,{bigint:true,throwIfNoEntry:false});
    return stat?.isFile()?hash(JSON.stringify([j.worker,j.status,j.updatedAt,j.createdAt,j.eventFile,
      String(stat.dev),String(stat.ino),String(stat.size),String(stat.mtimeNs),String(stat.ctimeNs)])):null;
  }
  function read(j){
    if(!j.eventFile||!['done','aborted','failed','stale'].includes(j.status))return compute(j);
    let key;
    try{key=version(j);}catch{}
    if(!key)return compute(j);
    const old=rows.get(j.id);
    if(old?.key===key)return old.cursor;
    const cursor=compute(j);
    try{if(key!==version(j))return cursor;}catch{return cursor;}
    rows.delete(j.id);
    if(rows.size>=limit)rows.delete(rows.keys().next().value);
    rows.set(j.id,{key,cursor});
    changed=true;
    timer??=setTimeout(flush,5000).unref();
    return cursor;
  }
  read.flush=flush;
  return read;
}
