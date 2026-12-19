// Independent AGY executor. Only for a fixture ledger until the production
// ingress and scheduler ownership fence are installed on both sides.
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertAgyWorkerBinding } from './agy-worker.mjs';
import { runAgyAcp, canSteerAgyAcp, steerAgyAcp } from './agy-acp.mjs';
import { buildWorkerTaskPrompt } from './worker-prompts.mjs';
import { appendJobEvent, createJob, isTerminalJob, listHealthyJobs, readJob, updateJob } from './jobs.mjs';
import { makeAgyImagePrompt } from './agy-image-input.mjs';
import { acquireResources } from './resource-admission.mjs';

function lockKernel(lock,worker) {
  const claim=()=>{
    const fd=openSync(lock,'wx');
    try {writeFileSync(fd,JSON.stringify({worker,pid:process.pid}));return fd;}
    catch(e){closeSync(fd);unlinkSync(lock);throw e;}
  };
  try{return claim();}catch(e){if(e.code!=='EEXIST')throw e;}
  const guard=lock+'.recover', fd=openSync(guard,'wx');
  try{
    let owner;
    try{
      const stat=statSync(lock);
      if(stat.size) owner=JSON.parse(readFileSync(lock,'utf8'));
      else {
        owner=JSON.parse(readFileSync(lock+'.owner.json','utf8'));
        if(!Number.isFinite(owner.createdMs)||Math.abs(stat.birthtimeMs-owner.createdMs)>2)throw Error('旧锁指纹不匹配');
      }
    }catch(e){if(e.code==='ENOENT'&&!existsSync(lock))return claim();throw Error('旧内核锁没有可验证的归属，拒绝自动删除');}
    if(owner?.worker!==worker||!Number.isSafeInteger(owner.pid)||owner.pid<=0)throw Error('旧内核锁归属不明');
    try {process.kill(owner.pid,0);}catch(e){if(e.code==='ESRCH'){unlinkSync(lock);try{unlinkSync(lock+'.owner.json');}catch{}return claim();}throw e;}
    throw Object.assign(Error('已有独立内核持有员工会话'),{code:'EEXIST'});
  }finally{closeSync(fd);unlinkSync(guard);}
}

