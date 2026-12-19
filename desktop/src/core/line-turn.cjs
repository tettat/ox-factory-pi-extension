'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto'),{spawn}=require('node:child_process');
const {createInterface}=require('node:readline'),{cliEnv}=require('./providers.cjs');
const {DeskError,fail}=require('./errors.cjs'),{bindingOK,selectedModel}=require('./catalog.cjs');
// ZCode's print API accepts only -p <text>. For its Node distribution, feed argv privately via stdin,
// then load the operator-selected official CLI as the Node main. Never put a user's prompt on OS argv.
const NODE_ARGV_MAIN="const fs=require('node:fs');const a=JSON.parse(fs.readFileSync(0,'utf8'));process.argv=[process.execPath,...a];require('node:module').runMain();";
const DISALLOW='Bash,Edit,Write,MultiEdit,ApplyPatch,Read,Glob,Grep,Agent,Task,WebFetch,WebSearch,NodeREPL,BrowserUse,ComputerUse,CreateWorkflow,RunWorkflow,EvalWorkflowSnippet,CronCreate,CronDelete,Skill,ExitPlanMode';
async function prepare(o){
  const {row,cwd,nativeId,text,fullAccess=false}=o, model=selectedModel(o.model), prefix=row.prefix||[],id=row.id;
  let args,stdin=text,expected=nativeId,env=cliEnv();
  if(nativeId&&!bindingOK(id,nativeId))fail('binding');
  if(id==='claude'){
    expected ||= randomUUID();
    const images=o.images||[];
    if(images.length)stdin=JSON.stringify({type:'user',session_id:expected,parent_tool_use_id:null,message:{role:'user',content:[...images.map(v=>({type:'image',source:{type:'base64',media_type:v.mimeType,data:v.data}})),{type:'text',text}]}})+'\n';
    args=fullAccess
      ? ['-p','--verbose','--output-format','stream-json','--input-format',images.length?'stream-json':'text',
        '--disable-slash-commands','--permission-mode','bypassPermissions',
        ...(model?['--model',model]:[]),nativeId?'--resume':'--session-id',expected]
      : ['-p','--verbose','--output-format','stream-json','--input-format',images.length?'stream-json':'text','--tools','','--strict-mcp-config',
        '--disable-slash-commands','--setting-sources','user','--settings','{"disableAllHooks":true}','--permission-mode','dontAsk',
        ...(model?['--model',model]:[]),nativeId?'--resume':'--session-id',expected];
  }else if(id==='pi'){
    const sd=path.join(cwd,'pi-sessions');await fs.mkdir(sd,{recursive:true,mode:0o700});
    expected ||= randomUUID();
    let resume;
    if(nativeId){
      const files=(await fs.readdir(sd,{withFileTypes:true})).filter(d=>d.isFile() && d.name.endsWith('_'+nativeId+'.jsonl'));
      if(files.length!==1)fail('binding'); resume=path.join(sd,files[0].name);
      const h=await fs.open(resume,'r');try{const b=Buffer.alloc(8192),{bytesRead}=await h.read(b,0,b.length,0);const header=JSON.parse(b.toString('utf8',0,bytesRead).split('\n')[0]);if(header.type!=='session'||header.id!==nativeId)fail('binding');}catch{fail('binding');}finally{await h.close();}
    }
    args=fullAccess
      ? ['--mode','json','--print','--approve',
        '--session-dir',sd,...(resume?['--session',resume]:['--session-id',expected]),...(model?['--model',model]:[])]
      : ['--mode','json','--print','--no-tools','--no-extensions','--no-skills','--no-prompt-templates','--no-themes','--no-context-files','--no-approve',
        '--session-dir',sd,...(resume?['--session',resume]:['--session-id',expected]),...(model?['--model',model]:[])];
  }else if(id==='agy'){
    args=fullAccess
      ? ['--input-format','stream-json','--output-format','stream-json','--disable-slash-commands','--dangerously-skip-permissions','--print-timeout','0',
        ...(model?['--model',model]:[]),...(nativeId?['--conversation',nativeId]:[])]
      : ['--input-format','stream-json','--output-format','stream-json','--disable-slash-commands','--mode','plan','--sandbox','--print-timeout','0',
        ...(model?['--model',model]:[]),...(nativeId?['--conversation',nativeId]:[])];
    stdin=JSON.stringify({event:'user',message:{content:text}})+'\n';
  }else if(id==='zcode'){
    const storage=path.join(cwd,'zcode');await fs.mkdir(storage,{recursive:true,mode:0o700});
    const profile=model?row.profiles?.find(m=>m.id===model):row.profiles?.[0];
    if(model&&!profile)fail('incompatible');
    env={...env,ZCODE_ENV:'production',ZCODE_DATA_BASE_DIR:path.join(storage,'data'),ZCODE_STORAGE_DIR:storage,ZCODE_SESSION_DB_PATH:path.join(storage,'db.sqlite')};
    if(profile){
      // Vendor cache refreshes may write the builtin config. Use the bundled template as SOURCE,
      // not the legacy factory's active cache file as refresh destination.
      env.ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE=profile.builtin;
      env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE=profile.personal;
    }
    args=fullAccess
      ? ['--mode','yolo','--output-format','stream-json',...(nativeId?['--resume',nativeId]:[]),'-p',text]
      : ['--mode','plan','--output-format','stream-json','--disallowed-tools',DISALLOW,...(nativeId?['--resume',nativeId]:[]),'-p',text];
    if(prefix.length===1){stdin=JSON.stringify([...prefix,...args]);return {args:['-e',NODE_ARGV_MAIN],stdin,expected,env};}
    // Native binary currently accepts prompt only on argv; never expose a user's conversation on OS argv.
    fail('incompatible');
  }else fail('unsupported');
  return {args:[...prefix,...args],stdin,expected,env};
}
function parser(id,expected,onBind,onUsage){
  let bound=null,done=false,answer='',fragments='',piEnded=false,agyNewStep=null;
  function bind(value){
    if(!bindingOK(id,value)||(expected&&value!==expected)||(bound&&bound!==value))fail('binding');
    if(!bound){onBind(value);bound=value;}
  }
  function read(m){
    if(id==='claude'){
      if(m.type==='system'&&m.subtype==='init')bind(m.session_id);
      if(m.type==='result'){bind(m.session_id);if(m.is_error||m.subtype!=='success')fail('cli');answer=m.result;done=true;
        const u=m.usage;if(u&&Number.isSafeInteger(u.input_tokens)&&[u.cache_read_input_tokens??0,u.cache_creation_input_tokens??0].every(n=>Number.isSafeInteger(n)&&n>=0)){
          onUsage?.({input:u.input_tokens+(u.cache_read_input_tokens||0)+(u.cache_creation_input_tokens||0),output:u.output_tokens,cached:u.cache_read_input_tokens});
        }}
    }else if(id==='pi'){
      if(m.type==='session')bind(m.id);
      if(m.type==='message_end'&&m.message?.role==='assistant'){
        if(['error','aborted'].includes(m.message.stopReason))fail('cli');
        answer=(m.message.content||[]).filter(p=>p.type==='text').map(p=>p.text).join('\n');
      }
      if(m.type==='agent_end'){piEnded=true;done=Boolean(answer);}
    }else if(id==='agy'){
      if(m.event==='init')bind(m.conversation_id);
      const st=m.step_update;
      if(m.event==='step_update'&&st&&bound&&st.conversation_id===bound){
        if(st.step_type==='user_input'&&Number.isSafeInteger(st.step_index)){agyNewStep=st.step_index;fragments='';}
        if(st.step_type==='agent_response'&&typeof st.text_delta==='string'&&(!expected||agyNewStep!==null&&st.step_index>=agyNewStep))fragments+=st.text_delta;
      }
      if(m.event==='result'){if(m.result?.status!=='SUCCESS')fail(require('./agy-acp.cjs').classify(m.result?.error));bind(m.result.conversation_id);answer=m.result.response||fragments;done=true;}
    }else if(id==='zcode'){
      if(!bound && m.sessionId && ['session.created','session.resumed','turn.started','result'].includes(m.type))bind(m.sessionId);
      if(m.sessionId && bound && m.sessionId!==bound){if(m.type==='result')fail('binding');return;}
      if(m.type==='model.streaming'&&m.payload?.kind==='text_delta')fragments+=m.payload.delta||'';
      if(m.type==='turn.failed')fail('cli');
      if(m.type==='result'){bind(m.sessionId);if(['failed','error','cancelled'].includes(m.projection?.status))fail('cli');answer=m.response||fragments;done=true;}
    }
    if(fragments.length>160000)fail('limit');
  }
  return {read,finish(){if(!done||!bound||typeof answer!=='string'||!answer.trim()||(id==='pi'&&!piEnded))fail('cli');if(answer.length>120000)fail('limit');return answer;}};
}
async function runLine(o){
  const {row,signal,onBind,cwd,fullAccess=false,spawnImpl=spawn,timeoutMs=(row.id==='agy'||fullAccess)?20*60*1000:155000}=o;
  const maxBytes=fullAccess?32*1024*1024:12*1024*1024;
  const setup=await prepare(o);if(signal.aborted)fail('interrupted');o.onLaunch?.();
  return new Promise((resolve,reject)=>{
    const proc=spawnImpl(row.file,setup.args,{cwd,env:setup.env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
    const p=parser(row.id,setup.expected,onBind,o.onUsage);let err,bytes=0,stderr='';
    const stop=code=>{err ||= new DeskError(code);proc.kill();};
    const abort=()=>stop('interrupted'),timer=setTimeout(()=>stop('timedOut'),timeoutMs);
    signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
    if(row.id==='agy')proc.stderr.on('data',b=>{stderr=(stderr+b.toString()).slice(-4096);});else proc.stderr.resume();
    proc.on('error',()=>{err ||= new DeskError('cli');});proc.stdin.on('error',()=>{err ||= new DeskError('cli');});
    proc.stdout.on('data',chunk=>{if((bytes+=chunk.length)>maxBytes)stop('limit');});
    const lines=createInterface({input:proc.stdout,crlfDelay:Infinity});
    lines.on('line',s=>{if(!err&&s.trim())try{const m=JSON.parse(s);p.read(m);if(row.id==='agy'&&['init','step_update','result'].includes(m?.event))timer.refresh();}catch(e){stop(e instanceof DeskError?e.code:'cli');}});
    proc.once('close',code=>{clearTimeout(timer);signal.removeEventListener('abort',abort);lines.close();
      try{if(err)throw err;if(code!==0)fail('cli');resolve(p.finish());}catch(e){reject(row.id==='agy'&&e?.code==='cli'?new DeskError(require('./agy-acp.cjs').classify(stderr)):e);}finally{stderr='';}});
    proc.stdin.end(setup.stdin);
  });
}
module.exports={runLine,prepare,parser};
