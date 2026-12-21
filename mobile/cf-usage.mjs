#!/usr/bin/env node
// Operator only. No Worker binding, Hub cookie, request payload or persistent log.
// Query a single selected account through the native Wrangler login. Never send
// credentials to a configured Worker origin or follow redirects.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

const DAY=86400000, HOUR=3600000, LIMIT=100000, MAX_GROUPS=1000;
const iso=t=>new Date(t).toISOString().slice(0,19)+'Z';
const validCount=n=>Number.isSafeInteger(n)&&n>=0;
function dayStart(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('DAY_INVALID');
  const t=Date.parse(day+'T00:00:00Z');
  if(!Number.isFinite(t)||iso(t).slice(0,10)!==day)throw Error('DAY_INVALID');
  return t;
}
export function queryFor(account, day, now) {
  if(!/^[a-f0-9]{32}$/.test(account))throw Error('ACCOUNT_INVALID');
  const from=dayStart(day), until=Math.min(now,from+DAY);
  if(until<from+1000)throw Error('WINDOW_EMPTY');
  const window='(limit:'+MAX_GROUPS+',filter:{datetime_geq:"'+iso(from)+'",datetime_lt:"'+iso(until)+'"})';
  return 'query {viewer {accounts(filter:{accountTag:"'+account+'"}){'+
    'period:durableObjectsPeriodicGroups'+window+'{dimensions{namespaceId datetimeHour} sum{rowsWritten rowsRead}} '+
    'perf:durableObjectsInvocationsAdaptiveGroups'+window+'{dimensions{namespaceId datetimeHour} sum{requests errors} quantiles{cpuTimeP95 wallTimeP95}} '+
    'totals:durableObjectsPeriodicGroups'+window+'{sum{rowsWritten rowsRead}} '+
    'alarms:durableObjectsInvocationsAdaptiveGroups'+window.replace('filter:{','filter:{type:"alarm",')+'{dimensions{namespaceId} sum{requests}}'+
    '}}}';
}
function label(s) {return typeof s==='string' && /^[\w.-]{1,120}$/.test(s)?s:'(other)';}
function ratio(n,total){return total?Math.round(n/total*10000)/100:null;}
function millis(us){return Number.isFinite(us)&&us>=0?Math.round(us)/1000:null;}
export function summarize(day, now, namespaces, data) {
  const start=dayStart(day),until=Math.min(now,start+DAY), buckets=new Map();
  for(const series of ['period','perf','totals','alarms']){
    if(!Array.isArray(data?.[series])||data[series].length>=MAX_GROUPS) throw Error('INCOMPLETE_METRICS');
  }
  const get=id=>{
    if(!buckets.has(id)) buckets.set(id,{hours:new Map(),alarms:null});
    return buckets.get(id);
  };
  for(const ns of namespaces) Object.assign(get(ns.id),{app:label(ns.script),object:label(ns.class)});
  for(const {dimensions:d,sum} of data.alarms) {
    if(!validCount(sum.requests)) throw Error('BAD_METRICS');
    get(d.namespaceId).alarms=sum.requests;
  }
  for(const name of ['period','perf']) for(const {dimensions:d,sum,quantiles:q} of data[name]) {
    const t=Date.parse(d.datetimeHour);
    if(!d.namespaceId||!Number.isFinite(t)||t<start||t>=until||t%HOUR!==0) throw Error('BAD_WINDOW');
    const hours=get(d.namespaceId).hours, entry=hours.get(t)||{at:iso(t)};
    if(name==='period'){
      if(entry.written!==undefined||!validCount(sum.rowsWritten)||!validCount(sum.rowsRead))throw Error('BAD_ROWS');
      Object.assign(entry,{written:sum.rowsWritten,read:sum.rowsRead});
    } else {
      if(entry.calls!==undefined||!validCount(sum.requests)||!validCount(sum.errors))throw Error('BAD_CALLS');
      Object.assign(entry,{calls:sum.requests,errors:sum.errors,errorPct:ratio(sum.errors,sum.requests),
        cpuP95ms:millis(q?.cpuTimeP95),wallP95ms:millis(q?.wallTimeP95)});
    }
    hours.set(t,entry);
  }
  const sums=(rows,key)=>rows.some(v=>v[key]!=null)?rows.reduce((n,e)=>n+(e[key]??0),0):null;
  const objects=[...buckets.values()].map(({app,object,hours,alarms},i)=>{
    const hourly=[...hours.values()].sort((a,b)=>a.at.localeCompare(b.at));
    const calls=sums(hourly,'calls'),errors=sums(hourly,'errors');
    const last=hourly.filter(r=>r.calls>0).at(-1);
    const callSignal=!last?'NO_SAMPLES':last.calls<10?'LOW_SAMPLE':last.errors===last.calls?'ALL_FAILED':last.errorPct>=5?'ELEVATED':'NORMAL';
    return {app:app||'unmapped',object:object||('unknown-'+(i+1)),written:sums(hourly,'written'),
      callSignal,lastCallBucket:last?.at??null,
      read:sums(hourly,'read'),calls,errors,errorPct:ratio(errors,calls),alarmInvocations:alarms,hourly};
  }).sort((a,b)=>(b.written??-1)-(a.written??-1));
  const written=sums(objects,'written'),read=sums(objects,'read');
  const total=data.totals[0]?.sum;
  if(data.totals.length>1 || (total && (!validCount(total.rowsWritten)||!validCount(total.rowsRead))))throw Error('BAD_TOTALS');
  const verified=written!==null && total?.rowsWritten===written && total?.rowsRead===read;
  const risk=verified ? (written>=LIMIT?'OVER':written>=85000?'HIGH':written>=70000?'WATCH':'BELOW_70'):'UNKNOWN';
  const lastClosed=Math.floor(until/HOUR)*HOUR-HOUR;
  const previous=objects.flatMap(o=>o.hourly).filter(r=>r.at===iso(lastClosed));
  const pace=sums(previous,'written');
  const remaining=verified?Math.max(0,LIMIT-written):null;
  return {dayUTC:day,from:iso(start),untilExclusive:iso(until),read,written,verified,
    freeRowsReference:LIMIT,percentOfReference:verified?ratio(written,LIMIT):null,
    writeRisk:risk,lastFullHourRows:pace,
    callAlerts:objects.filter(o=>['ALL_FAILED','ELEVATED'].includes(o.callSignal)).map(o=>[o.app,o.object,o.lastCallBucket,o.callSignal]),
    paceWarning:verified && until<start+DAY && pace>0 && remaining<pace*((start+DAY-until)/HOUR),
    note:'Analytics may lag. Rows and calls are not billing balances. Alarm invocations do not count setAlarm calls. Missing data is not zero. P95 is per object-hour, not phone latency. Call alerts use the last sampled UTC hour in this window, not a live health check.',objects};
}

