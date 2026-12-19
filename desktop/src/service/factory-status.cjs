'use strict';
const os=require('node:os'),path=require('node:path'),net=require('node:net');
const {plain,norm}=require('../core/library.cjs');
const {fail}=require('../core/errors.cjs');
const QR=require('../vendor/qr');
const fresh=(n,limit)=>Number.isFinite(n)&&n<=Date.now()+2000&&n>=Date.now()-limit;
function localOrigin(c,interfaces){
  if(!c||!['http','https'].includes(c.transport)||net.isIP(c.address)!==4||!Number.isInteger(c.port)||c.port<=0||c.port>65535)return null;
  const [a,b]=c.address.split('.').map(Number);if(!(a===10||a===192&&b===168||a===172&&b>=16&&b<=31))return null;
  if(!Object.values(interfaces).flat().some(i=>i&&!i.internal&&i.address===c.address))return null;
  const origin=new URL(c.transport+'://'+c.address+':'+c.port).origin;return c.origin===origin?origin:null;
}
async function lan(root,interfaces=os.networkInterfaces()){
  if(!root)return null;
  try{
    const dir=path.join(root,'..','mobile-lan'),c=await plain(path.join(dir,'lan-config.json'),65536);
    if(typeof c.stateDir!=='string'||norm(c.stateDir)!==norm(dir))return null;
    const origin=localOrigin(c,interfaces);if(!origin)return null;
    const h=await plain(path.join(dir,'hub-health.json'),8192);if(h.status!=='listening'||!fresh(h.observedAt,20000))return null;
    // Match a currently listening, locally configured Hub; never follow redirects or send credentials.
    const r=await fetch(origin+'/health',{redirect:'error',signal:AbortSignal.timeout(1500)});
    if(!r.ok||!r.headers.get('content-type')?.includes('application/json')){await r.body?.cancel();return null;}
    const reader=r.body.getReader(),chunks=[];let n=0;
    try{while(true){const {done,value}=await reader.read();if(done)break;if((n+=value.length)>4096){await reader.cancel();return null;}chunks.push(value);}}finally{reader.releaseLock();}
    const b=JSON.parse(Buffer.concat(chunks));return b?.ok&&b.service==='ox-factory-mobile-hub'?origin:null;
  }catch{return null;}
}
function qr(origin){
  if(!origin)fail('missing');
  // Never encode an account, password, invitation, token, or session cookie.
  const q=new QR(-1,0);q.addData(origin+'/');q.make();
  return {origin,modules:q.modules.map(r=>r.map(b=>b?'1':'0').join(''))};
}
async function employeeState(root,bridge){
  if(!root)return 'unknown';
  try{const s=await plain(path.join(root,'..','service','supervisor-status.json'),512*1024);
    if(!fresh(Date.parse(s.observedAt),Math.min(60000,Math.max(15000,(s.intervalSeconds||5)*3000))))return 'unknown';
    if(s.healthy?.pi===false||s.healthy?.web===false)return 'offline';
    if(s.healthy?.pi===true&&s.healthy?.web===true&&await bridge.verified(root))return 'online';
  }catch{}return 'unknown';
}
async function status(lib,bridge,runtime){
  let running=null,queued=null;
  try{await lib.load();if(lib.root){const jobs=[...lib.index.values()];running=jobs.filter(j=>j.status==='running').length;queued=jobs.filter(j=>j.status==='queued').length;}}catch{}
  const [employeeService,lanOrigin]=await Promise.all([employeeState(lib.root,bridge),lan(lib.root)]);
  return {core:'online',nativeRunning:runtime.activeCount(),employeesRunning:running,employeesQueued:queued,employeeService,lanOrigin};
}
module.exports={localOrigin,lan,qr,status,employeeState};
