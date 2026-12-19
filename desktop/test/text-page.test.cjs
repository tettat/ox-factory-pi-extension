'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Files}=require('../src/workspace/files.cjs');
test('read the entire text, byte-safe across UTF-8 and UTF-16 page breaks, no HTML or unbounded DOM payload',async t=>{
  const dir=fs.mkdtempSync(path.join(__dirname,'public-page-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  const files=new Files({driveType:()=>true}),{rootId}=await files.grant(dir);
  for(const enc of ['u8','le','be']){
    const source='a'.repeat(65535)+'😺中'.repeat(18000)+'\nend',name=enc+'.toml',p=path.join(dir,name);
    const raw=Buffer.from(source,enc==='u8'?'utf8':'utf16le');
    fs.writeFileSync(p,Buffer.concat([Buffer.from(enc==='u8'?[239,187,191]:enc==='le'?[255,254]:[254,255]),enc==='be'?raw.swap16():raw]));
    const ref={rootId,path:name},v=await files.preview(ref);assert.equal(v.kind,'text');assert(v.truncated);assert(v.page.nextOffset>0);
    let joined=v.text,n=v.page.nextOffset,prev=0;while(n!==null){assert(n>prev);prev=n;
      const r=await files.textPage({...ref,offset:n,version:v.page.version});joined+=r.text;assert(r.text.length<=65536);n=r.nextOffset;}
    assert.equal(joined,source);
    fs.appendFileSync(p,'1');await assert.rejects(files.textPage({...ref,offset:v.page.nextOffset,version:v.page.version}),{code:'fileContextExpired'});
  }
});
