'use strict';
const http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path'),{execFile}=require('node:child_process');
const {fail,keys,uuid}=require('./errors.cjs'),{norm,plain,workerName,digest}=require('./library.cjs');
// Never choose a server from a renderer-supplied URL or an untrusted history directory.
// On Windows obtain only the canonical workers path of the actual listener. Do not expose its argv.
const OWNER_PID_CACHE_TTL_MS=120000;
let ownerPidCache=null;
function resetOwnerCache(){ownerPidCache=null;}
function runExec(exe,args,timeout){
  return new Promise(resolve=>execFile(exe,args,{shell:false,windowsHide:true,timeout,maxBuffer:256*1024,encoding:'utf8'},(err,out)=>resolve({err,out:out||''})));
}
function parseListeningPids8787(text){
  const pids=new Set();
  for(const line of String(text||'').split(/\r?\n/)){
    const m=line.trim().match(/^TCP\s+(\S+):8787\s+\S+\s+LISTENING\s+(\d+)$/i);
    if(!m)continue;
    if(['127.0.0.1','0.0.0.0','[::]','[::1]'].includes(m[1])){
      const pid=Number(m[2]);
      if(Number.isSafeInteger(pid)&&pid>0)pids.add(pid);
    }
  }
  return [...pids];
}
function pidProofScript(pid){
  return [
    "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);",
    `$p=$null;try{$p=[wmi]"Win32_Process.Handle='${pid}'"}catch{$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'};`,
    "if(!$p -or $p.Name -ne 'node.exe' -or $p.CommandLine -notmatch '(?i)(?:^|[\\\\/])factory-extension[\\\\/]web-server\\.mjs(?:\"|\\s|$)'){exit 1};",
    "if($p.CommandLine -notmatch '(?i)(?:^|\\s)--workers-dir(?:=|\\s+)(?:\"([^\"]+)\"|([^\\s\"]+))'){exit 1};",
    "$w=if($matches[1]){$matches[1]}else{$matches[2]};if($w -notmatch '^[A-Za-z]:[\\\\/]'){exit 1};[Console]::Write((Get-Item -LiteralPath $w).FullName)"
  ].join('');
}
async function owner(){
  if(process.platform!=='win32')return null;
  const sys32=path.join(process.env.SystemRoot||'C:\\Windows','System32');
  const netstatExe=path.join(sys32,'netstat.exe');
  const psExe=path.join(sys32,'WindowsPowerShell','v1.0','powershell.exe');
  const ns=await runExec(netstatExe,['-ano','-p','TCP'],5000);
  if(ns.err)return null;
  const pids=parseListeningPids8787(ns.out);
  if(pids.length!==1){if(pids.length===0)ownerPidCache=null;return null;}
  const pid=pids[0];
  if(ownerPidCache&&ownerPidCache.pid===pid&&Date.now()-ownerPidCache.at<OWNER_PID_CACHE_TTL_MS){
    return ownerPidCache.root;
  }
  const script=pidProofScript(pid);
  for(let attempt=0;attempt<2;attempt++){
    const res=await runExec(psExe,['-NoProfile','-NonInteractive','-Command',script],15000);
    if(!res.err){
      const out=res.out.trim();
      if(out){ownerPidCache={pid,root:out,at:Date.now()};return out;}
      ownerPidCache=null;
      return null;
    }
    const transient=Boolean(res.err.killed||res.err.code==='ETIMEDOUT');
    if(!transient)return null;
  }
  return null;
}
function localRequest(route,body,timeoutMs=9000,uploadMime,extraHeaders={}){
  return new Promise((resolve,reject)=>{
    const payload=body===undefined?null:Buffer.isBuffer(body)?body:JSON.stringify(body);
    const headers={...(extraHeaders||{}),...(payload?{'Content-Type':Buffer.isBuffer(body)?uploadMime:'application/json','Content-Length':Buffer.byteLength(payload)}:{})};
    const q=http.request({hostname:'127.0.0.1',port:8787,path:route,method:payload?'POST':'GET',agent:false,headers},r=>{
      if(!String(r.headers['content-type']).includes('application/json')){r.destroy();reject(Error('non-json'));return;}
      const chunks=[];let n=0;r.on('data',c=>{if((n+=c.length)>2*1024*1024){r.destroy();reject(Error('size'));}else chunks.push(c);});
      r.on('error',reject);r.on('aborted',()=>reject(Error('aborted')));
      r.on('end',()=>{try{resolve({code:r.statusCode,value:JSON.parse(Buffer.concat(chunks))});}catch(e){reject(e);}});
    });const timer=setTimeout(()=>q.destroy(Error('timeout')),timeoutMs);q.on('close',()=>clearTimeout(timer));q.on('error',reject);q.end(payload);
  });
}
const requestId=id=>typeof id==='string'&&/^wtalk_[\w-]{1,128}$/.test(id);
const fp=(id,text,mode,ids=[])=>digest(JSON.stringify(ids.length?[id,text,mode,ids]:[id,text,mode]));
function state(v){return ['pending','accepted','delivered','failed','cancelled','completed','processing','unknown'].includes(v)?v:v==='claimed'?'processing':'unknown';}
class EmployeeBridge{
  constructor(store,{listener=owner,request=localRequest,direct=null}={}){this.store=store;this.db=store.db;this.listener=listener;this.request=request;this.direct=direct;this.proof=null;this.directory=null;this.proofs=new Map();this.rosters=new Map();this.jobHints=new Map();this.publicOffsets=new Map();
    this.db?.exec('CREATE TABLE IF NOT EXISTS desktop_employee_image_receipts(op TEXT PRIMARY KEY,remote_fingerprint TEXT NOT NULL)');}
  async publicBlocks(root,j){
    // Same public speech projection as mobile; never request reasoning, raw events or a renderer URL.
    const file=path.join(root,'events',j.id+'.jsonl');
    try{
      if(typeof j.eventFile!=='string'||norm(j.eventFile)!==norm(file)||norm(await fs.realpath(file))!==norm(file))return [];
      const route=await this.direct?.route(root,j.worker);
      if(!route&&!await this.verified(root))return [];
      const key=root+'\0'+j.id,prev=this.publicOffsets.get(key);
      const query=prev&&Date.now()-prev.at<15000?'offset='+Math.max(0,prev.next-1):'tail=1';
      const speechPath=route?.version===2
        ? '/speech?id='+encodeURIComponent(j.id)+'&worker='+encodeURIComponent(j.worker)+'&'+query
        : '/speech?id='+encodeURIComponent(j.id);
      const r=route?await this.direct.request(route,speechPath):
        await this.request('/api/jobs/'+encodeURIComponent(j.id)+'?conversation=1&'+query);
      const v=r.value;
      if(r.code!==200||(!route&&v?.id!==j.id)||!Array.isArray(v?.blocks)||v.blocks.length>40)return [];
      if(!Number.isSafeInteger(v.nextOffset)||v.nextOffset<0)return [];
      // Re-serving a small recent window also covers a tab switch during an in-flight read.
      const recent=new Map(prev&&v.nextOffset>=prev.next?prev.blocks.map(b=>[b.id,b]):[]);
      for(const b of v.blocks)if(b&&['text','steer'].includes(b.type)&&typeof b.id==='string'&&typeof b.text==='string'){
        recent.set(b.id,{id:b.id,type:b.type,time:b.time,text:b.text.slice(0,b.type==='steer'?64000:12000),queuedJobId:b.queuedJobId});
      }
      const blocks=[...recent.values()].slice(-40);let chars=blocks.reduce((n,b)=>n+b.text.length,0);
      while(blocks.length>1&&chars>192000)chars-=blocks.shift().text.length;
      this.publicOffsets.delete(key);if(this.publicOffsets.size>=16)this.publicOffsets.delete(this.publicOffsets.keys().next().value);
      this.publicOffsets.set(key,{at:Date.now(),next:v.nextOffset,blocks});
      return blocks;
    }catch{return [];}
  }
  async verified(root,fresh=false){
    if(!root)return false;if(this.proofs.has(root))return this.proofs.get(root);
    if(!fresh&&this.proof?.root===root&&Date.now()-this.proof.at<(this.proof.ok?12000:900))return this.proof.ok;
    // Opening several employee tabs should cost one owner/health probe, not a pile of CIM processes.
    const probe=(async()=>{let ok=false,longText=false,reason='unavailable';try{const r=await this.listener();if(r){if(norm(r)===norm(root)){const h=await this.request('/api/health');ok=h.code===200&&h.value.service==='ox-factory-web-dashboard'&&h.value.features?.workerTalkRequests===true;longText=ok&&h.value.features.workerTalkLongText===true;reason=ok?'ok':'unavailable';}else{reason='mismatch';}}}catch{reason='unavailable';}
      if(!ok&&this.directory?.root===root)this.directory=null;this.proof={root,at:Date.now(),ok,longText,reason};return ok;})();
    this.proofs.set(root,probe);try{return await probe;}finally{this.proofs.delete(root);}
  }
  async roster(root,fresh=false){
    const route=await this.direct?.route(root);
    let local=[];
    const projection=require('./employee-preview.cjs');
    if(route)try{
      const r=await this.direct.request(route,'/status'),v=r.value;
      if(r.code===200&&route.version===2&&Array.isArray(v?.workers)){
        local=v.workers.filter(w=>{
          const n=w.name||w.worker;
          return !w.remote&&workerName(n)&&this.direct.matchesWorker(route,n);
        }).map(w=>{
          const name=w.name||w.worker;
          const p=projection.fromRoster(w);
          return {
            name,
            displayName:typeof w.displayName==='string'?w.displayName:undefined,
            backend:w.backend,
            model:w.model,
            thinking:w.thinking,
            ...(typeof w.avatar==='string'?{avatar:w.avatar}:{}),
            lastInteractionAt:projection.time(w.lastInteractionAt),
            ...(p?{lastTalkReply:{jobId:p.job,status:'done',updatedAt:p.at,contentPreview:p.text}}:{})
          };
        });
        if(route.workers==='*'&&local.length)return local;
      }else if(r.code===200&&v.worker===route.worker){
        local=[{name:v.worker,backend:v.backend,model:v.model,
          ...(typeof v.avatar==='string'?{avatar:v.avatar}:{}),...(typeof v.displayName==='string'?{displayName:v.displayName}:{})}];
      }
    }catch{}
    const localNames=new Set(local.map(w=>w.name));
    const combine=rows=>{
      if(!local.length)return rows;
      const byName=new Map(rows.map(w=>[w.name,w]));
      return [...rows.filter(w=>!localNames.has(w.name)),...local.map(w=>({...byName.get(w.name),...w}))];
    };
    if(!await this.verified(root,fresh))return local;
    if(!fresh&&this.directory?.root===root&&Date.now()-this.directory.at<20000)return combine(this.directory.rows);
    const k=JSON.stringify([root,Boolean(fresh)]);if(this.rosters.has(k))return combine(await this.rosters.get(k));
    const flight=(async()=>{let r;try{r=await this.request('/api/workers');}catch{fail('coreUnavailable');}if(r.code!==200||!Array.isArray(r.value?.workers))fail('coreUnavailable');
    const unread=require('./employee-unread.cjs');
    const rows=r.value.workers.filter(w=>!w.remote&&!w.deviceId&&workerName(w.name)&&!w.fired&&w.status!=='fired').map(w=>{
      const p=projection.fromRoster(w),u=unread.fromRoster(w);
      return {name:w.name,displayName:w.displayName,model:w.model,backend:w.backend,avatar:w.avatar,lastInteractionAt:projection.time(w.lastInteractionAt),
        humanUnreadCount:u.humanUnreadCount,lastUnreadAt:u.lastUnreadAt,
        ...(p?{lastTalkReply:{jobId:p.job,status:'done',updatedAt:p.at,contentPreview:p.text}}:{})};
    });
    this.directory={root,at:Date.now(),rows};return rows;})();this.rosters.set(k,flight);
    try{return combine(await flight);}finally{this.rosters.delete(k);}
  }
  async markRead(root,e,at){
    const name=typeof e==='string'?e:e?.name;
    if(!workerName(name))return false;
    // Compare with a fresh verified roster before the legacy bulk-read POST.
    // This narrows (but does not make atomic) the interval before Web handles it.
    const rows=await this.roster(root,true).catch(()=>[]),u=rows.find(w=>w.name===name);
    if(!require('./employee-unread.cjs').watermarkOK(u,at))return false;
    try{
      const r=await this.request('/api/workers/'+encodeURIComponent(name)+'/read',{from:'desktop'});
      if(r.code!==200||r.value?.ok!==true||r.value.worker!==undefined&&r.value.worker!==name)return false;
      if(this.directory?.root===root)this.directory={...this.directory,rows:this.directory.rows.map(w=>w.name===name?{...w,humanUnreadCount:0,lastUnreadAt:null}:w)};
      return true;
    }catch{return false;}
  }
  async status(root,e){
    const route=await this.direct?.route(root,e.name);
    if(route){
      try{
        const endpoint=route.version===2?'/status?worker='+encodeURIComponent(e.name):'/status';
        const r=await this.direct.request(route,endpoint);
        if(r.code===200&&(r.value.worker===e.name||r.value.name===e.name)){
          return {
            online:true,
            canSend:r.value.canSend===true,
            backend:r.value.backend||e.providerId||null,
            directVersion:route.version||1,
            ...(!r.value.canSend?{reason:'独立内核暂不能接管原会话。'}:{})
          };
        }
      }catch{}
      return {online:false,canSend:false,reason:'暂时连不上员工服务，请稍等片刻后重试。'};
    }
    try{const rows=await this.roster(root);if(rows.some(w=>w.name===e.name))return {online:true,canSend:true};
      if(this.proof?.root===root&&this.proof.ok)return {online:true,canSend:false,reason:'这位员工不在当前本机工厂的在册名单。'};}catch{}
    return {online:false,canSend:false,reason:'员工所在的工厂未连接或来源不匹配，仍可查看本地历史。'};
  }
  op(id){return this.db.prepare('SELECT * FROM employee_ops WHERE op=?').get(id);}
  unresolved(id){
    return this.db.prepare("SELECT * FROM employee_ops WHERE employee=? AND status IN ('unknown','pending','processing','accepted') ORDER BY rowid DESC LIMIT 10")
      .all(id).reverse().map(o=>this.result(o));
  }
  result(o){return {operationId:o.op,status:state(o.status),...(o.request_id?{requestId:o.request_id}:{})};}
  update(o,status,id){
    const current=this.op(o.op);if(!current||current.employee!==o.employee)fail('notFound');
    if(['delivered','completed','failed','cancelled'].includes(current.status))return this.result(current);
    if(id&&current.request_id&&current.request_id!==id)fail('conflict');
    if(status==='unknown'&&current.status!=='unknown')status=current.status;
    this.db.prepare('UPDATE employee_ops SET status=?,request_id=? WHERE op=?').run(status,id||current.request_id||null,o.op);return this.result(this.op(o.op));
  }
  async talk(root,e,input){
    keys(input,['id','text','operationId','mode','attachmentIds']);const {id,text,operationId}=input;
    const ids=require('./chat-images.cjs').idsOf(input.attachmentIds),scope='library:'+id,media=this.store.media;
    const mode=input.mode===undefined||input.mode==='auto'?'queue':input.mode;
    if(e.id!==id||!uuid(operationId)||typeof text!=='string'||(!text.trim()&&!ids.length)||!['queue','steer'].includes(mode))fail('invalid');
    const hash=fp(id,text.trim(),mode,ids),match=o=>{const legacy=!ids.length&&(input.mode==null||input.mode==='auto')&&o.fingerprint===fp(id,text.trim(),'auto');
      if(o.employee!==id||o.fingerprint!==hash&&!legacy)fail('conflict');return this.result(o);};
    const old=this.op(operationId);if(old)return match(old);
    const route=await this.direct?.route(root,e.name);
    if(route){
      const isV2=route.version===2;
      if(ids.length&&!isV2)fail('chatImageUnsupported');
      const online=await this.status(root,e);if(!online.canSend)fail('coreUnavailable');
      const backend=online.backend||e.providerId||'pi';
      if(ids.length&&(!media||!['codex','pi','agy'].includes(backend)))fail('chatImageUnsupported');
      const basePayload={...(isV2?{worker:e.name}:{}),operationId,text:text.trim(),mode};
      if(Buffer.byteLength(JSON.stringify(basePayload),'utf8')>120000)fail('chatTextUpstreamLimit');
      const inserted=this.store.tx(()=>{
        const fresh=this.db.prepare("INSERT OR IGNORE INTO employee_ops VALUES(?,?,?,'unknown',NULL)").run(operationId,id,hash).changes;
        if(fresh&&ids.length)media.bind(scope,ids,operationId);return fresh;
      });
      const o=this.op(operationId);if(!inserted)return match(o);
      const remoteIds=[],releaseDirect=()=>this.store.tx(()=>{
        if(ids.length)media.forgetBinding(scope,operationId);
        this.db.prepare('DELETE FROM desktop_employee_image_receipts WHERE op=?').run(operationId);
        this.db.prepare('DELETE FROM employee_ops WHERE op=? AND request_id IS NULL').run(operationId);
      });
      if(ids.length)try{
        for(const row of media.forOp(scope,operationId)){
          let remote=row.remote;
          if(!remote){
            const b=await media.bytes(row);
            const up=await this.direct.request(route,'/attachments?name='+encodeURIComponent(row.name),b,{timeoutMs:25000,uploadMime:row.mime});
            const a=up.value?.attachment;
            if(up.code!==201||up.value?.ok!==true||!/^timg_[a-z0-9]+_[a-f0-9]{16}$/.test(a?.id)||a.mimeType!==row.mime||a.size!==b.length)fail('chatImageUpload');
            remote=a.id;media.remoteId(row.id,remote);
          }
          remoteIds.push(remote);
        }
        this.db.prepare('INSERT INTO desktop_employee_image_receipts VALUES(?,?)').run(operationId,fp(id,text.trim(),mode,remoteIds));
      }catch(err){releaseDirect();if(['coreUnavailable','chatImageInvalid'].includes(err.code))throw err;fail('chatImageUpload');}
      const payload={...basePayload,...(remoteIds.length?{attachmentIds:remoteIds}:{})};
      let r;
      try{
        r=await this.direct.request(route,'/talk',payload);
        if(r.code===202)return {...this.update(o,state(r.value.status)),jobId:r.value.jobId};
      }catch{}
      const rejected=String(r?.value?.error?.message||r?.value?.error||'');
      if(remoteIds.length&&(r?.code===400||r?.code===409)&&/不支持图片|不能发送图片/.test(rejected)){releaseDirect();fail('chatImageUnsupported');}
      return this.result(o);
    }
    const rows=await this.roster(root,true);
    const worker=rows.find(w=>w.name===e.name);
    if(!worker){
      if(this.proof?.root===root&&!this.proof.ok&&this.proof.reason!=='mismatch')fail('coreUnavailable');
      fail('denied');
    }
    // Old Web builds can destroy the socket before replying on a large body, leaving a
    // misleading "unknown" receipt. Never stage an upload or reserve a send they cannot accept.
    if(this.proof?.root===root&&this.proof.longText===false){
      const message=text.trim(),legacyBody={message,from:'desktop:'+operationId,mode,...(ids.length?{attachmentIds:ids.map(()=> 'timg_00000000000_0000000000000000')}:{})};
      if(message.length>16000||Buffer.byteLength(JSON.stringify(legacyBody))>64*1024)fail('chatTextUpstreamLimit');
    }
    if(ids.length&&(!media||!['codex','pi','agy'].includes(worker.backend||e.providerId)))fail('chatImageUnsupported');
    // Reserve durably BEFORE network I/O. The legacy POST lacks server idempotency. Lost receipt != permission to repeat.
    const inserted=this.store.tx(()=>{
      const fresh=this.db.prepare("INSERT OR IGNORE INTO employee_ops VALUES(?,?,?,'unknown',NULL)").run(operationId,id,hash).changes;
      if(fresh&&ids.length)media.bind(scope,ids,operationId);return fresh;
    });
    const o=this.op(operationId);
    if(!inserted)return match(o);
    // Preflight failures cannot have created a talk. Only that phase may release
    // the draft. Once the talk POST starts, a lost reply must never resend it.
    const remoteIds=[],release=()=>this.store.tx(()=>{
      media.forgetBinding(scope,operationId);
      this.db.prepare('DELETE FROM desktop_employee_image_receipts WHERE op=?').run(operationId);
      this.db.prepare('DELETE FROM employee_ops WHERE op=? AND request_id IS NULL').run(operationId);
    });
    if(ids.length)try{
      for(const row of media.forOp(scope,operationId)){
        let remote=row.remote;
        if(!remote){const b=await media.bytes(row),r=await this.request('/api/talk-attachments?name='+encodeURIComponent(row.name),b,25000,row.mime);
          const a=r.value?.attachment;if(r.code!==201||r.value?.ok!==true||!/^timg_[a-z0-9]+_[a-f0-9]{16}$/.test(a?.id)||a.mimeType!==row.mime||a.size!==b.length)fail('chatImageUpload');
          remote=a.id;media.remoteId(row.id,remote);
        }remoteIds.push(remote);
      }
      if(!await this.verified(root))fail('coreUnavailable');
      this.db.prepare('INSERT INTO desktop_employee_image_receipts VALUES(?,?)').run(operationId,fp(id,text.trim(),mode,remoteIds));
    }catch(e){release();if(['coreUnavailable','chatImageInvalid'].includes(e.code))throw e;fail('chatImageUpload');}
    let r;
    try{r=await this.request('/api/talk/'+encodeURIComponent(e.name),{message:text.trim(),from:'desktop:'+operationId,mode,...(remoteIds.length?{attachmentIds:remoteIds}:{})});
      const k=r.value?.request;if(r.code===202&&r.value.ok&&requestId(k?.id)&&k.worker===e.name)return this.update(o,state(k.status),k.id);
      // An error may come after the legacy server queued a request. Never infer non-delivery.
    }catch{}
    const rejected=String(r?.value?.error?.message||r?.value?.error||'');
    if(remoteIds.length&&r?.code===400&&/不支持图片输入|不能发送图片/.test(rejected)){release();fail('chatImageUnsupported');}
    if((r?.code===400||r?.code===413)&&/message 过长|body too large/i.test(rejected)){
      if(remoteIds.length)release();else this.db.prepare('DELETE FROM employee_ops WHERE op=? AND request_id IS NULL').run(operationId);
      fail('chatTextUpstreamLimit');
    }
    return this.result(o);
  }
  async recover(root,e,o){
    // Recover only our exact tagged submission from a bounded ledger tail; no replays, logs or writes.
    const p=path.join(root,'web-talk-requests.jsonl');try{if(norm(await fs.realpath(p))!==norm(p))return null;
      const f=await fs.open(p,'r');try{const st=await f.stat();if(!st.isFile())return null;const n=Math.min(st.size,2*1024*1024),b=Buffer.alloc(n);
        const {bytesRead}=await f.read(b,0,n,st.size-n);const rows=b.toString('utf8',0,bytesRead).split('\n');if(n<st.size)rows.shift();
        for(const line of rows){if(!line.includes(o.op))continue;let v;try{v=JSON.parse(line);}catch{continue;}
          if(['request','request_v2'].includes(v.type)&&v.from==='desktop:'+o.op&&v.worker===e.name&&requestId(v.id)){
            const pics=Array.isArray(v.attachments)?v.attachments.map(a=>a?.id):[];
            const expected=this.db.prepare('SELECT remote_fingerprint AS fp FROM desktop_employee_image_receipts WHERE op=?').get(o.op)?.fp||o.fingerprint;
            if(fp(e.id,v.message,v.mode||'auto',pics)===expected)return v.id;
          }}
      }finally{await f.close();}}catch{}return null;
  }
  async receipt(root,e,input){
    keys(input,['id','operationId']);if(!uuid(input.operationId)||input.id!==e.id)fail('invalid');const o=this.op(input.operationId);
    if(!o||o.employee!==e.id)fail('notFound');
    const route=await this.direct?.route(root,e.name);
    if(route){
      const endpoint=route.version===2
        ? '/receipt?operationId='+encodeURIComponent(o.op)+'&worker='+encodeURIComponent(e.name)
        : '/receipt?operationId='+encodeURIComponent(o.op);
      try{const r=await this.direct.request(route,endpoint);
        if(r.code===200)return {...this.update(o,state(r.value.status)),jobId:r.value.jobId};
      }catch{}
      return this.result(o);
    }
    if(['delivered','completed','failed','cancelled'].includes(o.status))return this.result(o);
    // After one authenticated-by-source request → job match, follow only this local job file.
    // No repeated process probes / roster scans / HTTP requests while a long job is working.
    const readJob=async(jobId)=>{
      if(typeof jobId!=='string'||!/^[\p{L}\p{N}_-]{1,200}$/u.test(jobId))return null;
      try{const j=await plain(path.join(root,'jobs',jobId+'.json'),8*1024*1024);
        if(j.id!==jobId||j.worker!==e.name)return null;
        const steer=/^Steer accepted for active (?:turn|AGY session) [\w-]+$/i.test(String(j.fullOutput||j.summary||'').trim());
        return ({done:steer?'delivered':'completed',queued:'accepted',running:'processing',failed:'failed',cancelled:'cancelled',interrupted:'failed'})[j.status]||null;
      }catch{return null;}
    };
    const cached=this.jobHints.get(o.op);
    if(cached&&cached.employee===e.id&&cached.root===root){
      const s=await readJob(cached.jobId);
      if(s){if(!['accepted','processing'].includes(s))this.jobHints.delete(o.op);
        return {...(s===o.status?this.result(o):this.update(o,s,o.request_id)),jobId:cached.jobId};}
    }
    if(!await this.verified(root))return this.result(o);const id=o.request_id||await this.recover(root,e,o);if(!id)return this.result(o);
    try{const r=await this.request('/api/talk-requests/'+encodeURIComponent(id));const k=r.value?.request;
      if(r.code===200&&k?.id===id&&k.worker===e.name&&k.from==='desktop:'+o.op){
        let status=state(k.status),jobId;
        if(status==='accepted'&&k.jobId){const local=await readJob(k.jobId);if(local){
          status=local;jobId=k.jobId;if(['accepted','processing'].includes(local)){
            if(this.jobHints.size>=128)this.jobHints.delete(this.jobHints.keys().next().value);
            this.jobHints.set(o.op,{root,employee:e.id,jobId:k.jobId});
          }
        }}return {...(o.request_id===id&&o.status===status?this.result(o):this.update(o,status,id)),...(jobId?{jobId}:{})};}
    }catch{}return this.result(o);
  }
  async modelSwitchStatus(root,e,input={}){
    keys(input,['id','switchId']);
    if(input.id!==e.id)fail('invalid');
    if(input.switchId!==undefined&&!uuid(input.switchId))fail('invalid');
    const route=await this.direct?.route(root,e.name);
    if(route){
      if(route.version!==2)return {supported:false,direct:true,reason:'该员工当前由旧版独立试点接管，暂不支持在此切换模型。'};
      try{
        if(input.switchId){
          const r=await this.direct.request(route,'/model-switch?id='+encodeURIComponent(input.switchId));
          if(r.code===200&&r.value&&r.value.worker===e.name){
            if(r.value.status==='done')this.directory=null;
            return {ok:true,record:r.value,direct:true};
          }
          return {ok:false,direct:true,error:String(r.value?.error||'未找到切换请求')};
        }
        const r=await this.direct.request(route,'/model-switch?worker='+encodeURIComponent(e.name));
        if(r.code!==200||!r.value)return {supported:false,direct:true,reason:String(r.value?.error||'模型切换暂不可用')};
        const v=r.value;
        const supported=['codex','agy'].includes(v.backend);
        return {
          supported,
          direct:true,
          backend:v.backend||null,
          model:v.model||null,
          thinking:v.thinking||null,
          codexBound:Boolean(v.codexBound),
          pending:v.pending||null,
          ...(!supported?{reason:'目前仅支持 Codex 和 AGY 员工切换模型。'}:{})
        };
      }catch{fail('coreUnavailable');}
    }
    if(!await this.verified(root))fail('coreUnavailable');
    try{
      if(input.switchId){
        const r=await this.request('/api/model-switch?id='+encodeURIComponent(input.switchId));
        if(r.code===200&&r.value&&r.value.worker===e.name){
          if(r.value.status==='done')this.directory=null;
          return {ok:true,record:r.value};
        }
        return {ok:false,error:String(r.value?.error||'未找到切换请求')};
      }
      const r=await this.request('/api/model-switch?worker='+encodeURIComponent(e.name));
      if(r.code!==200||!r.value)return {supported:false,reason:String(r.value?.error||'模型切换暂不可用')};
      const v=r.value;
      const supported=['codex','agy'].includes(v.backend);
      return {
        supported,
        backend:v.backend||null,
        model:v.model||null,
        thinking:v.thinking||null,
        codexBound:Boolean(v.codexBound),
        pending:v.pending||null,
        ...(!supported?{reason:'目前仅支持 Codex 和 AGY 员工切换模型。'}:{})
      };
    }catch{fail('coreUnavailable');}
  }
  async modelSwitch(root,e,input={}){
    if(input.operation==='cancel'){
      keys(input,['id','operation','switchId']);
      if(input.id!==e.id||!uuid(input.switchId))fail('invalid');
    }else{
      keys(input,['id','operation','backend','model','thinking']);
      if(input.id!==e.id||(input.operation!==undefined&&input.operation!=='switch'))fail('invalid');
      if(!['codex','agy'].includes(input.backend)||typeof input.model!=='string'||!input.model.trim()||input.model.length>128)fail('invalid');
      if(typeof input.thinking!=='string'||!['low','medium','high','xhigh','max','ultra'].includes(input.thinking.trim()))fail('invalid');
    }
    const route=await this.direct?.route(root,e.name);
    if(route){
      if(route.version!==2)return {ok:false,error:'该员工当前由旧版独立试点接管，暂不支持在此切换模型。'};
      const body=input.operation==='cancel'
        ? {operation:'cancel',id:input.switchId}
        : {worker:e.name,backend:input.backend,model:input.model.trim(),thinking:input.thinking.trim()};
      try{
        const r=await this.direct.request(route,'/model-switch',body,{timeoutMs:10000});
        if((r.code===200||r.code===202)&&r.value){
          if(r.value.status==='done'||r.value.status==='cancelled')this.directory=null;
          return {ok:true,record:r.value,direct:true};
        }
        return {ok:false,error:String(r.value?.error||'模型切换失败')};
      }catch{fail('coreUnavailable');}
    }
    if(!await this.verified(root))fail('coreUnavailable');
    const body=input.operation==='cancel'
      ? {operation:'cancel',id:input.switchId}
      : {worker:e.name,backend:input.backend,model:input.model.trim(),thinking:input.thinking.trim()};
    try{
      const r=await this.request('/api/model-switch',body,10000,undefined,{Origin:'http://127.0.0.1:8787'});
      if((r.code===200||r.code===202)&&r.value){
        if(r.value.status==='done'||r.value.status==='cancelled')this.directory=null;
        return {ok:true,record:r.value};
      }
      return {ok:false,error:String(r.value?.error||'模型切换失败')};
    }catch{fail('coreUnavailable');}
  }
  async queueControl(root,e,input={}){
    keys(input,['id','action','operationId','jobId','task','queuedOnly']);
    if(input.id!==e.id||!['cancel','promote','edit'].includes(input.action))fail('invalid');
    if(input.operationId!==undefined&&!uuid(input.operationId))fail('invalid');
    if(input.jobId!==undefined&&(typeof input.jobId!=='string'||!/^[\p{L}\p{N}_-]{1,160}$/u.test(input.jobId)))fail('invalid');
    if(!input.operationId&&!input.jobId)fail('invalid');
    if(input.action==='edit'&&(typeof input.task!=='string'||!input.task.trim()||input.task.length>120000))fail('invalid');
    const route=await this.direct?.route(root,e.name);
    if(route){
      if(route.version!==2)return {ok:false,error:'当前试点内核不支持队列控制'};
      const endpoint='/queue/'+input.action;
      const body={
        worker:e.name,
        ...(input.operationId?{operationId:input.operationId}:{}),
        ...(input.jobId?{jobId:input.jobId}:{}),
        ...(input.action==='edit'?{task:input.task.trim()}:{}),
        ...(input.queuedOnly?{queuedOnly:true}:{})
      };
      try{
        const r=await this.direct.request(route,endpoint,body,{timeoutMs:8000});
        if(r.code===200&&r.value?.ok){
          if(input.action==='cancel'&&input.operationId){
            const o=this.op(input.operationId);
            if(o&&o.employee===e.id)this.update(o,'cancelled');
          }
          return {ok:true,...r.value,direct:true};
        }
        return {ok:false,error:String(r.value?.message||r.value?.error||'队列控制失败')};
      }catch{fail('coreUnavailable');}
    }
    if(!await this.verified(root))fail('coreUnavailable');
    if(!input.jobId)return {ok:false,error:'旧工厂队列控制需要提供 jobId'};
    const legacyAction=input.action==='promote'?'steer':(input.action==='cancel'&&input.queuedOnly?'cancel-queued':input.action);
    try{
      const r=await this.request('/api/jobs/'+encodeURIComponent(input.jobId)+'/control',{
        worker:e.name,
        action:legacyAction,
        ...(input.action==='edit'?{message:input.task.trim()}:{}),
        from:'desktop'
      },8000,undefined,{Origin:'http://127.0.0.1:8787'});
      if((r.code===200||r.code===202)&&r.value?.ok!==false){
        return {ok:true,status:r.value?.status||'submitted',message:r.value?.message||'已提交队列控制'};
      }
      return {ok:false,error:String(r.value?.error||r.value?.message||'队列控制失败')};
    }catch{fail('coreUnavailable');}
  }
}
module.exports={EmployeeBridge,owner,localRequest,parseListeningPids8787,resetOwnerCache};
