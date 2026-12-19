'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const crypto=require('node:crypto'),{LayoutStore,clean,safeGuest}=require('../src/workspace/layout.cjs');
const emp='library:'+'a'.repeat(64),chat='session:'+crypto.randomUUID(),browser='browser:'+crypto.randomUUID();
function data(){return {v:1,activeTabId:emp,sidebarSection:'library',tabs:[{id:chat,kind:'session',title:'private title'},{kind:'library',id:emp,title:'员工'},{id:browser,kind:'browser',url:'https://example.com/articles?q=hello'},{id:'usage',kind:'usage'}],drafts:{[chat]:'private outbound draft',[emp]:'未发\\n草稿'}};}
function tmp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'ox-layout-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true,maxRetries:3}));return d;}
test('only still-open visits survive the encrypted layout; old and metadata-only layouts have no history',t=>{
 const d=data(),dir=tmp(t),s=cipher(),one=new LayoutStore(dir,s);
 assert.equal(clean(d).recentTabIds,undefined);
 const record={...d,recentTabIds:[emp,chat,'closed',browser,chat,null,'https://private.example/']};
 assert.deepEqual(clean(record).recentTabIds,[browser,chat,emp]);assert.equal(clean(record,false).recentTabIds,undefined);
 assert.equal(one.load(),null);assert(one.stage(record));assert(one.flush());assert.deepEqual(new LayoutStore(dir,s).load().recentTabIds,[browser,chat,emp]);
});
function cipher(){const key=crypto.randomBytes(32);return {isEncryptionAvailable:()=>true,encryptString(s){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(s,'utf8'),c.final(),c.getAuthTag()]);},decryptString(b){const c=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));c.setAuthTag(b.subarray(-16));return Buffer.concat([c.update(b.subarray(12,-16)),c.final()]).toString();}};}
test('tabs keep original order, selection and unsent text across reopen, without plaintext storage',t=>{
 const dir=tmp(t),safe=cipher(),store=new LayoutStore(dir,safe);assert.equal(store.stage(data()),false);assert.equal(store.load(),null);assert.equal(store.stage(data()),true);assert.equal(store.flush(),true);
 assert.equal(fs.readFileSync(store.file).includes(Buffer.from('private outbound draft')),false);
 const again=new LayoutStore(dir,safe);assert.deepEqual(again.load(),data());
 const next=data();next.tabs=next.tabs.slice(1);next.activeTabId='usage';again.stage(next);again.flush();const last=new LayoutStore(dir,safe).load();
 assert.equal(last.activeTabId,'usage');assert.equal(last.drafts[chat],undefined);assert.equal(last.tabs.length,3);
});
test('long Chinese drafts survive reopen intact without bloating tab metadata or leaving plaintext',t=>{
 const dir=tmp(t),safe=cipher(),s=new LayoutStore(dir,safe);s.load();
 const d=data(),huge='原样保留🙂\n'.repeat(175000);d.drafts[chat]=huge;assert(s.stage(d));assert(s.flush());
 assert(fs.statSync(s.file).size<16000);
 const files=fs.readdirSync(dir).filter(x=>x.includes('.draft.'));assert.equal(files.length,1);
 assert(!fs.readFileSync(path.join(dir,files[0])).includes(Buffer.from('原样保留')));
 const re=new LayoutStore(dir,safe);assert.equal(re.load().drafts[chat],huge);
 d.drafts[chat]='短';assert(re.stage(d));assert(re.flush());assert(!fs.existsSync(path.join(dir,files[0])));
});
test('no OS encryption: never write URLs, names or drafts in plaintext; never overwrite a locked private snapshot',t=>{
 const dir=tmp(t),safe={isEncryptionAvailable:()=>false},a=new LayoutStore(dir,safe);a.load();a.stage(data());assert(a.flush());
 const publicOnly=new LayoutStore(dir,safe).load();assert.deepEqual(publicOnly.tabs.map(t=>t.id),data().tabs.map(t=>t.id));assert.deepEqual(publicOnly.drafts,{});assert(publicOnly.tabs.every(t=>!t.title&&!t.url));
 const b=new LayoutStore(dir,cipher());b.load();b.stage(data());b.flush();const before=fs.readFileSync(b.file);
 const locked=new LayoutStore(dir,safe);assert.equal(locked.load(),null);assert(!locked.stage(data()));assert(!locked.flush());assert(before.equals(fs.readFileSync(b.file)));
});
test('restore data cannot specify commands, unknown pages, unsafe navigation, new file authority or another tab’s draft',()=>{
 const d=data();d.tabs.push({kind:'files',id:'files',rootId:'C:/secret',path:'../../x'},{kind:'exec',id:'x',command:'forbidden'},{kind:'library',id:emp});d.drafts.files='never';d.tabs[0].body='forbidden';
 const v=clean(d);assert.deepEqual(v.tabs.at(-1),{id:'files',kind:'files'});assert.equal(v.tabs.length,5);assert.equal(v.drafts.files,undefined);assert.equal(v.tabs[0].body,undefined);
 assert.equal(safeGuest('file:///C:/x'),null);assert.equal(safeGuest('https://example.com/callback?code=x'),'https://example.com/');
 const dirOnly={v:1,tabs:[{id:'files',kind:'files',rootId:crypto.randomUUID(),path:'../bad'}]};assert.equal(clean(dirOnly).tabs[0].path,undefined);
 assert.equal(clean({...d,drafts:{[emp]:'x'.repeat(65001)}}).drafts[emp].length,65001);
});
