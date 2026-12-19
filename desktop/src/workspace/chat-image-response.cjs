'use strict';
// This protocol is registered only on the app shell's session and serves only
// image requests. The private core lookup is not exposed by preload or tools.
const fs=require('node:fs/promises'),{Readable}=require('node:stream'),{createHash}=require('node:crypto');
const {uuid}=require('../core/errors.cjs'),{EXT,READ_MAX,localFile,hex}=require('../core/chat-images.cjs');
const raster=require('./raster.cjs'),{convert}=require('./large-image.cjs');
const keyFor=(url,method)=>{if(method!=='GET'||typeof url!=='string')return null;const m=/^oxdesk:\/\/app\/chat-image\/([a-f0-9-]{36})$/.exec(url);return m&&uuid(m[1])?m[1]:null;};
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
const missing=()=>new Response(null,{status:404,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const verified=new Map();let activeDecoders=0;const waiting=[];
async function fit(p,signal){
  if(activeDecoders>=2){if(waiting.length>=32)throw Error();await new Promise(resolve=>waiting.push(resolve));}
  activeDecoders++;
  try{signal?.throwIfAborted();return await convert({op:'fit',path:p},signal);}
  finally{activeDecoders--;waiting.shift()?.();}
}
async function chatImageResponse(id,call,signal,csp){
  if(!uuid(id)||signal?.aborted)return missing();
  let f;try{
    const ref=await call('chatImages.source',id);
    if(!ref||!Object.hasOwn(EXT,ref.mime)||!Number.isSafeInteger(ref.size)||ref.size<=0||ref.size>READ_MAX||!hex(ref.sha))return missing();
    const st=await localFile(ref.path,ref.size);f=await fs.open(ref.path,'r');
    if(stamp(await f.stat())!==stamp(st))return missing();
    const key=id+':'+ref.sha+':'+stamp(st);let mode=verified.get(key);
    if(!mode){
      const h=createHash('sha256'),buf=Buffer.allocUnsafe(Math.min(ref.size,192*1024));
      let n=0;while(n<ref.size){signal?.throwIfAborted();const {bytesRead:k}=await f.read(buf,0,Math.min(buf.length,ref.size-n),n);if(!k)return missing();h.update(buf.subarray(0,k));n+=k;}
      if(h.digest('hex')!==ref.sha||stamp(await f.stat())!==stamp(st))return missing();
      const info=await raster.inspectHandle(f,st,EXT[ref.mime]);mode=info?.mime===ref.mime?'original':'fit';
      if(verified.size>=256)verified.delete(verified.keys().next().value);verified.set(key,mode);
    }
    const headers=(type,n)=>({'Content-Type':type,'Content-Length':String(n),'Content-Security-Policy':csp||"default-src 'none'",'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
    if(mode==='fit'){const bytes=await fit(ref.path,signal);if(stamp(await localFile(ref.path,ref.size))!==stamp(st))return missing();
      return new Response(bytes,{headers:headers('image/png',bytes.length)});}
    const stream=f.createReadStream({start:0,end:ref.size-1,autoClose:true});f=null;
    const abort=()=>stream.destroy();signal?.addEventListener('abort',abort,{once:true});
    stream.once('close',()=>signal?.removeEventListener('abort',abort));if(signal?.aborted)abort();
    return new Response(Readable.toWeb(stream),{headers:headers(ref.mime,ref.size)});
  }catch{return missing();}finally{if(f)await f.close().catch(()=>{});}
}
module.exports={chatImageResponse,keyFor};
