'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process');
const {modelKey,codexEfforts}=require('./catalog.cjs');
const fallbackLevels=['low','medium','high'];
function catalog(rows,source){
  const items=[],seen=new Set(),available=new Set();let defaultModel=null;
  for(const m of rows){
    if(!m||m.hidden===true||m.visibility==='hide')continue;
    const id=m.model||m.slug||m.id;if(!modelKey(id)||seen.has(id))continue;seen.add(id);
    const raw=m.supportedReasoningEfforts||m.supported_reasoning_levels||[];
    const levels=new Set(Array.isArray(raw)?raw.map(v=>v?.reasoningEffort||v?.effort):[]);
    const effortLevels=codexEfforts.filter(v=>levels.has(v));
    for(const v of effortLevels)available.add(v);
    const def=m.defaultReasoningEffort||m.default_reasoning_level;
    const label=m.displayName||m.display_name;
    items.push({id,label:typeof label==='string'?label.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,100)||id:id,
      ...(effortLevels.length?{effortLevels}:{}),...(effortLevels.includes(def)?{defaultEffort:def}:{})});
    if(m.isDefault===true||m.is_default===true)defaultModel=id;
  }
  return {items,defaultModel,effortLevels:available.size?codexEfforts.filter(v=>available.has(v)):[...fallbackLevels],allowCustom:true,catalogSource:source};
}
// One local, short-lived stdio client for public metadata. Never connects to an employee server,
// starts a thread/turn, probes account secrets, or enables an HTTP/WebSocket listener.
function readLive(file,cwd,env,{spawnImpl=spawn,timeoutMs=3500,account}={}){
  return new Promise(resolve=>{
    let child,timer,done=false,pending='',bytes=0,id=1,stage='init';const rows=[];
    function end(value=null){if(done)return;done=true;clearTimeout(timer);try{child?.stdin.end();child?.kill();}catch{}resolve(value);}
    function send(m){if(!done)child.stdin.write(JSON.stringify(m)+'\n');}
    function page(cursor=null){stage='list';send({id:++id,method:'model/list',params:{limit:100,includeHidden:false,...(cursor?{cursor}:{})}});}
    try{
      child=spawnImpl(file,[...require('./codex-accounts.cjs').loginArgs(account),'app-server','--listen','stdio://'],{cwd,env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
      timer=setTimeout(()=>end(),timeoutMs);timer.unref?.();
      child.once('error',()=>end());child.once('close',()=>end());child.stdin.on('error',()=>end());child.stderr.resume();
      child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{
        if(done)return;bytes+=Buffer.byteLength(chunk);if(bytes>2*1024*1024)return end();pending+=chunk;
        let index;while(!done&&(index=pending.indexOf('\n'))>=0){
          const line=pending.slice(0,index);pending=pending.slice(index+1);if(!line.trim())continue;
          try{
            const reply=JSON.parse(line);if(reply.id!==id||reply.method)continue;if(reply.error||!reply.result)return end();
            if(stage==='init'){send({method:'initialized'});page();continue;}
            const {data,nextCursor}=reply.result;if(!Array.isArray(data)||data.length>100||rows.length+data.length>400)return end();
            rows.push(...data);if(nextCursor&&id<5&&typeof nextCursor==='string'&&nextCursor.length<=1024)page(nextCursor);
            else end(catalog(rows,'live'));
          }catch{return end();}
        }
      });
      send({id,method:'initialize',params:{clientInfo:{name:'ox_desktop_models',title:'Ox Factory Desktop',version:'1'},capabilities:{experimentalApi:false}}});
    }catch{end();}
  });
}
async function readCatalog(row,cwd,env,home,live=readLive){
  try{const result=await live(row.file,cwd,env,{account:row.account});if(result)return result;}catch{}
  try{
    const f=path.join(row.account?.home||path.join(home,'.codex'),'models_cache.json'),st=await fs.lstat(f);
    if(st.isFile()&&!st.isSymbolicLink()&&st.size<=8*1024*1024){const data=JSON.parse(await fs.readFile(f,'utf8'));if(Array.isArray(data.models))return catalog(data.models,'cache');}
  }catch{}
  return catalog([],'unavailable');
}
function memoize(load,now=Date.now){
  let entry;
  async function get(row){
    if(entry?.file===row.file&&entry.home===row.account?.home&&(entry.pending||now()<entry.until))return entry.promise;
    const e={file:row.file,home:row.account?.home,pending:true};entry=e;
    e.promise=Promise.resolve().then(()=>load(row)).then(v=>{e.pending=false;e.until=now()+(v.catalogSource==='live'?60000:5000);return v;},err=>{if(entry===e)entry=null;throw err;});
    return e.promise;
  }
  get.invalidate=()=>{entry=null;};return get;
}
module.exports={catalog,readLive,readCatalog,memoize};
