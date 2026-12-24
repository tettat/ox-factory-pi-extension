'use strict';
const validId=id=>typeof id==='string'&&/^[\p{L}\p{N}_-]{1,200}$/u.test(id);
const active=status=>status==='running'||status==='queued';
const isTalk=j=>!['maintenance','outsource-run'].includes(j.kind)&&(j.kind==='talk'||j.displayChannel==='talk'||j.project==='talk');
const isAssignedTask=j=>Boolean(j&&typeof j==='object'&&j.kind==='assigned-task'&&!isTalk(j));
const receipt=text=>/^Steer accepted for active (?:turn|AGY session) [\w-]+$/i.test(text.trim());
const clean=(s,n)=>typeof s==='string'?s.replace(/\0/g,'').slice(0,n):'';
const safeAssigner=s=>{const v=clean(s,64).trim();return v&&!/[\\/:*\u0000-\u001f\r\n]/.test(v)&&v!=='.'&&v!=='..'?v:'';};
function extractAssignedBy(j){
  const direct=safeAssigner(j?.assignedBy)||safeAssigner(j?.meta?.assignedBy);
  if(direct)return direct;
  const raw=typeof j?.task==='string'?j.task:'';
  const m=raw.match(/^\s*你收到一项来自\s+([^\s\r\n。，:：]{1,48})\s+的工厂派活/);
  return m?safeAssigner(m[1]):'';
}
function assignedTitle(assignedBy){
  if(!assignedBy)return '工厂派活';
  return /[A-Za-z0-9]$/.test(assignedBy)?assignedBy+' 派活':assignedBy+'派活';
}
function extractAssignedTaskBody(j){
  let raw=clean(j?.task,16000).replace(/\r\n/g,'\n').trim();
  if(!raw)return '';
  const bodyIdx=raw.indexOf('任务内容：');
  if(bodyIdx>=0&&bodyIdx<400){
    raw=raw.slice(bodyIdx+'任务内容：'.length).trim();
  }
  raw=raw.replace(/\n*\s*请直接执行任务。完成后不需要手动发消息；系统会把本\s*job\s*的结果回传给派活者[^\n]*$/,'').trim();
  return raw;
}
function assignedStatus(raw){
  if(raw==='queued')return 'queued';
  if(raw==='running')return 'running';
  if(raw==='done'||raw==='completed')return 'done';
  if(raw==='failed'||raw==='error')return 'failed';
  if(raw==='aborted'||raw==='cancelled'||raw==='interrupted')return 'interrupted';
  return 'done';
}
function summarizeAssignedTask(j){
  const id=j.id,start=Date.parse(j.createdAt)||0,ongoing=active(j.status),end=Date.parse(j.finishedAt||j.updatedAt)||start;
  const assignedBy=extractAssignedBy(j);
  const body=extractAssignedTaskBody(j);
  const status=assignedStatus(j.status);
  const summaryLine=body.replace(/\s+/g,' ').trim().slice(0,180);
  const hasOutput=Boolean(clean(j.fullOutput||j.summary,64).trim());
  return {
    id,
    assignedBy,
    title:assignedTitle(assignedBy),
    project:clean(j.project,80).trim(),
    status,
    active:ongoing,
    createdAt:start,
    updatedAt:end,
    taskSummary:summaryLine,
    hasOutput
  };
}
function projectAssignedTask(j,blocks=[]){
  const base=summarizeAssignedTask(j);
  const id=j.id,start=base.createdAt,ongoing=base.active;
  const result=!ongoing?clean(j.fullOutput||j.summary,64000).trim():'';
  const progressBlocks=[];
  // Strictly public 'text' blocks only; never expose thinking, reasoning, tool_result, steer, or mail.
  if(ongoing||!result){
    for(const b of blocks){
      if(!b||b.type!=='text'||typeof b.id!=='string'||!b.id.startsWith(id+':'))continue;
      const seq=b.id.slice(id.length+1);if(!/^\d{1,10}$/.test(seq))continue;
      const text=clean(b.text,12000);if(!text.trim())continue;
      progressBlocks.push({id:id+':public:'+seq,seq:Number(seq),text,time:Date.parse(b.time)||start});
    }
    progressBlocks.sort((a,b)=>a.seq-b.seq);
  }
  const errorText=!ongoing&&(base.status==='failed'||base.status==='interrupted')
    ?clean(j.error||(!result?j.summary:''),2000).trim()
    :'';
  return {
    ...base,
    taskBody:extractAssignedTaskBody(j),
    progressBlocks,
    finalOutput:result,
    error:errorText
  };
}
function project(j,blocks=[]){
  const id=j.id,start=Date.parse(j.createdAt)||0,ongoing=active(j.status),end=Date.parse(j.finishedAt||j.updatedAt)||start;
  const result=clean(j.fullOutput||j.summary,64000).trim(),delivered=!ongoing&&receipt(result),final=!ongoing&&Boolean(result)&&!delivered;
  const rows=[];
  if(j.task)rows.push({id:id+':q',role:'user',text:clean(j.task,j.task.length),time:start,jobId:id,...(delivered?{kind:'steer',authorLabel:'我 · 插话'}:{})});
  // Only this job can attest delivery. A parent may echo an attempted steer
  // before the backend accepts it. Neither that echo nor a final error is proof.
  if(rows.length&&!ongoing){
    if(j.steerDelivery==='confirmed')rows[0].receiptOutcome='delivered';
    else if(j.status==='done'||j.status==='completed')rows[0].receiptOutcome='completed';
  }
  for(const b of blocks){
    if(!b||!['text','steer'].includes(b.type)||typeof b.id!=='string'||!b.id.startsWith(id+':'))continue;
    const seq=b.id.slice(id.length+1);if(!/^\d{1,10}$/.test(seq))continue;
    const steer=b.type==='steer',text=clean(b.text,steer?64000:12000);if(!text.trim()||(!steer&&final))continue;
    const child=steer&&validId(b.queuedJobId)&&b.queuedJobId!==id?b.queuedJobId:null;
    rows.push({id:child?child+':q':id+':public:'+seq,jobId:child||id,streamId:id,seq:Number(seq),
      kind:steer?'steer':'progress',role:steer?'user':'assistant',...(steer?{authorLabel:'我 · 插话'}:{}),text,time:Date.parse(b.time)||start});
  }
  if(final){
    const row={id:id+':a',jobId:id,role:'assistant',text:result,time:end,kind:'final'};
    // finishJob copies an error into summary when there was no answer. Preserve
    // that row for history consumers, but don't present it as a second AI answer.
    if(!j.fullOutput&&result===clean(j.errorMessage||j.error,500).trim()){
      if(['aborted','cancelled'].includes(j.status))row.noticeStatus='cancelled';
      else if(['failed','stale','interrupted'].includes(j.status))row.noticeStatus='failed';
    }
    rows.push(row);
  }
  return {id,active:ongoing,final,messages:rows};
}
module.exports={validId,active,isTalk,isAssignedTask,extractAssignedBy,extractAssignedTaskBody,assignedStatus,summarizeAssignedTask,projectAssignedTask,project};