export async function report({account,day,now=Date.now(),request}) {
  const query=queryFor(account,day,now);
  const [ns,g]=await Promise.all([request('/accounts/'+account+'/workers/durable_objects/namespaces'),request('/graphql',query)]);
  if(!ns?.success||!Array.isArray(ns.result)||ns.result_info?.total_count>ns.result.length||
    ns.result_info?.total_pages>1||g?.errors?.length||g?.data?.viewer?.accounts?.length!==1)throw Error('CF_ACCESS_OR_DATA_INCOMPLETE');
  return summarize(day,now,ns.result,g.data.viewer.accounts[0]);
}
async function main(){
  const {values:v}=parseArgs({options:{config:{type:'string'},wrangler:{type:'string'},day:{type:'string'}}});
  if(!v.config||!v.wrangler)throw Error('USAGE');
  const account=JSON.parse(readFileSync(v.config,'utf8')).account_id;
  const now=Date.now(),day=v.day||iso(now).slice(0,10);
  queryFor(account,day,now);
  const token=JSON.parse(execFileSync(process.execPath,[resolve(v.wrangler),'auth','token','--json'],{
    windowsHide:true,timeout:15000,stdio:['ignore','pipe','ignore'],encoding:'utf8',
    env:{...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_LOG:'error',WRANGLER_LOG_SANITIZE:'true'}
  })).token;
  if(typeof token!=='string'||!/^\S{20,}$/.test(token))throw Error('WRANGLER_AUTH');
  const request=async(path,query)=>{
    const res=await fetch('https://api.cloudflare.com/client/v4'+path,{
      signal:AbortSignal.timeout(15000),redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      ...(query?{method:'POST',body:JSON.stringify({query})}:{})
    });
    if(!res.ok)throw Error('CF_API');
    return res.json();
  };
  const result=await report({account,day,now,request});
  console.log(JSON.stringify(result,null,2));
  if(!result.verified)process.exitCode=2;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{
  const recognized=['USAGE','WRANGLER_AUTH','ACCOUNT_INVALID','DAY_INVALID','WINDOW_EMPTY','CF_API','CF_ACCESS_OR_DATA_INCOMPLETE','INCOMPLETE_METRICS','BAD_ROWS','BAD_CALLS','BAD_WINDOW','BAD_METRICS','BAD_TOTALS'];
  console.error('cf-usage:',recognized.includes(e.message)?e.message:'DATA_UNAVAILABLE',
    'Usage: node cf-usage.mjs --config wrangler.json --wrangler path/to/wrangler/bin/wrangler.js [--day YYYY-MM-DD (UTC)]');
  process.exitCode=1;
});
