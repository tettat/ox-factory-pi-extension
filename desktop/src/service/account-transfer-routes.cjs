'use strict';
const path=require('node:path'),fs=require('node:fs');
const {fail,keys}=require('../core/errors.cjs');
const {codexAccounts}=require('../core/codex-accounts.cjs');
const {validate,sessionAction}=require('../core/codex-transfer.cjs');
const {employeeAction}=require('./employee-account-transfer.cjs');
const store=require('../core/codex-follow.cjs');
const {factorySwitch}=require('./codex-factory-switch.cjs');
// Older UI-compatible cores already implement per-turn account and principal
// checks and context bootstrap. Never open a second runtime (it recovers jobs).
// Use the same atomic transaction on that known v3 store, with no migrations.
function legacyDb(dir,legacyConnected,fn,write){
  const file=path.join(dir,'desktop.sqlite');
  if(!legacyConnected()||!fs.lstatSync(file).isFile()||path.relative(file,fs.realpathSync(file))!=='')fail('desktopCoreUnavailable');
  const db=new (require('node:sqlite').DatabaseSync)(file,{readOnly:!write});
  try{
    if(db.prepare('PRAGMA user_version').get().user_version!==3)fail('incompatible');
    db.exec('PRAGMA busy_timeout=500; PRAGMA foreign_keys=ON;');
    return fn(db);
  }finally{db.close();}
}
function accountTransferRoutes(opts){
  const {business,dir,legacyConnected=()=>false,diagnostic,accounts=codexAccounts()}=opts;
  const withDb=opts.withDb||((fn,write)=>legacyDb(dir,legacyConnected,fn,write));
  const options={...opts,withDb,accounts};
  const fleet=factorySwitch(options);
  // Lifecycle operations are deliberately separate from renderer-visible IPC.
  if(opts.lifecycle)Object.assign(opts.lifecycle,fleet,{
    branched(record){
      if(!legacyConnected()||record?.providerId!=='codex'||record.codexAccount)return record;
      const selected=accounts.selection();
      if(selected==='default')return record;
      return withDb(db=>store.atomic(db,()=>{
        const r=db.prepare("UPDATE sessions SET codex_account=? WHERE id=? AND provider_id='codex' AND codex_account IS NULL AND native_id IS NULL AND pending_binding=0 AND context IS NOT NULL AND NOT EXISTS (SELECT 1 FROM turns WHERE session_id=? AND state='running')").run(selected,record.id,record.id);
        if(!r.changes)return record;
        store.remember(db,record.id,true);
        return {...record,codexAccount:selected};
      }),true);
    },
    async created(input,record){
      if(!legacyConnected()||record?.providerId!=='codex'||!record.codexAccount)return;
      withDb(db=>store.remember(db,record.id,input?.codexAccount===undefined),true);
    }
  });
  const inProgress=new Set();
  async function run(name,i){
    if(diagnostic)fail('denied');
    if(!opts.withDb){
      if(opts.ensurePeer)await opts.ensurePeer();
      if(!legacyConnected())return business(name,i);
    }
    if(name==='accounts.factoryStatus')return fleet.status(i);
    if(name==='accounts.switchFactory')return fleet.start(i);
    const set=name==='accounts.setFollow',write=name!=='accounts.binding';
    if(set){
      keys(i,['kind','id','expected','follow']);validate({kind:i.kind,id:i.id},false);
      if(typeof i.follow!=='boolean'||typeof i.expected!=='string'||!/^[0-9a-f]{64}$/.test(i.expected))fail('invalid');
    }else validate(i,write);
    const op=i.kind+':'+i.id;
    if(write&&inProgress.has(op))fail('codexSwitchBusy');
    if(write)inProgress.add(op);
    try{
      if(i.kind==='session'&&!opts.withDb){
        // Verify the authenticated peer recognizes the ID, without replaying
        // any request or trusting a database path supplied by a renderer.
        const info=await require('../core/long-chat.cjs').readText(business,'get',{id:i.id,limit:1});
        if(info?.session?.id!==i.id||info.session.providerId!=='codex')fail('unsupported');
      }
      const policy=withDb(store.plan,false),epoch=policy?.epoch??null;
      const action=i.kind==='employee'?employeeAction:sessionAction;
      const local={...options,epoch,policy,follow:set&&i.follow,guard:()=>withDb(db=>store.guard(db,epoch),false)};
      if(set){
        const b=await action(local,{kind:i.kind,id:i.id},false);
        if(i.expected!==b.expected)fail('codexSwitchChanged');
        i={kind:i.kind,id:i.id,expected:i.expected,accountId:i.follow&&policy?policy.target:b.accountId};
      }
      const result=await action(local,i,write);
      if(write&&policy&&i.kind==='employee')
        withDb(db=>store.progress(db,epoch,i.kind,i.id,result.follow?'applied':'pinned'),true);
      return result;
    }finally{if(write)inProgress.delete(op);}
  }
  return Object.fromEntries(['accounts.binding','accounts.switch','accounts.setFollow','accounts.factoryStatus','accounts.switchFactory'].map(n=>[n,i=>run(n,i)]));
}
const legacyBuild=build=>/^0\.1\.30-accounts\.(?:[3-9]|10)$/.test(build);
module.exports={accountTransferRoutes,legacyBuild,legacyDb};
