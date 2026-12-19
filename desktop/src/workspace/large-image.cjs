'use strict';
// Private core→UI-host metadata only. Browser guests, agent CLI and plugins never receive source paths.
const path=require('node:path'),{randomUUID,createHash}=require('node:crypto'),{spawn}=require('node:child_process'),{keys,uuid,fail}=require('../core/errors.cjs');
const TILE=768,FIT=1600,PNGMAX=FIT*FIT*4+256*1024;
function matches(ext,b){
  if(ext==='.png')return b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
  if(['.jpg','.jpeg'].includes(ext))return b[0]===255&&b[1]===216&&b[2]===255;
  if(ext==='.bmp')return b.toString('ascii',0,2)==='BM';
  if(ext==='.gif')return /^GIF8[79]a$/.test(b.toString('ascii',0,6));
  if(ext==='.webp')return b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP';
  if(['.tif','.tiff'].includes(ext))return ['49492a00','4d4d002a'].includes(b.subarray(0,4).toString('hex'));
  if(['.avif','.heic','.heif'].includes(ext))return b.toString('ascii',4,8)==='ftyp'&&/^(avif|avis|heic|heix|mif1|msf1)$/.test(b.toString('ascii',8,12));
  return false;
}
function exePath(){const root=path.resolve(__dirname,'..','..');
  return path.basename(root)==='app.asar'?path.join(root,'..','native','OxImagePreview.exe'):path.join(root,'build','native','OxImagePreview.exe');}
