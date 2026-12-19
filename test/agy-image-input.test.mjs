import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {bindTalkAttachments,createTalkAttachment,materializeTalkAttachments,assertTalkImageBackendSupported} from '../talk-attachments.mjs';
import {AGY_IMAGE_SINGLE_BYTES,makeAgyImagePrompt} from '../agy-image-input.mjs';
import {runAgyWorkerStreaming} from '../agy-worker.mjs';

const parent=resolve(tmpdir());
const fixture=t=>{
  const root=mkdtempSync(join(parent,'ox-agy-image-unit-'));
  t.after(()=>{if(dirname(root)===parent&&basename(root).startsWith('ox-agy-image-unit-'))rmSync(root,{recursive:true,force:true});});
  return root;
};
let sharp;
for(const m of ['../package.json','../mobile/package.json']){
  try{sharp=createRequire(new URL(m,import.meta.url))('sharp');break;}catch{}
}
const hash=b=>createHash('sha256').update(b).digest('hex');
const png=color=>sharp({create:{width:9,height:7,channels:3,background:color}}).png().toBuffer();
const put=(root,b,mimeType='image/png')=>createTalkAttachment(root,{data:b,declaredMimeType:mimeType,originalName:'private-name.png'});
const bound=(root,files,rid='fixture-request')=>{bindTalkAttachments(root,files,{requestId:rid});return materializeTalkAttachments(root,files,{requestId:rid});};
const run=(workersDir,attachments,more={})=>makeAgyImagePrompt({workersDir,attachments,...more},more.task)();
test('image-only and ordered references are pixels, without source paths/names in the text', {skip:!sharp}, async t=>{
  const root=fixture(t),files=bound(root,[put(root,await png('#f31219')),put(root,await png('#1943de'))]);
  const only=await run(root,files.slice(0,1));
  assert.deepEqual(only.map(b=>b.type),['text','image']);assert.match(only[0].text,/图片/);
  const out=await run(root,files,{task:'对照 @图片2 与 @图片1',attachmentMentions:files.map((a,i)=>({attachmentId:a.id,token:'@图片'+(i+1)}))});
  assert.match(out[0].text,/第1张 = @图片2；第2张 = @图片1/);
  assert.ok(!out[0].text.includes(root)&&!out[0].text.includes('private-name'));
  const rgb=async b=>Array.from((await sharp(Buffer.from(b.data,'base64')).removeAlpha().raw().toBuffer()).subarray(0,3));
  assert.deepEqual(await rgb(out[1]),[25,67,222]);assert.deepEqual(await rgb(out[2]),[243,18,25]);
});
test('large high-entropy PNG fits model budget without changing the original', {skip:!sharp}, async t=>{
  const root=fixture(t),big=await sharp(randomBytes(1250*1250*3),{raw:{width:1250,height:1250,channels:3}}).png().toBuffer();
  assert.ok(big.length>AGY_IMAGE_SINGLE_BYTES);
  const files=bound(root,[put(root,big)]),out=await run(root,files),bytes=Buffer.from(out[1].data,'base64');
  assert.equal(out[1].mimeType,'image/jpeg');assert.ok(bytes.length<=AGY_IMAGE_SINGLE_BYTES);
  assert.equal((await sharp(bytes).metadata()).width,1250);assert.equal(hash(readFileSync(files[0].path)),hash(big));
});
test('WebP and GIF are normalized to a decodable model image (first frame)',{skip:!sharp},async t=>{
  const root=fixture(t),raw=await png('#ccaa00');
  const files=bound(root,[put(root,await sharp(raw).webp().toBuffer(),'image/webp'),put(root,await sharp(raw).gif().toBuffer(),'image/gif')]);
  const out=await run(root,files);for(const b of out.slice(1)){assert.equal(b.mimeType,'image/jpeg');assert.equal((await sharp(Buffer.from(b.data,'base64')).metadata()).width,9);}
});
test('unbound, substituted, damaged, repeated and cross-request attachments fail closed',async t=>{
  const root=fixture(t),b=Buffer.from('89504e470d0a1a0a00','hex'),a=put(root,b);
  await assert.rejects(run(root,[a]),/附件无效/);
  const [file]=bound(root,[a]),other=bound(root,[put(root,b)],'other-request')[0];
  for(const bad of [[file,other],[file,file],[{...file,path:join(root,'elsewhere.png')}],[{...file,requestId:'other-request'}]]){
    await assert.rejects(run(root,bad),/附件无效/);
  }
  writeFileSync(file.path,Buffer.alloc(b.length));await assert.rejects(run(root,[file]),/附件无效/);
  assert.equal(makeAgyImagePrompt({attachments:[]},'text'),undefined);
});
test('AGY images never downgrade to a text-only print worker',async()=>{
  let launches=0;
  await assert.rejects(runAgyWorkerStreaming({worker:{id:'fixture',agySessionInitialized:false},cwd:process.cwd(),onWorkerPatch(){},
    preferAcp:false,attachments:[{}],spawnImpl(){launches++;}}),/图片没有发送/);
  assert.equal(launches,0);
  assert.throws(()=>assertTalkImageBackendSupported('kimi',[{}]),/暂不支持图片/);
});
