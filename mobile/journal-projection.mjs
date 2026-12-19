import { statSync } from 'node:fs';

// Only for display projections of single-source journals (never ACLs, live
// state, or any write). Cache bounded, already projected rows, not the journal.
export function journalProjection(file, project) {
  const stamp=()=>{
    const s=statSync(file,{bigint:true,throwIfNoEntry:false});
    return s ? [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':') : '-';
  };
  let key=null, value;
  return ()=>{
    const version=stamp();
    if(version===key)return value;
    const next=project();
    if(stamp()===version){key=version;value=next;}
    return next;
  };
}
