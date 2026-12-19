'use strict';
const {keys,fail,integer}=require('./errors.cjs');
const {WindowReader,eligible}=require('../service/usage-window.cjs');
const number=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const view=r=>({input:number(r?.inputTokens),output:number(r?.outputTokens),cached:number(r?.cachedInputTokens),total:number(r?.totalTokens)});
function record(db,op,u){
  const input=number(u?.input),output=number(u?.output),cached=number(u?.cached);
  if(input===null||output===null||number(input+output)===null||cached!==null&&cached>input)return false;
  db.prepare('INSERT OR REPLACE INTO native_usage VALUES(?,?,?,?,?)').run(op,input,output,cached,input+output);return true;
}
function local(d){const pad=n=>String(n).padStart(2,'0');return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');}
function range(date){
  if(typeof date!=='string'||!/^(19|20)\d\d-\d\d-\d\d$/.test(date))fail('invalid');const [y,m,d]=date.split('-').map(Number),start=new Date(y,m-1,d),end=new Date(y,m-1,d+1);
  if(local(start)!==date)fail('invalid');return [+start,+end];
}
function native(db,start,end){
  // Pre-feature plain sessions are countable; old branch snapshots are not execution. New sends have explicit witnesses.
  const r=db.prepare("SELECT count(*) AS totalTurns,count(u.op) AS measuredTurns,sum(u.input) AS input,sum(u.output) AS output,sum(u.cached) AS cached,count(u.cached) AS cachedTurns,sum(u.total) AS total FROM turns t JOIN sessions s ON s.id=t.session_id LEFT JOIN desktop_attempts a ON a.op=t.op LEFT JOIN native_usage u ON u.op=t.op WHERE (a.op IS NOT NULL OR s.context IS NULL) AND t.created_at>=? AND t.created_at<?").get(start,end);
  return {available:true,totals:{input:number(r.input),output:number(r.output),cached:r.cachedTurns===r.measuredTurns?number(r.cached):null,total:number(r.total)},measuredTurns:r.measuredTurns,totalTurns:r.totalTurns};
}
const {createHash}=require('node:crypto');
// One immutable report revision backs both the preview in usage.read and every following page.
function workerPage(r,limit,cursor){
  const snapshot=createHash('sha256').update(r.k+':'+r.at).digest('hex').slice(0,24);
  let offset=0;if(cursor!=null){const m=/^([a-f0-9]{24})\.([1-9]\d{0,3})$/.exec(cursor);if(!m)fail('invalid');if(m[1]!==snapshot)fail('conflict');offset=Number(m[2]);}
  const all=r.data?.workers||[];if(offset>all.length)fail('invalid');const items=all.slice(offset,offset+limit),n=offset+items.length;
  return {items,next:n<all.length?snapshot+'.'+n:null,count:all.length};
}
class Usage{
  constructor(rt,lib,bridge,{changed=()=>{},budget=260}={}){
    this.db=rt.store.db;this.lib=lib;this.bridge=bridge;this.changed=changed;this.budget=budget;
    this.cache=new Map();this.jobs=[];this.running=0;this.closed=false;this.reader=new WindowReader();
    try{this.db.exec('CREATE TABLE IF NOT EXISTS desktop_usage_cache(key TEXT PRIMARY KEY,at INTEGER NOT NULL,payload TEXT NOT NULL)');}catch{/* optional for read-only diagnostics */}
  }
  entry(root,kind,id,direct=false){
    const k=createHash('sha256').update(JSON.stringify([root,direct?'local-v1:'+kind:kind,id])).digest('hex');
    if(!this.cache.has(k)){
      const e={k,direct,data:null,at:0,retry:0,failure:false,flight:null,sub:new Map()};
      try{const v=this.db.prepare('SELECT at,payload FROM desktop_usage_cache WHERE key=? AND at>?').get(k,Date.now()-86400000);if(v){e.data=JSON.parse(v.payload);e.at=v.at;}}catch{}
      if(this.cache.size>=48){for(const [key,v] of this.cache){if(!v.flight){this.cache.delete(key);break;}}}
      this.cache.set(k,e);
    }return this.cache.get(k);
  }
  start(e,root,date,days,kind){
    const now=Date.now();if(!e.flight&&(now<e.at+60000||now<e.retry))return;
    if(!e.flight&&this.jobs.length>=8){e.retry=now+3000;e.failure=true;return;}
    e.sub.set(JSON.stringify([date,days]),{date,days});if(e.flight)return;
    let done;e.flight=new Promise(r=>{done=r;});
    this.jobs.push(async()=>{
      try{if(this.closed||root!==this.lib.root)throw Error('unverified source');
        let r;
        if(e.direct){
          const window=await this.reader.read(root,date,days,local(new Date()));
          if(!await eligible(this.bridge.direct,root))throw Error('source changed');
          r={code:200,value:window[kind]};
        }else{
          if(!await this.bridge.verified(root))throw Error('unverified source');
          r=await this.bridge.request(kind==='report'?'/api/tokens?date='+date:'/api/tokens/trend?days='+days,undefined,65000);
        }
        if(r.code!==200)throw Error('unavailable');let data;
        if(kind==='report'){if(!r.value?.totals||!Array.isArray(r.value.workers))throw Error('invalid');
          data={totals:view(r.value.totals),workers:r.value.workers.slice(0,1000).map(w=>({name:String(w?.worker||'').slice(0,100),...view(w?.source==='none'?null:w?.reported)}))};}
        else{if(!Array.isArray(r.value?.days))throw Error('invalid');data=r.value.days.slice(-days).filter(d=>typeof d?.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d.date)).map(d=>({date:d.date,...view(d)}));}
        if(this.closed||root!==this.lib.root)throw Error('source changed');
        e.data=data;e.at=Date.now();e.retry=0;e.failure=false;
        try{this.db.prepare('INSERT OR REPLACE INTO desktop_usage_cache VALUES(?,?,?)').run(e.k,e.at,JSON.stringify(data));
          this.db.exec('DELETE FROM desktop_usage_cache WHERE key NOT IN (SELECT key FROM desktop_usage_cache ORDER BY at DESC LIMIT 24)');}catch{}
      }catch{e.failure=true;e.retry=Date.now()+8000;}
      finally{e.flight=null;done();const listeners=[...e.sub.values()];e.sub.clear();
        if(!this.closed&&this.lib.root===root)for(const input of listeners)this.changed({type:'usage.changed',...input});}
    });this.pump();
  }
  pump(){while(!this.closed&&this.running<2&&this.jobs.length){const f=this.jobs.shift();this.running++;void f().finally(()=>{this.running--;this.pump();});}}
  async read(i={}){
    keys(i,['date','days','workerLimit']);const date=i.date===undefined?local(new Date()):i.date,days=i.days===undefined?7:i.days;if(!integer(days,1,30)||i.workerLimit!==undefined&&!integer(i.workerLimit,1,100))fail('invalid');
    const [start,end]=range(date),desktop=native(this.db,start,end);await this.lib.init();const root=this.lib.root;
    const blank={available:false,reportState:'unavailable',trendState:'unavailable',updating:false,totals:view(null),workers:[],trend:[]};
    if(!root||this.closed)return {date,unit:'tokens',factory:blank,desktop};
    const direct=await eligible(this.bridge.direct,root);
    const r=this.entry(root,'report',date,direct),t=this.entry(root,'trend',[local(new Date()),days],direct);
    this.start(r,root,date,days,'report');this.start(t,root,date,days,'trend');
    // Fast readers still return in a single round trip. Slow scans complete on their own and notify the visible tab.
    if(!r.data&&!t.data&&(r.flight||t.flight)){let timer;try{await Promise.race([Promise.all([r.flight,t.flight]),new Promise(ok=>{timer=setTimeout(ok,this.budget);})]);}finally{clearTimeout(timer);}}
    if(root!==this.lib.root)return {date,unit:'tokens',factory:blank,desktop};
    const state=e=>e.data?(e.flight||e.failure?'stale':'ready'):(e.flight?'loading':'unavailable');
    const page=i.workerLimit===undefined?null:workerPage(r,i.workerLimit);
    return {date,unit:'tokens',desktop,factory:{available:!!(r.data||t.data),reportState:state(r),trendState:state(t),updating:!!(r.flight||t.flight),
      reportAt:r.at||null,trendAt:t.at||null,totals:r.data?.totals||view(null),workers:page?.items??r.data?.workers??[],trend:t.data||[],
      ...(page?{workersCount:page.count,workersNext:page.next}:{})}};
  }
  close(){this.closed=true;this.jobs.length=0;this.reader.close();}
  async workers(i={}){
    keys(i,['date','limit','cursor']);const date=i.date===undefined?local(new Date()):i.date,limit=i.limit===undefined?25:i.limit;
    range(date);if(!integer(limit,1,100)||i.cursor!=null&&(typeof i.cursor!=='string'||i.cursor.length>80))fail('invalid');
    await this.lib.init();const root=this.lib.root;if(!root||this.closed)return {date,unit:'tokens',state:'unavailable',items:[],next:null,count:0};
    const r=this.entry(root,'report',date,await eligible(this.bridge.direct,root));this.start(r,root,date,7,'report');
    if(!r.data)return {date,unit:'tokens',state:r.flight?'loading':'unavailable',items:[],next:null,count:0};
    return {date,unit:'tokens',state:r.flight||r.failure?'stale':'ready',...workerPage(r,limit,i.cursor)};
  }
}
module.exports={Usage,record,native,range,local};
