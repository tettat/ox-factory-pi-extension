import test from 'node:test';
import assert from 'node:assert/strict';
import {estimateApiCost, summarizeApiCosts, readApiPrices, DEFAULT_API_PRICES} from '../api-cost.mjs';
const price={input:10,cachedInput:1,output:50,source:'test',basis:'standard-short-context'};
const job={model:'test',tokenUsageSchema:'codex-inclusive-v1',inputTokens:1000,cachedInputTokens:800,outputTokens:100,reasoningOutputTokens:60,status:'done'};
test('6.1 terra uses official standard short-context prices, including cache, without guessed long-context surcharge',()=>{
 const cost=estimateApiCost({...job,model:'gpt-6.1-terra'},DEFAULT_API_PRICES);
 assert.equal(cost.status,'estimated');assert.equal(cost.usd,0.00074);
 assert.equal(cost.price.input,1);assert.equal(cost.price.cachedInput,0.05);assert.equal(cost.price.output,5);
 assert.equal(cost.price.source,'https://developers.openai.com/api/docs/models/gpt-6.1-terra');
 const large=estimateApiCost({...job,model:'gpt-6.1-terra',inputTokens:1000000,cachedInputTokens:800000,outputTokens:100000},DEFAULT_API_PRICES);
 assert.equal(large.usd,0.74);assert.equal(large.pricingTier,'standard');
});
test('6.1 sol uses explicitly attributed third-party reference and cached input rate',()=>{
 const cost=estimateApiCost({...job,model:'gpt-6.1-sol'},DEFAULT_API_PRICES);
 assert.equal(cost.usd,0.00148);
 assert.equal(cost.price.source,'https://openrouter.ai/api/v1/models');
 assert.match(cost.price.basis,/official-unverified/);
 const boundary=estimateApiCost({...job,model:'gpt-6.1-sol',inputTokens:272000,cachedInputTokens:0},DEFAULT_API_PRICES);
 assert.equal(boundary.pricingTier,'standard');assert.equal(boundary.price.input,2);assert.equal(boundary.price.output,10);
});
test('cost subtracts cached input and never double counts reasoning output',()=>{
 const cost=estimateApiCost({...job,apiPrice:price});
 assert.equal(cost.status,'estimated'); assert.equal(cost.usd,0.0078);
});
test('unknown price, unknown semantics, invalid usage are never free',()=>{
 assert.equal(estimateApiCost(job,{}).status,'price_missing');
 assert.equal(estimateApiCost({...job,apiPrice:price,tokenUsageSchema:undefined}).status,'usage_unknown');
 for(const patch of [{cachedInputTokens:1001},{inputTokens:null},{outputTokens:NaN},{outputTokens:-1}])
  assert.equal(estimateApiCost({...job,apiPrice:price,...patch}).usd,null);
});

test('legacy Codex jobs with persisted thread ids can be conservatively estimated',()=>{
 const legacy={...job,apiPrice:price,tokenUsageSchema:undefined,codexThreadId:'thread-1',codexTurnId:'turn-1'};
 const cost=estimateApiCost(legacy,{});
 assert.equal(cost.status,'estimated');
 assert.equal(cost.usd,0.0078);
 assert.equal(cost.legacyInferred,true);
});
test('snapshots override changed prices and running usage is provisional',()=>{
 const cost=estimateApiCost({...job,status:'running',apiPrice:price},{test:{...price,input:100}});
 assert.equal(cost.usd,0.0078); assert.equal(cost.provisional,true);
 const rows=summarizeApiCosts([{...job,apiPrice:price},{...job,model:'missing'}],{});
 assert.equal(rows.pricedJobs,1); assert.equal(rows.unpricedJobs,1); assert.equal(rows.usd,0.0078);
});

