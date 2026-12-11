// Stable history pagination: active jobs are returned separately, never buried
// behind recent steer receipts. No lifecycle or read-state writes here.
export function actualTalkDelivery(job) {
  // deliveryMode is scheduling intent, NOT proof of turn/steer success.
  // A separately executed job has its own turn and/or measured model usage.
  const executed=Boolean(job.codexTurnId)||Number(job.turns)>0||
    ['inputTokens','outputTokens','cachedInputTokens','totalTokens'].some(k=>Number(job[k])>0);
  if(executed)return 'standalone';
  const receipt=String(job.fullOutput ?? job.summary ?? '').trim();
  if(job.status==='done'&&job.turns===0&&!job.error&&
    /^Steer accepted for active (?:turn|AGY session) [a-zA-Z0-9-]+$/.test(receipt))return 'injected';
  // Missing/legacy/queued/running evidence must never hide a user message.
  return 'unconfirmed';
}

export function buildTalkHistoryPage({worker, jobs=[], requests=[], showSteer=false, limit=20, cursor=null, trackedIds=[]}) {
  const talkJobs=jobs.filter(j=>j.worker===worker&&(j.project==='talk'||j.kind==='talk'||j.displayChannel==='talk'));
  const jobIds=new Set(talkJobs.map(j=>j.id));
  const steerJob=j=>actualTalkDelivery(j)==='injected';
  const active=talkJobs.filter(j=>['running','queued'].includes(j.status)&&!steerJob(j));
  const activeIds=new Set(active.map(j=>j.id));
  const candidates=[...talkJobs.filter(j=>!activeIds.has(j.id)).map(job=>({type:'job',id:job.id,at:job.createdAt||'',steer:steerJob(job),job})),
    ...requests.filter(r=>r.worker===worker&&r.id&&['pending','processing','accepted','failed','cancelled'].includes(r.status)&&!(r.status==='accepted'&&jobIds.has(r.jobId))).map(request=>({type:'request',id:request.id,at:request.createdAt||'',steer:false,request}))];
  // Creation time and ID are immutable, unlike heartbeat/acceptance timestamps.
  const compare=(a,b)=>String(b.at).localeCompare(String(a.at))||`${b.type}:${b.id}`.localeCompare(`${a.type}:${a.id}`);
  const visible=candidates.filter(i=>showSteer||!i.steer).sort(compare);
  let after=null;
  if(cursor){
    try{after=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));}catch{throw Error('无效的历史分页位置，请重新打开员工对话');}
    if(after.worker!==worker||after.showSteer!==showSteer||typeof after.at!=='string'||typeof after.id!=='string'||!['job','request'].includes(after.type))throw Error('历史分页位置与当前筛选不一致');
  }
  const remaining=after?visible.filter(i=>compare(i,after)>0):visible;
  const page=remaining.slice(0,Math.min(100,Math.max(1,Number(limit)||20)));
  const hasMore=remaining.length>page.length,last=page.at(-1);
  return {active:active.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))),items:page,
    tracked:talkJobs.filter(j=>trackedIds.includes(j.id)&&!activeIds.has(j.id)&&(showSteer||!steerJob(j))),
    supersededRequestIds:requests.filter(r=>r.worker===worker&&r.status==='accepted'&&jobIds.has(r.jobId)).map(r=>r.id),
    hiddenSteerCount:candidates.filter(i=>i.steer).length,total:visible.length,hasMore,
    nextCursor:hasMore?Buffer.from(JSON.stringify({worker,showSteer,at:last.at,id:last.id,type:last.type})).toString('base64url'):null};
}
