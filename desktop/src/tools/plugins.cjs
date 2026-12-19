'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto'),{fail,keys}=require('../core/errors.cjs');
const {localOrigin}=require('../workspace/browser.cjs');
const id=s=>typeof s==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(s)&&!/^(?:constructor|prototype|con|prn|aux|nul|lpt[1-9]|com[1-9])$/.test(s);
const txt=(s,n=120)=>typeof s==='string'&&s.length<=n&&!s.includes('\0');
const small=(a,n,f)=>Array.isArray(a)&&a.length<=n&&a.every(f);
const names=o=>o&&typeof o==='object'&&!Array.isArray(o)?Object.keys(o):[];
const hash=s=>createHash('sha256').update(JSON.stringify(s)).digest('hex');
function pluginWebUrl(raw){
  return typeof raw==='string'&&raw.length>0&&raw.length<=2048&&Boolean(localOrigin(raw));
}
function normalizePluginRelPath(raw){
  if(typeof raw!=='string'||!raw||raw.length>256||/[\x00-\x1f\x7f\\:]/.test(raw))return '';
  const cleaned=raw.trim();
  if(!cleaned||cleaned.startsWith('/')||cleaned.endsWith('/'))return '';
  const segs=cleaned.split('/');
  if(segs.some(s=>!s||s==='.'||s==='..'||!/^[A-Za-z0-9._-]+$/.test(s)))return '';
  return segs.join('/');
}
function pluginEntryPath(raw){
  const rel=normalizePluginRelPath(raw);
  return Boolean(rel&&/\.(?:html?)$/i.test(rel));
}
function pluginEntryUrl(pluginId,entry){
  const rel=normalizePluginRelPath(entry);
  if(!id(pluginId)||!rel)return '';
  return 'oxplugin://'+pluginId+'/'+rel;
}
function resolvePluginEntryFile(pluginsDir,pluginId,rawRelPath){
  if(typeof pluginsDir!=='string'||!pluginsDir||!id(pluginId))return null;
  const rel=normalizePluginRelPath(rawRelPath);
  if(!rel||rel.toLowerCase()==='plugin.json')return null;
  const rootDir=path.join(pluginsDir,pluginId);
  let rootReal;
  try{
    const stDir=fs.lstatSync(rootDir);
    if(!stDir.isDirectory()||stDir.isSymbolicLink())return null;
    rootReal=fs.realpathSync(rootDir);
  }catch{return null;}
  const candidate=path.resolve(rootReal,rel);
  const diff=path.relative(rootReal,candidate);
  if(!diff||diff==='..'||diff.startsWith('..'+path.sep)||path.isAbsolute(diff))return null;
  try{
    const st=fs.lstatSync(candidate);
    if(!st.isFile()||st.isSymbolicLink()||st.size>16*1024*1024)return null;
    const real=fs.realpathSync(candidate);
    const realDiff=path.relative(rootReal,real);
    if(!realDiff||realDiff==='..'||realDiff.startsWith('..'+path.sep)||path.isAbsolute(realDiff))return null;
    return real;
  }catch{return null;}
}
function cleanTree(x,depth=0){
  if(depth>12)fail('limit');if(x===null||['number','boolean'].includes(typeof x))return;
  if(typeof x==='string'){if(!txt(x,32000))fail('limit');return;}
  if(!x||typeof x!=='object'||Object.keys(x).length>128)fail('invalid');
  for(const [k,v] of Object.entries(x)){if(!txt(k,120)||['__proto__','prototype','constructor'].includes(k))fail('invalid');cleanTree(v,depth+1);}
}
function validate(m,catalog){
  cleanTree(m);keys(m,['schemaVersion','id','name','capabilities','commands','contributes','settings']);
  if(m.schemaVersion!==1||!id(m.id)||!txt(m.name,60)||!m.name.trim()||!small(m.capabilities,16,c=>catalog.some(t=>t.plugin&&t.capability===c))||
    !m.commands||Array.isArray(m.commands)||typeof m.commands!=='object'||names(m.commands).length>32)fail('invalid');
  for(const [a,steps] of Object.entries(m.commands)){
    if(!id(a)||!small(steps,12,s=>{keys(s,['tool','input']);const t=catalog.find(t=>t.name===s.tool);return t?.plugin&&m.capabilities.includes(t.capability)&&s.input&&typeof s.input==='object'&&!Array.isArray(s.input);})||!steps.length)fail('denied');
  }
  const c=m.contributes;keys(c,['sidebar','pages','message','shortcuts','fileActions']);
  const settings=m.settings??[],fileActions=c.fileActions??[];
  if(!small(settings,8,s=>{keys(s,['id','title','type']);return id(s.id)&&txt(s.title,60)&&s.title.trim()&&s.type==='model';})||
    new Set(settings.map(s=>s.id)).size!==settings.length||
    !small(fileActions,12,s=>{keys(s,['id','title','for']);return id(s.id)&&txt(s.title,60)&&s.title.trim()&&s.for==='text'&&Object.hasOwn(m.commands,s.id);})||
    new Set(fileActions.map(s=>s.id)).size!==fileActions.length)fail('invalid');
  for(const [name,steps] of Object.entries(m.commands)){
    for(const step of steps)if(step.tool==='callAI'&&Object.hasOwn(step.input,'modelSetting')&&
      (!settings.some(s=>s.id===step.input.modelSetting)||['providerId','model','purpose'].some(k=>Object.hasOwn(step.input,k))))fail('invalid');
    const ai=steps.filter(s=>s.tool==='files.askAI');
    if(!ai.length)continue;
    // One deliberate, idempotent model action; no preceding hidden side effects or
    // follow-on calls funneling this document into a different workflow.
    if(steps.length!==1||!m.capabilities.includes('ai.run')||!fileActions.some(a=>a.id===name))fail('denied');
    const input=ai[0].input;keys(input,['instruction','modelSetting']);
    if(!txt(input.instruction,1200)||!input.instruction.trim()||input.modelSetting!==undefined&&!settings.some(s=>s.id===input.modelSetting))fail('invalid');
  }
  const pages=c.pages||[],labels=p=>id(p.id)&&txt(p.title,80);
  if(!small(pages,16,p=>{keys(p,['id','title','text','actions','url','entry']);return labels(p)&&(p.text===undefined||txt(p.text,12000))&&!(p.url!==undefined&&p.entry!==undefined)&&(p.url===undefined||pluginWebUrl(p.url))&&(p.entry===undefined||pluginEntryPath(p.entry))&&small(p.actions||[],24,a=>{keys(a,['id','title']);return labels(a)&&Object.hasOwn(m.commands,a.id);});})||
    new Set(pages.map(p=>p.id)).size!==pages.length||!small(c.sidebar||[],16,s=>{keys(s,['id','title','page']);return labels(s)&&pages.some(p=>p.id===s.page);})||
    !small(c.shortcuts||[],12,s=>{keys(s,['key','action']);return /^Ctrl\+Shift\+[A-Z0-9]$/.test(s.key)&&!['Ctrl+Shift+A','Ctrl+Shift+I','Ctrl+Shift+J','Ctrl+Shift+W'].includes(s.key)&&Object.hasOwn(m.commands,s.action);}))fail('invalid');
  if(c.message){keys(c.message,['prefix','suffix']);if(![c.message.prefix,c.message.suffix].every(v=>v===undefined||txt(v,80)))fail('invalid');}
  return m;
}
const canon=p=>path.resolve(p).toLowerCase();
function read(p){const s=fs.lstatSync(p);if(!s.isFile()||s.size>65536||canon(fs.realpathSync(p))!==canon(p))fail('denied');
  const obj=JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));cleanTree(obj);return obj;}
