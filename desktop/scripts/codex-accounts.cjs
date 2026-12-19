'use strict';
// Local, operator-invoked. Only "serve" starts an authenticated loopback listener; OAuth stays with the vendor.
const {spawn}=require('node:child_process');
const {codexAccounts,profileEnv,loginArgs,localExisting}=require('../src/core/codex-accounts.cjs'),{discover,cliEnv}=require('../src/core/providers.cjs');
const {identity}=require('../src/core/codex-identity.cjs'),{readCodex}=require('../src/service/account-quota.cjs');
async function main(args){
 const [op='list',id,...name]=args,A=codexAccounts();
 if(op==='add'){console.log(JSON.stringify(A.create(id,name.join(' ')||id)));return;}
 if(op==='use'){console.log(JSON.stringify({defaultId:A.setDefault(id).defaultId}));return;}
 const row=(await discover()).find(p=>p.id==='codex'&&p.found);if(!row)throw Error('未找到本机 Codex CLI');
 if(op==='attach'){
   const [home,...label]=name;if(!localExisting(home))throw Error('请指定已登录的本机 Codex 配置目录');
   const found=await identity(row,{id:'external',home,external:true});if(found.state!=='available')throw Error('未识别到独立 Codex 登录；没有导入或改动凭据');
   const added=A.create(id,label.join(' ')||id,home);A.pin(id,found.key);console.log(JSON.stringify(added));return;
 }
 if(op==='list'){
   const list=A.list(),seen=new Map(),items=[];
   for(const p of list.items){const v=await identity(row,A.resolve(p.id)),same=v.key&&seen.get(v.key);if(v.key&&!same)seen.set(v.key,p.id);items.push({...p,state:v.state,...(same?{sameLoginAs:same}:{})});}
   console.log(JSON.stringify({defaultId:list.defaultId,items}));return;
 }
 const p=A.resolve(id);
 if(op==='quota'){const who=await identity(row,p);if(who.state!=='available'){console.log(JSON.stringify({id,state:who.state}));return;}const windows=await readCodex({...row,account:p},process.cwd(),p.home);console.log(JSON.stringify({id,windows}));return;}
 if(op==='serve'){
   if(['default','factory'].includes(id)||p.external)throw Error('仅可托管由 add 新建的独立账号目录；不重复托管已有客户端');
   const who=await identity(row,p);if(!who.key)throw Error('请先完成此账号的官方登录');
   const ctrl=new AbortController(),stop=()=>ctrl.abort();process.once('SIGINT',stop);process.once('SIGTERM',stop);
   try{await require('../src/service/codex-profile-server.cjs').serve(row,p,{signal:ctrl.signal,expected:who.key,onReady:r=>console.log(JSON.stringify(r))});}
   finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}return;
 }
 if(op==='chat'||op==='resume'){
   if(op==='resume'&&(name.length!==1||!/^[-0-9a-f]{36}$/i.test(name[0])))throw Error('请提供该账号的会话 ID');
   if(op==='chat'&&name.length)throw Error('chat 只接受账号代号，在会话里输入问题');
   const who=await identity(row,p);if(who.state!=='available'||!who.key)throw Error('此账号未登录，不会改用别的账号');
   A.pin(id,who.key);
   const c=spawn(row.file,[...loginArgs(p),...(op==='resume'?['resume',name[0]]:[])],{env:profileEnv(cliEnv(),p),cwd:process.cwd(),stdio:'inherit',shell:false});
   const exit=await new Promise((ok,no)=>{c.once('error',no);c.once('close',ok)});if(exit!==0)throw Error('该账号会话已退出：'+exit);return;
 }
 if(op==='login'){
   if(['default','factory'].includes(id)||p.external)throw Error('不更换现有登录；请先 add 一个新的账号代号');
   const r=await identity(row,p);if(r.state==='available'){console.log('该账号已经登录；要加另一个账号，请新建代号。');return;}
   if(r.state!=='login')throw Error('未确认此账号为空，不覆盖登录');
   // Native console + normal vendor browser confirmation. No codes in factory messages or logs.
   const c=spawn(row.file,[...loginArgs(p),'login'],{env:profileEnv(cliEnv(),p),cwd:p.home,stdio:'inherit',shell:false});
   const exit=await new Promise((ok,no)=>{c.once('error',no);c.once('close',ok)});if(exit!==0)throw Error('登录未完成');
   const signed=await identity(row,p);if(signed.state!=='available'||!signed.key)throw Error('未能确认登录，请用 list 核对');A.pin(id,signed.key);console.log('账号已登录：'+p.label);return;
 }
 throw Error('用法：list | add <代号> [名称] | attach <代号> <本机已登录目录> [名称] | login <代号> | chat <代号> | resume <代号> <会话ID> | serve <代号> | use <代号> | quota <代号>');
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e?.code==='notFound'?'找不到账号代号':(e?.code?'操作失败：'+e.code:e.message));process.exitCode=1;});
module.exports={main};