export function createAgyPilotKernel({ stateDir, worker, productionFence, run = runAgyAcp, canSteer = canSteerAgyAcp, steer = steerAgyAcp }) {
  const id = assertAgyWorkerBinding(worker);
  if (worker.backend !== 'agy' || !id || !/^gemini-4-(?:neon|carbon)-(?:low|medium|high|xhigh|max)$/.test(worker.model)
    || !worker.model.endsWith('-' + worker.thinking)) throw Error('试点只接已绑定原生会话的正式 AGY 员工');
  const dir = resolve(stateDir);
  const production = existsSync(join(dir, 'projects.jsonl')) || existsSync(join(dir, 'web-talk-requests.jsonl')) || /(?:^|[\\/])\.pi[\\/]workers(?:[\\/]|$)/i.test(dir);
  function verifyOwnership() {
    if (!production) return;
    if (productionFence?.worker!==worker.id || typeof productionFence.assertExclusive!=='function') throw Error('试点不能直接接入旧工厂账本');
    productionFence.assertExclusive();
  }
  if (production) {
    verifyOwnership();
  } else if (productionFence) {
    throw Error('试点不能直接接入旧工厂账本');
  }
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'agy-pilot.lock');
  const fd = lockKernel(lock,worker.id);
  const owner = randomUUID();
  let running, closed = false, fault = null;
  const followups = new Map(), pending = [], received = new Map(), unsettled = new Map();
  try {
    for (const j of listHealthyJobs(dir, { worker:worker.id, limit:100000 })) {
      if (!isTerminalJob(j)) throw Error('账本存在未结算任务；拒绝自动重放，请先核对原生会话');
      if (j.operationId) received.set(j.operationId, j);
    }
  } catch (e) { closeSync(fd); unlinkSync(lock); throw e; }

  function finish(job, status, result = {}) {
    const usage = {};
    for (const key of ['inputTokens','cachedInputTokens','cacheReadTokens','cacheWriteTokens','outputTokens','reasoningOutputTokens','totalTokens','tokenUsageSchema']) {
      if (result[key] != null) usage[key] = result[key];
    }
    const patch = { ...usage, status, exitCode: status === 'done' ? 0 : 1,
      finishedAt:new Date().toISOString(), fullOutput:result.output || '', errorMessage:result.errorMessage || undefined };
    updateJob(job, patch);
    appendJobEvent(job, {type:status, ...(patch.errorMessage ? {message:patch.errorMessage} : {})});
  }
  function start(item, asSteer) {
    const {job, controller} = item, parent = running;
    if (asSteer) followups.set(job.id, item);
    else running = item;
    const startedAt = new Date().toISOString();
    updateJob(job, {status:'running', deliveryMode:asSteer?'steer':job.deliveryMode==='steer'?'message':job.deliveryMode,
      startedAt, heartbeatAt:startedAt, ownerPid:process.pid, ownerInstanceId:owner, backend:'agy', model:worker.model, agyConversationId:id});
    const beat = setInterval(()=> {
      try { updateJob(job,{heartbeatAt:new Date().toISOString()}); }
      catch (e) { controller.abort(); }
    },5000);
    beat.unref?.();
    let observedUsage = {};
    const emit = e => {
      if (e.type === 'agy_acp_ready') queueMicrotask(pump);
      if (e.type === 'usage') {
        const {type, ...usage}=e;
        observedUsage=usage;
        updateJob(job,{...usage,usageUpdatedAt:new Date().toISOString()});
      }
      if (['text','steer','usage','agy_acp_ready','tool_start','tool_end','error'].includes(e.type)) appendJobEvent(job,e);
    };
    const promise = Promise.resolve().then(async()=>{
      if (controller.signal.aborted) return {};
      verifyOwnership();
      if (asSteer) {
        const imagePrompt=makeAgyImagePrompt({workersDir:dir,attachments:job.attachments,attachmentMentions:job.attachmentMentions,task:job.task,signal:controller.signal},job.task);
        await steer(worker.id,job.task,()=>{
          updateJob(job,{steerDelivery:'sent',queuedBehind:parent.job.id});
          appendJobEvent(parent.job,{type:'steer',text:job.task,queuedJobId:job.id,attachmentIds:job.attachments.map(a=>a.id),attachmentMentions:job.attachmentMentions});
        },imagePrompt);
        // The completion carries no separate answer: the active turn owns its stream and usage.
        updateJob(job,{steerDelivery:'confirmed'});
        return {exitCode:0};
      }
      const release=production?await acquireResources({workersDir:dir,jobId:job.id,signal:controller.signal}):()=>{};
      try {
        verifyOwnership();
        const prompt=buildWorkerTaskPrompt({project:job.project,task:job.task || '请查看随附图片。'});
        const imagePrompt=makeAgyImagePrompt({workersDir:dir,attachments:job.attachments,attachmentMentions:job.attachmentMentions,task:job.task,signal:controller.signal},prompt);
        return await run({workerId:worker.id,model:worker.model,thinking:worker.thinking,cwd:worker.agyCwd,conversationId:id,
          prompt,imagePrompt,signal:controller.signal,
          onBinding: actual => { if (actual !== id) throw Error('AGY 会话绑定不一致，拒绝切换或新开会话'); }}, emit);
      } finally { release(); }
    }).then(result=>{
      finish(job,controller.signal.aborted?'aborted':result.exitCode===0?'done':'failed',{...observedUsage,...result});
    },error=>finish(job,controller.signal.aborted?'aborted':'failed',{...observedUsage,errorMessage:error.message}))
      .catch(error=>{fault=error;throw error;})
      .finally(()=>{
        clearInterval(beat);
        if (asSteer) followups.delete(job.id);
        else running = null;
        unsettled.delete(job.id);
        pump();
      });
    unsettled.set(job.id,promise);
    // Awaiting the result remains the caller's responsibility; durable write
    // failures must not result in an unhandled process-wide rejection.
    void promise.catch(()=>{});
  }
  function pump() {
    if (closed || fault || !pending.length) return;
    if (!running && !followups.size) {
      const index=pending.findIndex(x=>x.mode==='steer');
      start(pending.splice(Math.max(0,index),1)[0],false);
      return;
    }
    if (!running || !canSteer(worker.id)) return;
    for (let i = 0; i < pending.length;) {
      if (pending[i].mode !== 'steer') { i++; continue; }
      start(pending.splice(i,1)[0],true);
    }
  }
  return {
    submit({ operationId, task, project='talk', mode='message', attachments=[], attachmentMentions=[] }) {
      verifyOwnership();
      if (closed || fault || typeof operationId !== 'string' || !/^[\w.-]{1,120}$/.test(operationId) || typeof task !== 'string' || (!task.trim() && !attachments.length) ||
        !['message','queue','steer'].includes(mode)) throw Error('无效的员工请求或内核已关闭');
      const prior = received.get(operationId);
      if (prior) {
        if (prior.task!==task || prior.requestedMode!==mode || prior.project!==project) throw Error('发送编号已用于其他消息');
        return readJob(prior);
      }
      const job = updateJob(createJob(dir,{kind:'talk',worker:worker.id,cwd:worker.agyCwd,task,project,attachments,attachmentMentions}),
        {operationId,requestedMode:mode,deliveryMode:mode==='steer'?'steer':running?'queue':mode});
      received.set(operationId,job);
      pending.push({job,mode,controller:new AbortController()});
      pump();
      return readJob(job);
    },
    status(operationId) { const j=received.get(operationId); return j ? readJob(j) : null; },
    findByJob(id) { return [...received.values()].find(j=>j.id===id)?.operationId || null; },
    promote(operationId) {
      const item=pending.find(x=>x.job.operationId===operationId);
      if (!item) return false;
      item.mode='steer'; item.job=updateJob(item.job,{deliveryMode:'steer'});
      pump();return true;
    },
    edit(operationId,task) {
      const item=pending.find(x=>x.job.operationId===operationId);
      if (!item || typeof task!=='string' || !task.trim()) return false;
      item.job=updateJob(item.job,{task});
      return true;
    },
    async cancel(operationId) {
      const j=received.get(operationId);
      if (!j || isTerminalJob(readJob(j))) return false;
      const index=pending.findIndex(x=>x.job.id===j.id);
      if (index>=0) {pending.splice(index,1);finish(j,'aborted');return true;}
      // AGY has no standalone cancellation for a steer already sent inside
      // the shared active turn. Don't claim to have unsent it.
      if (followups.has(j.id)) return false;
      if (running?.job.id===j.id) {running.controller.abort();await unsettled.get(j.id);return true;}
      return false;
    },
    async wait(operationId) {
      while (true) {
        if (fault) throw fault;
        const j=this.status(operationId);
        if (!j) return null;
        const task=unsettled.get(j.id);
        if (task) await task;
        else if (isTerminalJob(j)) return j;
        else if (closed) throw Error('内核已关闭，任务尚未完成');
        else await new Promise(r=>setTimeout(r,10));
      }
    },
    close() {
      if (running || followups.size || pending.length) throw Error('试点内核还有在途任务');
      if (closed) return;
      closed=true;
      closeSync(fd);unlinkSync(lock);
    },
  };
}