function atomic(p,value){const tmp=p+'.'+randomUUID()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2),{mode:0o600,flag:'wx'});try{fs.renameSync(tmp,p);}finally{try{fs.unlinkSync(tmp);}catch{}}}
class Plugins{
  constructor(work,catalog,changed){
    this.dir=path.join(work,'..','plugins');fs.mkdirSync(this.dir,{recursive:true,mode:0o700});
    if(canon(fs.realpathSync(this.dir))!==canon(this.dir))fail('denied');this.catalog=catalog;this.changed=changed;
    this.file=path.join(work,'plugin-policy-v1.json');try{this.policy=read(this.file);}catch(e){if(e.code!=='ENOENT')throw e;this.policy={};}
    this.items=new Map();this.manifests=new Map();this.refresh(false);
    try{this.watcher=fs.watch(this.dir,{recursive:true,persistent:false},()=>{clearTimeout(this.timer);this.timer=setTimeout(()=>{try{this.refresh();}catch{}},160);this.timer.unref();});this.watcher.on('error',()=>{});}catch{}
  }
  refresh(emit=true){const items=new Map(),next=new Map();
    const compile=m=>{validate(m,this.catalog);const revision=hash(m),base=[m.capabilities.slice().sort(),m.commands];
      // Don't reuse a retired demo's approval for a new user-authored plugin with that ID.
      if(['model-shelf','device-connectors'].includes(m.id))base.push('user-authored-v1');
      if(m.settings?.length||m.contributes.fileActions?.length)base.push(m.settings||[],m.contributes.fileActions||[],m.name);
      const webPages=(m.contributes.pages||[]).filter(p=>p.url||p.entry).map(p=>[p.id,p.url||'',p.entry||'']);
      if(webPages.length)base.push('web-pages-v1',webPages);
      return {m,revision,exec:hash(base),hasWebPages:webPages.length>0};};
    const add=({m,revision,exec,hasWebPages},source)=>{const p=this.policy[m.id];
      const safe=m.capabilities.length===0&&!hasWebPages,enabled=p?.enabled===false?false:p?.exec===exec?true:safe&&source==='local';
      items.set(m.id,{m,view:{id:m.id,name:m.name,capabilities:m.capabilities,enabled,needsApproval:!safe&&p?.exec!==exec,source,revision,contributes:m.contributes,settings:m.settings||[]},exec});};
    for(const ent of fs.readdirSync(this.dir,{withFileTypes:true}).slice(0,128)){
      if(!ent.isDirectory()||!id(ent.name)||items.has(ent.name))continue;
      try{
        const file=path.join(this.dir,ent.name,'plugin.json'),st=fs.lstatSync(file,{bigint:true});
        if(!st.isFile()||st.size>65536n||canon(fs.realpathSync(file))!==canon(file))continue;
        const key=[st.dev,st.ino,st.size,st.ctimeNs,st.mtimeNs].join(':');let entry=this.manifests.get(ent.name);
        if(!entry||entry.key!==key){
          const m=read(file);if(m.id!==ent.name)continue;entry={key,compiled:compile(m)};
        }
        next.set(ent.name,entry);add(entry.compiled,'local');
      }catch{/* Invalid or partially written plugin is never executed. */}
    }
    const sig=hash([...items.values()].map(i=>[i.view.id,i.view.revision,i.view.enabled]));
    this.manifests=next;this.items=items;if(emit&&this.sig!==sig)this.changed({type:'plugins.changed'});this.sig=sig;return this.list();
  }
  list(){return {plugins:[...this.items.values()].map(i=>i.view)};}
  propose(i){keys(i,['manifest','expectedRevision']);if(Buffer.byteLength(JSON.stringify(i.manifest??null,null,2))>65536)fail('limit');
    const m=validate(i.manifest,this.catalog);this.refresh(false);const old=this.items.get(m.id);
    if(old&&old.view.revision!==i.expectedRevision)fail('conflict');
    const dir=path.join(this.dir,m.id);fs.mkdirSync(dir,{recursive:true,mode:0o700});if(canon(fs.realpathSync(dir))!==canon(dir))fail('denied');
    if(!old&&fs.existsSync(path.join(dir,'plugin.json')))fail('conflict');if(!old&&this.items.size>=120)fail('limit');
    atomic(path.join(dir,'plugin.json'),m);this.refresh();return this.items.get(m.id).view;
  }
  async enable(id,ask){this.refresh(false);const item=this.items.get(id);if(!item)fail('notFound');
    if(item.view.enabled)return item.view;
    if(item.view.needsApproval)await ask(item.view);
    this.refresh(false);if(this.items.get(id)?.view.revision!==item.view.revision)fail('conflict');
    this.policy[id]={enabled:true,exec:item.exec};atomic(this.file,this.policy);this.refresh();return this.items.get(id).view;}
  disable(id){if(!this.items.has(id))fail('notFound');this.policy[id]={enabled:false,exec:this.policy[id]?.exec||''};atomic(this.file,this.policy);this.refresh();return this.items.get(id).view;}
  resolve(id,action){const i=this.items.get(id);if(!i?.view.enabled||!Object.hasOwn(i.m.commands,action))fail('denied');return i;}
  close(){clearTimeout(this.timer);this.watcher?.close();}
}
function expand(value,args,previous,depth=0,settings={}){
  if(depth>12)fail('limit');if(!value||typeof value!=='object')return value;
  if(!Array.isArray(value)&&Object.keys(value).length===1&&['$arg','$result','$setting'].some(k=>Object.hasOwn(value,k))){
    const key=value.$arg??value.$result??value.$setting,src=Object.hasOwn(value,'$arg')?args:Object.hasOwn(value,'$setting')?settings:previous;
    if(typeof key!=='string'||key.length>160)fail('invalid');
    if(key==='')return src;
    return key.split('.').reduce((o,k)=>{if(!o||!Object.hasOwn(o,k)||['__proto__','constructor','prototype'].includes(k))fail('invalid');return o[k];},src);
  }
  return Array.isArray(value)?value.map(v=>expand(v,args,previous,depth+1,settings)):Object.fromEntries(Object.entries(value).map(([k,v])=>[k,expand(v,args,previous,depth+1,settings)]));
}
module.exports={Plugins,validate,expand,cleanTree,pluginWebUrl,pluginEntryPath,pluginEntryUrl,resolvePluginEntryFile};
