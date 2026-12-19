'use strict';
// Read only the CLI's public account response. Never open auth.json or return email/tokens.
const {spawn}=require('node:child_process'),{createHash}=require('node:crypto');
const {cliEnv}=require('./providers.cjs'),{profileEnv,loginArgs}=require('./codex-accounts.cjs');
async function identity(row,profile,{launch=spawn,timeout=8000}={}){
 return new Promise(resolve=>{
  let c,t,done=false,buf='',total=0;
  function end(state,key=null){if(done)return;done=true;clearTimeout(t);try{c?.stdin.end();c?.kill();}catch{}resolve({state,key});}
  function send(req){c.stdin.write(JSON.stringify(req)+'\n');}
  try{
   c=launch(row.file,[...loginArgs(profile),'app-server','--listen','stdio://'],{env:profileEnv(cliEnv(),profile),windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
   t=setTimeout(()=>end('unavailable'),timeout);t.unref?.();c.once('error',()=>end('unavailable'));c.once('close',()=>end('unavailable'));c.stdin.on('error',()=>end('unavailable'));c.stderr.resume();
   c.stdout.setEncoding('utf8');c.stdout.on('data',chunk=>{total+=Buffer.byteLength(chunk);if(total>512*1024)return end('unavailable');buf+=chunk;
    let i;while(!done&&(i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);let m;try{m=JSON.parse(line);}catch{continue;}
     if(m.id!==1&&m.id!==2)continue;if(m.error)return end('unavailable');
     if(m.id===1){send({method:'initialized'});send({id:2,method:'account/read',params:{refreshToken:false}});continue;}
     const a=m.result?.account;if(!a)return end('login');
     const v=a.accountId||a.id||a.email;if(typeof v!=='string'||!v.trim()||v.length>1024)return end('unidentified');
     end('available',createHash('sha256').update(String(a.type)+':'+v.trim().toLowerCase()).digest('hex'));
    }});
   send({id:1,method:'initialize',params:{clientInfo:{name:'ox_profile_check',version:'1'},capabilities:{experimentalApi:true}}});
  }catch{end('unavailable');}
 });
}
module.exports={identity};
