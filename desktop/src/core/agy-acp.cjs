'use strict';
// Ordinary human chat only. One foreground approval = one native ACP tool request.
// No fs/terminal client capabilities, permanent approval, fallback prompt, or shell launcher.
const {spawn}=require('node:child_process'),path=require('node:path');
const {cliEnv}=require('./providers.cjs'),{bindingOK,selectedModel}=require('./catalog.cjs'),{DeskError,fail}=require('./errors.cjs');
const MAX_FRAME=4*1024*1024;
function classify(message,defaultCode='cli'){
  const s=String(message||'').slice(-5000);
  if(/unauthenticated|authentication required|not logged in|invalid_grant/i.test(s))return 'login';
  if(/resource.exhausted|too many requests|rate.limit|quota exceeded|\b429\b/i.test(s))return 'providerBusy';
  if(/temporar(?:y|ily) unavailable|no capacity|service unavailable|unavailable:|\b503\b/i.test(s))return 'providerBusy';
  if(/deadline.exceeded|timed out|print timeout/i.test(s))return 'timedOut';
  if(/headless mode cannot prompt for[^\r\n]*auto-denied|permission denied by user/i.test(s))return 'toolNotApproved';
  return defaultCode;
}
function commandDetail(c,cwd){
  if(!c||!(c.kind==='execute'||/^(bash|run_command|terminal)$/i.test(c.title||'')))return null;
  const raw=c.rawInput;if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  // Do not approve a seemingly harmless command with unseen environment, prelude or script.
  const reviewed=new Set(['command','CommandLine','command_line','cmd','cwd','Cwd','working_directory','workingDirectory','workdir',
    'description','Description','timeout','timeout_ms','WaitMsBeforeAsync','SafeToAutoRun','safe_to_auto_run']);
  if(Object.keys(raw).some(k=>!reviewed.has(k)))return null;
  const variants=['command','CommandLine','command_line','cmd'].filter(k=>raw[k]!==undefined);
  if(variants.length!==1)return null;
  const clean=s=>typeof s==='string'&&s.trim()&&s.length<=1800&&!/[\x00-\x1F\x7F\u200b-\u200f\u2028-\u202e\u2066-\u2069]/.test(s);
  const command=raw[variants[0]];if(!clean(command))return null;
  const dirs=['cwd','Cwd','working_directory','workingDirectory','workdir'].filter(k=>raw[k]!==undefined);
  if(dirs.length>1)return null;const dir=dirs.length?raw[dirs[0]]:cwd;
  if(!clean(dir)||!path.isAbsolute(dir)||path.relative(path.resolve(cwd),path.resolve(dir)).split(path.sep)[0]==='..'||path.isAbsolute(path.relative(cwd,dir)))return null;
  return {command,cwd:path.resolve(dir)};
}
async function runAgyAcp({row,cwd,nativeId,model,text,images=[],onBind,onLaunch,onUsage,signal,askOnce,spawnImpl=spawn,
  setupMs=30000,idleMs=15*60*1000}){
  if(nativeId&&!bindingOK('agy',nativeId))fail('binding');
  if(signal.aborted)fail('interrupted');model=selectedModel(model);
  const proc=spawnImpl(row.file,[...(row.prefix||[]),'--mode','plan','--sandbox','--disable-slash-commands',...(model?['--model',model]:[]),'acp'],
    {cwd,env:cliEnv(),shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let id=null,seq=0,submitted=false,dead=false,denied=false,permissionOpen=false,seenPermission=0,answer='',tail='',line='',idle;
  const pending=new Map(),calls=new Map(),permIds=new Set();let error;
  const clear=()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(error||new DeskError('interrupted'));}pending.clear();};
  const stop=code=>{if(dead)return;dead=true;error=new DeskError(code);clear();if(!proc.killed)proc.kill();};
  const abort=()=>stop('interrupted'),arm=()=>{clearTimeout(idle);if(submitted&&!dead){idle=setTimeout(()=>stop('timedOut'),idleMs);idle.unref?.();}};
  const write=m=>{if(dead)throw error;proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');};
  const rpc=(method,params,ms=setupMs)=>new Promise((resolve,reject)=>{if(dead){reject(error||new DeskError('interrupted'));return;}const n=++seq;
    const timer=ms?setTimeout(()=>stop('timedOut'),ms):null;pending.set(n,{resolve,reject,timer});try{write({id:n,method,params});}catch{stop('cli');}});
  const deny={outcome:{outcome:'cancelled'}};
  async function permission(m){
    const params=m.params||{},req=params.toolCall||{},tid=req.toolCallId;
    const once=Array.isArray(params.options)&&params.options.find(o=>o?.kind==='allow_once'&&typeof o.optionId==='string'&&o.optionId.length<=160&&o.optionId.length>0);
    const old=typeof tid==='string'?calls.get(tid):null;
    const detail=commandDetail({...old,...req},cwd);
    let result=deny;
    if(submitted&&params.sessionId===id&&!permissionOpen&&seenPermission<12&&typeof askOnce==='function'&&once&&detail&&
       typeof tid==='string'&&tid.length>0&&tid.length<256&&!permIds.has(tid)){
      permissionOpen=true;permIds.add(tid);seenPermission++;
      try{if(await askOnce(detail)===true&&!dead&&!signal.aborted)result={outcome:{outcome:'selected',optionId:once.optionId}};}catch{}
      finally{permissionOpen=false;}
    }
    if(result===deny&&params.sessionId===id)denied=true;
    if(!dead)write({id:m.id,result});
  }
  function frame(s){
    if(dead||!s.trim())return;
    let m;try{m=JSON.parse(s);}catch{stop('cli');return;}if(m?.jsonrpc!=='2.0')return;
    if(m.method&&m.id!=null){if(m.method==='session/request_permission')void permission(m).catch(()=>stop('cli'));
      else write({id:m.id,error:{code:-32601,message:'Unsupported client capability'}});return;}
    if(m.method==='session/update'&&submitted&&m.params?.sessionId===id){
      arm();const u=m.params.update||{};
      if(u.sessionUpdate==='agent_message_chunk'&&u.content?.type==='text'&&typeof u.content.text==='string'){
        if(answer.length+u.content.text.length>120000){stop('limit');return;}answer+=u.content.text;
      }else if(['tool_call','tool_call_update'].includes(u.sessionUpdate)&&typeof u.toolCallId==='string'){
        if(calls.size>=24&&!calls.has(u.toolCallId))calls.delete(calls.keys().next().value);
        // Retain only the minimal fields needed to present the exact command, never tool output.
        const old=calls.get(u.toolCallId)||{},kind=typeof u.kind==='string'?u.kind.slice(0,32):old.kind,title=typeof u.title==='string'?u.title.slice(0,80):old.title;
        const review=commandDetail({kind,title,rawInput:u.rawInput??old.rawInput},cwd);
        calls.set(u.toolCallId,{kind,title,rawInput:review?{command:review.command,cwd:review.cwd}:null});
      }return;
    }
    if(!m.method&&pending.has(m.id)){const p=pending.get(m.id);clearTimeout(p.timer);pending.delete(m.id);
      if(m.error)p.reject(new DeskError(classify(m.error.message,denied?'toolNotApproved':m.error.code===-32601?'incompatible':'cli')));else p.resolve(m.result);}
  }
  proc.stdout.setEncoding('utf8');proc.stderr.setEncoding('utf8');
  proc.stderr.on('data',s=>{tail=(tail+s).slice(-4096);}); // temporary, classified only; never logged or saved
  proc.stdout.on('data',s=>{if(dead)return;try{const chunks=(line+s).split('\n');line=chunks.pop();
    if(line.length>MAX_FRAME)return stop('limit');for(const v of chunks){if(v.length>MAX_FRAME)return stop('limit');frame(v);}}catch{stop('cli');}});
  proc.on('error',()=>stop('cli'));proc.stdin.on('error',()=>stop('cli'));proc.once('close',()=>{if(line&&!dead)try{frame(line);}catch{}stop(classify(tail,denied?'toolNotApproved':'cli'));});
  signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  try{
    const caps=await rpc('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'ox-factory-desktop',version:'1'}});
    if(caps?.protocolVersion!==1)fail('incompatible');
    if(images.length&&caps.agentCapabilities?.promptCapabilities?.image!==true)fail('chatImageUnsupported');
    const mode=!nativeId?'session/new':caps.agentCapabilities?.sessionCapabilities?.resume?'session/resume':caps.agentCapabilities?.loadSession?'session/load':null;
    if(!mode)fail('incompatible');
    const state=await rpc(mode,{cwd,mcpServers:[],...(nativeId?{sessionId:nativeId}:{})});
    id=state?.sessionId??nativeId;if(!bindingOK('agy',id)||nativeId&&id!==nativeId)fail('binding');
    if(state?.modes?.currentModeId&&state.modes.currentModeId!=='plan'){
      if(!state.modes.availableModes?.some(v=>v.id==='plan'))fail('incompatible');
      await rpc('session/set_mode',{sessionId:id,modeId:'plan'});
    }
    if(model&&state?.models?.currentModelId!==model){
      if(!state?.models?.availableModels?.some(v=>v.modelId===model))fail('incompatible');
      const cfg=state.configOptions||[],m=/^(.+)-(low|medium|high|xhigh|max)$/.exec(model);
      if(m&&cfg.some(c=>c.id==='model')&&cfg.some(c=>c.id==='thought_level')){
        let options=cfg;for(const [configId,value] of [['model',m[1]],['thought_level',m[2]]]){
          if(options.find(c=>c.id===configId)?.currentValue!==value){const r=await rpc('session/set_config_option',{sessionId:id,configId,value});options=r?.configOptions||[];}}
        if(options.find(c=>c.id==='model')?.currentValue!==m[1]||options.find(c=>c.id==='thought_level')?.currentValue!==m[2])fail('incompatible');
      }else await rpc('session/set_model',{sessionId:id,modelId:model});
    }
    onBind(id);onLaunch?.();submitted=true;arm();
    const end=await rpc('session/prompt',{sessionId:id,prompt:[{type:'text',text},...images]},0);
    if(!['end_turn','stop'].includes(end?.stopReason)||!answer.trim())fail(denied?'toolNotApproved':end?.stopReason==='max_tokens'?'limit':'cli');
    const u=end.usage;if(Number.isSafeInteger(u?.inputTokens)&&Number.isSafeInteger(u?.outputTokens))onUsage?.({input:u.inputTokens,output:u.outputTokens,cached:u.cachedReadTokens||0});
    return answer;
  }catch(e){const out=e instanceof DeskError?e:new DeskError('cli');if(submitted&&answer.trim())out.partialAnswer=answer;throw out;}
  finally{dead=true;clearTimeout(idle);signal.removeEventListener('abort',abort);clear();tail='';calls.clear();proc.stdin.end();if(!proc.killed)proc.kill();}
}
module.exports={runAgyAcp,classify,commandDetail};
