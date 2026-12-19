'use strict';
// Window-private declarative state. Not a core tool, permission grant or command queue.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {interactiveUrl}=require('./browser.cjs'),{uuid}=require('../core/errors.cjs');
const maxBytes=2*1024*1024,basic=new Set(['workbench','providers','files','plugins','settings','usage','projects','connectors']);
function valid(kind,id){
  if(typeof id!=='string'||id.length>300)return false;
  if(basic.has(kind))return id===kind;
  if(kind==='session')return id.startsWith('session:')&&uuid(id.slice(8));
  if(kind==='library')return /^library:[a-f0-9]{64}$/.test(id);
  if(kind==='browser')return id.startsWith('browser:')&&uuid(id.slice(8));
  return kind==='plugin'&&/^plugin:[a-z][a-z0-9-]{0,47}:[a-z][a-z0-9-]{0,47}$/.test(id);
}
function safeGuest(raw){
  if(!interactiveUrl(raw))return null;
  const u=new URL(raw);
  if([...u.searchParams.keys()].some(k=>/^(?:code|token|access[_-]?token|refresh[_-]?token|id[_-]?token|key|api[_-]?key|auth|signature|sig|x-amz-.+)$/i.test(k))||/[?&#](?:code|[\w-]*token|signature|sig)=/i.test(u.hash))return u.origin+'/';
  return u.href;
}
function clean(i,privateFields=true){
  if(!i||i.v!==1||!Array.isArray(i.tabs)||!i.tabs.length||i.tabs.length>256)throw Error('invalid layout');
  const tabs=[],seen=new Set(),drafts={};
  for(const t of i.tabs){
    if(!t||!valid(t.kind,t.id)||seen.has(t.id))continue;
    const e={id:t.id,kind:t.kind};seen.add(t.id);
    if(t.kind==='plugin'){[,e.pluginId,e.pageId]=t.id.split(':');}
    if(privateFields){
      if(typeof t.title==='string'&&t.title.length)e.title=t.title.slice(0,140).replace(/[\u0000-\u001f\u007f]/g,' ');
      if(t.kind==='browser'){const url=safeGuest(t.url);if(url)e.url=url;}
      if(t.kind==='files'&&uuid(t.rootId)){
        e.rootId=t.rootId;
        if(typeof t.path==='string'&&t.path.length<=2048&&!t.path.includes('\\')&&(!t.path||t.path.split('/').every(n=>n&&n!=='.'&&n!=='..'&&!/[:\u0000-\u001f]/.test(n))))e.path=t.path;
      }
      const draft=i.drafts&&Object.hasOwn(i.drafts,t.id)?i.drafts[t.id]:null;
      if((t.kind==='session'||t.kind==='library')&&typeof draft==='string'&&draft.length){
        drafts[t.id]=draft;
      }
    }
    tabs.push(e);
  }
  if(!tabs.length)throw Error('empty layout');
  const activeTabId=seen.has(i.activeTabId)?i.activeTabId:tabs[0].id;
  // A per-window return stack, not a browsing log. Keep only currently open tab
  // identities, never closed items, duplicate visits, timestamps or a URL.
  let recentTabIds;
  if(privateFields&&Array.isArray(i.recentTabIds)){
    const visits=new Set();
    for(const id of i.recentTabIds.slice(-512)){if(!seen.has(id))continue;visits.delete(id);visits.add(id);}
    visits.delete(activeTabId);visits.add(activeTabId);recentTabIds=[...visits];
  }
  return {v:1,tabs,activeTabId,...(recentTabIds?{recentTabIds}:{}),
    ...(i.sidebarSection==='sessions'||i.sidebarSection==='library'?{sidebarSection:i.sidebarSection}:{}),drafts};
}
class LayoutStore{
  constructor(dir,safeStorage,{delay=400}={}){this.file=path.join(dir,'window-tabs-v1.dat');this.safe=safeStorage;this.delay=delay;this.loaded=false;this.value=null;this.s='';this.dirty=false;this.timer=null;this.locked=false;this.spills=new Map();}
  encrypted(){try{return this.safe.isEncryptionAvailable()&&!(process.platform==='linux'&&this.safe.getSelectedStorageBackend?.()==='basic_text');}catch{return false;}}
  load(){
    if(this.loaded)return this.value;this.loaded=true;
    try{
      const st=fs.lstatSync(this.file);if(!st.isFile()||st.size>maxBytes+65536)return null;
      const b=fs.readFileSync(this.file),tag=b.subarray(0,4).toString('ascii');this.wasEncrypted=tag==='OXE1';
      if(this.wasEncrypted&&!this.encrypted()){this.locked=true;return null;}
      const s=this.wasEncrypted?this.safe.decryptString(b.subarray(4)):tag==='OXM1'?b.subarray(4).toString('utf8'):'';
      const data=JSON.parse(s);this.value=clean(data,this.wasEncrypted);
      if(this.wasEncrypted)for(const tab of this.value.tabs){
        const token=data.draftRefs?.[tab.id];if(!uuid(token)||!['session','library'].includes(tab.kind))continue;
        const file=this.file+'.draft.'+token,st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink())throw Error('invalid private draft');
        const text=this.safe.decryptString(fs.readFileSync(file));this.value.drafts[tab.id]=text;this.spills.set(tab.id,{token,text});
      }
      this.s=JSON.stringify({...this.value,drafts:{}});
    }catch{if(this.wasEncrypted)this.locked=true;/* Never replace a private file we could not unlock. */}
    return this.value;
  }
  stage(raw){
    if(!this.loaded||this.locked)return false;
    try{const x=clean(raw),s=JSON.stringify({...x,drafts:{}});if(Buffer.byteLength(s)>maxBytes)return false;
      if(s===this.s&&Object.keys(x.drafts).length===Object.keys(this.value?.drafts||{}).length&&Object.keys(x.drafts).every(k=>x.drafts[k]===this.value?.drafts[k]))return true;
      this.s=s;this.value=x;this.dirty=true;
      if(!this.timer){this.timer=setTimeout(()=>{this.timer=null;this.flush();},this.delay);this.timer.unref?.();}return true;
    }catch{return false;}
  }
  flush(){
    clearTimeout(this.timer);this.timer=null;if(!this.dirty)return !this.locked;
    const tmp=this.file+'.'+randomUUID()+'.tmp',next=new Map(),created=[];
    try{
      const enc=this.encrypted();if(!enc&&this.wasEncrypted)return false;
      const stored=enc?{...this.value,drafts:{},draftRefs:{}}:clean(this.value,false);
      let smallBytes=0;
      if(enc)for(const [k,text] of Object.entries(this.value.drafts)){
        if(text.length<16384&&smallBytes<320000){stored.drafts[k]=text;smallBytes+=Buffer.byteLength(JSON.stringify(text));continue;}
        let ref=this.spills.get(k);
        if(ref?.text!==text){
          ref={token:randomUUID(),text};const file=this.file+'.draft.'+ref.token;
          fs.writeFileSync(file,this.safe.encryptString(text),{flag:'wx',mode:0o600});created.push(file);
        }
        next.set(k,ref);stored.draftRefs[k]=ref.token;
      }
      const payload=enc?Buffer.from(this.safe.encryptString(JSON.stringify(stored))):Buffer.from(JSON.stringify(stored));
      fs.writeFileSync(tmp,Buffer.concat([Buffer.from(enc?'OXE1':'OXM1'),payload]),{flag:'wx',mode:0o600});
      fs.renameSync(tmp,this.file);this.wasEncrypted=enc;this.dirty=false;
      for(const [k,old] of this.spills)if(next.get(k)?.token!==old.token){try{fs.unlinkSync(this.file+'.draft.'+old.token);}catch{}}
      this.spills=next;return true;
    }catch{for(const file of created){try{fs.unlinkSync(file);}catch{}}return false;}finally{try{fs.unlinkSync(tmp);}catch{}}
  }
}
module.exports={LayoutStore,clean,safeGuest};
