'use strict';
const {Worker}=require('node:worker_threads');
const path=require('node:path');
const {plain,sourceAt,norm}=require('../core/library.cjs');
const {keys,fail}=require('../core/errors.cjs');
const {DirectEmployee}=require('../core/direct-employee.cjs');
const workerFile=path.basename(path.resolve(__dirname,'../..'))==='app.asar'?
  path.resolve(__dirname,'../../../factory-tools/usage/window-reader.mjs'):
  path.resolve(__dirname,'../../usage/window-reader.mjs');

async function eligible(direct,root){
  if(!direct||!root)return false;
  const route=await direct.route(root);
  if(!route)return false;
  // A route scoped to one employee cannot authorize a whole-factory ledger.
  if(route.version!==2||route.workers!=='*'||!route.workersDir||norm(route.workersDir)!==norm(root)||norm(route.root)!==norm(root))return false;
  return norm(await sourceAt(root))===norm(root);
}
class WindowReader{
  constructor(){this.queue=new Map();this.serial=0;}
  read(root,date,days,end){
    if(this.root!==root)this.close();
    if(!this.worker){
      this.root=root;
      const w=this.worker=new Worker(workerFile,{workerData:{desktopUsage:true,root},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:256}});
      w.on('error',()=>{if(this.worker===w)this.close();});
      w.on('exit',()=>{if(this.worker===w)this.close();});
      w.on('message',m=>{
        if(this.worker!==w||!this.queue.has(m.id))return;
        const req=this.queue.get(m.id);
        this.queue.delete(m.id);clearTimeout(req.timer);
        if(m.failed)req.reject(Error('ledger unavailable'));else req.resolve(m.value);
        if(!this.queue.size){
          this.idle=setTimeout(()=>this.close(),75000);this.idle.unref?.();w.unref();
        }
      });
    }
    clearTimeout(this.idle);
    const key=JSON.stringify([date,days,end]);
    for(const req of this.queue.values())if(req.key===key)return req.promise;
    const id=++this.serial,req={key};
    req.promise=new Promise((resolve,reject)=>{req.resolve=resolve;req.reject=reject;});
    this.queue.set(id,req);this.worker.ref();
    req.timer=setTimeout(()=>this.close(),60000);req.timer.unref?.();
    this.worker.postMessage({id,date,days,end});
    return req.promise;
  }
  close(){
    const w=this.worker;this.worker=null;clearTimeout(this.idle);
    for(const req of this.queue.values()){clearTimeout(req.timer);req.reject(Error('ledger closed'));}
    this.queue.clear();if(w)void w.terminate().catch(()=>{});
  }
}
// The old authenticated .3-.10 process cannot be hot patched. Intercept just
// these two read-only UI tools and use the same native counters/cache. Never
// open another runtime or accept a path, query, or API URL from the UI.
function legacyUsage({dir,legacyConnected,changed}){
  let usage,root;
  const direct=new DirectEmployee(dir);
  const access=(fn,write)=>require('./account-transfer-routes.cjs').legacyDb(dir,legacyConnected,fn,write);
  const db={
    exec:q=>access(c=>c.exec(q),true),
    prepare:q=>({get:(...a)=>access(c=>c.prepare(q).get(...a),false),run:(...a)=>access(c=>c.prepare(q).run(...a),true)})
  };
  const close=()=>{usage?.close();usage=null;};
  const call=async(envelope,fallback)=>{
    keys(envelope,['name','input']);
    const {name,input={}}=envelope;
    if(!['usage.read','usage.workers'].includes(name)||!legacyConnected())return fallback();
    let current;
    try{current=await sourceAt((await plain(path.join(dir,'factory-source.json'),8192)).root);}
    catch{close();return fallback();}
    if(!await eligible(direct,current)){close();return fallback();}
    if(!usage||root!==current){
      close();root=current;
      const {Usage}=require('../core/usage.cjs');
      usage=new Usage({store:{db}},{init:async()=>{},root},{direct,verified:async()=>false},{changed});
    }
    if(!legacyConnected())fail('desktopCoreUnavailable');
    return name==='usage.read'?usage.read(input):usage.workers(input);
  };
  return {call,close};
}
module.exports={WindowReader,eligible,legacyUsage};
