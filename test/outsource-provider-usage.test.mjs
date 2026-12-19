import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {kimiUsageRecord,createKimiUsageReader,findKimiSessionDir} from '../kimi-usage.mjs';
import {addUsage} from '../outsource-runner.mjs';
import {createOutsourceRun,completeOutsourceRun,appendOutsourceRunEvent,getOutsourceRun} from '../outsource-agents.mjs';
test('Pi canonical cacheRead/cacheWrite and reasoning are retained without double counting',()=>{
  const result={inputTokens:0,cachedInputTokens:0,outputTokens:0,reasoningOutputTokens:0,totalTokens:0};
  addUsage(result,{input:100,cacheRead:800,cacheWrite:20,output:50,reasoning:30,totalTokens:970});
  assert.deepEqual(result,{cacheReadTokens:800,cacheWriteTokens:20,inputTokens:100,cachedInputTokens:820,outputTokens:50,reasoningOutputTokens:30,totalTokens:970});
});
test('Kimi raw turn usage distinguishes uncached input and both cache types',()=>{
  assert.deepEqual(kimiUsageRecord({type:'usage.record',usageScope:'turn',usage:{inputOther:100,inputCacheRead:200,inputCacheCreation:30,output:40}}),{inputTokens:100,cachedInputTokens:230,cacheReadTokens:200,cacheWriteTokens:30,outputTokens:40,reasoningOutputTokens:0,totalTokens:370});
  assert.equal(kimiUsageRecord({type:'token_counting.turn_recorded',tokens:999}),null);
});
test('incremental Kimi reader includes subagents once, excludes resumed history and partial lines',()=>{
  const dir=mkdtempSync(join(tmpdir(),'ox-kimi-usage-'));
  const record=time=>JSON.stringify({type:'usage.record',time,usageScope:'turn',usage:{inputOther:10,output:5,inputCacheRead:20,inputCacheCreation:0}});
  try{
    mkdirSync(join(dir,'agents/main'),{recursive:true});const main=join(dir,'agents/main/wire.jsonl');
    writeFileSync(main,record(1)+'\n');const reader=createKimiUsageReader({sessionDir:dir,skipExisting:true});
    appendFileSync(main,record(2));assert.equal(reader.read().totalTokens,0);
    appendFileSync(main,'\n');assert.equal(reader.read().totalTokens,35);assert.equal(reader.read().totalTokens,35);
    mkdirSync(join(dir,'agents/child'));writeFileSync(join(dir,'agents/child/wire.jsonl'),record(3)+'\n');
    assert.equal(reader.read().totalTokens,70);
    assert.equal(createKimiUsageReader({sessionDir:dir,until:2}).read().totalTokens,70);
    assert.equal(findKimiSessionDir('../escape',dir),null);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('historical usage correction changes billing but preserves delivery and lifecycle',()=>{
  const dir=mkdtempSync(join(tmpdir(),'ox-kimi-correction-'));
  try{
    const run=createOutsourceRun(dir,{profileName:'fixture',profileSnapshot:{name:'fixture',backend:'kimi'},requestedBy:'Codex',task:'fixture'});
    completeOutsourceRun(dir,{runId:run.id,summary:'delivered',usage:{totalTokens:0}});
    appendOutsourceRunEvent(dir,{type:'usage_corrected',runId:run.id,usage:{inputTokens:10,cachedInputTokens:20,outputTokens:5,totalTokens:35}},{readBack:false});
    const actual=getOutsourceRun(dir,run.id);assert.equal(actual.status,'done');assert.equal(actual.summary,'delivered');assert.equal(actual.totalTokens,35);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
