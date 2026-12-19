'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{createHash}=require('node:crypto');
const MAX_LEGACY_BYTES=4*1024*1024,MAX_RASTER_BYTES=24*1024*1024,MAX_CHUNK_BYTES=512*1024,MAX_PIPE_BASE64_BYTES=18*1024*1024;
const MAX_SIDE=16384,MAX_PIXELS=40e6,MAX_GIF_FRAMES=256,MAX_GIF_PIXELS=100e6,GIF_WINDOW_BYTES=65536;
const PNG_SIG=Buffer.from('89504e470d0a1a0a','hex');
const BMP_DIBS=new Set([40,52,56,108,124]),BMP_BPP=new Set([1,4,8,16,24,32]);
const PNG_DEPTHS={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
const dims=(w,h)=>Number.isInteger(w)&&Number.isInteger(h)&&w>0&&h>0&&w<=MAX_SIDE&&h<=MAX_SIDE&&w*h<=MAX_PIXELS;

function inspectPng(b,totalSize=b.length){
  if(b.length<33||totalSize<33||totalSize>MAX_RASTER_BYTES)return null;
  if(!b.subarray(0,8).equals(PNG_SIG)||b.readUInt32BE(8)!==13||b.toString('ascii',12,16)!=='IHDR')return null;
  const w=b.readUInt32BE(16),h=b.readUInt32BE(20);
  if(!dims(w,h))return null;
  const bd=b[24],ct=b[25],comp=b[26],filt=b[27],inter=b[28];
  if(bd!==0||ct!==0||comp!==0||filt!==0||inter!==0){
    if(!PNG_DEPTHS[ct]?.includes(bd)||comp!==0||filt!==0||(inter!==0&&inter!==1))return null;
  }
  let hasChunks=false,sawIend=false;
  if(totalSize>33&&b.length>=41&&(b.readUInt32BE(33)!==0||b.readUInt32BE(37)!==0)){
    hasChunks=true;
    let pos=33;
    while(pos+8<=b.length){
      const cLen=b.readUInt32BE(pos),cType=b.toString('ascii',pos+4,pos+8);
      if(cLen===0&&b.readUInt32BE(pos+4)===0){hasChunks=false;break;}
      if(!/^[A-Za-z]{4}$/.test(cType)||cType==='acTL'||pos+12+cLen>totalSize)return null;
      pos+=12+cLen;
      if(cType==='IEND'){
        if(cLen!==0||pos!==totalSize)return null;
        sawIend=true;break;
      }
      if(pos>b.length)break;
    }
    if(hasChunks&&b.length>=totalSize&&!sawIend)return null;
  }
  return {mime:'image/png',width:w,height:h,frames:1,animated:false,needTailIend:hasChunks&&!sawIend};
}

function inspectJpeg(b,totalSize=b.length){
  if(b.length<4||totalSize<4||totalSize>MAX_RASTER_BYTES||b[0]!==255||b[1]!==216)return null;
  for(let i=2;i+8<b.length&&i<262144;){
    if(b[i++]!==255)break;
    while(i<b.length&&b[i]===255)i++;
    if(i>=b.length)break;
    const tag=b[i++];
    if(tag===217||tag===218||i+7>=b.length)break;
    if(tag===1||(tag>=208&&tag<=215))continue;
    const len=b.readUInt16BE(i);
    if(len<2||i+len>b.length||i+len>totalSize)break;
    if([192,193,194].includes(tag)&&len>=8){
      const h=b.readUInt16BE(i+3),w=b.readUInt16BE(i+5);
      return dims(w,h)?{mime:'image/jpeg',width:w,height:h,frames:1,animated:false}:null;
    }
    i+=len;
  }
  return null;
}

function inspectWebp(b,totalSize=b.length){
  if(b.length<30||totalSize<30||totalSize>MAX_RASTER_BYTES)return null;
  if(b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WEBP')return null;
  const riffSize=b.readUInt32LE(4),chunkSize=b.readUInt32LE(16);
  if(riffSize!==0&&(riffSize<12||riffSize+8>totalSize))return null;
  if(chunkSize!==0&&20+chunkSize>totalSize)return null;
  const c=b.toString('ascii',12,16);let w=0,h=0;
  if(c==='VP8X'&&!(b[20]&2)){w=1+b.readUIntLE(24,3);h=1+b.readUIntLE(27,3);}
  else if(c==='VP8 '&&b.readUIntBE(23,3)===0x9d012a){w=b.readUInt16LE(26)&16383;h=b.readUInt16LE(28)&16383;}
  else if(c==='VP8L'&&b[20]===47){const n=b.readUInt32LE(21);w=1+(n&16383);h=1+((n>>>14)&16383);}
  return dims(w,h)?{mime:'image/webp',width:w,height:h,frames:1,animated:false}:null;
}

function inspectBmp(b,totalSize=b.length){
  if(b.length<54||totalSize<54||totalSize>MAX_RASTER_BYTES||b[0]!==0x42||b[1]!==0x4d)return null;
  const bfSize=b.readUInt32LE(2),reserved=b.readUInt32LE(6),bfOffBits=b.readUInt32LE(10),dibSize=b.readUInt32LE(14);
  if(reserved!==0||!BMP_DIBS.has(dibSize)||totalSize<14+dibSize)return null;
  const w=b.readInt32LE(18),rawH=b.readInt32LE(22);
  if(w<=0||rawH===0||rawH===-2147483648)return null;
  const h=Math.abs(rawH);
  if(!dims(w,h))return null;
  const planes=b.readUInt16LE(26),bpp=b.readUInt16LE(28),comp=b.readUInt32LE(30),imgSize=b.readUInt32LE(34),clrUsed=b.readUInt32LE(46);
  if(planes!==1||!BMP_BPP.has(bpp))return null;
  if(comp!==0&&!(comp===3&&(bpp===16||bpp===32)))return null;
  if((bpp<=8&&clrUsed>(1<<bpp))||(bpp>8&&clrUsed>256))return null;
  const maskBytes=dibSize===40&&comp===3?12:0;
  const paletteEntries=bpp<=8?(clrUsed||(1<<bpp)):clrUsed;
  const minOff=14+dibSize+maskBytes+paletteEntries*4;
  if(bfOffBits<minOff||bfOffBits>totalSize)return null;
  const rowStride=Math.floor((w*bpp+31)/32)*4,pixelBytes=rowStride*h,minSize=bfOffBits+pixelBytes;
  if(totalSize<minSize)return null;
  if(bfSize!==0&&(bfSize<minSize||bfSize>totalSize))return null;
  if(imgSize!==0&&(imgSize<pixelBytes||bfOffBits+imgSize>totalSize))return null;
  return {mime:'image/bmp',width:w,height:h,frames:1,animated:false};
}

function inspectGifHeader(b,totalSize=b.length){
  if(b.length<14||totalSize<14||totalSize>MAX_RASTER_BYTES)return null;
  const sig=b.toString('ascii',0,6);
  if(sig!=='GIF87a'&&sig!=='GIF89a')return null;
  const cw=b.readUInt16LE(6),ch=b.readUInt16LE(8),packed=b[10];
  if(!dims(cw,ch))return null;
  const gct=(packed&0x80)?3*(1<<((packed&7)+1)):0;
  if(13+gct>=totalSize)return null;
  return {cw,ch,pos:13+gct};
}

function inspectGifBuffer(b){
  const h=inspectGifHeader(b,b.length);if(!h)return null;
  const {cw,ch}=h,canvasArea=cw*ch;
  let pos=h.pos,frames=0,framePixels=0,canvasPixels=0;
  while(pos<b.length){
    const tag=b[pos++];
    if(tag===0x3b){
      if(frames<1||pos!==b.length)return null;
      return {mime:'image/gif',width:cw,height:ch,frames,animated:frames>1,framePixels,canvasPixels};
    }
    if(tag===0x21){
      if(pos>=b.length)return null;
      const label=b[pos++];
      if(label===0xf9&&(pos+5>=b.length||b[pos]!==4||b[pos+5]!==0))return null;
      for(;;){
        if(pos>=b.length)return null;
        const sub=b[pos++];if(sub===0)break;
        pos+=sub;if(pos>b.length)return null;
      }
      continue;
    }
    if(tag===0x2c){
      if(pos+9>b.length)return null;
      const left=b.readUInt16LE(pos),top=b.readUInt16LE(pos+2),w=b.readUInt16LE(pos+4),fh=b.readUInt16LE(pos+6),packed=b[pos+8];
      pos+=9;
      if(!dims(w,fh)||left+w>cw||top+fh>ch)return null;
      if(packed&0x80){pos+=3*(1<<((packed&7)+1));if(pos>=b.length)return null;}
      const lzw=b[pos++];if(lzw<2||lzw>12)return null;
      let dataBytes=0;
      for(;;){
        if(pos>=b.length)return null;
        const sub=b[pos++];if(sub===0)break;
        dataBytes+=sub;pos+=sub;if(pos>b.length)return null;
      }
      if(dataBytes===0)return null;
      frames++;framePixels+=w*fh;canvasPixels+=canvasArea;
      if(frames>MAX_GIF_FRAMES||framePixels>MAX_GIF_PIXELS||canvasPixels>MAX_GIF_PIXELS)return null;
      continue;
    }
    return null;
  }
  return null;
}

async function readExact(f,buf,offset,length,position){
  let n=0;
  while(n<length){
    const {bytesRead}=await f.read(buf,offset+n,length-n,position+n);
    if(!bytesRead)return n;
    n+=bytesRead;
  }
  return n;
}

async function inspectGifHandle(f,totalSize,headBuf){
  if(totalSize<=headBuf.length)return inspectGifBuffer(headBuf.subarray(0,totalSize));
  const h=inspectGifHeader(headBuf,totalSize);if(!h)return null;
  const {cw,ch}=h,canvasArea=cw*ch;
  const win=Buffer.allocUnsafe(Math.min(totalSize,GIF_WINDOW_BYTES));
  headBuf.copy(win,0,0,Math.min(headBuf.length,win.length));
  let winStart=0,winLen=Math.min(headBuf.length,win.length);
  async function ensure(pos,need){
    if(pos+need>totalSize)return false;
    if(pos>=winStart&&pos+need<=winStart+winLen)return true;
    const toRead=Math.min(win.length,totalSize-pos);
    const got=await readExact(f,win,0,toRead,pos);
    if(got<need)return false;
    winStart=pos;winLen=got;
    return true;
  }
  let pos=h.pos,frames=0,framePixels=0,canvasPixels=0;
  while(pos<totalSize){
    if(!await ensure(pos,1))return null;
    const tag=win[pos-winStart];pos++;
    if(tag===0x3b){
      if(frames<1||pos!==totalSize)return null;
      return {mime:'image/gif',width:cw,height:ch,frames,animated:frames>1,framePixels,canvasPixels};
    }
    if(tag===0x21){
      if(!await ensure(pos,2))return null;
      const label=win[pos-winStart];pos++;
      if(label===0xf9){
        if(!await ensure(pos,6))return null;
        if(win[pos-winStart]!==4||win[pos-winStart+5]!==0)return null;
      }
      for(;;){
        if(!await ensure(pos,1))return null;
        const sub=win[pos-winStart];pos++;
        if(sub===0)break;
        pos+=sub;if(pos>totalSize)return null;
      }
      continue;
    }
    if(tag===0x2c){
      if(!await ensure(pos,9))return null;
      const off=pos-winStart;
      const left=win.readUInt16LE(off),top=win.readUInt16LE(off+2),w=win.readUInt16LE(off+4),fh=win.readUInt16LE(off+6),packed=win[off+8];
      pos+=9;
      if(!dims(w,fh)||left+w>cw||top+fh>ch)return null;
      if(packed&0x80){pos+=3*(1<<((packed&7)+1));if(pos>=totalSize)return null;}
      if(!await ensure(pos,1))return null;
      const lzw=win[pos-winStart];pos++;
      if(lzw<2||lzw>12)return null;
      let dataBytes=0;
      for(;;){
        if(!await ensure(pos,1))return null;
        const sub=win[pos-winStart];pos++;
        if(sub===0)break;
        dataBytes+=sub;pos+=sub;if(pos>totalSize)return null;
      }
      if(dataBytes===0)return null;
      frames++;framePixels+=w*fh;canvasPixels+=canvasArea;
      if(frames>MAX_GIF_FRAMES||framePixels>MAX_GIF_PIXELS||canvasPixels>MAX_GIF_PIXELS)return null;
      continue;
    }
    return null;
  }
  return null;
}

function inspectHeaderBuffer(b,ext,totalSize=b.length,fullGif=true){
  if(!Buffer.isBuffer(b)||typeof ext!=='string')return null;
  ext=ext.toLowerCase();
  if(ext==='.png')return inspectPng(b,totalSize);
  if(ext==='.jpg'||ext==='.jpeg')return inspectJpeg(b,totalSize);
  if(ext==='.webp')return inspectWebp(b,totalSize);
  if(ext==='.bmp')return inspectBmp(b,totalSize);
  if(ext==='.gif'){
    if(fullGif)return inspectGifBuffer(b);
    const h=inspectGifHeader(b,totalSize);
    return h?{mime:'image/gif',width:h.cw,height:h.ch,frames:1,animated:false}:null;
  }
  return null;
}

function quickMagicMime(b,ext,totalSize){
  ext=ext.toLowerCase();
  if((ext==='.jpg'||ext==='.jpeg')&&b.length>=4&&b[0]===255&&b[1]===216&&b[2]===255)return 'image/jpeg';
  const info=inspectHeaderBuffer(b,ext,totalSize,false);
  return info?info.mime:null;
}

function statNums(st){
  const mtime=st.mtimeMs??(st.mtime instanceof Date?st.mtime.getTime():0);
  const ctime=st.ctimeMs??(st.ctime instanceof Date?st.ctime.getTime():0);
  const birth=st.birthtimeMs??(st.birthtime instanceof Date?st.birthtime.getTime():0);
  return {
    dev:String(st.dev??0),
    ino:String(st.ino??0),
    size:Number(st.size??0),
    mtime:String(Math.trunc(Number(mtime)*1000)),
    ctime:String(Math.trunc(Number(ctime)*1000)),
    birth:String(Math.trunc(Number(birth)*1000))
  };
}

function buildStamp(st,headBuf,mime,rootId=''){
  const s=statNums(st);
  const h=createHash('sha256');
  h.update(`${rootId}|${mime}|${s.dev}|${s.ino}|${s.size}|${s.mtime}|${s.ctime}|${s.birth}|`);
  h.update(headBuf.subarray(0,Math.min(headBuf.length,512)));
  return 'r1-'+h.digest('hex').slice(0,32);
}

function headerProbeLen(ext,size){
  ext=ext.toLowerCase();
  if(ext==='.jpg'||ext==='.jpeg')return Math.min(size,262200);
  if(ext==='.gif')return Math.min(size,GIF_WINDOW_BYTES);
  return Math.min(size,512);
}

async function inspectHandle(f,st,ext,opts={}){
  if(!st?.isFile()||st.size<10||st.size>(opts.maxBytes||MAX_RASTER_BYTES))return null;
  ext=ext.toLowerCase();
  const probeLen=opts.quickGif&&ext==='.gif'?Math.min(st.size,512):headerProbeLen(ext,st.size);
  const head=Buffer.allocUnsafe(probeLen);
  const got=await readExact(f,head,0,probeLen,0);
  if(got!==probeLen)return null;
  let info;
  if(ext==='.gif'&&!opts.quickGif){
    info=await inspectGifHandle(f,st.size,head);
  }else{
    info=inspectHeaderBuffer(head,ext,st.size,!opts.quickGif);
  }
  if(!info)return null;
  if(info.needTailIend){
    const tail=Buffer.allocUnsafe(12);
    const tGot=await readExact(f,tail,0,12,st.size-12);
    if(tGot!==12||tail.readUInt32BE(0)!==0||tail.toString('ascii',4,8)!=='IEND')return null;
  }
  const stamp=buildStamp(st,head,info.mime,opts.rootId||'');
  return {mime:info.mime,size:st.size,stamp,width:info.width,height:info.height,frames:info.frames,animated:info.animated};
}

async function inspectRaster(p,recheck,fsImpl=fs,opts={}){
  let f;
  try{f=await fsImpl.open(p,'r');}catch{return null;}
  try{
    const st=await f.stat();
    if(!st.isFile()||st.size<10||st.size>(opts.maxBytes||MAX_RASTER_BYTES)||await recheck()!==p)return null;
    const info=await inspectHandle(f,st,path.extname(p),opts);
    if(!info)return null;
    const st2=await f.stat();
    const a=statNums(st),b=statNums(st2);
    if(a.size!==b.size||a.mtime!==b.mtime||a.ino!==b.ino||a.dev!==b.dev)return null;
    return info;
  }catch{return null;}finally{await f.close().catch(()=>{});}
}

async function readRasterChunk(p,recheck,opts={},fsImpl=fs){
  const {stamp,offset,rootId='',verifiedStamp=''}=opts;
  if(typeof stamp!=='string'||!stamp||!Number.isSafeInteger(offset)||offset<0)return null;
  let f;
  try{f=await fsImpl.open(p,'r');}catch{return null;}
  try{
    const st=await f.stat();
    if(!st.isFile()||st.size<10||st.size>MAX_RASTER_BYTES||offset>=st.size||await recheck()!==p)return null;
    const ext=path.extname(p).toLowerCase();
    const len=Math.min(MAX_CHUNK_BYTES,st.size-offset);
    const buf=Buffer.allocUnsafe(len);
    const got=await readExact(f,buf,0,len,offset);
    if(got!==len)return null;
    if(verifiedStamp===stamp){
      let head=buf,mime;
      if(offset>0){
        const hLen=Math.min(512,st.size);
        head=Buffer.allocUnsafe(hLen);
        if(await readExact(f,head,0,hLen,0)!==hLen)return null;
        mime=quickMagicMime(head,ext,st.size);
      }else{
        const info=inspectHeaderBuffer(buf,ext,st.size,st.size<=buf.length);
        mime=info?.mime||null;
      }
      if(!mime||buildStamp(st,head,mime,rootId)!==stamp)return null;
    }else{
      const info=await inspectHandle(f,st,ext,{rootId});
      if(!info||info.stamp!==stamp)return null;
    }
    const st2=await f.stat();
    const a=statNums(st),b=statNums(st2);
    if(a.size!==b.size||a.mtime!==b.mtime||a.ino!==b.ino||a.dev!==b.dev||await recheck()!==p)return null;
    const data=buf.toString('base64');
    if(Buffer.byteLength(data)>MAX_PIPE_BASE64_BYTES)return null;
    const nextOffset=offset+len;
    return {data,nextOffset,done:nextOffset>=st.size};
  }catch{return null;}finally{await f.close().catch(()=>{});}
}

module.exports={
  dims,inspectHeaderBuffer,inspectHandle,inspectRaster,readRasterChunk,readExact,statNums,
  MAX_LEGACY_BYTES,MAX_RASTER_BYTES,MAX_CHUNK_BYTES,MAX_PIPE_BASE64_BYTES,
  MAX_SIDE,MAX_PIXELS,MAX_GIF_FRAMES,MAX_GIF_PIXELS
};
