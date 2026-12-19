import { join } from 'node:path';
import { readJson, writeJson } from './store.mjs';
import { hash } from './protocol.mjs';

const WEEK=7*86400000, MAX=512;
export function acceptDiagnostics(dir, principal, events, now=Date.now()) {
  const file=join(dir,'mobile-diagnostics.json'), source=hash(principal).slice(0,24);
  const old=readJson(file,{events:[]}).events, kept=old.filter(e=>e.receivedAt>=now-WEEK);
  const known=new Set(kept.filter(e=>e.source===source).map(e=>e.id));
  const fresh=events.filter(e=>!known.has(e.id)).map(e=>({...e,source,receivedAt:now}));
  if(fresh.length || kept.length!==old.length) writeJson(file,{version:1,events:[...kept,...fresh].slice(-MAX)});
  // Confirm only after the atomic commit (also on duplicate delivery). Never
  // treat diagnostics as an employee message, or replay the referenced operation.
  return {accepted:events.map(e=>e.id)};
}

export function connectorIncidentWriter(dir) {
  const file=join(dir,'connector-incidents.json'), recent=new Map();
  const tag=v=>typeof v==='string' && /^[A-Z0-9_]{2,60}$/.test(v)?v:undefined;
  return (stage,code,err,elapsed,operation)=>{
    try {
      const at=Date.now(), key=[stage,code,err?.localRead?.reason].join(':');
      if(!operation && at-(recent.get(key)||0)<60000)return;
      const d=err?.localRead;
      const e={at,stage,code:tag(code)||'OTHER',ms:Math.max(0,Math.round(elapsed)),
        ...(typeof operation==='string' && /^(?:voice-)?[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(operation)?{operation}:{}),
        ...(d?{reason:tag(d.reason),proof:tag(d.proof),source:['legacy-web','unified-kernel'].includes(d.source)?d.source:undefined,attempt:d.attempt}:{}),
      };
      const kept=readJson(file,{events:[]}).events.filter(e=>e.at>=at-WEEK).slice(-255);
      writeJson(file,{version:1,events:[...kept,e]});
      if(!operation){if(recent.size>128)recent.clear();recent.set(key,at);}
    } catch { /* An unavailable diagnostics sink must not break delivery. */ }
  };
}
