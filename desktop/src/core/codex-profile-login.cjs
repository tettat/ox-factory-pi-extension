'use strict';
// Local operator action only. The vendor opens its own browser. Do not capture or log OAuth output.
const {spawn}=require('node:child_process'),{randomUUID}=require('node:crypto');
const {keys,fail,DeskError}=require('./errors.cjs'),{codexAccounts,profileEnv,loginArgs}=require('./codex-accounts.cjs');
const {discover,cliEnv}=require('./providers.cjs'),{identity}=require('./codex-identity.cjs');
function loginController({accounts=codexAccounts(),scan=discover,identify=identity,launch=spawn,timeout=5*60*1000}={}){
 let pending=false,closed=false,abort=null;
 async function login(input={}){
   keys(input,['id','label']);if((input.id!==undefined)===(input.label!==undefined))fail('invalid');if(closed)fail('cancelled');if(pending)fail('loginBusy');pending=true;
   try{
    const row=(await scan()).find(r=>r.id==='codex'&&r.found);if(!row)fail('missing');
    if(closed)fail('cancelled');
    const id=input.id??accounts.create('acct-'+randomUUID().slice(0,16),input.label).id,p=accounts.resolve(id);
    if(id==='default'||id==='factory'||p.external)fail('denied');
    let status=await identify(row,p);if(closed)fail('cancelled');
    if(status.state==='login'){
      await new Promise((yes,no)=>{
        let settled=false,t;const finish=(ok,code)=>{if(settled)return;settled=true;clearTimeout(t);abort=null;ok?yes():no(new DeskError(code));};
        const c=launch(row.file,[...loginArgs(p),'login'],{cwd:p.home,env:profileEnv(cliEnv(),p),stdio:'ignore',windowsHide:true,shell:false});
        abort=()=>{try{c.kill();}finally{finish(false,'cancelled');}};
        t=setTimeout(()=>{try{c.kill();}finally{finish(false,'timedOut');}},timeout);t.unref?.();c.once('error',()=>finish(false,'codexLoginUnverified'));c.once('close',code=>finish(code===0,'codexLoginUnverified'));
      });
      if(closed)fail('cancelled');status=await identify(row,p);
    }
    if(closed)fail('cancelled');
    if(status.state!=='available'||!status.key)fail('codexLoginUnverified');
    accounts.pin(id,status.key);return {id,label:p.label,state:'available'};
   }finally{pending=false;}
 }
 return {login,close(){closed=true;abort?.();}};
}
module.exports={loginController};
