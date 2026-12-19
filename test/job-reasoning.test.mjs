import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJobReasoning } from '../job-reasoning.mjs';
test('reasoning joins deltas without injecting newlines, excludes public text and tools', async () => {
 const dir=mkdtempSync(join(tmpdir(),'reasoning-')),file=join(dir,'events.jsonl');
 try {
  writeFileSync(file,[{type:'thinking',text:'第一'},{type:'text',text:'回答'},{type:'thinking',text:'段\n第二段'},{type:'tool_end',text:'秘密工具结果'}].map(e=>JSON.stringify(e)).join('\n'));
  const result=await readJobReasoning({eventFile:file});assert.equal(result.text,'第一段\n第二段');assert.equal(result.truncated,false);
  const bounded=await readJobReasoning({eventFile:file},{limit:2});assert.equal(bounded.text,'第一');assert.equal(bounded.truncated,true);
  const bytes=await readJobReasoning({eventFile:file},{byteLimit:1});assert.equal(bytes.incomplete,true);assert.equal(bytes.text,'');
 }finally{rmSync(dir,{recursive:true,force:true})}
});
test('missing event file fails explicitly instead of inventing a reply',async()=>{
 await assert.rejects(readJobReasoning({eventFile:join(tmpdir(),'nonexistent-reasoning-file-95848.jsonl')}));
});
