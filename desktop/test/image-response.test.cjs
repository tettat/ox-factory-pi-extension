'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {imageResponse,CHUNK,MAX}=require('../src/workspace/image-response.cjs');
const id=randomUUID();
test('multi-MiB image response uses bounded independently validated chunks, not one base64 RPC; cache disabled',async()=>{
  const bytes=Buffer.alloc(5*1024*1024+3,117),calls=[];
  const r=await imageResponse(id,async(n,i)=>{calls.push(n);if(n==='files.imageInfo')return {size:bytes.length,mime:'image/bmp',stamp:'v'};
    assert.equal(n,'files.imageChunk');assert.equal(i.id,id);assert.equal(i.stamp,'v');const end=Math.min(bytes.length,i.offset+CHUNK);
    return {data:bytes.subarray(i.offset,end).toString('base64'),nextOffset:end,done:end===bytes.length};});
  assert.equal(r.headers.get('Cache-Control'),'no-store');assert.equal(r.headers.get('Content-Type'),'image/bmp');
  assert(Buffer.from(await r.arrayBuffer()).equals(bytes));assert.equal(calls.length,1+Math.ceil(bytes.length/CHUNK));
});
test('bad MIME, large metadata, revoked/changing image or malformed chunk cannot be served as a valid file',async()=>{
  for(const info of [null,{mime:'image/svg+xml',size:50,stamp:'x'},{mime:'image/gif',size:MAX+1,stamp:'x'}]){
    assert.equal((await imageResponse(id,async()=>info)).status,404);
  }
  for(const bad of [null,{data:'YQ==',nextOffset:0,done:false},{data:'YQ==',nextOffset:1,done:true}]){
    const r=await imageResponse(id,async n=>n==='files.imageInfo'?{mime:'image/png',size:20,stamp:'v'}:bad);
    await assert.rejects(r.arrayBuffer());
  }
  const a=new AbortController();a.abort();let reads=0;assert.equal((await imageResponse(id,async()=>reads++,{signal:a.signal})).status,404);assert.equal(reads,0);
});
test('legacy small preview is used only when the older core lacks the streaming method',async()=>{
  const names=[];const r=await imageResponse(id,async n=>{names.push(n);if(n==='files.imageInfo')throw Object.assign(Error(),{code:'unsupported'});
    return {mime:'image/jpeg',data:'YQ=='};});assert.equal(r.status,200);assert.equal(await r.text(),'a');assert.deepEqual(names,['files.imageInfo','files.image']);
  assert.equal((await imageResponse(id,async()=>{throw Object.assign(Error(),{code:'denied'});})).status,404);
});
