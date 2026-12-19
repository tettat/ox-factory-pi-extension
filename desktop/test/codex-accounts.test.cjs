'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {codexAccounts,profileEnv,loginArgs}=require('../src/core/codex-accounts.cjs'),{openRuntime}=require('../src/core/runtime.cjs');
function fixture(t){const h=fs.mkdtempSync(path.join(os.tmpdir(),'ox-acct-'));const a=codexAccounts({home:h,factoryHome:path.join(h,'not-configured')});t.after(()=>fs.rmSync(h,{recursive:true,force:true,maxRetries:5}));return {h,a};}
test('does not scan or copy logins, stores only aliases, enforces distinct homes and operator-only links',t=>{
 const {h,a}=fixture(t);const home=path.join(h,'external');fs.mkdirSync(home);fs.writeFileSync(path.join(home,'fixture-record'),'untouched');
 a.create('work','工作');a.create('home','私人');a.create('existing','已登录目录',home);
 assert.deepEqual(a.list().items.map(x=>x.id),['default','existing','home','work']);assert.notEqual(a.resolve('home').home,a.resolve('work').home);
 assert.equal(fs.readFileSync(path.join(home,'fixture-record'),'utf8'),'untouched');assert.deepEqual(fs.readdirSync(home),['fixture-record']);
 assert.equal(profileEnv({},a.resolve('work')).CODEX_SQLITE_HOME,a.resolve('work').home);assert.ok(loginArgs(a.resolve('work')).includes('cli_auth_credentials_store="file"'));assert.equal(loginArgs(a.resolve('existing')).length,0);
 assert.deepEqual(a.setDefault('work').defaultId,'work');assert.equal(codexAccounts({home:h}).selection(),'work');
 for(const bad of ['default','factory','../escape','x:y','com1','constructor'])assert.throws(()=>a.create(bad,'bad'));
 assert.throws(()=>a.create('work','overwrite'),{code:'conflict'});assert.ok(!JSON.stringify(a.list()).includes(h));
});
test('switch affects new sessions only; two accounts run simultaneously; failed or changed identity cannot run a turn',async t=>{
 const h=fs.mkdtempSync(path.join(os.tmpdir(),'ox-split-')),a=codexAccounts({home:h,factoryHome:path.join(h,'none')});a.create('first','甲');a.create('second','乙');
 const calls=[],start=[],release=[];let swapped=false;
 const opts={accounts:a,scan:async()=>[{id:'codex',found:true,file:'fake'}],check:async()=>{},
   identifyAccount:async(row,p)=>({state:'available',key:(p.id==='second'?'2':swapped?'3':'1').repeat(64)}),
   run:async i=>{calls.push(i);i.onBind(i.nativeId||randomUUID());const unblock=new Promise(r=>release.push(r));start.shift()?.();await unblock;return 'fixture answer';}};
 let r=openRuntime(h,opts);t.after(()=>{r.close();fs.rmSync(h,{recursive:true,force:true,maxRetries:5});});
 a.setDefault('first');const one=r.create({title:'一'});const legacy=r.store.create({title:'遗留',providerId:'codex'});a.setDefault('second');const two=r.create({title:'二'}),explicit=r.create({providerId:'codex',title:'三',codexAccount:'first'});
 assert.equal(r.get({id:one.id}).session.codexAccount,'first');assert.equal(two.codexAccount,'second');assert.equal(explicit.codexAccount,'first');assert.equal(r.store.raw(legacy.id).codexAccount,null);
 const msg=id=>({sessionId:id,operationId:randomUUID(),text:'测试'});
 r.send(msg(one.id));r.send(msg(two.id));for(let i=0;i<80&&calls.length<2;i++)await new Promise(y=>setTimeout(y,5));assert.equal(calls.length,2);
 assert.deepEqual(calls.map(x=>x.row.account.home).sort(),[a.resolve('first').home,a.resolve('second').home].sort());release.splice(0).forEach(f=>f());
 while(r.activeCount())await new Promise(y=>setTimeout(y,2));const native=r.store.raw(one.id).native_id;r.close();r=openRuntime(h,opts);
 swapped=true;r.send(msg(one.id));while(r.activeCount())await new Promise(y=>setTimeout(y,2));const last=r.get({id:one.id}).turns.at(-1);
 assert.equal(last.error.code,'codexLoginChanged');assert.equal(calls.length,2);assert.equal(r.store.raw(one.id).native_id,native);assert.equal(r.get({id:two.id}).turns.length,1);
 assert.throws(()=>r.create({providerId:'claude',codexAccount:'second'}),{code:'invalid'});assert.throws(()=>r.create({providerId:'codex',codexAccount:'missing'}),{code:'notFound'});
});
