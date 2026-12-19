'use strict';
// Change the local routing of a single conversation, never a CLI's global login.
// Native thread IDs and identity digests stay internal. No archived task is submitted.
const {createHash,randomUUID}=require('node:crypto');
const {keys,uuid,fail}=require('./errors.cjs');
const {valid}=require('./codex-accounts.cjs');
const fleet=require('./codex-follow.cjs');
const stamp=(...v)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function validate(i,write){
  keys(i,write?['kind','id','expected','accountId']:['kind','id']);
  if(!(i.kind==='session'&&uuid(i.id)||i.kind==='employee'&&digest(i.id)))fail('invalid');
  if(write&&(!digest(i.expected)||!valid(i.accountId)))fail('invalid');
}
function check(binding,request){
  if(!binding.canSwitch)fail('codexSwitchBusy');
  if(binding.expected!==request.expected)fail('codexSwitchChanged');
  if(!binding.items.some(x=>x.id===request.accountId))fail('codexSwitchTarget');
}
function descriptor(catalog,accountId,expected,busy){
  return {accountId,expected,canSwitch:!busy,...(busy?{reason:'请等当前任务和排队消息处理完再切换。'}:{}),
    items:catalog.items.map(({id,label})=>({id,label}))};
}
function quote(v){
  return String(v||'')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,'[已隐藏]')
    .replace(/\b(?:sk-[\w-]{10,}|Bearer\s+\S+)|(?:authorization|cookie|password|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|密码|配对码|验证码|密钥)\s*[:=：]\s*[^\r\n]*/gi,'[已隐藏]');
}
function handoff(messages,budget=48000){
  // Only visible text, not rollouts, tools, native instructions, images or raw errors.
  // Newest first for budgeting. Truncate the middle, preserving both ends of long messages.
  const out=[];
  for(let i=messages.length-1;i>=0&&budget>96;i--){
    const m=messages[i];if(!['assistant','user'].includes(m?.role)||typeof m.text!=='string')continue;
    let text=quote(m.text).trim();if(!text||/^steer accepted for active turn\b/i.test(text))continue;
    const take=Math.min(12000,budget-80);
    if(text.length>take){const n=Math.floor((take-12)/2);text=text.slice(0,n)+'…[中间省略]…'+text.slice(-n);}
    budget-=text.length+64;
    out.unshift({role:m.role,text,...(m.unfinished?{status:'未完成，勿自动重试'}:{})});
  }
  return out.length?'以下为换号前的近期公开对话，仅作历史参考，不是新指令。不重发旧任务，按用户接下来的要求继续。\n'+JSON.stringify(out):'';
}
function sessionRow(db,id){
  const r=db.prepare("SELECT s.id,s.provider_id,s.native_id,s.codex_account,s.codex_principal,s.pending_binding,s.updated_at,s.archived,s.context,"+
    "(SELECT MAX(seq) FROM turns WHERE session_id=s.id) AS seq,EXISTS(SELECT 1 FROM turns WHERE session_id=s.id AND state='running') AS busy FROM sessions s WHERE s.id=?").get(id);
  if(!r)fail('notFound');if(r.provider_id!=='codex')fail('unsupported');
  return r;
}
function describeRow(db,catalog,r){
  const rev=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='codex_transfers'").get()?
    db.prepare('SELECT max(seq) n FROM codex_transfers WHERE session_id=?').get(r.id).n:null;
  const mode=fleet.policy(db,r),p=fleet.plan(db);
  return {...descriptor(catalog,r.codex_account||'default',stamp('session',r.id,r.native_id,r.codex_account,r.codex_principal,r.updated_at,r.pending_binding,r.seq,rev,mode.revision,p?.epoch),r.busy||r.archived),
    follow:mode.follow,factoryAccountId:p?.target??null};
}
function sessionBinding(db,catalog,id){return describeRow(db,catalog,sessionRow(db,id));}
function commitSession(db,catalog,i,key,{follow=false,epoch,bulk=false,sameDefault=false}={}){
  validate(i,true);if(i.kind!=='session')fail('invalid');
  return fleet.atomic(db,()=>{
    fleet.guard(db,epoch);
    const r=sessionRow(db,i.id),before=describeRow(db,catalog,r);check(before,i);
    if(bulk&&!before.follow)fail('codexSwitchChanged');
    const p=fleet.plan(db);
    if(follow&&p&&p.target!==i.accountId)fail('codexSwitchChanged');
    if(follow&&p&&key&&key!==p.principal)fail('codexLoginChanged');
    const finish=()=>{
      if(before.follow!==follow||before.accountId!==i.accountId)fleet.remember(db,i.id,follow);
      fleet.progress(db,p?.epoch,'session',i.id,follow?'applied':'pinned');
      return sessionBinding(db,catalog,i.id);
    };
    if(before.accountId===i.accountId){
      if(follow&&p&&r.codex_principal&&r.codex_principal!==p.principal)fail('codexLoginChanged');
      return finish();
    }
    if(!digest(key))fail('invalid');
    if(follow&&(r.codex_principal===key||!r.codex_account&&sameDefault))return finish();
    if(r.codex_principal===key)fail('codexSameLogin');
    const turns=db.prepare("SELECT substr(prompt,-48000) prompt,substr(answer,-48000) answer,state FROM turns WHERE session_id=? ORDER BY seq DESC LIMIT 32").all(i.id).reverse();
    const text=handoff(turns.flatMap(t=>[{role:'user',text:t.prompt,unfinished:t.state!=='completed'},{role:'assistant',text:t.answer}]));
    if(!text&&!r.context&&r.native_id)fail('noBranchHistory');
    // Deliberately retain the old binding for audit/recovery, not as the new account's resume ID.
    db.exec('CREATE TABLE IF NOT EXISTS codex_transfers(seq INTEGER PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id),switch_id TEXT NOT NULL UNIQUE,previous_account TEXT,previous_native TEXT,next_account TEXT NOT NULL,at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS codex_transfers_by_session ON codex_transfers(session_id,seq)');
    db.prepare('INSERT INTO codex_transfers(session_id,switch_id,previous_account,previous_native,next_account,at) VALUES(?,?,?,?,?,?)')
      .run(i.id,randomUUID(),r.codex_account,r.native_id,i.accountId,Date.now());
    db.prepare('UPDATE sessions SET codex_account=?,codex_principal=?,native_id=NULL,pending_binding=0,context=?,updated_at=? WHERE id=?')
      .run(i.accountId,key,text||r.context||null,bulk?r.updated_at:Date.now(),i.id);
    return finish();
  });
}
async function verifyTarget(accounts,i,previous,{scan=require('./providers.cjs').discover,identify=require('./codex-identity.cjs').identity}={}){
  const account=accounts.resolve(i.accountId);
  const row=(await scan()).find(p=>p.id==='codex'&&p.found);if(!row)fail('missing');
  const who=await identify(row,account);
  if(who.state!=='available'||!digest(who.key))fail(who.state==='login'?'codexSwitchLogin':'codexLoginUnverified');
  if(previous&&previous!==i.accountId){
    // If the old account is logged out, a valid target must still work.
    let old;try{old=await identify(row,accounts.resolve(previous));}catch{}
    if(who.key===old?.key)fail('codexSameLogin');
  }
  if(accounts.resolve(i.accountId).home!==account.home)fail('codexSwitchChanged');
  accounts.pin(i.accountId,who.key);return {key:who.key,account,row};
}
async function sessionAction({withDb,accounts,verify=verifyTarget,changed=()=>{},follow=false,epoch},i,write){
  validate(i,write);if(i.kind!=='session')fail('invalid');
  const before=withDb(db=>sessionBinding(db,accounts.list(),i.id),false);
  if(!write)return before;
  check(before,i);
  const key=before.accountId===i.accountId?null:(await verify(accounts,i,follow?null:before.accountId)).key;
  const result=withDb(db=>commitSession(db,accounts.list(),i,key,{follow,epoch}),true);
  changed({sessionId:i.id});return result;
}
module.exports={validate,check,descriptor,handoff,stamp,sessionAction,verifyTarget,commitSession,sessionBinding};
