'use strict';
const {uuid}=require('../core/errors.cjs');
const MAX=24*1024*1024,CHUNK=512*1024,TYPES=new Set(['image/png','image/jpeg','image/webp','image/gif','image/bmp']);
function headers(mime,size,csp){return {'Content-Type':mime,'Content-Length':String(size),'X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':csp,'Cache-Control':'no-store'};}
const missing=()=>new Response(null,{status:404,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
async function imageResponse(id,call,{signal,csp="default-src 'none'"}={}){
  if(!uuid(id)||signal?.aborted)return missing();
  let info;try{info=await call('files.imageInfo',id);}catch(e){
    // An active alpha.9 core must not be killed just to upgrade the window. Its original
    // small-image endpoint remains usable; don't fall back for denied/revoked new tickets.
    if(e?.code!=='unsupported')return missing();
    const v=await call('files.image',id).catch(()=>null);
    if(!v||!TYPES.has(v.mime)||typeof v.data!=='string'||v.data.length>Math.ceil(4194304/3)*4)return missing();
    const bytes=Buffer.from(v.data,'base64');if(!bytes.length||bytes.length>4194304)return missing();
    return new Response(bytes,{headers:headers(v.mime,bytes.length,csp)});
  }
  if(!info||!TYPES.has(info.mime)||typeof info.stamp!=='string'||!info.stamp||info.stamp.length>512||
    !Number.isSafeInteger(info.size)||info.size<=0||info.size>MAX||signal?.aborted)return missing();
  let offset=0,stopped=false;
  const body=new ReadableStream({
    async pull(controller){
      if(stopped||signal?.aborted){stopped=true;controller.close();return;}
      try{
        const part=await call('files.imageChunk',{id,stamp:info.stamp,offset});
        if(stopped)return;
        if(signal?.aborted){stopped=true;controller.close();return;}
        if(!part||typeof part.data!=='string'||part.data.length>4*Math.ceil(CHUNK/3))throw Error();
        const bytes=Buffer.from(part.data,'base64');
        if(!bytes.length||bytes.length>CHUNK||part.nextOffset!==offset+bytes.length||part.nextOffset>info.size||
           part.done!==(part.nextOffset===info.size))throw Error();
        offset=part.nextOffset;controller.enqueue(bytes);if(part.done){stopped=true;controller.close();}
      }catch{if(!stopped){stopped=true;controller.error(new Error('Image no longer available'));}}
    },
    cancel(){stopped=true;}
  });
  return new Response(body,{headers:headers(info.mime,info.size,csp)});
}
module.exports={imageResponse,MAX,CHUNK};
