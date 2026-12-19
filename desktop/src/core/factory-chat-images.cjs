'use strict';
const path=require('node:path'),{randomUUID}=require('node:crypto');
const {hex,EXT,cleanName,localFile,view,READ_MAX,COUNT}=require('./chat-images.cjs');
const code=/^timg_[a-z0-9]+_[a-f0-9]{16}$/;
const jobIdRe=/^[0-9]{14}-[A-Za-z0-9_-]+-[a-z0-9]{1,12}$/;
const steerReceipt=s=>/^Steer accepted for active (?:turn|AGY session) [\w-]+$/i.test(String(s||'').trim());
const marker=/^!\[回复图片\]\(\/api\/talk-attachments\/(timg_[a-z0-9]+_[a-f0-9]{16})\/content\)[ \t]*$/;
// Mirror the factory's explicit, standalone receipt (never a user-supplied
// Markdown image, fenced example, free-form path, hostname or stream fragment).
function replyLines(raw){
  if(typeof raw!=='string'||!raw.includes('![回复图片](/api/talk-attachments/'))return null;
  let fence='';const text=[],ids=new Set(),positions=new Map();
  for(const line of raw.split(/\r?\n/)){
    const f=/^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if(f){if(!fence)fence=f[1];else if(f[1][0]===fence[0]&&f[1].length>=fence.length&&!f[2].trim())fence='';}
    const id=!fence&&marker.exec(line)?.[1];
    if(id){
      if(ids.size<COUNT&&!ids.has(id)){ids.add(id);positions.set(id,text.length);}
      continue;
    }
    text.push(line);
  }
  if(!ids.size)return null;
  let lead=0;while(lead<text.length&&!text[lead].trim())lead++;
  const cleanText=text.join('\n').trim();
  const maxLine=cleanText?cleanText.split('\n').length:0;
  const afterLine={};
  for(const [id,pos] of positions)afterLine[id]=Math.max(0,Math.min(maxLine,pos-lead));
  return {ids:[...ids],afterLine,text:cleanText};
}
function inputRecord(j,id){return Array.isArray(j.attachments)&&j.attachments.slice(0,COUNT).find(a=>a?.id===id);}
function ownedInput(m,j){
  const a=inputRecord(j,m.id);
  return !!a&&!m.replyTo&&typeof m.requestId==='string'&&m.requestId.length>0&&m.requestId===a.requestId&&(!a.sha256||a.sha256===m.sha256);
}
class FactoryChatImages{
  constructor(plain){this.plain=plain;this.refs=new Map();this.tickets=new Map();this.generation=0;}
  clear(){this.generation++;this.refs.clear();this.tickets.clear();}
  async metadata(root,id){
    if(!code.test(id))return null;
    const dir=path.join(root,'attachments','web-talk'),m=await this.plain(path.join(dir,id+'.json'),8192);
    if(m.id!==id||!Object.hasOwn(EXT,m.mimeType)||m.storageName!==id+EXT[m.mimeType]||!hex(m.sha256)||!Number.isSafeInteger(m.size)||m.size<1||m.size>READ_MAX)return null;
    return m;
  }
  async owned(root,m,j,side){
    if(side==='input')return ownedInput(m,j);
    if(side!=='reply'&&side!=='reply-progress')return false;
    if(j.kind!=='talk'||!jobIdRe.test(j.id))return false;
    if(side==='reply'?j.status!=='done':!['running','done'].includes(j.status))return false;
    const rj=m.replyTo?.jobId;
    if(m.replyTo?.worker!==j.worker||typeof rj!=='string'||!jobIdRe.test(rj)||m.requestId!=='reply:'+rj)return false;
    if(rj===j.id)return true;
    // Allow reply images bound to a same-worker steer child job routed into this active talk stream.
    try{
      const s=await this.plain(path.join(root,'jobs',rj+'.json'),8*1024*1024);
      if(s.id!==rj||s.worker!==j.worker||s.kind!=='talk')return false;
      if(s.deliveryMode!=='steer'&&!steerReceipt(s.fullOutput||s.summary))return false;
      const jStart=Date.parse(j.createdAt),sStart=Date.parse(s.createdAt),jEnd=j.status==='done'?Date.parse(j.finishedAt||j.updatedAt):NaN;
      if(Number.isFinite(jStart)&&Number.isFinite(sStart)){
        if(sStart<jStart-5000)return false;
        if(Number.isFinite(jEnd)&&sStart>jEnd+5000)return false;
      }
      return true;
    }catch{return false;}
  }
  async picture(root,j,side,id,g){
    try{
      const m=await this.metadata(root,id);if(!m||!(await this.owned(root,m,j,side))||g!==this.generation)return null;
      const k=JSON.stringify([root,j.worker,j.id,side,id,m.sha256]);
      let key=this.tickets.get(k);
      if(!key){
        key=randomUUID();
        while(this.refs.size>=3072){const first=this.refs.keys().next().value,old=this.refs.get(first);this.refs.delete(first);this.tickets.delete(old.k);}
        this.tickets.set(k,key);this.refs.set(key,{k,root,job:j.id,worker:j.worker,side,attachment:id,sha:m.sha256});
      }
      return view({id:key,name:cleanName(m.name,m.mimeType),mime:m.mimeType,size:m.size});
    }catch{return null;}
  }
  async project(root,j,group){
    if(j.kind!=='talk'||!root)return group;
    const g=this.generation;
    const inputs=Array.isArray(j.attachments)?[...new Set(j.attachments.slice(0,COUNT).map(a=>a?.id).filter(i=>typeof i==='string'&&code.test(i)))]:[];
    if(inputs.length){
      const pics=(await Promise.all(inputs.map(id=>this.picture(root,j,'input',id,g)))).filter(Boolean);
      if(pics.length){let q=group.messages.find(m=>m.id===j.id+':q');
        if(!q){q={id:j.id+':q',jobId:j.id,role:'user',text:'',time:Date.parse(j.createdAt)||0};group.messages.unshift(q);}
        q.attachments=pics;
      }
    }
    const applyReply=async(msg,raw,side)=>{
      const out=replyLines(raw);if(!out)return;
      const pics=(await Promise.all(out.ids.map(async id=>{
        const pic=await this.picture(root,j,side,id,g);
        if(!pic)return null;
        return Number.isSafeInteger(out.afterLine?.[id])?{...pic,afterLine:out.afterLine[id]}:pic;
      }))).filter(Boolean);
      msg.text=out.text.replace(/\0/g,'').slice(0,64000)||(!pics.length?'图片已不可用':'');
      if(pics.length)msg.attachments=pics;
    };
    const final=group.messages.find(m=>m.id===j.id+':a');
    if(j.status==='done'&&final)await applyReply(final,j.fullOutput,'reply');
    for(const msg of group.messages){
      if(msg.role==='assistant'&&msg.kind==='progress'&&typeof msg.text==='string'&&msg.text.includes('![回复图片](/api/talk-attachments/')){
        await applyReply(msg,msg.text,'reply-progress');
      }
    }
    return group;
  }
  async source(root,id){
    const r=this.refs.get(id);if(!r||r.root!==root)return null;
    try{
      const [j,m]=await Promise.all([this.plain(path.join(root,'jobs',r.job+'.json'),8*1024*1024),this.metadata(root,r.attachment)]);
      if(!m||m.sha256!==r.sha||j.id!==r.job||j.worker!==r.worker||!(await this.owned(root,m,j,r.side)))return null;
      if(r.side==='reply'&&!replyLines(j.fullOutput)?.ids.includes(r.attachment))return null;
      if(r.side==='reply-progress'&&j.status==='done'&&!replyLines(j.fullOutput)?.ids.includes(r.attachment))return null;
      const p=path.join(root,'attachments','web-talk',m.storageName);await localFile(p,m.size);
      return this.refs.get(id)===r?{path:p,size:m.size,mime:m.mimeType,sha:m.sha256}:null;
    }catch{return null;}
  }
}
module.exports={FactoryChatImages,replyLines};
