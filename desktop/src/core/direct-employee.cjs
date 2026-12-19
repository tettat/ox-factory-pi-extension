'use strict';
const http=require('node:http'),path=require('node:path');
const {plain,norm,workerName}=require('./library.cjs');

// Store only in this desktop profile, not a renderer-selected history directory.
// A route is authoritative for the matched worker(s), even while its service is offline.
class DirectEmployee {
  constructor(profile){this.file=profile&&path.join(profile,'employee-kernel.json');}
  async onboardingReviewer(root){
    let cfg;
    try{if(!this.file||!root)return null;cfg=await plain(path.join(path.dirname(this.file),'employee-onboarding-reviewer.json'),2048);}catch(e){if(e.code==='ENOENT')return null;throw e;}
    if(cfg.version!==1||typeof cfg.root!=='string'||!path.isAbsolute(cfg.root)||!workerName(cfg.reviewer))throw Error('入职审核员配置无效');
    return norm(cfg.root)===norm(root)?cfg.reviewer:null;
  }
  isMulti(route){return route?.version===2;}
  matchesWorker(route,name){
    if(!route)return false;
    if(!name)return true;
    if(route.version===2){
      return route.workers==='*'||(Array.isArray(route.workers)&&route.workers.includes(name));
    }
    return name===route.worker;
  }
  async route(root,name){
    if(!this.file||!root)return null;
    let c;
    try{c=await plain(this.file,16384);}catch(e){if(e.code==='ENOENT')return null;throw e;}
    const validCommon=typeof c?.root==='string'&&path.isAbsolute(c.root)&&
      Number.isSafeInteger(c.port)&&c.port>=1024&&c.port<=65535&&/^[0-9a-f]{64}$/i.test(c.secret||'');
    if(!validCommon)throw Error('独立员工内核配置无效');
    if(c.version===1){
      if(!workerName(c.worker))throw Error('独立员工内核配置无效');
      return norm(c.root)===norm(root)&&(!name||name===c.worker)?c:null;
    }
    if(c.version===2){
      const validWorkers=c.workers==='*'||(Array.isArray(c.workers)&&c.workers.length>0&&c.workers.every(workerName));
      if(!validWorkers)throw Error('独立员工内核配置无效');
      return norm(c.root)===norm(root)&&this.matchesWorker(c,name)?c:null;
    }
    throw Error('独立员工内核配置无效');
  }
  request(route,endpoint,body,opts={}){
    return new Promise((resolve,reject)=>{
      const isBuf=Buffer.isBuffer(body);
      const payload=body===undefined?null:isBuf?body:JSON.stringify(body);
      const contentType=isBuf?(opts.uploadMime||'application/octet-stream'):'application/json';
      const timeoutMs=Number.isFinite(opts.timeoutMs)&&opts.timeoutMs>0?opts.timeoutMs:(isBuf?25000:6000);
      const req=http.request({host:'127.0.0.1',port:route.port,path:endpoint,agent:false,method:payload!==null?'POST':'GET',
        headers:{authorization:'Bearer '+route.secret,...(payload!==null?{'content-type':contentType,'content-length':Buffer.byteLength(payload)}:{})}},r=>{
        let total=0;const chunks=[];
        r.on('data',c=>{if((total+=c.length)>2*1024*1024){r.destroy(Error('response-too-large'));return;}chunks.push(c);});
        r.on('error',reject);r.on('aborted',()=>reject(Error('aborted')));
        r.on('end',()=>{try{resolve({code:r.statusCode,value:JSON.parse(Buffer.concat(chunks))});}catch(e){reject(e);}});
      });
      const timer=setTimeout(()=>req.destroy(Error('timeout')),timeoutMs);
      req.on('close',()=>clearTimeout(timer));req.on('error',reject);req.end(payload||undefined);
    });
  }
}
module.exports={DirectEmployee};
