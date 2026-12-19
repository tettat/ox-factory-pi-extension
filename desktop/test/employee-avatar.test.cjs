'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises');
const os=require('node:os'),path=require('node:path');
const {avatarKey,avatarRef}=require('../src/core/employee-avatar.cjs');
const {Library}=require('../src/core/library.cjs');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/8V8AAAAASUVORK5CYII=','base64');
test('only canonical local PNG roster references and same-origin GET image tokens',()=>{
  for(const name of ['../x.png','%2e%2e%2fx.png','f%5Cx.png','CON.png','x:foo.png','x.svg','%','x.png?user=1']){
    assert.equal(avatarRef('id','/api/avatars/'+name),null);
  }
  assert.equal(avatarRef('id','https://example.org/x.png'),null);
  const ref=avatarRef('id','/api/avatars/'+encodeURIComponent('工厂头像.png'));
  assert.equal(ref.name,'工厂头像.png');assert.equal(avatarKey(ref.url,'GET'),ref.key);
  for(const url of [ref.url+'?a',ref.url+'#a',ref.url.replace('oxdesk:','http:'),ref.url.replace('/avatars/','/../avatars/')])assert.equal(avatarKey(url,'GET'),null);
  assert.equal(avatarKey(ref.url,'POST'),null);
});
test('list/get share a portrait, do not leak paths, and cannot reuse it across sources',async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'oxdesk-portrait-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  async function make(name){const w=path.join(tmp,name,'.pi','workers');for(const p of ['jobs','avatars'])await fs.mkdir(path.join(w,p),{recursive:true});await fs.writeFile(path.join(w,'avatars','one.png'),png);return w;}
  const a=await make('a'),b=await make('b');let calls=0;
  const l=new Library(tmp,{roots:[],roster:async()=>[{name:'same',displayName:'员工全名',avatar:'/api/avatars/one.png'},{name:'missing'}],
    thumbnail:bytes=>{assert.deepEqual(bytes,png);calls++;return png;}});
  await l.choose(a);const list=await l.list();const e=list.items.find(x=>x.title==='员工全名');
  assert.deepEqual((await l.get({id:e.id})).session,e);assert(!JSON.stringify(e).includes('one.png'));
  assert.equal(list.items.find(x=>x.title==='missing').avatarUrl,undefined);
  const key=avatarKey(e.avatarUrl,'GET');assert.deepEqual(await l.avatar(key),png);assert.deepEqual(await l.avatar(key),png);assert.equal(calls,1);
  await l.choose(b);assert.equal(await l.avatar(key),null);const other=(await l.list()).items.find(x=>x.title==='员工全名');
  assert.notEqual(other.avatarUrl,e.avatarUrl);assert.equal(await l.avatar(key),null);
  await fs.writeFile(path.join(b,'avatars','one.png'),'<svg></svg>');assert.equal(await l.avatar(avatarKey(other.avatarUrl,'GET')),null);
});
