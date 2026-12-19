'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const stream=require('./raster-stream.cjs');
// Only signed-by-magic raster formats. Never serve HTML, SVG, raw local files or a directory.
function mimeFor(b,ext){
  const info=stream.inspectHeaderBuffer(b,ext,b?.length??0,true);
  return info?info.mime:null;
}
async function readRaster(p,recheck,headerOnly=false,fsImpl=fs){
  const maxBytes=headerOnly?stream.MAX_RASTER_BYTES:stream.MAX_LEGACY_BYTES;
  let f;
  try{f=await fsImpl.open(p,'r');}catch{return null;}
  try{
    const st=await f.stat();
    if(!st.isFile()||st.size<10||st.size>maxBytes||await recheck()!==p)return null;
    if(headerOnly){
      const info=await stream.inspectHandle(f,st,path.extname(p),{maxBytes});
      return info?{mime:info.mime,bytes:null}:null;
    }
    const b=Buffer.allocUnsafe(st.size);
    const got=await stream.readExact(f,b,0,b.length,0);
    if(got!==b.length)return null;
    const st2=await f.stat();
    const s1=stream.statNums(st),s2=stream.statNums(st2);
    if(s1.size!==s2.size||s1.mtime!==s2.mtime||s1.ino!==s2.ino||s1.dev!==s2.dev||await recheck()!==p)return null;
    const mime=mimeFor(b,path.extname(p));
    if(!mime||Math.ceil(b.length/3)*4>stream.MAX_PIPE_BASE64_BYTES)return null;
    return {mime,bytes:b};
  }catch{return null;}finally{await f.close().catch(()=>{});}
}
function previewKey(url,method){if(method!=='GET'||typeof url!=='string')return null;const m=/^oxdesk:\/\/app\/file-preview\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(url);return m?.[1]||null;}
module.exports={...stream,readRaster,mimeFor,previewKey};
