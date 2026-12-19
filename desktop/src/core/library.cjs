'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {hasProvider}=require('./catalog.cjs'),{fail,keys,integer}=require('./errors.cjs');
const {avatarRef,Portraits}=require('./employee-avatar.cjs');
const {EmployeeDirectory}=require('./employee-directory.cjs');
const liveTalk=require('./live-talk.cjs');
const snippets=require('./employee-preview.cjs');
const unread=require('./employee-unread.cjs');
const digest=s=>createHash('sha256').update(s).digest('hex');
const norm=p=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
const local=p=>typeof p==='string'&&path.isAbsolute(p)&&!p.startsWith('\\\\')&&!p.startsWith('//');
const workerName=s=>typeof s==='string'&&s.length>0&&s.length<=128&&!/[\\/:*\u0000-\u001f]/.test(s)&&s!=='.'&&s!=='..';
const clean=(s,n=64000)=>typeof s==='string'?s.replace(/\0/g,'').trim().slice(0,n):'';
const modelName=s=>{const m=clean(s,128);return !m||/^(auto|default|unknown|unset)$/i.test(m)?'':m;};
async function plain(p,cap){
  if(norm(await fs.realpath(p))!==norm(p))fail('denied');
  const f=await fs.open(p,'r');try{const st=await f.stat();if(!st.isFile()||st.size>cap)fail('limit');
    const b=Buffer.alloc(st.size+1);let n=0;while(n<b.length){const r=await f.read(b,n,b.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}
    if(n>cap)fail('limit');return JSON.parse(b.toString('utf8',0,n));}finally{await f.close();}
}
async function sourceAt(input){
  if(!local(input))fail('invalid');
  input=await fs.realpath(input);
  const w=path.basename(input)==='workers'&&path.basename(path.dirname(input))==='.pi'?input:path.join(input,'.pi','workers');
  for(const d of [w,path.join(w,'jobs')])if(norm(await fs.realpath(d))!==norm(d)||!(await fs.lstat(d)).isDirectory())fail('invalid');
  return w;
}
const sourceInfo=r=>({connected:Boolean(r),label:r?'本机工厂 · '+path.basename(path.resolve(r,'..','..')):'未选择本机工厂',sourceId:r?digest(norm(r)).slice(0,24):null});
const infer=j=>hasProvider(j.backend)?j.backend:[['codex','codexThreadId'],['claude','claudeSessionId'],['pi','piSessionId'],['agy','agyConversationId'],['kimi','kimiSessionId'],['zcode','zcodeSessionId']].find(a=>j[a[1]])?.[0];
const jobName=s=>typeof s==='string'&&s.length<=200&&/^[\p{L}\p{N}_.-]+\.json$/u.test(s)&&!s.includes('..');
function cursor(id,scope){return Buffer.from(JSON.stringify([scope,id])).toString('base64url');}
function after(token,scope,arr,getId){if(token==null)return 0;
  try{if(typeof token!=='string'||token.length>1500)fail('invalid');const [k,v]=JSON.parse(Buffer.from(token,'base64url'));if(k!==scope)fail('invalid');const i=arr.findIndex(x=>getId(x)===v);if(i>=0)return i+1;}catch{}fail('invalid');
}
class Library {
  constructor(dir,{roots,roster,markRead,bridge,thumbnail,publicBlocks,directoryChanged=()=>{},unreadMinMs=1000,now=Date.now}={}){
    this.publicBlocks=publicBlocks||(bridge?(r,j)=>bridge.publicBlocks(r,j):undefined);
    this.directoryChanged=directoryChanged;this.previews=new Map();this.unreads=new Map();
    this.portraits=new Portraits(thumbnail);
    this.dir=dir;this.roots=roots??[process.env.OX_FACTORY_WORKERS_DIR,process.execPath,process.cwd()].filter(Boolean);
    this.roster=roster||(bridge?(r,fresh)=>bridge.roster(r,fresh):undefined);
    this.markWorkerRead=markRead||(bridge?(r,e,at)=>bridge.markRead(r,e,at):undefined);
    this.hasUnreadSource=Boolean(bridge||markRead);this.unreadMinMs=unreadMinMs;this.now=now;
    this.root=null;this.usage=0;this.active=null;this.initial=null;this.index=new Map();this.file='factory-source.json';
    this.directory=new EmployeeDirectory(path.join(dir,'employee-directory-v1.json'));
  }
  reset(root){this.root=root;this.items=new Map();this.previews=new Map();this.unreads=new Map();this.rosterNames=new Set();this.observed=new Map();this.avatars=new Map();this.portraits.cache.clear();this.index=new Map();this.active=null;this.activeFast=null;this.activeUnread=null;this.readingUnread=new Map();this.clearedUnreads=new Map();this.usage=0;this.unreadAt=0;this.unreadEpoch=0;this.unreadEnabled=this.hasUnreadSource;this.generation=(this.generation||0)+1;this.directory.reset(sourceInfo(root));return sourceInfo(root);}
  async choose(input){await this.init();if(!input)return {...sourceInfo(this.root),changed:false};const root=await sourceAt(input),changed=!this.root||norm(root)!==norm(this.root);
    const tmp=path.join(this.dir,this.file+'.'+randomUUID()+'.tmp');await fs.writeFile(tmp,JSON.stringify({root}),{mode:0o600});await fs.rename(tmp,path.join(this.dir,this.file));
    this.initial=Promise.resolve();return {...this.reset(root),changed};}
  async init(){return this.initial||=this.find();}
  async find(){
    try{const {root}=await plain(path.join(this.dir,this.file),8192);return this.reset(await sourceAt(root));}catch(e){if(e.code!=='ENOENT')return this.reset(null);}
    for(const start of this.roots){let p=path.resolve(start);for(let i=0;i<12;i++){try{return this.reset(await sourceAt(p));}catch{}const next=path.dirname(p);if(next===p)break;p=next;}}
    return this.reset(null);
  }
  _resolveUnread(id,u,startEpoch){
    if(!this.clearedUnreads.has(id))return u;
    const cleared=this.clearedUnreads.get(id);
    if(startEpoch<this.unreadEpoch&&(u.lastUnreadAt===null||cleared!==null&&u.lastUnreadAt<=cleared))return {humanUnreadCount:0,lastUnreadAt:null};
    if(u.humanUnreadCount===0||u.lastUnreadAt!==null&&cleared!==null&&u.lastUnreadAt>cleared)this.clearedUnreads.delete(id);
    return u;
  }
  async load({fast=false}={}){
    await this.init();if(!this.root)return;
    if(this.active)return fast?(this.activeFast||this.active):this.active;
    if(this.usage>0&&this.now()-this.usage<4000)return;
    const root=this.root,g=this.generation,startEpoch=this.unreadEpoch,jobdir=path.join(root,'jobs'),old=this.index;
    let fastDone=false,resolveFast,rejectFast;
    const fastReady=new Promise((resolve,reject)=>{resolveFast=resolve;rejectFast=reject;});
    const finishFast=(error)=>{if(fastDone)return;fastDone=true;if(error)rejectFast(error);else resolveFast();};
    const task=(async()=>{
      try{
        await this.directory.ready();
        if(g!==this.generation||root!==this.root){finishFast();return;}
        const index=new Map(),items=new Map(),previews=new Map(),unreads=new Map(),rosterNames=new Set(),ns=digest(norm(root));
        const publish=(next,nextUnreads,metadataChanged)=>{if(g!==this.generation||root!==this.root)return;
          const diff=!snippets.equal(this.previews,next)||!unread.equal(this.unreads,nextUnreads);
          this.previews=next;this.unreads=nextUnreads;
          if(diff||metadataChanged)this.directoryChanged({type:'library.directoryChanged',sourceId:sourceInfo(root).sourceId});
        };
        const ensure=(name)=>{if(!workerName(name))return null;const id=digest(ns+'\0'+name);
          if(!items.has(id))items.set(id,{id,name,root,title:name,providerId:'unknown',updatedAt:0,sourceLabel:sourceInfo(root).label,jobs:[],assignedJobs:[]});return items.get(id);};
        const remote=this.roster?Promise.resolve().then(()=>this.roster(root)).then(rows=>Array.isArray(rows)?rows:[]).catch(()=>[]):Promise.resolve([]);
        const avatars=new Map(),applyRoster=rows=>{
          const track=this.unreadEnabled||rows.some(unread.hasField);if(track)this.unreadEnabled=true;
          for(const w of rows){if(w.remote||w.deviceId||!workerName(w.name)||w.fired||w.status==='fired')continue;const e=ensure(w.name);
            rosterNames.add(e.name);
            e.title=clean(w.displayName||w.name,100);if(hasProvider(w.backend))e.providerId=w.backend;
            const model=modelName(w.model);if(model){e.model=model;e.modelSource='configured';}
            const p=snippets.fromRoster(w);snippets.keep(previews,e.id,p);e.updatedAt=Math.max(e.updatedAt,snippets.time(w.lastInteractionAt),p?.at||0);
            if(track)unreads.set(e.id,this._resolveUnread(e.id,unread.fromRoster(w),startEpoch));
            const portrait=avatarRef(e.id,w.avatar);if(portrait){e.avatarUrl=portrait.url;avatars.set(portrait.key,portrait);}}
        };
        let sessionCount=0;
        // Only filenames for old Pi workers. Never read private worker transcripts, registry/tool events or mail.
        try{const d=path.join(root,'sessions');if(norm(await fs.realpath(d))===norm(d))for(const f of await fs.readdir(d,{withFileTypes:true}))if(f.isFile()&&f.name.endsWith('.jsonl')){if(ensure(f.name.slice(0,-6)))sessionCount++;}}catch{}
        // A public sessions filename is a useful source-bound cold-start hint.
        // If it is absent, wait for the verified roster before returning a
        // cache-less list; the complete job history continues below.
        if(g===this.generation&&root===this.root&&sessionCount&&!this.roster){
          const diff=this.directory.merge(sourceInfo(root),[...items.values()].map(e=>({...this.summary(e),name:e.name})));publish(this.previews,this.unreads,diff);
          finishFast();
        }else if(this.roster){
          const rows=await remote;
          if(g!==this.generation||root!==this.root){finishFast();return;}
          applyRoster(rows);this.avatars=avatars;if(startEpoch===this.unreadEpoch)this.rosterNames=rosterNames;
          for(const [id,e] of items)if(!this.items.has(id))this.items.set(id,e);
          const diff=this.directory.merge(sourceInfo(root),[...items.values()].map(e=>({...this.summary(e),name:e.name})));
          const fastPreviews=new Map(this.previews);for(const [id,p] of previews)snippets.keep(fastPreviews,id,p);
          let fastUnreads=this.unreads;
          if(this.unreadEnabled&&startEpoch===this.unreadEpoch){
            fastUnreads=new Map(unreads);
            for(const id of items.keys())if(!fastUnreads.has(id))fastUnreads.set(id,{humanUnreadCount:0,lastUnreadAt:null});
          }
          publish(fastPreviews,fastUnreads,diff);
          finishFast();
        }else finishFast();
        const files=(await fs.readdir(jobdir,{withFileTypes:true})).filter(f=>f.isFile()&&jobName(f.name)).map(f=>f.name);
        let i=0;await Promise.all(Array.from({length:12},async()=>{while(i<files.length){
          const file=files[i++],p=path.join(jobdir,file);
          try{let item=old.get(file);if(!item?.settled){
            const j=await plain(p,8*1024*1024);if(j.id+'.json'!==file)continue;
            const time=snippets.time(j.createdAt),assigned=liveTalk.isAssignedTask(j);
            item={valid:liveTalk.isTalk(j),assigned,assignedSummary:assigned?liveTalk.summarizeAssignedTask(j):null,preview:snippets.fromJob(j),model:modelName(j.model),status:j.status,worker:j.worker,provider:infer(j),time,update:snippets.time(j.finishedAt)||snippets.time(j.updatedAt)||time,file,settled:['done','completed','failed','aborted','cancelled','interrupted'].includes(j.status)};}
            index.set(file,item);
            if(item.assigned){const emp=ensure(item.worker);if(emp)emp.assignedJobs.push(item);continue;}
            if(!item.valid)continue;const emp=ensure(item.worker);if(!emp)continue;
            emp.jobs.push(item);emp.updatedAt=Math.max(emp.updatedAt,item.update);
            snippets.keep(previews,emp.id,item.preview);
            if(emp.modelSource!=='configured'&&item.model&&(item.time>(emp.modelTime??-1)||item.time===emp.modelTime&&item.file>emp.modelFile)){
              emp.model=item.model;emp.modelSource='recent';emp.modelTime=item.time;emp.modelFile=item.file;}
            if(item.provider&&(!emp.providerTime||item.time>=emp.providerTime)){emp.providerId=item.provider;emp.providerTime=item.time;}
          }catch{/* Partial/rotating/over-limit files are retried on the next refresh. */}
        }}));
        const rows=await remote;
        applyRoster(rows);
        for(const e of items.values()){
          e.jobs.sort((a,b)=>b.update-a.update||b.time-a.time||b.file.localeCompare(a.file));
          e.assignedJobs.sort((a,b)=>Number(!liveTalk.active(a.status))-Number(!liveTalk.active(b.status))||Number(a.status!=='running')-Number(b.status!=='running')||b.update-a.update||b.time-a.time||b.file.localeCompare(a.file));
        }
        if(g===this.generation&&root===this.root){
          // This is the authoritative result of the complete scan: removed
          // sessions/jobs must not survive in the disk directory cache.
          for(const [file,c] of this.observed){
            const item=index.get(file);
            if(!item?.valid||!liveTalk.active(item.status)){this.observed.delete(file);continue;}
            const e=ensure(item.worker);if(e)snippets.keep(previews,e.id,c);
          }
          let finalUnreads=this.unreads;
          if(this.unreadEnabled){
            finalUnreads=startEpoch===this.unreadEpoch?new Map(unreads):new Map(this.unreads);
            for(const e of items.values())if(!finalUnreads.has(e.id))finalUnreads.set(e.id,{humanUnreadCount:0,lastUnreadAt:null});
          }
          const diff=this.directory.replace(sourceInfo(root),[...items.values()].map(e=>({...this.summary(e),name:e.name})));
          this.index=index;this.items=items;this.avatars=avatars;if(startEpoch===this.unreadEpoch)this.rosterNames=rosterNames;this.usage=this.now();publish(previews,finalUnreads,diff);
        }
        finishFast();
      }catch(error){finishFast(error);throw error;}
    })();
    this.active=task;this.activeFast=fastReady;
    task.then(()=>{if(this.active===task){this.active=null;this.activeFast=null;}},()=>{if(this.active===task){this.active=null;this.activeFast=null;}});
    return fast?fastReady:task;
  }
  async refreshUnread(input={}){
    keys(input,[]);await this.init();
    const g=this.generation,root=this.root;if(!root)return {refreshed:false,source:sourceInfo(null)};
    await this.directory.ready();if(g!==this.generation||root!==this.root)fail('conflict');
    if(this.activeUnread)return this.activeUnread;
    if(this.usage!==0&&this.unreadAt>0&&this.now()-this.unreadAt<this.unreadMinMs)return {refreshed:false,source:sourceInfo(root)};
    const startEpoch=this.unreadEpoch;
    const task=(async()=>{
      this.unreadEnabled=true;
      const rows=this.roster?await Promise.resolve().then(()=>this.roster(root,true)).then(r=>Array.isArray(r)?r:[]).catch(()=>[]):[];
      if(g!==this.generation||root!==this.root)return {refreshed:false,source:sourceInfo(this.root)};
      const ns=digest(norm(root)),nextPreviews=new Map(this.previews),nextUnreads=new Map(),rosterNames=new Set(),avatars=new Map(this.avatars),merged=[];
      for(const row of this.directory.search(''))if(!this.items.has(row.id))this.items.set(row.id,{...row,root,jobs:[],assignedJobs:[]});
      for(const e of this.items.values())nextUnreads.set(e.id,{humanUnreadCount:0,lastUnreadAt:null});
      for(const w of rows){
        if(w.remote||w.deviceId||!workerName(w.name)||w.fired||w.status==='fired')continue;
        const id=digest(ns+'\0'+w.name);
        let e=this.items.get(id);
        if(!e){e={id,name:w.name,root,title:w.name,providerId:'unknown',updatedAt:0,sourceLabel:sourceInfo(root).label,jobs:[],assignedJobs:[]};this.items.set(id,e);}
        e.title=clean(w.displayName||w.name,100);if(hasProvider(w.backend))e.providerId=w.backend;
        const model=modelName(w.model);if(model){e.model=model;e.modelSource='configured';}
        const p=snippets.fromRoster(w);snippets.keep(nextPreviews,e.id,p);e.updatedAt=Math.max(e.updatedAt,snippets.time(w.lastInteractionAt),p?.at||0);
        const portrait=avatarRef(e.id,w.avatar);if(portrait){e.avatarUrl=portrait.url;avatars.set(portrait.key,portrait);}
        nextUnreads.set(e.id,this._resolveUnread(e.id,unread.fromRoster(w),startEpoch));
        rosterNames.add(w.name);merged.push({...this.summary(e),name:e.name});
      }
      this.unreadEpoch++;this.avatars=avatars;this.rosterNames=rosterNames;this.unreadAt=this.now();
      const metaDiff=merged.length?this.directory.merge(sourceInfo(root),merged):false;
      const diff=!snippets.equal(this.previews,nextPreviews)||!unread.equal(this.unreads,nextUnreads);
      this.previews=nextPreviews;this.unreads=nextUnreads;
      if(diff||metaDiff)this.directoryChanged({type:'library.directoryChanged',sourceId:sourceInfo(root).sourceId});
      return {refreshed:true,changed:Boolean(diff||metaDiff),source:sourceInfo(root)};
    })();
    this.activeUnread=task;
    try{return await task;}finally{if(this.activeUnread===task)this.activeUnread=null;}
  }
  async markRead(input){
    keys(input,['sourceId','id','lastUnreadAt']);
    const {sourceId,id,lastUnreadAt}=input;
    if(typeof sourceId!=='string'||!/^[a-f0-9]{24}$/.test(sourceId)||typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))fail('invalid');
    const targetAt=lastUnreadAt===null?null:unread.time(lastUnreadAt);
    if(lastUnreadAt!==null&&!targetAt)fail('invalid');
    await this.init();
    const g=this.generation,root=this.root;
    if(!root||sourceInfo(root).sourceId!==sourceId)return {applied:false};
    await this.directory.ready();
    if(this.activeFast)await this.activeFast.catch(()=>{});
    if(this.activeUnread)await this.activeUnread.catch(()=>{});
    if(!this.rosterNames.size&&!this.unreadAt&&!this.usage&&this.roster)await this.refreshUnread({}).catch(()=>{});
    if(g!==this.generation||root!==this.root||sourceInfo(this.root).sourceId!==sourceId)return {applied:false};
    const e=this.items.get(id);
    if(!e||e.root!==root||!this.rosterNames?.has(e.name))return {applied:false};
    const current=this.unreads.get(id);
    if(!unread.watermarkOK(current,targetAt))return {applied:false};
    const key=root+'\0'+id+'\0'+String(targetAt);
    if(this.readingUnread.has(key))return this.readingUnread.get(key);
    if([...this.readingUnread.keys()].some(k=>k.startsWith(root+'\0'+id+'\0')))return {applied:false};
    const task=(async()=>{
      if(!this.markWorkerRead)return {applied:false};
      const ok=await this.markWorkerRead(root,e,targetAt);
      if(!ok||g!==this.generation||root!==this.root)return {applied:false};
      this.unreadEpoch++;
      this.clearedUnreads.set(id,targetAt);
      this.unreadAt=0;
      const nowUnread=this.unreads.get(id);
      if(!unread.watermarkOK(nowUnread,targetAt))return {applied:false};
      this.unreads.set(id,{humanUnreadCount:0,lastUnreadAt:null});
      this.directoryChanged({type:'library.directoryChanged',sourceId});
      return {applied:true};
    })();
    this.readingUnread.set(key,task);
    try{return await task;}finally{this.readingUnread.delete(key);}
  }
  async avatar(key){const generation=this.generation;
    if(!this.avatars?.has(key)&&this.activeFast)await this.activeFast.catch(()=>{});
    const ref=this.avatars?.get(key);if(generation!==this.generation||!ref)return null;
    const png=await this.portraits.read(this.root,ref);return generation===this.generation&&this.avatars?.has(key)?png:null;}
  chatPictures(){if(!this._pics||this._pictureGeneration!==this.generation){
    this._pics?.clear();this._pics=new (require('./factory-chat-images.cjs').FactoryChatImages)(plain);this._pictureGeneration=this.generation;
  }return this._pics;}
  summary(e){return {id:e.id,title:e.title,providerId:e.providerId,model:e.model,...(e.model&&e.modelSource?{modelSource:e.modelSource}:{}),updatedAt:snippets.time(e.updatedAt)||null,sourceLabel:e.sourceLabel,...(e.avatarUrl?{avatarUrl:e.avatarUrl}:{})};}
  async list(input={},{previews=false,operator=previews}={}){
    keys(input,['cursor','limit','query']);const {limit=50,query=''}=input;if(!integer(limit,1,100)||typeof query!=='string'||query.length>150)fail('invalid');await this.init();
    const g=this.generation,root=this.root;if(!root)return {source:sourceInfo(null),items:[],next:null};
    await this.directory.ready();if(g!==this.generation||root!==this.root)fail('conflict');
    // A list request is read-only against the in-memory public index. The
    // historical job scan and roster refresh are deliberately fire-and-forget.
    const empty=!this.directory.snapshot().count,refresh=this.load({fast:empty});
    // If no verified roster/session hint exists (e.g. original factory offline),
    // a cold first page must wait for genuine history rather than publish a false empty list.
    if(empty)await refresh;
    else void refresh.catch(()=>{});
    if(empty&&(!this.roster||!this.directory.snapshot().count))await this.load();
    if(g!==this.generation||root!==this.root)fail('conflict');
    const snap=this.directory.snapshot(),rows=this.directory.search(query);
    const scope=digest((snap.sourceId||'')+'\0'+query+'\0'+snap.revision),i=after(input.cursor,scope,rows,e=>e.id),page=rows.slice(i,i+limit);
    for(const e of page)if(!this.items.has(e.id))this.items.set(e.id,{...e,root,jobs:[],assignedJobs:[]});
    const op=Boolean(previews||operator);
    return {source:sourceInfo(this.root),items:page.map(e=>{const row=this.summary(e),p=op&&this.previews.get(e.id);
      if(p)row.lastMessagePreview=p.text;if(op)unread.attach(row,this.unreads.get(e.id),this.unreadEnabled);return row;}),next:rows[i+limit]?cursor(page.at(-1).id,scope):null};
  }
  async employee(id,{known=false}={}){if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))fail('invalid');
    if(known&&this.items?.has(id))return this.items.get(id);
    await this.load();return this.items?.get(id)||fail('notFound');}
  async live(input){keys(input,['id','jobs']);if(!Array.isArray(input.jobs)||input.jobs.length>8||!input.jobs.every(liveTalk.validId))fail('invalid');
    const e=await this.employee(input.id,{known:true}),root=this.root,g=this.generation;
    const groups=[],seen=[];
    for(const id of new Set(input.jobs)){
      let j;
      try{j=await plain(path.join(root,'jobs',id+'.json'),8*1024*1024);}catch(err){
        if(err.code==='ENOENT'){groups.push({id,active:false,final:false,messages:[]});continue;}
        if(err instanceof SyntaxError||err.code==='EBUSY')continue; // Retry a partial write without delaying another active turn.
        throw err;
      }
      if(j.id!==id||j.worker!==e.name||!liveTalk.isTalk(j))fail('denied');
      const blocks=this.publicBlocks&&j.status!=='queued'?await this.publicBlocks(root,j):[];
      const group=await this.chatPictures().project(root,j,liveTalk.project(j,blocks));
      if(j.kind==='assigned-task'&&group.messages[0]?.id===id+':q')group.messages[0].authorLabel=workerName(j.assignedBy)?j.assignedBy+' · 派活':'工厂派活';
      const candidates=new Map();snippets.keep(candidates,id,snippets.fromJob(j));
      if(group.active)for(const m of group.messages)snippets.keep(candidates,id,snippets.fromPublicBlock(m));
      seen.push([id+'.json',group.active,candidates.get(id)]);
      groups.push(group);
    }
    if(this.generation!==g)fail('conflict');
    const before=this.previews.get(e.id);
    for(const [file,active,c] of seen){if(active&&c){snippets.keep(this.observed,file,c);if(this.observed.size>64)this.observed.delete(this.observed.keys().next().value);}
      else this.observed.delete(file);snippets.keep(this.previews,e.id,c);}
    const now=this.previews.get(e.id);
    if(before?.at!==now?.at||before?.text!==now?.text)this.directoryChanged({type:'library.directoryChanged',sourceId:sourceInfo(root).sourceId});
    if(groups.some(g=>!g.active))this.usage=0;
    return {groups};
  }
  async get(input){keys(input,['id','before','limit']);const {id,limit=30}=input;if(!integer(limit,1,100))fail('invalid');const e=await this.employee(id),root=this.root;
    const i=after(input.before,id,e.jobs,j=>j.file),page=e.jobs.slice(i,i+limit);
    const lists=await Promise.all(page.map(async m=>{try{const j=await plain(path.join(root,'jobs',m.file),8*1024*1024);
      if(j.worker!==e.name||j.id+'.json'!==m.file)return [];
      const list=(await this.chatPictures().project(root,j,liveTalk.project(j))).messages;
      if(j.kind==='assigned-task'&&list[0]?.role==='user')list[0].authorLabel=workerName(j.assignedBy)?j.assignedBy+' · 派活':'工厂派活';
      return list;
    }catch{return [];}}));if(root!==this.root)fail('conflict');
    const watchJobs=e.jobs.filter(m=>liveTalk.active(m.status)).sort((a,b)=>Number(a.status!=='running')-Number(b.status!=='running')).map(m=>m.file.slice(0,-5)).filter(liveTalk.validId).slice(0,8);
    const session=this.summary(e);unread.attach(session,this.unreads.get(e.id),this.unreadEnabled);
    return {session,watchJobs,messages:lists.flat().sort((a,b)=>a.time-b.time||Number(a.role!=='user')-Number(b.role!=='user')),nextBefore:e.jobs[i+limit]?cursor(page.at(-1).file,id):null};
  }
  _indexJob(file,j){
    const time=snippets.time(j.createdAt),assigned=liveTalk.isAssignedTask(j);
    return {
      valid:liveTalk.isTalk(j),
      assigned,
      assignedSummary:assigned?liveTalk.summarizeAssignedTask(j):null,
      preview:snippets.fromJob(j),
      model:modelName(j.model),
      status:j.status,
      worker:j.worker,
      provider:infer(j),
      time,
      update:snippets.time(j.finishedAt)||snippets.time(j.updatedAt)||time,
      file,
      settled:['done','completed','failed','aborted','cancelled','interrupted'].includes(j.status)
    };
  }
  async _syncAssignedFor(e){
    const root=this.root,g=this.generation;
    const stillCurrent=()=>g===this.generation&&root===this.root;
    if(!root||e.root!==root)fail('conflict');
    const jobdir=path.join(root,'jobs');
    // 1. Refresh only active (queued/running) assigned jobs already known for this worker (bounded <= 8).
    const activeFiles=[];
    for(const [file,item] of this.index){
      if(item?.assigned&&item.worker===e.name&&!item.settled)activeFiles.push(file);
    }
    for(const file of activeFiles.slice(0,8)){
      try{
        const j=await plain(path.join(jobdir,file),8*1024*1024);
        if(stillCurrent()&&j.id+'.json'===file)this.index.set(file,this._indexJob(file,j));
      }catch(err){
        if(stillCurrent()&&err?.code==='ENOENT')this.index.delete(file);
      }
    }
    // 2. Discover only brand-new filenames not yet in this.index (never re-reads settled historical files).
    let files=[];
    try{
      files=(await fs.readdir(jobdir,{withFileTypes:true})).filter(f=>f.isFile()&&jobName(f.name)).map(f=>f.name);
    }catch{}
    if(!stillCurrent())fail('conflict');
    const unseen=files.filter(f=>!this.index.has(f)).sort((a,b)=>b.localeCompare(a));
    const cap=this.usage===0?60:32;
    let i=0;const batch=unseen.slice(0,cap);
    await Promise.all(Array.from({length:Math.min(6,batch.length)},async()=>{
      while(i<batch.length){
        const file=batch[i++];
        try{
          const j=await plain(path.join(jobdir,file),8*1024*1024);
          if(!stillCurrent())return;
          if(j.id+'.json'!==file)continue;
          this.index.set(file,this._indexJob(file,j));
        }catch{/* Ignore partial/rotating writes; retried on next incremental check. */}
      }
    }));
    if(!stillCurrent())fail('conflict');
    const mine=[];
    for(const item of this.index.values()){
      if(item?.assigned&&item.worker===e.name&&item.assignedSummary)mine.push(item);
    }
    mine.sort((a,b)=>Number(!liveTalk.active(a.status))-Number(!liveTalk.active(b.status))||Number(a.status!=='running')-Number(b.status!=='running')||b.update-a.update||b.time-a.time||b.file.localeCompare(a.file));
    e.assignedJobs=mine;
    return mine;
  }
  async assignedTasks(input={}){
    keys(input,['id','limit']);
    const {id,limit=8}=input;
    if(!integer(limit,1,20))fail('invalid');
    const e=await this.employee(id,{known:true});
    const list=await this._syncAssignedFor(e);
    const items=list.slice(0,limit).map(item=>item.assignedSummary);
    return {items,hasActive:items.some(x=>x.active)};
  }
  async assignedTaskDetail(input={}){
    keys(input,['id','jobId']);
    if(!liveTalk.validId(input.jobId))fail('invalid');
    const e=await this.employee(input.id,{known:true}),root=this.root,g=this.generation;
    const file=input.jobId+'.json';
    let j;
    try{j=await plain(path.join(root,'jobs',file),8*1024*1024);}catch(err){
      if(err?.code==='ENOENT')fail('notFound');
      throw err;
    }
    if(j.id!==input.jobId||j.worker!==e.name||!liveTalk.isAssignedTask(j))fail('denied');
    const hasFinal=!liveTalk.active(j.status)&&Boolean(typeof (j.fullOutput||j.summary)==='string'&&(j.fullOutput||j.summary).trim());
    const blocks=this.publicBlocks&&j.status!=='queued'&&!hasFinal?await this.publicBlocks(root,j):[];
    if(g!==this.generation||root!==this.root)fail('conflict');
    this.index.set(file,this._indexJob(file,j));
    return {task:liveTalk.projectAssignedTask(j,blocks)};
  }
}
module.exports={Library,sourceAt,sourceInfo,workerName,norm,plain,digest};
