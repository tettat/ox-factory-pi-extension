import {existsSync,readdirSync,statSync,openSync,readSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';

const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
export function kimiUsageRecord(event) {
  if(event?.type!=='usage.record' || !event.usage || event.usageScope!=='turn') return null;
  const u=event.usage;
  if(!['inputOther','inputCacheRead','inputCacheCreation','output'].some(k=>typeof u[k]==='number')) return null;
  const inputTokens=number(u.inputOther), cachedInputTokens=number(u.inputCacheRead)+number(u.inputCacheCreation), outputTokens=number(u.output);
  // Existing non-Codex reporting convention: input excludes cache; total includes it.
  return {inputTokens,cachedInputTokens,cacheReadTokens:number(u.inputCacheRead),cacheWriteTokens:number(u.inputCacheCreation),outputTokens,reasoningOutputTokens:0,totalTokens:inputTokens+cachedInputTokens+outputTokens};
}
export function findKimiSessionDir(sessionId,root=join(homedir(),'.kimi-code','sessions')) {
  if(!/^session_[a-zA-Z0-9-]+$/.test(sessionId||'') || !existsSync(root)) return null;
  const matches=readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()).map(e=>join(root,e.name,sessionId)).filter(existsSync);
  return matches.length===1 ? matches[0] : null;
}
function wireFiles(dir) {
  if(!dir||!existsSync(dir)) return [];
  return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?wireFiles(join(dir,e.name)):e.name==='wire.jsonl'?[join(dir,e.name)]:[]);
}
export function createKimiUsageReader({sessionDir,skipExisting=false,until=Infinity}={}) {
  const offsets=new Map(), totals={inputTokens:0,cachedInputTokens:0,cacheReadTokens:0,cacheWriteTokens:0,outputTokens:0,reasoningOutputTokens:0,totalTokens:0};
  let records=0;
  if(skipExisting) for(const f of wireFiles(sessionDir)) offsets.set(f,statSync(f).size);
  return {read(){
    for(const file of wireFiles(sessionDir)) {
      let offset=offsets.get(file)||0; const size=statSync(file).size;
      if(size<offset) throw new Error('Kimi usage log truncated; refusing duplicate accounting');
      const fd=openSync(file,'r');
      try {while(offset<size){
        const buf=Buffer.alloc(Math.min(size-offset,1024*1024));const n=readSync(fd,buf,0,buf.length,offset);
        const end=buf.subarray(0,n).lastIndexOf(10);if(end<0) break;
        for(const line of buf.subarray(0,end).toString('utf8').split('\n')) {
          let ev;try{ev=JSON.parse(line);}catch{continue;}
          if(number(ev.time)>until) continue;
          const usage=kimiUsageRecord(ev);if(!usage)continue;
          for(const key of Object.keys(totals)) totals[key]+=usage[key]; records++;
        }
        offset+=end+1;
      }} finally {closeSync(fd);}
      offsets.set(file,offset);
    }
    return {...totals,usageRecords:records,usageSource:records?'kimi-wire-usage-record':'unavailable'};
  }};
}
