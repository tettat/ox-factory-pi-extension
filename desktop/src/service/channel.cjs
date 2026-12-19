'use strict';
// Same-user local IPC only. The pipe name is profile-specific; challenge/response
// authenticates BOTH ends before any user data is sent. Never send the master key.
const net=require('node:net'),path=require('node:path'),fs=require('node:fs');
const {createHmac,randomBytes,timingSafeEqual}=require('node:crypto');
const {DeskError,publicError,fail,messages}=require('../core/errors.cjs');
const MAX=18*1024*1024, nonce=()=>randomBytes(32).toString('hex');
const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const mac=(k,...s)=>createHmac('sha256',k).update(JSON.stringify(['ox-core-1',...s])).digest('hex');
const equal=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
function keyFor(profile,vault,role='core',create=true){
  if(!['core','agent','connector'].includes(role))fail('denied');
  if(!vault.isEncryptionAvailable())fail('denied');
  const dest=path.join(profile,role+'-local-v1.dpapi');
  function load(){const st=fs.lstatSync(dest);if(!st.isFile()||st.size>8192||st.isSymbolicLink())fail('denied');
    const s=vault.decryptString(fs.readFileSync(dest));if(!hex(s))fail('denied');return Buffer.from(s,'hex');}
  try{return load();}catch(e){if(e.code!=='ENOENT'||!create)throw e;}
  const temp=dest+'.'+nonce()+'.tmp';
  fs.writeFileSync(temp,vault.encryptString(nonce()),{flag:'wx',mode:0o600});
  try{try{fs.linkSync(temp,dest);}catch(e){if(e.code!=='EEXIST')throw e;}}finally{fs.unlinkSync(temp);}
  return load();
}
function address(profile,key){
  const id=mac(key,'address',path.resolve(profile).toLowerCase()).slice(0,40);
  return process.platform==='win32'?'\\\\.\\pipe\\ox-factory-local-'+id:path.join(profile,'core-'+id.slice(0,10)+'.sock');
}
function writer(s,v){const str=JSON.stringify(v);if(Buffer.byteLength(str)>MAX||s.writableLength>MAX){s.destroy();return;}s.write(str+'\n');}
function lines(s,fn,ready){let buf='';s.setEncoding('utf8');s.on('data',chunk=>{
  buf+=chunk;let pos;
  while((pos=buf.indexOf('\n'))>=0){
    if(pos>(ready()?MAX:768)){s.destroy();return;}
    const one=buf.slice(0,pos);buf=buf.slice(pos+1);
    try{fn(JSON.parse(one));}catch{s.destroy();return;}
  }
  if(buf.length>(ready()?MAX:768))s.destroy();
});}
function listen({file,key,handle,onEmpty=()=>{},onClientClose=()=>{}}){
  const clients=new Map(),all=new Set();let clientSeq=0;
  const server=net.createServer(s=>{
    all.add(s);let cn,sn,authed=false,pending=0,clientId=null;
    s.setTimeout(3000,()=>s.destroy());s.on('error',()=>{});s.on('close',()=>{
      const cid=clients.get(s);
      if(clients.delete(s)){
        try{onClientClose(cid);}catch{}
        if(!clients.size)onEmpty();
      }
      all.delete(s);
    });
    lines(s,msg=>{
      if(!msg||typeof msg!=='object')return s.destroy();
      if(!cn){if(!hex(msg.hello))return s.destroy();cn=msg.hello;sn=nonce();writer(s,{challenge:sn,proof:mac(key,'host',cn,sn)});return;}
      if(!authed){if(!equal(msg.proof,mac(key,'ui',cn,sn)))return s.destroy();s.setTimeout(0);authed=true;clientId='c'+(++clientSeq);clients.set(s,clientId);writer(s,{ready:1});return;}
      if(!Number.isSafeInteger(msg.id)||msg.id<1||typeof msg.method!=='string'||msg.method.length>40||pending>=64)return s.destroy();
      pending++;Promise.resolve().then(()=>handle(msg.method,msg.input,{clientId})).then(value=>writer(s,{id:msg.id,ok:true,value}),
        e=>writer(s,{id:msg.id,ok:false,error:publicError(e).code})).finally(()=>pending--);
    },()=>authed);
  });server.maxConnections=24;
  return new Promise((resolve,reject)=>{
    server.once('error',reject);server.listen(file,()=>{server.removeListener('error',reject);resolve({
      notify:(v,filter)=>{for(const [s,cid] of clients){if(!filter||filter(cid))writer(s,{change:v});}},
      close:()=>new Promise(r=>{server.close(r);for(const s of all)s.destroy();})
    });});
  });
}
function connect({file,key,onChange=()=>{},onClose=()=>{}}){
  return new Promise((resolve,reject)=>{
    const s=net.connect(file),cn=nonce(),pending=new Map();let ready=false,sn='',seq=0;
    const timer=setTimeout(()=>{reject(new DeskError('timedOut'));s.destroy();},3000);
    s.once('connect',()=>writer(s,{hello:cn}));
    s.on('error',e=>{if(!ready)reject(e);});
    s.once('close',()=>{clearTimeout(timer);if(!ready)reject(new DeskError('denied'));
      for(const p of pending.values()){clearTimeout(p.timer);p.reject(new DeskError('internal'));}pending.clear();if(ready)onClose();});
    lines(s,msg=>{
      if(!sn){if(!hex(msg.challenge)||!equal(msg.proof,mac(key,'host',cn,msg.challenge)))return s.destroy();
        sn=msg.challenge;writer(s,{proof:mac(key,'ui',cn,sn)});return;}
      if(!ready){if(msg.ready!==1)return s.destroy();ready=true;clearTimeout(timer);resolve({
        close:()=>s.destroy(),
        call:(method,input)=>new Promise((res,rej)=>{
          if(s.destroyed||pending.size>=64)return rej(new DeskError('busy'));
          const interactive=['tools.call','agent.tools.call','chatText.finish'].includes(method)||method==='library.talk'&&Array.isArray(input?.attachmentIds)&&input.attachmentIds.length>0;
          const id=++seq,t=setTimeout(()=>{pending.delete(id);rej(new DeskError('timedOut'));},interactive?230000:35000);
          pending.set(id,{resolve:res,reject:rej,timer:t});writer(s,{id,method,input});
        })
      });return;}
      if(msg.change){onChange(msg.change);return;}
      const p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);clearTimeout(p.timer);
      if(msg.ok===true)p.resolve(msg.value);else p.reject(new DeskError(Object.hasOwn(messages,msg.error)?msg.error:'internal'));
    },()=>ready);
  });
}
module.exports={keyFor,address,listen,connect};
