'use strict';
const {spawn}=require('node:child_process'),{createInterface}=require('node:readline');
const {cliEnv}=require('./providers.cjs'),{bindingOK,selectedModel}=require('./catalog.cjs');
const {DeskError,fail}=require('./errors.cjs');
// A narrow ACP client: no filesystem, terminal, MCP server or permission approvals.
async function runKimi({row,cwd,nativeId,model,text,onBind,onLaunch,signal,fullAccess=false,spawnImpl=spawn,timeoutMs=fullAccess?20*60*1000:155000}){
  if(nativeId&&!bindingOK('kimi',nativeId))fail('binding');
  if(signal.aborted)fail('interrupted');model=selectedModel(model);
  const proc=spawnImpl(row.file,[...(row.prefix||[]),...(fullAccess?[]:['--plan']),...(model?['--model',model]:[]),'acp'],{cwd,env:cliEnv(),windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
  const exited=new Promise(resolve=>proc.once('close',resolve));
  const pending=new Map();let seq=0,id,collect=false,total=0,answer='',err;
  const lines=createInterface({input:proc.stdout,crlfDelay:Infinity});
  function stop(code){if(!err)err=new DeskError(code);for(const p of pending.values())p.reject(err);pending.clear();if(!proc.killed)proc.kill();}
  const abort=()=>stop('interrupted'), timer=setTimeout(()=>stop('timedOut'),timeoutMs);
  signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  proc.stderr.resume();proc.on('error',()=>stop('cli'));proc.on('close',()=>stop('cli'));proc.stdin.on('error',()=>stop('cli'));
  const write=body=>{if(err)throw err;proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...body})+'\n');};
  const rpc=(method,params)=>new Promise((resolve,reject)=>{const i=++seq;pending.set(i,{resolve,reject});try{write({id:i,method,params});}catch(e){pending.delete(i);reject(e);}});
  proc.stdout.on('data',b=>{if((total+=b.length)>12*1024*1024)stop('limit');});
  lines.on('line',line=>{if(err||!line.trim())return;try{
    const m=JSON.parse(line);if(m.jsonrpc!=='2.0')fail('incompatible');
    if(m.method&&m.id!==undefined){
      if(m.method==='session/request_permission'){
        const opts=Array.isArray(m.params?.options)?m.params.options:[];
        const allow=fullAccess?(opts.find(o=>o?.kind==='allow_always'&&typeof o.optionId==='string')||opts.find(o=>o?.kind==='allow_once'&&typeof o.optionId==='string')):null;
        write({id:m.id,result:{outcome:allow?{outcome:'selected',optionId:allow.optionId}:{outcome:'cancelled'}}});
      }
      else write({id:m.id,error:{code:-32601,message:'Unsupported client capability'}});
    }else if(m.method==='session/update'){
      const u=m.params?.update;
      if(collect&&m.params.sessionId===id&&u?.sessionUpdate==='agent_message_chunk'&&u.content?.type==='text'&&typeof u.content.text==='string'){
        answer+=u.content.text;if(answer.length>120000)fail('limit');}
    }else if(!m.method&&pending.has(m.id)){
      const p=pending.get(m.id);pending.delete(m.id);if(m.error)p.reject(new DeskError(m.error.code===-32000?'login':'cli'));else p.resolve(m.result);
    }
  }catch(e){stop(e instanceof DeskError?e.code:'cli');}});
  try{
    const init=await rpc('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'ox-desktop',version:'1'}});
    if(init?.protocolVersion!==1||!init.agentCapabilities?.loadSession)fail('incompatible');
    const st=await rpc(nativeId?'session/load':'session/new',{cwd,mcpServers:[],...(nativeId?{sessionId:nativeId}:{})});
    id=nativeId||st?.sessionId;
    if(!bindingOK('kimi',id)||(nativeId&&st?.sessionId&&st.sessionId!==nativeId))fail('binding');onBind(id);
    // Global --model selects the user-specified provider alias; never substitute a different model.
    if(model&&st?.models?.currentModelId&&st.models.currentModelId!==model)await rpc('session/set_model',{sessionId:id,modelId:model});
    collect=true;onLaunch?.();
    const ended=await rpc('session/prompt',{sessionId:id,prompt:[{type:'text',text}]});
    if(ended?.stopReason!=='end_turn'||!answer.trim())fail('cli');return answer;
  }finally{clearTimeout(timer);signal.removeEventListener('abort',abort);lines.close();if(!proc.killed)proc.kill();await exited;}
}
module.exports={runKimi};
