'use strict';
const {fail,uuid}=require('./errors.cjs');
const MAX=3*1024*1024,THUMB_MAX=256*1024,SIDE=1920,THUMB_SIDE=480;
const sourceOK=s=>typeof s==='string'&&/^[a-f0-9]{24}$/.test(s);
function keyFor(url,method){
  if(method!=='GET'||typeof url!=='string'||url.length>1720)return null;
  const m=/^oxdesk:\/\/app\/project-photo\/([a-f0-9]{24})\/([\w-]{1,1400})\/([a-f0-9-]{36})(\/thumb)?$/.exec(url);
  if(!m||!uuid(m[3]))return null;
  const id=Buffer.from(m[2],'base64url').toString('utf8');
  if(!id||id.length>256||/[\\/\u0000-\u001f\u007f]/u.test(id)||id==='.'||id==='..'||Buffer.from(id).toString('base64url')!==m[2])return null;
  return {sourceId:m[1],id,photoId:m[3],thumb:Boolean(m[4])};
}
const photoURL=(scope,photoId)=>'oxdesk://app/project-photo/'+scope.sourceId+'/'+Buffer.from(scope.id).toString('base64url')+'/'+photoId;

// The file picker re-encodes locally. Store *only* the static WebP frame (and
// its alpha channel), even if a caller supplied EXIF, XMP, or a color profile.
function webp(encoded,thumb=false){
  const max=thumb?THUMB_MAX:MAX,side=thumb?THUMB_SIDE:SIDE;
  if(typeof encoded!=='string'||!encoded||encoded.length>4*Math.ceil(max/3))fail('projectPhotoInvalid');
  const b=Buffer.from(encoded,'base64');
  if(b.length<22||b.length>max||b.toString('base64')!==encoded||b.toString('latin1',0,4)!=='RIFF'||
    b.readUInt32LE(4)!==b.length-8||b.toString('latin1',8,12)!=='WEBP')fail('projectPhotoInvalid');
  let frame,alpha,w,h,ext;
  for(let at=12;at<b.length;){
    if(at+8>b.length)fail('projectPhotoInvalid');
    const type=b.toString('latin1',at,at+4),len=b.readUInt32LE(at+4),s=at+8,end=s+len,next=end+(len%2);
    if(next>b.length)fail('projectPhotoInvalid');
    if(type==='VP8X'){
      if(ext||at!==12||len!==10||(b[s]&2))fail('projectPhotoInvalid');
      ext={w:b.readUIntLE(s+4,3)+1,h:b.readUIntLE(s+7,3)+1};
    }else if(type==='ALPH'){
      if(alpha||frame||!ext||!len)fail('projectPhotoInvalid');alpha=b.subarray(at,next);
    }else if(type==='VP8 '||type==='VP8L'){
      if(frame)fail('projectPhotoInvalid');frame=b.subarray(at,next);
      if(type==='VP8 '){
        if(len<=10||(b[s]&1)||b.readUIntBE(s+3,3)!==0x9d012a)fail('projectPhotoInvalid');
        w=b.readUInt16LE(s+6)&0x3fff;h=b.readUInt16LE(s+8)&0x3fff;
      }else{
        if(alpha||len<=5||b[s]!==0x2f)fail('projectPhotoInvalid');
        const bits=b.readUInt32LE(s+1);if(bits>>>29)fail('projectPhotoInvalid');
        w=(bits&0x3fff)+1;h=((bits>>>14)&0x3fff)+1;
      }
    }else if(!['EXIF','XMP ','ICCP'].includes(type))fail('projectPhotoInvalid');
    at=next;
  }
  if(!frame||!w||!h||w>side||h>side||(ext&&(w!==ext.w||h!==ext.h)))fail('projectPhotoInvalid');
  const parts=[Buffer.from('RIFF\0\0\0\0WEBP','latin1')];
  if(alpha){
    const x=Buffer.alloc(18);x.write('VP8X');x.writeUInt32LE(10,4);x[8]=0x10;x.writeUIntLE(w-1,12,3);x.writeUIntLE(h-1,15,3);
    parts.push(x,alpha);
  }
  parts.push(frame);
  const data=Buffer.concat(parts);data.writeUInt32LE(data.length-8,4);
  return {width:w,height:h,data};
}
function fromRenderer(i){
  const {keys}=require('./errors.cjs');
  keys(i,['id','sourceId','revision','name','bytes','thumbBytes']);
  function encode(v,max){
    if(!(v instanceof Uint8Array)&&!(v instanceof ArrayBuffer)||!v.byteLength||v.byteLength>max)fail('projectPhotoInvalid');
    return (v instanceof ArrayBuffer?Buffer.from(v):Buffer.from(v.buffer,v.byteOffset,v.byteLength)).toString('base64');
  }
  return {id:i.id,sourceId:i.sourceId,revision:i.revision,name:i.name,data:encode(i.bytes,MAX),
    ...(i.thumbBytes!=null?{thumbData:encode(i.thumbBytes,THUMB_MAX)}:{})};
}
async function response(key,call,signal,csp){
  const headers={'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff','Content-Security-Policy':csp};
  try{
    if(signal?.aborted)return new Response(null,{status:404,headers});
    const data=await call('projectHome.image',key);
    if(data&&!signal?.aborted){
      const b=Buffer.from(data,'base64');
      return new Response(b,{headers:{...headers,'Content-Type':'image/webp','Content-Length':String(b.length)}});
    }
  }catch{}
  return new Response(null,{status:404,headers});
}
module.exports={MAX,THUMB_MAX,SIDE,THUMB_SIDE,sourceOK,keyFor,photoURL,webp,fromRenderer,response};
