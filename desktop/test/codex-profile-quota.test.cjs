'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {openRuntime}=require('../src/core/runtime.cjs'),{codexAccounts}=require('../src/core/codex-accounts.cjs');
test('named quota coalesces per login, distinguishes signed-out from failed and never substitutes the default',async t=>{
 const h=fs.mkdtempSync(path.join(os.tmpdir(),'ox-account-quota-')),a=codexAccounts({home:h,factoryHome:path.join(h,'none')});
 for(const id of ['one','two','none','offline'])a.create(id,id);const calls=[];
 const rt=openRuntime(h,{accounts:a,scan:async()=>[{id:'codex',found:true,file:'fixture'}],
 identifyAccount:async(_r,p)=>['one','two'].includes(p.id)?{state:'available',key:(p.id==='one'?'1':'2').repeat(64)}:{state:p.id==='none'?'login':'unavailable'},
 readAccountWindows:async(row,wd,home)=>{assert.equal(home,a.resolve(row.account.id).home);calls.push(row.account.id);return [{label:'7 天',remainingPercent:row.account.id==='one'?92:7,resetAt:'2026-12-18T10:00:00Z'}];}});
 t.after(()=>{rt.close();fs.rmSync(h,{recursive:true,force:true,maxRetries:4})});
 const [one,also,two,none,offline]=await Promise.all(['one','one','two','none','offline'].map(id=>rt.profileQuota({id})));
 assert.deepEqual(one,also);assert.equal(one.windows[0].remaining,92);assert.equal(two.windows[0].remaining,7);assert.ok(Number.isFinite(two.windows[0].resetAt));assert.equal(none.state,'login');assert.deepEqual(offline,{state:'unavailable',windows:[]});assert.deepEqual(calls.sort(),['one','two']);assert.deepEqual(await rt.profileQuota({id:'one'}),one);
});

test('the overview includes every configured Codex profile with its own quota and refreshes when a profile is added',async t=>{
 const h=fs.mkdtempSync(path.join(os.tmpdir(),'ox-account-overview-')),a=codexAccounts({home:h,factoryHome:path.join(h,'none')});
 a.create('one','工作号');a.create('two','备用号');
 const seen=[];
 const rt=openRuntime(h,{accounts:a,scan:async()=>[{id:'codex',found:true,file:'fixture'}],
  identifyAccount:async(_row,p)=>p.id==='two'?{state:'login'}:{state:'available',key:(p.id==='one'?'1':'2').repeat(64)},
  readAccountWindows:async(row)=>{seen.push(row.account.id);return [{label:'7 天',group:'Codex',remainingPercent:row.account.id==='one'?8:92,resetAt:'2026-12-18T10:00:00Z'}];}});
 t.after(()=>{rt.close();fs.rmSync(h,{recursive:true,force:true,maxRetries:4})});
 const rows=(await rt.accountQuota()).accounts.filter(x=>x.provider==='codex');
 assert.deepEqual(rows.map(x=>[x.profileId,x.label,x.state,x.windows[0]?.remainingPercent]),[
  ['default','桌面默认','available',92],['one','工作号','available',8],['two','备用号','login',undefined]
 ]);
 assert.equal(rows[1].windows[0].resetAt,'2026-12-18T10:00:00.000Z');
 assert.equal(rows[1].windows[0].group,'Codex');
 assert.deepEqual((await rt.profileQuota({id:'one'})).windows.map(w=>w.remaining),[8]);
 assert.deepEqual(seen.sort(),['default','one']);
 a.create('three','第三号');
 assert.ok((await rt.accountQuota()).accounts.some(x=>x.profileId==='three'));
});
