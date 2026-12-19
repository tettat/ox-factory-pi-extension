'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {ProjectDirectory}=require('../src/core/project-directory.cjs'),{FILE}=require('../src/core/project-homes.cjs');
const codec=require('../src/core/project-home-image.cjs'),{openBusiness}=require('../src/service/business.cjs');
// Tiny generated raster fixtures, no personal photo/EXIF.
const rgb='UklGRjYAAABXRUJQVlA4ICoAAACQAQCdASoMAAgAAUAmJaACdLoAA5gA/vBsr/8s/8/vi71Of9x2Buu8QAA=';
const rgba='UklGRmAAAABXRUJQVlA4WAoAAAAQAAAABAAAAgAAQUxQSAoAAAABB1CtiAhERP8DVlA4IDAAAADQAQCdASoFAAMAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=';
const lossless='UklGRh4AAABXRUJQVlA4TBEAAAAvBgACAAdQ6ZJVsP+BiOh/AAA=';
const base=h=>({id:h.id,sourceId:h.sourceId,revision:h.revision});
const withChunk=(src,name,value)=>{
  const chunk=Buffer.alloc(8+value.length+value.length%2);chunk.write(name);chunk.writeUInt32LE(value.length,4);chunk.write(value,8);
  const b=Buffer.concat([Buffer.from(src,'base64'),chunk]);b.writeUInt32LE(b.length-8,4);return b.toString('base64');
};
async function fixture(t) {
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'ox-home-photo-'));
  t.after(async()=>{assert.equal(path.dirname(folder),path.resolve(os.tmpdir()));await fs.rm(folder,{recursive:true,force:true,maxRetries:4});});
  async function source(name){
    const root=path.join(folder,name,'.pi','workers');await fs.mkdir(path.join(root,'jobs'),{recursive:true});
    await fs.writeFile(path.join(root,'projects.jsonl'),['实验室','项目'].map(id=>JSON.stringify({type:'project:upsert',projectId:id,patch:{name:id}})).join('\n'));
    return root;
  }
  const root=await source('A'),lib={root,generation:1,async init(){}},dir=new ProjectDirectory(lib);
  return {folder,root,lib,dir,source,home:async(id='实验室')=>(await dir.get({id})).project.home};
}
test('only bounded static frames persist, including alpha; metadata is not copied',()=>{
  for(const [src,w,h] of [[rgb,12,8],[rgba,5,3],[lossless,7,9]]){
    const model=codec.webp(withChunk(withChunk(src,'EXIF','synthetic-gps'),'XMP ','synthetic-person'));
    assert.equal(model.width,w);assert.equal(model.height,h);assert.deepEqual(model.data,Buffer.from(src,'base64'));
  }
  for(const src of ['','<svg/>',Buffer.from('<svg/>').toString('base64'),withChunk(rgb,'ANIM','abc'),rgb.slice(4)])
    assert.throws(()=>codec.webp(src),{code:'projectPhotoInvalid'});
  const giant=Buffer.from(rgb,'base64');giant.writeUInt16LE(1921,26);assert.throws(()=>codec.webp(giant.toString('base64')),{code:'projectPhotoInvalid'});
  const badMagic=Buffer.from(rgb,'base64');badMagic[0]|=0x80;assert.throws(()=>codec.webp(badMagic.toString('base64')),{code:'projectPhotoInvalid'});
  assert.throws(()=>codec.fromRenderer({bytes:'C:/photo.jpg'}),{code:'projectPhotoInvalid'});
  assert.throws(()=>codec.fromRenderer({path:'C:/photo.jpg'}),{code:'invalid'});
});
test('no decoration writes on read; imported copies, layout and cover survive reopen; remove leaves original alone',async t=>{
  const {root,folder,dir,home,lib}=await fixture(t),initial=await home(),name='original.webp',original=path.join(folder,name);
  assert.deepEqual(initial.photos,[]);assert.equal(initial.revision,0);assert.equal(initial.coverId,null);
  await assert.rejects(fs.stat(path.join(root,FILE)),{code:'ENOENT'});
  await fs.writeFile(original,Buffer.from(rgb,'base64'));
  const a=await dir.homes.add(codec.fromRenderer({...base(initial),name:original,bytes:await fs.readFile(original),thumbBytes:Buffer.from(rgba,'base64')}));
  const p=a.photos[0];assert.equal(a.revision,1);assert.equal(p.name,name);assert.notEqual(p.url,p.thumbUrl);
  const key=codec.keyFor(p.url,'GET'),small=codec.keyFor(p.thumbUrl,'GET');assert.deepEqual(key,{id:'实验室',sourceId:a.sourceId,photoId:p.id,thumb:false});
  // Drop the source after import; the album has its own independent copy.
  await fs.rename(original,original+'.moved');
  assert.equal(await dir.homes.image(key),rgb);assert.equal(await dir.homes.image(small),rgba);
  const two=await dir.homes.add({...base(a),name:'第二张',data:lossless,thumbData:lossless});assert.equal(two.photos.length,2);
  assert.equal(two.photos[1].url,two.photos[1].thumbUrl,'an already-small photo needs only one copy');
  const moved=await dir.homes.edit({...base(two),photoId:p.id,action:'move',x:.73,y:.28});
  const cover=await dir.homes.edit({...base(moved),photoId:p.id,action:'cover'});assert.equal(cover.coverId,p.id);
  assert.deepEqual((await new ProjectDirectory({...lib}).get({id:'实验室'})).project.home,cover);
  const wall=await dir.homes.edit({...base(cover),photoId:p.id,action:'uncover'});assert.equal(wall.coverId,null);
  assert.deepEqual([wall.photos[0].x,wall.photos[0].y],[.73,.28]);
  const cover2=await dir.homes.edit({...base(wall),photoId:p.id,action:'cover'});
  const removed=await dir.homes.edit({...base(cover2),photoId:p.id,action:'remove'});
  assert.equal(removed.coverId,null);assert.equal(removed.photos.length,1);assert.equal(await dir.homes.image(key),null);
  assert.equal((await fs.readFile(original+'.moved')).toString('base64'),rgb);
});
test('source and project isolation, stale concurrent writes and reads after archive',async t=>{
  const {dir,home,lib,source,root}=await fixture(t);const h=await home();
  const added=await dir.homes.add({...base(h),name:'a',data:rgb}),photoId=added.photos[0].id,key=codec.keyFor(added.photos[0].url,'GET');
  const other=await home('项目');assert.deepEqual(other.photos,[]);
  assert.equal(await dir.homes.image({...key,id:'项目'}),null);
  await assert.rejects(dir.homes.edit({...base(other),photoId,action:'remove'}),{code:'projectPhotoMissing'});
  await assert.rejects(dir.homes.edit({...base(added),photoId,action:'move',x:1.1,y:0}),{code:'invalid'});
  const edits=await Promise.allSettled([.15,.85].map(x=>dir.homes.edit({...base(added),photoId,action:'move',x,y:0})));
  assert.equal(edits.filter(v=>v.status==='fulfilled').length,1);assert.equal(edits.find(v=>v.status==='rejected').reason.code,'projectHomeConflict');
  lib.root=await source('B');++lib.generation;
  assert.notEqual((await home()).sourceId,h.sourceId);assert.equal((await home()).photos.length,0);assert.equal(await dir.homes.image(key),null);
  await assert.rejects(dir.homes.add({...base(added),name:'stale pick',data:rgb}),{code:'factorySourceChanged'});
  lib.root=root;++lib.generation;assert.equal((await home()).photos.length,1);
  await fs.appendFile(path.join(root,'projects.jsonl'),'\n'+JSON.stringify({type:'project:upsert',projectId:'实验室',patch:{status:'archived'}})+'\n');
  await assert.rejects(dir.homes.image(key),{code:'projectNotFound'});
});
test('unrelated or linked DB is not modified; a bad photo store does not hide project documents',async t=>{
  const {dir,root,folder,home}=await fixture(t),old=await home();const outside=path.join(folder,'unrelated.bin');
  await fs.writeFile(outside,'unrelated');await fs.link(outside,path.join(root,FILE));
  const p=(await dir.get({id:'实验室'})).project;assert.equal(p.name,'实验室');assert.equal(p.home,null);assert.equal(p.homeError,'projectHomeUnavailable');
  await assert.rejects(dir.homes.add({...base(old),name:'a',data:rgb}),{code:'projectHomeUnavailable'});
  assert.equal(await fs.readFile(outside,'utf8'),'unrelated');
});
test('byte route is shell-image-only, scoped, GET-only and not a public agent tool; denial has no effect',async t=>{
  const {folder,root}=await fixture(t),events=[];
  const host=openBusiness(path.join(folder,'workspace'),{isolated:true,changed:v=>{events.push(v.type);if(v.type==='approval')
    setImmediate(()=>host.dispatch('native.approval',{requestId:v.requestId,ok:false}));}});
  try{
    await host.dispatch('library.choose',root);
    const call=(name,input={})=>host.dispatch('tools.call',{name,input});
    const {project:p}=await call('projects.get',{id:'实验室'});
    const h=await host.dispatch('projectHome.add',codec.fromRenderer({...base(p.home),name:'fixture',bytes:Buffer.from(rgb,'base64')}));
    const url=h.photos[0].url,key=codec.keyFor(url,'GET');
    for(const u of [url+'?extra=1',url+'/../file',url.replace('app/','other/'),url.replace('/project-photo/','/other/')])assert.equal(codec.keyFor(u,'GET'),null);
    assert.equal(codec.keyFor(url,'POST'),null);
    await host.dispatch('workspace.publish',{activeTabId:'projects',tabs:[{id:'projects',kind:'projects',title:'项目'}]});
    await assert.rejects(host.dispatch('agent.tools.call',{name:'projects.photos.edit',input:{...base(h),photoId:key.photoId,action:'remove'}}),{code:'denied'});
    assert(events.includes('approval'));assert.equal((await call('projects.get',{id:'实验室'})).project.home.photos.length,1);
    await assert.rejects(call('projectHome.image',key),{code:'unsupported'});
    const reply=await codec.response(key,host.dispatch,null,"default-src 'none'");
    assert.equal(reply.status,200);assert.equal(reply.headers.get('content-type'),'image/webp');assert.equal(Buffer.from(await reply.arrayBuffer()).toString('base64'),rgb);
    await call('projects.photos.edit',{...base(h),photoId:key.photoId,action:'remove'});
    assert.equal((await codec.response(key,host.dispatch,null,'')).status,404);
  }finally{host.close();}
});
