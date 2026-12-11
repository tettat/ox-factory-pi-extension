// Strict, credential-free projection. Based on desktop/service/account-quota.cjs.
// Wire labels are enums, not provider payload strings (names can contain account IDs).
export const providers = ['codex','agy','glm','kimi'];
const finite = n => typeof n === 'number' && Number.isFinite(n);
function reset(v) {
  const t=finite(v)?(v<1e12?v*1000:v):typeof v==='string'&&/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(v)?Date.parse(v):NaN;
  return Number.isFinite(t)&&t>=1e12&&t<=4e12?Math.floor(t):null;
}
function window(group,kind,remaining,resetTime,minutes=null) {
  return {group,kind,minutes:Number.isSafeInteger(minutes)&&minutes>0&&minutes<=525600?minutes:null,
    remainingPercent:finite(remaining)&&remaining>=0&&remaining<=100?remaining:null, resetAt:reset(resetTime)};
}
const fromUsed = n=>finite(n)&&n>=0&&n<=100?100-n:null;
const fromRatio = n=>finite(n)&&n>=0&&n<=1?n*100:null;
export function codexWindows(s) {
  return Object.entries(s?.limits||{}).slice(0,8).flatMap(([id,b],i)=>['primary','secondary'].flatMap(k=>{
    const v=b?.[k];if(!v)return [];
    const m=v.windowDurationMins,group=id==='codex'?'':id.toLowerCase().includes('spark')?'spark':'group'+(i+1);
    return [window(group,m===300?'5h':m===10080?'week':Number.isSafeInteger(m)&&m>0?'minutes':k,fromUsed(v.usedPercent),v.resetsAt,m)];
  }));
}
export function agyWindows(j) {
  const groups=j?.command?.data?.groups;
  return (Array.isArray(groups)?groups:[]).slice(0,8).flatMap((g,i)=>{
    const group=/^gemini models?$/i.test(g?.name)?'gemini':/^claude and gpt models?$/i.test(g?.name)?'claude_gpt':'group'+(i+1);
    return (Array.isArray(g?.buckets)?g.buckets:[]).slice(0,6).flatMap((b,k)=>{
      if(!b||b.disabled===true||/^1970-01-01/.test(b.reset_time??''))return [];
      return [window(group,b.window==='weekly'?'week':b.window==='5h'?'5h':'window'+(k+1),fromRatio(b.remaining_fraction),b.reset_time)];
    });
  });
}
export function glmWindows(body) {
  if(body?.success!==true && body?.code!==200)return [];
  return (Array.isArray(body?.data?.limits)?body.data.limits:[]).slice(0,12).map((x,i)=>
    window(x?.type==='TOKENS_LIMIT'?'models':x?.type==='TIME_LIMIT'?'tools':'group'+(i+1),
      x?.unit===3?'5h':x?.unit===6?'week':'plan',fromUsed(x?.percentage),x?.nextResetTime));
}
export function kimiWindows(body) {
  if(body?.code!==0)return [];
  const u=body?.data?.quota?.usages||{};
  return [['5h',u.limit5h],['week',u.limit7d],['month',u.limitMonthly??u.limitMonth]].flatMap(([kind,b])=>{
    if(!b)return [];
    const used=fromRatio(b.usedRatio);return [window('',kind,fromUsed(used),b.resetAt)];
  });
}
export const AUTO_TTL=5*60_000, MANUAL_TTL=30_000;
// One flight per local connector, regardless of how many paired phones open the page.
// No startup work, background timer, model turn, persistent credential or usage scan.
export function createQuotaService({readers,now=Date.now}) {
  let last=null,flight=null;
  async function collect() {
    const accounts=await Promise.all(providers.map(async provider=>{
      let state,windows=[];
      try {windows=await readers[provider]();state=windows.some(w=>w.remainingPercent!==null)?'available':'unavailable';}
      catch(e) {state=e?.code==='QUOTA_LOGIN_REQUIRED'?'login':e?.code==='QUOTA_ACCESS_DENIED'?'denied':e?.code==='QUOTA_NOT_CONFIGURED'?'unconfigured':'unavailable';}
      const checkedAt=now();
      return {provider,state,checkedAt,windows:state==='available'?windows:[]};
    }));
    return {schema:1,checkedAt:now(),accounts};
  }
  return async (refresh=false)=>{
    if(flight)return flight;
    const age=last?now()-last.checkedAt:Infinity;
    if(age>=0&&age<(refresh?MANUAL_TTL:AUTO_TTL))return last;
    flight=collect().then(r=>last=r).finally(()=>{flight=null});return flight;
  };
}
