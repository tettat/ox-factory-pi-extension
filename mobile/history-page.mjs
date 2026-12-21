import { Fault, hash } from './protocol.mjs';
import { conversationWindow } from './conversation-window.mjs';

const size=60;
const less=(a,b)=>a<b?-1:a>b?1:0;
const compare=(a,b)=>less(a.time,b.time)||less(a.key,b.key);
const keyOf=(section,r)=>({time:String(r.createdAt||''),key:section+':'+r.id});
function cursor(scope,row){
  return Buffer.from(JSON.stringify([hash(scope),row.time,row.key])).toString('base64url');
}
function decode(scope,value){
  try {
    const [binding,time,key]=JSON.parse(Buffer.from(value,'base64url').toString());
    if(binding===hash(scope)&&typeof time==='string'&&typeof key==='string'&&cursor(scope,{time,key})===value)return {time,key};
  } catch {}
  throw new Fault('INVALID_HISTORY_PAGE',400);
}

// Never use an offset or turn a client key into a file name. New arrivals
// don't shift a page, even at identical timestamps. Active work and its parent
// are a small head overlay, merged by stable ID on the phone.
export function historyPage(scope,page,jobs,talkRequests,requests) {
  const head=page==='head', before=head?null:decode(scope,page);
  const sorted=[];
  for(const [section,rows] of Object.entries({jobs,talkRequests,requests}))for(const row of rows){
    const entry={...keyOf(section,row),section,row};
    if(!before||compare(entry,before)<0)sorted.push(entry);
  }
  sorted.sort(compare);
  const slice=sorted.slice(-size), start=slice[0];
  const selected=new Set(slice.map(r=>r.key));
  const pinned=new Set();
  if(head){
    const pin=(section,r)=>{
      if(pinned.size>=30 || selected.has(section+':'+r.id))return;
      selected.add(section+':'+r.id);pinned.add(r.id);
    };
    const parents=conversationWindow(jobs).pinned;
    for(let i=jobs.length-1;i>=0;i--){
      const j=jobs[i];
      if(parents.has(j.id)||j.status==='running'||j.status==='queued')pin('jobs',j);
    }
    for(const [section,rows] of Object.entries({talkRequests,requests})){
      for(const r of rows)if(r.status==='pending'||r.status==='processing')pin(section,r);
    }
    // A long-running job can finish after its creation leaves the window.
    for(let i=jobs.length-1;i>=0 && pinned.size<30;i--){
      if(jobs[i].finishedAt>start?.time)pin('jobs',jobs[i]);
    }
  }
  const result={jobs:[],talkRequests:[],requests:[],pinned,next:sorted.length>size?cursor(scope,start):null};
  for(const r of sorted)if(selected.has(r.key))result[r.section].push(r.row);
  if(head)result.headKeys=slice.map(r=>r.key);
  return result;
}

// Only hashes survive, never messages, ACLs, volatile receipts or worker data.
// A missed base, dropped response or connector restart returns a fresh full head.
export function historyDeltas(){
  const versions=new Map();
  return (scope,base,view)=>{
    const digests=new Map();
    const prior=versions.get(base);
    const previous=prior?.scope===scope?prior.digests:null;
    view.jobRevisions=view.jobs.map(({id,status,createdAt,updatedAt})=>({id,status,createdAt,updatedAt}));
    for(const section of ['jobs','talkRequests','requests','messages']){
      view[section]=view[section].filter(row=>{
        const key=section+':'+row.id;
        const value=hash(JSON.stringify(row));
        digests.set(key,value);
        return value!==previous?.get(key);
      });
    }
    view.revision=hash(JSON.stringify([scope,...digests]));
    if(previous)view.deltaFrom=base;
    versions.delete(view.revision);
    if(versions.size>=32)versions.delete(versions.keys().next().value);
    versions.set(view.revision,{scope,digests});
    return view;
  };
}
