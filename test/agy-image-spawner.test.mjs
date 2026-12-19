// Exercise the real TypeScript routing branch, not only the AGY helper. Node
// acts as a synthetic ACP peer in an empty temp cwd; no provider invocation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {createTalkAttachment,bindTalkAttachments,materializeTalkAttachments} from '../talk-attachments.mjs';

const parent=resolve(tmpdir());
test('real spawner sends bound image-only AGY input to the native pipe',async t=>{
  if(!process.features.typescript){t.skip('Needs Node TypeScript stripping');return;}
  let sharp;for(const m of ['../package.json','../mobile/package.json']){try{sharp=createRequire(new URL(m,import.meta.url))('sharp');break;}catch{}}
  if(!sharp){t.skip('No optional raster codec');return;}
  const {spawnWorkerStreaming}=await import('../spawner.ts'),registry=await import('../registry.ts');
  const root=mkdtempSync(join(parent,'ox-agy-route-unit-')),cwd=join(root,'workspace');mkdirSync(cwd);
  const prev=process.env.OX_AGY_COMMAND,prevAcp=process.env.OX_AGY_ACP;
  t.after(async()=>{if(prev===undefined)delete process.env.OX_AGY_COMMAND;else process.env.OX_AGY_COMMAND=prev;
    if(prevAcp===undefined)delete process.env.OX_AGY_ACP;else process.env.OX_AGY_ACP=prevAcp;
    if(dirname(root)===parent&&basename(root).startsWith('ox-agy-route-unit-')){
      // The worker requests termination in finally; on Windows its cwd is
      // released by the subsequent native child-close event.
      await sleep(100);await rm(root,{recursive:true,force:true,maxRetries:12,retryDelay:120});
    }});
  registry.init(root);const dir=registry.getWorkersDir();process.env.OX_AGY_COMMAND=process.execPath;process.env.OX_AGY_ACP='1';
  const png=await sharp({create:{width:10,height:11,channels:3,background:'#333399'}}).png().toBuffer();
  const entry=createTalkAttachment(dir,{data:png,declaredMimeType:'image/png',originalName:'card.png'});
  const requestId='request-in-temp-fixture';bindTalkAttachments(dir,[entry],{requestId});
  const attachments=materializeTalkAttachments(dir,[entry],{requestId}),id='19924f54-7b92-4ce3-9921-5d21a494e6f2',model='gemini-4-neon-low';
  writeFileSync(join(cwd,'acp'),`const readline=require('node:readline').createInterface({input:process.stdin});
  const out=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\\n');
  readline.on('line',line=>{const r=JSON.parse(line);if(r.method==='initialize')return out({id:r.id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}}});
    if(r.method==='session/resume')return out({id:r.id,result:{sessionId:r.params.sessionId,models:{availableModels:[{modelId:'gemini-4-neon-low'}]},configOptions:[{id:'model',currentValue:'gemini-4-neon'},{id:'thought_level',currentValue:'low'}]}});
    if(r.method==='session/prompt'){const b=r.params.prompt;const ok=b.length===2&&b[0].type==='text'&&b[1].type==='image'&&Buffer.from(b[1].data,'base64').subarray(1,4).toString()==='PNG';
      out({method:'session/update',params:{sessionId:r.params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:ok?'image blocks confirmed':'missing picture'}}}});out({id:r.id,result:{stopReason:'end_turn'}});}
  });`,'utf8');
  const events=[],result=await spawnWorkerStreaming({worker:{id:'fixture',backend:'agy',role:'tester',model,thinking:'low',agyConversationId:id,agyCwd:cwd,agySessionInitialized:true},
    task:'',project:'fixture',cwd,attachments,signal:AbortSignal.timeout(10000)},e=>events.push(e));
  assert.equal(result.exitCode,0);assert.equal(result.output,'image blocks confirmed');assert.equal(result.agyConversationId,id);
  assert.ok(!JSON.stringify(events).includes(png.toString('base64')));
});
