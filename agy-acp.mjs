import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { getAgyCommand, normalizeAgyUsage } from './agy-backend.mjs';
import { validAgyConversation } from './agy-resume.mjs';

const active = new Map();
const OK = new Set(['end_turn', 'stop']);
const textPrompt = text => [{type:'text',text:String(text)}];
function matches(turn,executionId) {
  return Boolean(turn?.ready && turn.executionId===executionId);
}
export const canSteerAgyAcp = (workerId,executionId) => matches(active.get(workerId),executionId);

export function steerAgyAcp(workerId, text, onSent, imagePrompt, executionId) {
  const turn = active.get(workerId);
  if (!matches(turn,executionId)) throw Error('AGY 当前轮已结束或尚未就绪，插话未发送');
  return turn.steer(text,onSent,imagePrompt);
}

export async function runAgyAcp({workerId,executionId,model,thinking,cwd,conversationId,prompt,imagePrompt,signal,spawnImpl=spawn,onBinding}, emit=()=>{}) {
  const args=['acp','--dangerously-skip-permissions'];
  const pending=new Map(), followups=new Set();
  let proc,lines,seq=0,sessionId,submitted=false,closed=false,output='',stderr='',errorMessage='',turn,alreadyActive=false;
  let usedImages=Boolean(imagePrompt), negotiating=false;
  // ACP reports an inclusive total, unlike AGY print mode. Reconstruct from
  // components rather than passing that total to the print-mode normalizer.
  const usage={input_tokens:0,output_tokens:0,cache_read_tokens:0,thinking_tokens:0};
  let cacheWriteTokens=0;
  function addUsage(u) {
    if (!Number.isSafeInteger(u?.inputTokens)) return;
    for (const [key,prop] of Object.entries({input_tokens:'inputTokens',output_tokens:'outputTokens',cache_read_tokens:'cachedReadTokens',thinking_tokens:'thoughtTokens'})) {
      if(Number.isSafeInteger(u[prop])&&u[prop]>=0)usage[key]+=u[prop];
    }
    if(Number.isSafeInteger(u.cachedWriteTokens)&&u.cachedWriteTokens>=0)cacheWriteTokens+=u.cachedWriteTokens;
    emit({type:'usage',...normalizeAgyUsage(usage),cacheWriteTokens,model,tokenUsageSchema:'agy-exclusive-v1'});
  }
  function send(message){proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');}
  function request(method,params,ms=0,onSent) {
    if(closed)return Promise.reject(Error('AGY ACP 已断开'));
    return new Promise((resolve,reject)=>{
      const id=++seq;
      const timer=ms?setTimeout(()=>{pending.delete(id);reject(Error(`AGY ACP ${method} 未响应`));},ms):null;
      pending.set(id,{resolve,reject,timer,method,withImage:method==='session/prompt'&&params.prompt.some(b=>b.type==='image')});
      try {send({id,method,params});}
      catch(e){pending.delete(id);clearTimeout(timer);reject(e);return;}
      // Track the write even if a fast peer already answered. Actual acceptance
      // still requires the RPC result; a failed/uncertain write is never replayed.
      if(onSent) {
        try { onSent(); } catch(e) { console.warn('[agy-steer-log]',e.message); }
      }
    });
  }
  function disconnect(message) {
    if(closed)return;
    closed=true;
    if(turn)turn.ready=false;
    for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error(message));}
    pending.clear();
  }
  function abort(){
    if(submitted&&!closed)try{send({method:'session/cancel',params:{sessionId}});}catch{}
    disconnect('AGY 已停止');
  }
  try {
    if(signal?.aborted)throw Error('AGY 已停止');
    if(active.has(workerId)){alreadyActive=true;throw Error('此员工已有运行中的 ACP 会话');}
    proc=spawnImpl(getAgyCommand(),args,{cwd,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
    proc.on('error',e=>disconnect(e.message));
    proc.on('close',code=>disconnect(`AGY ACP 进程退出（${code??'无退出码'}）`));
    proc.stdin.on('error',e=>disconnect(e.message));
    proc.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-16000);});
    signal?.addEventListener('abort',abort,{once:true});
    lines=createInterface({input:proc.stdout,crlfDelay:Infinity});
    const openTools=new Set();
    lines.on('line',line=>{
      if(closed||!line.trim())return;
      try {
        if(line.length>8*1024*1024)throw Error('AGY ACP 消息过大');
        const msg=JSON.parse(line);
        if(!msg.method&&pending.has(msg.id)){
          const p=pending.get(msg.id);pending.delete(msg.id);clearTimeout(p.timer);
          if(msg.error)p.reject(Error(p.withImage?'AGY 拒绝了本轮图片输入，未改成纯文字重发':String(msg.error.message||'AGY ACP RPC 失败')));
          else p.resolve(msg.result);
          return;
        }
        if(msg.method && msg.id!=null){
          if(msg.method==='session/request_permission')send({id:msg.id,result:{outcome:{outcome:'cancelled'}}});
          else send({id:msg.id,error:{code:-32601,message:'Client method not supported'}});
          return;
        }
        if(!submitted||msg.method!=='session/update'||msg.params?.sessionId!==sessionId)return;
        const u=msg.params.update||{};
        const text=u.content?.type==='text'?String(u.content.text||''):'';
        if(u.sessionUpdate==='agent_message_chunk'&&text){output+=text;emit({type:'text',text});}
        if(u.sessionUpdate==='agent_thought_chunk'&&text)emit({type:'thinking',text});
        if(u.sessionUpdate==='tool_call'||u.sessionUpdate==='tool_call_update'){
          const name=u.name||'agy:tool';
          if(u.status==='in_progress'&&!openTools.has(u.toolCallId)){openTools.add(u.toolCallId);emit({type:'tool_start',name,args:{}});}
          if(['completed','failed'].includes(u.status)){openTools.delete(u.toolCallId);emit({type:'tool_end',name,isError:u.status==='failed'});}
        }
      }catch(e){disconnect(usedImages?'AGY 图片会话的 ACP 响应无效':e.message);}
    });
    const init=await request('initialize',{protocolVersion:1,clientCapabilities:{}},25000);
    if(init?.protocolVersion!==1)throw Error('不支持此 AGY ACP 协议版本');
    const vision=init?.agentCapabilities?.promptCapabilities?.image===true;
    if(imagePrompt&&!vision)throw Error('本机 AGY 未声明图片输入能力，请更新 AGY CLI；本轮未发送');
    let initial=imagePrompt?await imagePrompt():textPrompt(prompt);
    if(closed||signal?.aborted)throw Error('AGY 已停止，本轮未发送');
    const params={cwd,mcpServers:[],...(conversationId?{sessionId:conversationId}:{})};
    negotiating=true;
    const state=await request(conversationId?'session/resume':'session/new',params,25000);
    sessionId=state?.sessionId??conversationId;
    if(!validAgyConversation(sessionId)||(conversationId&&sessionId!==conversationId))throw Error('AGY ACP 未确认原会话');
    const base=model.replace(/-(low|medium|high|xhigh|max)$/,'');
    if(!state.models?.availableModels?.some(entry=>entry.modelId===model))throw Error('ACP 未列出指定模型');
    let config=state.configOptions||[];
    for(const [configId,value] of [['model',base],['thought_level',thinking]]){
      if(config.find(c=>c.id===configId)?.currentValue===value)continue;
      const result=await request('session/set_config_option',{sessionId,configId,value},15000);
      config=result?.configOptions||[];
      if(config.find(c=>c.id===configId)?.currentValue!==value)throw Error('ACP 未确认指定模型档位');
    }
    if(config.find(c=>c.id==='model')?.currentValue!==base||config.find(c=>c.id==='thought_level')?.currentValue!==thinking)throw Error('ACP 模型与档位组合不匹配');
    if(signal?.aborted)throw Error('AGY 已停止');
    // Boundary: after this point, never replay via another transport.
    submitted=true;
    onBinding(sessionId);
    // Serialize only preparation/submission, never the completion of a steer.
    // Pin the original turn before async image decoding; do not hop sessions.
    let sendTail;
    turn={ready:true,executionId,steer(text,onSent,makeImages){
      if(makeImages&&!vision)throw Error('当前 AGY 会话不支持图片插话，未发送');
      if(makeImages)usedImages=true;
      // Preserve immediate submission for ordinary text-only steers. Only a
      // pending image conversion holds later writes behind it.
      const receipt=!makeImages&&!sendTail ? request('session/prompt',{sessionId,prompt:textPrompt(text)},0,onSent) : new Promise((resolve,reject)=>{
        const current=(sendTail||Promise.resolve()).then(async()=>{
          try {
            const blocks=makeImages?await makeImages():textPrompt(text);
            if(closed||signal?.aborted||!turn.ready||active.get(workerId)!==turn||
                ![...pending.values()].some(p=>p.method==='session/prompt'))throw Error('原 AGY 会话已结束，插话未发送');
            resolve(request('session/prompt',{sessionId,prompt:blocks},0,onSent));
          } catch(e){reject(e);}
        });
        sendTail=current;void current.then(()=>{if(sendTail===current)sendTail=undefined;});
      });
      const result=receipt.then(r=>{
        addUsage(r?.usage);
        if(!OK.has(r?.stopReason))throw Error(`AGY 未确认插话完成：${r?.stopReason||'无结果'}`);
        return `Steer accepted for active AGY session ${sessionId}`;
      });
      const tracked=result.then(()=>{},()=>{});
      followups.add(tracked);
      void tracked.then(()=>followups.delete(tracked));
      return result;
    }};
    active.set(workerId,turn);
    const first=request('session/prompt',{sessionId,prompt:initial}); initial=undefined;
    emit({type:'agy_acp_ready',sessionId});
    try {
      const result=await first;
      addUsage(result?.usage);
      if(!OK.has(result?.stopReason))errorMessage=`AGY ACP 提前结束：${result?.stopReason||'无结果'}`;
      if(errorMessage)turn.ready=false;
      // The first prompt may return while an accepted steer is still running.
      // Keep accepting messages in that same session and drain new waves too.
      while(followups.size) await Promise.all([...followups]);
    }finally{turn.ready=false;}
    if(!output.trim()&&!errorMessage)errorMessage='AGY ACP 已结束但没有回答正文';
  }catch(e){errorMessage=e.message;}
  finally {
    if(active.get(workerId)===turn)active.delete(workerId);
    signal?.removeEventListener('abort',abort);
    disconnect('AGY ACP 已关闭');
    lines?.close();
    proc?.kill();
  }
  const stopReason=signal?.aborted?'aborted':errorMessage?'error':'stop';
  const totals={...normalizeAgyUsage(usage),cacheWriteTokens};
  return {exitCode:stopReason==='stop'?0:1,stopReason,model,output,stderr:usedImages?'':stderr,errorMessage,turns:submitted?1:0,
    agyConversationId:submitted?sessionId:undefined,safeToFallback:!(executionId&&negotiating)&&!imagePrompt&&!submitted&&!alreadyActive&&!signal?.aborted,...totals};
}
