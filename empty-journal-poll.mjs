import {statSync} from 'node:fs';

// Remember only a negative observation. Never cache a claim, a worker or an
// authorization. Every non-empty scan goes through the authoritative drain.
function fingerprint(path) {
  try {
    const s=statSync(path,{bigint:true,throwIfNoEntry:false});
    return s ? [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':') : 'missing';
  } catch { return null; }
}
export function emptyJournalPoll(path, now=Date.now) {
  let quiet=null, checked=0;
  return function scan(read, empty=rows=>rows.length===0) {
    const at=now(), key=fingerprint(path);
    if(key!==null && key===quiet && at>=checked && at-checked<30000) return [];
    quiet=null;
    const rows=read();
    if(key!==null && empty(rows) && fingerprint(path)===key){quiet=key;checked=at;}
    return rows;
  };
}
