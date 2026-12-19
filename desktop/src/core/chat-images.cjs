'use strict';
// Only pasted raster bytes enter here. No file://, clipboard polling, arbitrary
// caller paths, external URLs or base64 in the history database.
const fs=require('node:fs/promises'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {uuid,keys,fail}=require('./errors.cjs'),{mimeFor}=require('../workspace/raster.cjs');
const MiB=1024*1024,MAX=10*MiB,READ_MAX=50*MiB,COUNT=6,DAY=86400000;
const EXT=Object.freeze({'image/png':'.png','image/jpeg':'.jpg','image/gif':'.gif','image/webp':'.webp'});
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const scopeOK=s=>typeof s==='string'&&(s.startsWith('session:')&&uuid(s.slice(8))||s.startsWith('library:')&&hex(s.slice(8)));
const cleanName=(s,mime)=>path.win32.basename(typeof s==='string'?s:'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,'').slice(0,160)||'图片'+EXT[mime];
const hash=b=>createHash('sha256').update(b).digest('hex');
function idsOf(ids){
  if(ids===undefined)return [];
  if(!Array.isArray(ids)||ids.length>COUNT)fail('chatImageLimit');
  if(!ids.every(uuid)||new Set(ids).size!==ids.length)fail('invalid');
  return ids;
}
function view(row){return {id:row.id,name:row.name,mimeType:row.mime,size:row.size,url:'oxdesk://app/chat-image/'+row.id};}
const canonical=p=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
async function localFile(p,expected){
  if(canonical(await fs.realpath(p))!==canonical(p))fail('chatImageInvalid');
  const st=await fs.lstat(p);
  if(!st.isFile()||st.isSymbolicLink()||st.size!==expected)fail('chatImageInvalid');
  return st;
}
async function readVerified(ref){
  await localFile(ref.path,ref.size);
  const f=await fs.open(ref.path,'r');try{
    const st=await f.stat();if(!st.isFile()||st.size!==ref.size||ref.size<1||ref.size>MAX)fail('chatImageInvalid');
    const b=Buffer.allocUnsafe(st.size);let n=0;
    while(n<b.length){const r=await f.read(b,n,b.length-n,n);if(!r.bytesRead)fail('chatImageInvalid');n+=r.bytesRead;}
    if(hash(b)!==ref.sha||mimeFor(b,EXT[ref.mime])!==ref.mime)fail('chatImageInvalid');
    return b;
  }finally{await f.close();}
}
class ChatImages{
  constructor(dir,store){
    this.dir=path.join(dir,'chat-images-v1');this.db=store.db;this.staging=0;this.lastPrune=0;
    this.db.exec('CREATE TABLE IF NOT EXISTS desktop_chat_images(id TEXT PRIMARY KEY,scope TEXT NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,sha TEXT NOT NULL,created INTEGER NOT NULL,op TEXT,position INTEGER,remote TEXT); CREATE INDEX IF NOT EXISTS desktop_chat_images_op ON desktop_chat_images(op,position); CREATE INDEX IF NOT EXISTS desktop_chat_images_created ON desktop_chat_images(created)');
  }
  file(row){if(!uuid(row.id)||!Object.hasOwn(EXT,row.mime))fail('chatImageInvalid');return path.join(this.dir,row.id+EXT[row.mime]);}
  async prune(now){
    if(now-this.lastPrune<600000)return;this.lastPrune=now;
    // Bound unsent drafts and the temporary desktop copy of a factory submission.
    // Durable native turns keep their original picture; the factory owns its own history.
    const old=this.db.prepare("SELECT id,mime FROM desktop_chat_images WHERE created<? AND (op IS NULL OR scope LIKE 'library:%') LIMIT 128").all(now-DAY);
    for(const row of old){
      if(this.db.prepare("DELETE FROM desktop_chat_images WHERE id=? AND created<? AND (op IS NULL OR scope LIKE 'library:%')").run(row.id,now-DAY).changes)
        await fs.unlink(this.file(row)).catch(()=>{});
    }
  }
  async stage(i){
    keys(i,['scope','name','mimeType','data']);const {scope,mimeType:mime}=i;
    if(!scopeOK(scope)||!Object.hasOwn(EXT,mime)||typeof i.name!=='string'||i.name.length>512||typeof i.data!=='string')fail('chatImageInvalid');
    if(i.data.length>4*Math.ceil(MAX/3))fail('chatImageLimit');
    const data=Buffer.from(i.data,'base64');
    if(!data.length||data.length>MAX)fail('chatImageLimit');
    if(mimeFor(data,EXT[mime])!==mime)fail('chatImageInvalid');
    if(this.staging>=6)fail('chatImageLimit');this.staging++;
    try{
      const now=Date.now();await this.prune(now);
      await fs.mkdir(this.dir,{recursive:true,mode:0o700});
      if(canonical(await fs.realpath(this.dir))!==canonical(this.dir))fail('denied');
      const row={id:randomUUID(),scope,name:cleanName(i.name,mime),mime,size:data.length,sha:hash(data)};
      const dest=this.file(row);await fs.writeFile(dest,data,{flag:'wx',mode:0o600});
      try{
        const counts=this.db.prepare('SELECT count(*) AS n,COALESCE(sum(size),0) AS bytes,COALESCE(sum(scope=?),0) AS inScope FROM desktop_chat_images WHERE op IS NULL').get(scope);
        if(counts.n>=96||counts.bytes+row.size>180*MiB||counts.inScope>=COUNT)fail('chatImageLimit');
        this.db.prepare('INSERT INTO desktop_chat_images(id,scope,name,mime,size,sha,created) VALUES(?,?,?,?,?,?,?)').run(row.id,scope,row.name,mime,row.size,row.sha,now);
      }catch(e){await fs.unlink(dest).catch(()=>{});throw e;}
      return view(row);
    }finally{this.staging--;}
  }
  async discard(i){keys(i,['scope','id']);if(!scopeOK(i.scope)||!uuid(i.id))fail('invalid');
    const r=this.db.prepare('DELETE FROM desktop_chat_images WHERE id=? AND scope=? AND op IS NULL RETURNING id,mime').get(i.id,i.scope);
    if(r)await fs.unlink(this.file(r)).catch(()=>{});return {removed:Boolean(r)};
  }
  drafts(scope){return {attachments:this.db.prepare('SELECT * FROM desktop_chat_images WHERE scope=? AND op IS NULL AND created>=? ORDER BY created,rowid LIMIT 6').all(scope,Date.now()-DAY).map(view)};}
  rows(scope,ids,op){return idsOf(ids).map(id=>{
    const r=this.db.prepare('SELECT * FROM desktop_chat_images WHERE id=? AND scope=?').get(id,scope);
    if(!r||(r.op?r.op!==op:r.created<Date.now()-DAY))fail('chatImageScope');return r;
  });}
  // Called inside the same synchronous SQLite transaction that reserves the user's turn.
  bind(scope,ids,op){this.rows(scope,ids,op).forEach((r,i)=>this.db.prepare('UPDATE desktop_chat_images SET op=?,position=? WHERE id=?').run(op,i,r.id));}
  forOp(scope,op){return this.db.prepare('SELECT * FROM desktop_chat_images WHERE scope=? AND op=? ORDER BY position').all(scope,op);}
  attachHistory(scope,turns){if(!turns.length)return;
    const map=new Map(turns.map(t=>[t.operationId,t]));
    const rows=this.db.prepare('SELECT * FROM desktop_chat_images WHERE scope=? AND op IN ('+turns.map(()=>'?').join(',')+') ORDER BY op,position').all(scope,...map.keys());
    for(const r of rows)(map.get(r.op).attachments??=[]).push(view(r));
  }
  forgetBinding(scope,op){this.db.prepare('UPDATE desktop_chat_images SET op=NULL,position=NULL WHERE scope=? AND op=?').run(scope,op);}
  remoteId(id,remote){this.db.prepare('UPDATE desktop_chat_images SET remote=? WHERE id=?').run(remote,id);}
  source(id){if(!uuid(id))return null;const r=this.db.prepare('SELECT * FROM desktop_chat_images WHERE id=?').get(id);
    if(!r||(!r.op&&r.created<Date.now()-DAY))return null;
    return {path:this.file(r),size:r.size,mime:r.mime,sha:r.sha,scope:r.scope};
  }
  async bytes(row){return readVerified({...row,path:this.file(row)});}
  async modelInputs(scope,op,provider,signal){
    const rows=this.forOp(scope,op),imgs=[];
    for(const r of rows){
      signal?.throwIfAborted();const b=await this.bytes(r);const p=this.file(r);
      if(provider==='codex'){imgs.push({path:p});continue;}
      const budget=provider==='agy'?Math.min(2*MiB,Math.floor(4*MiB/rows.length)):Math.min(4*MiB,Math.floor(12*MiB/rows.length));
      if(b.length<=budget&&(provider!=='agy'||['image/png','image/jpeg'].includes(r.mime)))imgs.push({type:'image',mimeType:r.mime,data:b.toString('base64')});
      else{
        // Convert only a private, verified, generated filename. This small rendition
        // is for the model only; the original stays intact for history and re-open.
        let buf;try{
          const png=await require('../workspace/large-image.cjs').convert({op:'fit',path:p},signal);
          const ni=require('electron').nativeImage.createFromBuffer(png);
          if(!ni.isEmpty())for(const edge of [1600,1200,800,512]){
            const sz=ni.getSize(),w=Math.max(1,Math.round(sz.width*Math.min(1,edge/Math.max(sz.width,sz.height))));
            const out=ni.resize({width:w,quality:'good'}).toJPEG(84);if(out.length&&out.length<=budget){buf=out;break;}
          }
        }catch{signal?.throwIfAborted();}
        if(!buf)fail('chatImageModelLimit');imgs.push({type:'image',mimeType:'image/jpeg',data:buf.toString('base64')});
      }
    }return imgs;
  }
}
module.exports={ChatImages,view,idsOf,scopeOK,hex,cleanName,EXT,MAX,READ_MAX,COUNT,localFile,canonical,hash};