function convert(input,signal){
  if(process.platform!=='win32'||signal?.aborted)return Promise.reject(Error('Unavailable'));
  const exe=exePath(),env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:SystemRoot|windir|TEMP|TMP)$/i.test(k)));
  return new Promise((res,rej)=>{
    const cp=spawn(exe,[],{cwd:path.dirname(exe),shell:false,windowsHide:true,stdio:['pipe','pipe','ignore'],env});let done=false,size=0,parts=[];
    const end=(error,out)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      if(error){cp.kill();parts.length=0;rej(Error('Decoder unavailable'));}else res(out);};
    const abort=()=>end(true);const timer=setTimeout(abort,input.op==='info'?12000:25000);timer.unref?.();
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    cp.on('error',abort);cp.stdin.on('error',abort);
    cp.stdout.on('data',b=>{if(done)return;size+=b.length;if(size>(input.op==='info'?1024:input.op==='tile'?TILE*TILE*4+65536:PNGMAX)){abort();return;}parts.push(b);});
    cp.on('close',c=>{if(c||!size||done)return end(true);
      try{const b=Buffer.concat(parts);parts.length=0;
        if(input.op==='info'){const o=JSON.parse(b.toString('utf8').replace(/^\uFEFF/,''));return end(false,o);}
        if(b.length<33||!matches('.png',b))return end(true);
        const w=b.readUInt32BE(16),h=b.readUInt32BE(20),max=input.op==='tile'?TILE:FIT;
        if(!w||!h||w>max||h>max)return end(true);end(false,b);
      }catch{end(true);}
    });
    cp.stdin.end(JSON.stringify(input)+'\n');
  });
}
class Pool{
  constructor(limit=2,queue=24){this.limit=limit;this.queue=queue;this.n=0;this.q=[];}
  run(fn,signal){if(signal?.aborted)return Promise.reject(Error('Cancelled'));
    return new Promise((res,rej)=>{const go=()=>{if(signal?.aborted){rej(Error('Cancelled'));this.next();return;}
      this.n++;Promise.resolve().then(fn).then(res,rej).finally(()=>{this.n--;this.next();});};
      if(this.n<this.limit)go();else if(this.q.length<this.queue)this.q.push(go);else rej(Error('Busy'));
    });}
  next(){while(this.n<this.limit&&this.q.length)this.q.shift()();}
}
const fingerprint=s=>createHash('sha256').update([s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')).digest('hex');
class LargeRefs{
  constructor(files,decoder=convert){this.files=files;this.decode=decoder;this.refs=new Map();this.pool=new Pool(2,10);}
  async source(ref,actor){
    const p=await this.files.open(ref,actor),ext=path.extname(p).toLowerCase();
    if(!/^\.(?:png|jpe?g|gif|webp|bmp|tiff?|avif|hei[cf])$/.test(ext))return null;
    const f=await this.files.fs.open(p,'r');try{const st=await f.stat(),b=Buffer.alloc(16),{bytesRead:n}=await f.read(b,0,b.length,0);
      if(!st.isFile()||!matches(ext,b.subarray(0,n))||await this.files.open(ref,actor)!==p)return null;
      return {path:p,stamp:fingerprint(st)};
    }finally{await f.close();}
  }
  async preview(ref,actor,v){
    if(v.kind!=='unsupported'||!/^.+\.(?:png|jpe?g|gif|webp|bmp|tiff?|avif|hei[cf])$/i.test(v.name))return v;
    const src=await this.source(ref,actor);if(!src)return v;
    let info;try{info=await this.pool.run(()=>this.decode({op:'info',path:src.path}));}catch{return v;}
    if(![info?.width,info?.height].every(x=>Number.isSafeInteger(x)&&x>0&&x<=2147483647))return v;
    if((await this.source(ref,actor))?.stamp!==src.stamp)return v;
    if(this.refs.size>=40)this.refs.delete(this.refs.keys().next().value);
    const id=randomUUID();this.refs.set(id,{ref:{...ref},actor,stamp:src.stamp,width:info.width,height:info.height});
    return {...v,kind:'image',imageMode:'tiled',imageWidth:info.width,imageHeight:info.height,tileSize:TILE,
      url:'oxdesk://app/local-tiles/'+id+'/fit',tileBase:'oxdesk://app/local-tiles/'+id+'/'};
  }
  async get(i){
    keys(i,['id','col','row']);const r=uuid(i.id)&&this.refs.get(i.id);if(!r)return null;
    const fit=i.col===undefined&&i.row===undefined;
    if(!fit&&(!Number.isSafeInteger(i.col)||i.col<0||i.col>=Math.ceil(r.width/TILE)||!Number.isSafeInteger(i.row)||i.row<0||i.row>=Math.ceil(r.height/TILE)))return null;
    const live=await this.source(r.ref,r.actor).catch(()=>null);if(!live||live.stamp!==r.stamp){this.refs.delete(i.id);return null;}
    return {path:live.path,stamp:live.stamp,...(fit?{op:'fit'}:{op:'tile',x:i.col*TILE,y:i.row*TILE})};
  }
  clear(){this.refs.clear();}
}
function tileKey(url,method){
  if(method!=='GET'||typeof url!=='string')return null;
  const m=/^oxdesk:\/\/app\/local-tiles\/([a-f\d-]{36})\/(?:fit|(0|[1-9]\d{0,6})\/(0|[1-9]\d{0,6}))$/.exec(url);
  return m&&uuid(m[1])?{id:m[1],...(m[2]===undefined?{}:{col:Number(m[2]),row:Number(m[3])})}:null;
}
class TileServer{
  constructor(decode=convert){this.decode=decode;this.pool=new Pool(2);this.cache=new Map();this.bytes=0;}
  clear(){this.cache.clear();this.bytes=0;}
  async response(i,authorize,signal,csp){
    const miss=()=>new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
    try{if(signal?.aborted)return miss();const src=await authorize(i);if(!src)return miss();
      const k=[i.id,src.stamp,src.op,src.x,src.y].join(':'),cached=this.cache.get(k);let bytes;
      if(cached){this.cache.delete(k);this.cache.set(k,cached);bytes=cached;}
      else{const {stamp,...input}=src;bytes=await this.pool.run(async()=>{
        if((await authorize(i))?.stamp!==stamp)throw Error('Expired');
        return await this.decode(input,signal);},signal);
        if(signal?.aborted||(await authorize(i))?.stamp!==stamp)return miss();
        if(!this.cache.has(k)&&bytes.length<=PNGMAX){while(this.cache.size&&(this.cache.size>=32||this.bytes+bytes.length>18*1024*1024)){
          const first=this.cache.keys().next().value;this.bytes-=this.cache.get(first).length;this.cache.delete(first);}
          this.cache.set(k,bytes);this.bytes+=bytes.length;}
      }
      return new Response(bytes,{headers:{'Content-Type':'image/png','Content-Length':String(bytes.length),'Cache-Control':'no-store','Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}});
    }catch{return miss();}
  }
}
module.exports={LargeRefs,TileServer,tileKey,convert,exePath,TILE,FIT};
