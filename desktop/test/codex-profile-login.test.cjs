'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const {codexAccounts}=require('../src/core/codex-accounts.cjs'),{loginController}=require('../src/core/codex-profile-login.cjs');
const {older}=require('../src/service/manager.cjs');
function env(t){const h=fs.mkdtempSync(path.join(os.tmpdir(),'ox-local-oauth-'));const a=codexAccounts({home:h,factoryHome:path.join(h,'factory')});
 fs.mkdirSync(path.join(h,'factory'));t.after(()=>fs.rmSync(h,{recursive:true,force:true,maxRetries:5}));return {a,h};}
const scan=async()=>[{id:'codex',found:true,file:'official-fixture'}];
test('operator login creates isolated profile, vendor OAuth never captured or sent to renderer, existing profile is idempotent',async t=>{
 const {a}=env(t);let identity=false,spawned=0,actual;
 const c=loginController({accounts:a,scan,identify:async()=>identity?{state:'available',key:'a'.repeat(64)}:{state:'login'},launch(f,args,opts){
   assert.equal(f,'official-fixture');assert.equal(args.at(-1),'login');assert.equal(opts.stdio,'ignore');assert.equal(opts.shell,false);assert.equal(opts.env.CODEX_HOME,opts.env.CODEX_SQLITE_HOME);actual=opts.env.CODEX_HOME;spawned++;
   const p=new EventEmitter();setImmediate(()=>{identity=true;p.emit('close',0)});return p;}});
 const v=await c.login({label:'另一账号'});assert.equal(v.label,'另一账号');assert.equal(v.state,'available');assert.deepEqual(Object.keys(v).sort(),['id','label','state']);assert.equal(a.resolve(v.id).home,actual);assert.equal(a.selection(),'default');
 assert.equal(spawned,1);assert.deepEqual(await c.login({id:v.id}),v);assert.equal(spawned,1);
 for(const id of ['default','factory'])await assert.rejects(c.login({id}),{code:'denied'});
 await assert.rejects(c.login({label:'x',id:v.id}),{code:'invalid'});c.close();await assert.rejects(c.login({id:v.id}),{code:'cancelled'});
});
test('failed, duplicate or cancelled login never changes default and never replaces existing login',async t=>{
 const {a,h}=env(t);a.create('second','账号二');a.create('reference','外部',path.join(h,'factory'));let notify,stopped=0;const started=new Promise(r=>notify=r);
 const c=loginController({accounts:a,scan,identify:async()=>({state:'login'}),launch(){const p=new EventEmitter();p.kill=()=>{stopped++};notify();return p;}});
 await assert.rejects(c.login({id:'reference'}),{code:'denied'});assert.equal(a.list().items.find(p=>p.id==='reference').loginAllowed,false);
 const pending=c.login({id:'second'});await started;await assert.rejects(c.login({label:'重复'}),{code:'loginBusy'});c.close();await assert.rejects(pending,{code:'cancelled'});assert.equal(stopped,1);assert.equal(a.selection(),'default');
});
test('isolated accounts preview surfaces a pending idle-only upgrade from a prior stable install',()=>{assert.equal(older('0.1.29','0.1.30-accounts.2'),true);assert.equal(older('0.1.30','0.1.30-accounts.2'),false);});
