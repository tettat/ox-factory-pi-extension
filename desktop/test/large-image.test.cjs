'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os'),fs=require('node:fs/promises');
const {LargeRefs,TileServer,tileKey,convert}=require('../src/workspace/large-image.cjs');
const {largeBmp}=require('../scripts/check-image-fixture.cjs');
test('fallback region URL remains scoped to the same granted file, not an adjacent name or stale pixels',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ox-tiles-unit-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'fixture.bmp');await fs.writeFile(file,largeBmp(15,17));
  let allowed=true,decoded=0;const files={fs,open:async(ref,actor)=>{assert.equal(actor,'ui');assert.equal(ref.path,'fixture.bmp');if(!allowed)throw Error();return file;}};
  const refs=new LargeRefs(files,async()=>({width:4096,height:2400}));
  const view=await refs.preview({rootId:'fixture-only',path:'fixture.bmp'},'ui',{kind:'unsupported',name:'fixture.bmp'});
  const key=tileKey(view.tileBase+'5/3','GET');assert(key);assert.equal(view.imageMode,'tiled');
  assert.equal(tileKey(view.tileBase+'05/3','GET'),null);assert.equal(tileKey(view.url,'POST'),null);
  assert.equal(await refs.get({...key,col:6}),null);assert.equal(await refs.get({...key,row:4}),null);
  const fakeBytes=Buffer.from('synthetic-codec');const server=new TileServer(async i=>{decoded++;assert.equal(i.x,3840);assert.equal(i.y,2304);return fakeBytes;});
  const get=()=>server.response(key,k=>refs.get(k),null,"default-src 'none'");
  assert.deepEqual(Buffer.from(await (await get()).arrayBuffer()),fakeBytes);assert.equal((await get()).status,200);assert.equal(decoded,1);
  allowed=false;assert.equal((await get()).status,404);allowed=true;assert.equal((await get()).status,404);
  const another=await refs.preview({rootId:'fixture-only',path:'fixture.bmp'},'ui',{kind:'unsupported',name:'fixture.bmp'});
  await fs.appendFile(file,Buffer.alloc(1));assert.equal(await refs.get(tileKey(another.url,'GET')),null);
});
test('native decoder actually fits and crops wide source (>24 MiB and over 65535 pixels along one axis)',{skip:process.platform!=='win32'},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ox-native-wide-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'wide.bmp');await fs.writeFile(file,largeBmp(70000,145));
  assert.deepEqual(await convert({path:file,op:'info'}),{width:70000,height:145});
  const fitted=await convert({path:file,op:'fit'});assert.equal(fitted.readUInt32BE(16),1600);assert(fitted.readUInt32BE(20)>=1);
  const tile=await convert({path:file,op:'tile',x:69888,y:0});assert.equal(tile.readUInt32BE(16),112);assert.equal(tile.readUInt32BE(20),145);
});
