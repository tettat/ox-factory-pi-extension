'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {codexAccounts}=require('../src/core/codex-accounts.cjs');
const {DeskError}=require('../src/core/errors.cjs');
const {profileCatalogRoutes}=require('../src/service/profile-catalog-compat.cjs');
function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'ox-catalog-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5}));
  const factoryHome=path.join(home,'.ox-factory-codex');fs.mkdirSync(factoryHome);
  const a=codexAccounts({home,factoryHome}),base=path.join(home,'.ox-factory-codex-accounts');
  a.create('second','第二账号');
  const raw=path.join(base,'factory-probe');fs.mkdirSync(raw);
  fs.writeFileSync(path.join(raw,'config.toml'),'synthetic marker');
  return {home,base,a,raw};
}
test('bare homes, incomplete and malformed registrations do not hide healthy aliases or cause any write',t=>{
  const {a,base,raw}=fixture(t);
  for(const [id,payload] of [['broken','{'],['bad-shape','null'],['missing-home','{"id":"missing-home","label":"fixture"}']]){
    const p=path.join(base,id);fs.mkdirSync(p);fs.writeFileSync(path.join(p,'profile.json'),payload);
  }
  const get=()=>a.list().items.map(({id})=>id);
  assert.deepEqual(get(),['default','factory','second']);assert.equal(a.scanCatalog().skipped,4);
  assert.equal(a.list().defaultId,'default');assert.deepEqual(fs.readdirSync(raw),['config.toml']);
  assert.equal(fs.readFileSync(path.join(raw,'config.toml'),'utf8'),'synthetic marker');
  assert.equal(fs.existsSync(path.join(base,'selected.json')),false);
  assert.equal(a.setDefault('second').defaultId,'second');assert.equal(a.selection(),'second');
  assert.throws(()=>a.resolve('factory-probe'));assert.throws(()=>a.setDefault('factory-probe'));
  assert.equal(a.selection(),'second');
});
test('a lost selection does not hide the others or silently rebind sessions to a different identity',t=>{
  const {a,base}=fixture(t);
  a.setDefault('second');fs.renameSync(path.join(base,'second','profile.json'),path.join(base,'second','saved'));
  const r=a.list();assert.deepEqual(r.items.map(p=>p.id),['default','factory']);assert.equal(r.defaultId,null);
  assert.throws(()=>a.selection());assert.equal(JSON.parse(fs.readFileSync(path.join(base,'selected.json'),'utf8')).id,'second');
});
test('an older core may commit before its broken enumeration; verify selection without ever replaying a mutation',async t=>{
  const {a}=fixture(t);const calls=[];
  const api=profileCatalogRoutes({accounts:a,legacyConnected:()=>true,call:async(n,i)=>{
    calls.push(n);if(n==='accounts.setDefault')a.setDefault(i.id);throw new DeskError('internal');
  }});
  assert.equal((await api['accounts.profiles']()).items.length,3);
  assert.equal((await api['accounts.setDefault']({id:'second'})).defaultId,'second');
  assert.deepEqual(calls,['accounts.profiles','accounts.setDefault']);
});
test('do not swallow permission failures, offline failures, unrelated internals or an uncommitted switch',async t=>{
  const {a,raw}=fixture(t);
  for(const [code,legacy] of [['denied',true],['desktopCoreUnavailable',true],['internal',false]]){
    const api=profileCatalogRoutes({accounts:a,legacyConnected:()=>legacy,call:async()=>{throw new DeskError(code);}});
    await assert.rejects(api['accounts.profiles'](),{code});
  }
  const api=profileCatalogRoutes({accounts:a,legacyConnected:()=>true,call:async()=>{throw new DeskError('internal');}});
  await assert.rejects(api['accounts.setDefault']({id:'second'}),{code:'internal'});assert.equal(a.selection(),'default');
  fs.renameSync(raw,path.join(path.dirname(raw),'.excluded'));
  await assert.rejects(api['accounts.profiles'](),{code:'internal'});
});
