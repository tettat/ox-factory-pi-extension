'use strict';
const {isTalk,validId}=require('./live-talk.cjs');
function time(v){
  // Input from these endpoints is ISO or epoch milliseconds. Date.parse(0) is
  // NOT the epoch in JS, and null/0 are explicitly "unknown" in the roster.
  let n=typeof v==='number'?v:typeof v==='string'&&/^\d{4}-\d\d-\d\d/.test(v)?Date.parse(v):NaN;
  if(typeof v==='number'&&Number.isInteger(n)&&n>=1e9&&n<1e10)n*=1000;
  return Number.isFinite(n)&&n>=86400000&&Number.isFinite(new Date(n).getTime())?n:0;
}
function excerpt(value){
  if(typeof value!=='string')return '';
  const s=value.slice(0,2400).replace(/!\[[^\]\n]{0,240}\]\([^\n)]{1,1500}\)/g,'[图片]')
    .replace(/\[([^\]\n]{1,240})\]\([^\n)]{1,1500}\)/g,'$1')
    .replace(/^\s{0,3}`{3}[^\n]*$/gm,'').replace(/^\s{0,3}#{1,6}\s+/gm,'')
    .replace(/<[^<>\n]{1,500}>/g,'').replace(/\*\*|__/g,'').replace(/[\s\u0000-\u001f\u007f]+/g,' ').trim();
  if(!s||/^steer accepted for active\b/i.test(s))return '';
  const chars=Array.from(s);return chars.length>100?chars.slice(0,99).join('')+'…':s;
}
function candidate(value,at,job,rank){const text=excerpt(value);return text?{text,at:time(at),job,rank}:null;}
function fromJob(j){
  if(!j||!isTalk(j)||!validId(j.id))return null;
  if(j.status==='done'||j.status==='completed'){
    const a=candidate(j.fullOutput||j.summary,time(j.finishedAt)||time(j.updatedAt)||time(j.createdAt),j.id,4);
    if(a)return a;
  }
  const image=Array.isArray(j.attachments)&&j.attachments.some(a=>typeof a?.id==='string'&&/^timg_[a-z0-9]+_[a-f0-9]{16}$/.test(a.id));
  return candidate(j.task||((image&&'[图片]')||''),j.createdAt,j.id,1);
}
function fromRoster(w){
  const r=w?.lastTalkReply;if(!r||!validId(r.jobId)||!['done','completed'].includes(r.status))return null;
  return candidate(r.contentPreview,r.updatedAt,r.jobId,2);
}
function fromPublicBlock(m){
  if(!['steer','progress'].includes(m?.kind)||!validId(m.jobId))return null;
  return candidate(m.text,m.time,m.jobId,3);
}
function keep(map,id,c){if(!c)return;const old=map.get(id);
  if(!old||c.at>old.at||c.at===old.at&&(c.rank>old.rank||c.rank===old.rank&&c.job>=old.job))map.set(id,c);
}
function equal(a,b){if(a.size!==b.size)return false;for(const [k,v] of a){const other=b.get(k);if(!other||v.text!==other.text||v.at!==other.at)return false;}return true;}
module.exports={time,excerpt,fromJob,fromRoster,fromPublicBlock,keep,equal};