test('prices reload from isolated config and malformed config fails closed', async()=>{
 const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os'); const {join}=await import('node:path');
 const dir=mkdtempSync(join(tmpdir(),'ox-prices-'));
 try {
  assert.ok(readApiPrices(dir)['gpt-6-astra']);
  mkdirSync(join(dir,'config'));
  const file=join(dir,'config','api-prices.json');
  writeFileSync(file,JSON.stringify({models:{test:price}}));
  assert.deepEqual(readApiPrices(dir).test,price);
  assert.ok(readApiPrices(dir)['deepseek-flash'], 'local overrides must not hide newly supported default models');
  writeFileSync(file,'invalid'); assert.deepEqual(readApiPrices(dir),{});
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('job detail and model reports expose identical estimates without touching live factory', async()=>{
 const {mkdtempSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os'); const {join}=await import('node:path');
 const {createServer}=await import('node:http');
 const {createJob,updateJob}=await import('../jobs.mjs');
 const {buildRouter}=await import('../web-server.mjs');
 const {buildFactoryQualityReport}=await import('../quality-metrics.mjs');
 const dir=mkdtempSync(join(tmpdir(),'ox-cost-api-'));
 const server=createServer(buildRouter({workersDir:dir}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const record=createJob(dir,{worker:'test',task:'cost fixture'});
  updateJob(record,{...job,apiPrice:price});
  const detail=await (await fetch(`http://127.0.0.1:${server.address().port}/api/jobs/${record.id}?markRead=0`)).json();
  assert.equal(detail.apiCost.usd,0.0078);
  const report=buildFactoryQualityReport({workersDir:dir,date:'all'});
  assert.equal(report.apiCost.usd,0.0078);
  assert.equal(report.models[0].apiCost.usd,0.0078);
  assert.equal(report.costByWorker[0].usd,0.0078);
 }finally{await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});}
});

test('token report endpoint exposes same-day API cost estimates', async()=>{
 const {mkdtempSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os'); const {join}=await import('node:path');
 const {createServer}=await import('node:http');
 const {createJob,updateJob}=await import('../jobs.mjs');
 const {buildRouter}=await import('../web-server.mjs');
 const dir=mkdtempSync(join(tmpdir(),'ox-token-cost-api-'));
 const server=createServer(buildRouter({workersDir:dir}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const included=createJob(dir,{worker:'test',task:'cost fixture'});
  updateJob(included,{...job,apiPrice:price,createdAt:'2026-09-07T02:00:00.000Z',usageUpdatedAt:'2026-09-07T02:00:00.000Z'});
  const excluded=createJob(dir,{worker:'test',task:'old cost fixture'});
  updateJob(excluded,{...job,apiPrice:price,createdAt:'2026-09-06T02:00:00.000Z',usageUpdatedAt:'2026-09-06T02:00:00.000Z'});
  const report=await (await fetch(`http://127.0.0.1:${server.address().port}/api/tokens?date=2026-09-07`)).json();
  assert.equal(report.apiCost.usd,0.0078);
  assert.equal(report.apiCost.pricedJobs,1);
  assert.equal(report.costByWorker[0].worker,'test');
  assert.equal(report.costByWorker[0].usd,0.0078);
 }finally{await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});}
});

test('explicit zero usage is zero but invalid or absent rates remain unknown',()=>{
 const zero=estimateApiCost({...job,apiPrice:price,inputTokens:0,cachedInputTokens:0,outputTokens:0});
 assert.equal(zero.usd,0);
 for(const rate of [null,-1,Infinity,'10'])
  assert.equal(estimateApiCost({...job,apiPrice:{...price,input:rate}}).status,'price_missing');
 assert.equal(summarizeApiCosts([job],{}).usd,null);
});

test('Codex cumulative updates do not accumulate the same usage notification twice', async()=>{
 const {createCodexTokenUsageTracker}=await import('../codex-backend.mjs');
 const tracker=createCodexTokenUsageTracker();
 const event={turnId:'t',tokenUsage:{total:{inputTokens:1000,cachedInputTokens:800,outputTokens:100},last:{inputTokens:1000,cachedInputTokens:800,outputTokens:100}}};
 const first=tracker.remember(event,'t');
 const second=tracker.remember(event,'t');
 assert.deepEqual(first,second);
 assert.equal(estimateApiCost({...job,...second,apiPrice:price}).usd,0.0078);
});

test('default price table covers active factory models that can be priced',()=>{
 const prices=readApiPrices('/path/that/does/not/exist');
 for(const model of [
  'gpt-6-astra',
  'gpt-5.6-sol',
  'gpt-5.5',
  'gpt-5.4',
  'MiniMax-M3',
  'deepseek-v4-flash',
  'deepseek-v4-pro',
  'opensource/glm5.2',
  'super-relay/opensource/glm5.2',
  'modelhub/gpt-5.5-2026-04-24',
  'gpt-5.5-2026-04-24',
 ]) assert.ok(prices[model], `${model} should have a default reference price`);
});

test('OpenAI long-context requests apply the documented full-request multiplier',()=>{
 const prices=readApiPrices('/path/that/does/not/exist');
 const cost=estimateApiCost({
  model:'gpt-5.5',
  pricingTier:'long-context',
  tokenUsageSchema:'codex-inclusive-v1',
  inputTokens:300000,
  cachedInputTokens:100000,
  outputTokens:1000,
  status:'done',
 },prices);
 assert.equal(cost.status,'estimated');
 assert.equal(cost.usd,2.145);
 assert.equal(cost.pricingTier,'long-context');
});

test('schema-less provider usage can opt into exclusive input accounting',()=>{
 const prices=readApiPrices('/path/that/does/not/exist');
 const cost=estimateApiCost({
  model:'MiniMax-M3',
  inputTokens:21,
  cachedInputTokens:188086,
  outputTokens:393,
  status:'done',
 },prices);
 assert.equal(cost.status,'estimated');
 assert.equal(cost.usd,0.01176306);
 assert.equal(cost.nativeCurrency,'CNY');
 assert.equal(cost.inputTokenMode,'exclusive');
});

test('MiniMax M3 switches to long-context tier above 512k input tokens',()=>{
 const prices=readApiPrices('/path/that/does/not/exist');
 const cost=estimateApiCost({
  model:'MiniMax-M3',
  pricingTier:'long-context',
  inputTokens:600000,
  cachedInputTokens:100000,
  outputTokens:10000,
  status:'done',
 },prices);
 assert.equal(cost.status,'estimated');
 assert.equal(cost.usd,0.396);
 assert.equal(cost.pricingTier,'long-context');
});

test('DeepSeek special rates require explicit recorded tiers',()=>{
 const prices=readApiPrices('/path/that/does/not/exist');
 const offPeak=estimateApiCost({
  model:'deepseek-v4-flash',
  inputTokens:1000000,
  cachedInputTokens:0,
  outputTokens:1000000,
  pricingTier:'off-peak',
  createdAt:'2026-09-06T02:30:00.000Z',
  status:'done',
 },prices);
 const peak=estimateApiCost({
  model:'deepseek-v4-flash',
  inputTokens:1000000,
  cachedInputTokens:0,
  outputTokens:1000000,
  pricingTier:'peak',
  createdAt:'2026-09-07T02:30:00.000Z',
  status:'done',
 },prices);
 assert.equal(offPeak.status,'estimated');
 assert.equal(peak.status,'estimated');
 assert.equal(offPeak.pricingTier,'off-peak');
 assert.equal(peak.pricingTier,'peak');
 assert.equal(offPeak.usd,0.8571428571);
 assert.equal(peak.usd,1.7142857143);
});

test('aggregate and daily costs use standard rates, not inferred long context',()=>{
 const p={...price,longContext:{inputThresholdTokens:100,inputMultiplier:2,cachedInputMultiplier:2,outputMultiplier:1.5}};
 const daily={...job,id:'aggregate',dailyUsage:true,dailyPricingUnknown:true,apiPrice:p};
 const cost=estimateApiCost(daily,{});
 assert.equal(cost.status,'estimated');assert.equal(cost.usd,0.0078);assert.equal(cost.pricingTier,'standard');
 assert.equal(estimateApiCost({...daily,dailyUsage:false},{}).usd,cost.usd);
 const sum=summarizeApiCosts([daily,{...daily,id:'second'}],{});
 assert.equal(sum.usd,0.0156);assert.equal(sum.rangeJobs,0);
 assert.equal(estimateApiCost({...daily,apiPrice:{...p,cacheWrite:10}},{}).usd,cost.usd);
});

test('Pi schema is exclusive even when price table normally uses inclusive input',()=>{
 const c=estimateApiCost({...job,apiPrice:price,tokenUsageSchema:'pi-exclusive-v1',inputTokens:100,cachedInputTokens:800},{});
 assert.equal(c.usd,0.0068);assert.equal(c.inputTokenMode,'exclusive');
});
test('known cache writes are charged once at write rate, reasoning stays inside output',()=>{
 const c=estimateApiCost({...job,apiPrice:{...price,cacheWrite:12.5},cacheWriteTokens:100},{});
 assert.equal(c.usd,0.00895);assert.equal(c.cacheWriteUsd,0.00125);
 assert.equal(estimateApiCost({...job,apiPrice:price,cacheWriteTokens:100},{}).status,'price_missing');
});
test('new aliases remain priced despite old local price configuration and receipts are not missing spend',()=>{
 for(const model of ['deepseek-flash','deepseek/deepseek-flash','GLM-5.3','kimi-code/k3','kimi-code/k3.1-pro','deepseek-v4-flash-0731'])
  assert.notEqual(estimateApiCost({...job,model,tokenUsageSchema:'pi-exclusive-v1'},DEFAULT_API_PRICES).usd,null,model);
 const receipt={status:'done',turns:0,deliveryMode:'steer',summary:'Steer accepted for active turn abc',inputTokens:0,cachedInputTokens:0,outputTokens:0};
 assert.equal(summarizeApiCosts([receipt],{}).unpricedJobs,0);
});
