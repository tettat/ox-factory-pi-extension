import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTalkHistoryPage, actualTalkDelivery } from '../talk-history.mjs';
const job=(id,n,extra={})=>({id,worker:'Alice',kind:'talk',project:'talk',createdAt:new Date(Date.UTC(2026,9,1,0,n)).toISOString(),status:'done',...extra});
const receipt={deliveryMode:'steer',turns:0,summary:'Steer accepted for active turn test-turn-id',inputTokens:0,outputTokens:0};
const jobs=[job('active',0,{status:'running'}),...Array.from({length:65},(_,i)=>job(`steer-${i}`,100+i,receipt)),...Array.from({length:45},(_,i)=>job(`normal-${i}`,i+1))];

test('steer receipts cannot bury an old active turn; paging retrieves all normal history exactly once',()=>{
 let cursor=null,ids=[];
 do{
  const page=buildTalkHistoryPage({worker:'Alice',jobs,cursor});
  assert.deepEqual(page.active.map(j=>j.id),['active']);assert.equal(page.hiddenSteerCount,65);
  assert.ok(page.items.every(i=>!i.steer));ids.push(...page.items.map(i=>i.id));cursor=page.nextCursor;
 }while(cursor);
 assert.equal(ids.length,45);assert.equal(new Set(ids).size,45);
 const expanded=buildTalkHistoryPage({worker:'Alice',jobs,showSteer:true});
 assert.ok(expanded.items.every(i=>i.steer));assert.equal(expanded.active.length,1);
});

test('cursor survives new arrivals and heartbeat changes, but cannot cross workers or filters',()=>{
 const first=buildTalkHistoryPage({worker:'Alice',jobs,limit:10});
 const updated=[job('new',500),...jobs.map(j=>({...j,updatedAt:new Date().toISOString()}))];
 const second=buildTalkHistoryPage({worker:'Alice',jobs:updated,limit:10,cursor:first.nextCursor});
 assert.ok(second.items.every(i=>!first.items.some(x=>x.id===i.id)));
 assert.equal(second.items[0].id,'normal-34');
 assert.throws(()=>buildTalkHistoryPage({worker:'Alice',jobs,cursor:first.nextCursor,showSteer:true}));
 assert.throws(()=>buildTalkHistoryPage({worker:'Bob',jobs,cursor:first.nextCursor}));
 assert.throws(()=>buildTalkHistoryPage({worker:'Alice',jobs,cursor:'bad'}));
});

test('pending/failed steer requests remain visible, accepted duplicates are excluded even beyond the page',()=>{
 const requests=[{id:'r1',worker:'Alice',status:'accepted',jobId:'steer-0',deliveryMode:'steer'},
 {id:'r2',worker:'Alice',status:'pending',mode:'steer'},
 {id:'r3',worker:'Alice',status:'failed',deliveryMode:'steer'}];
 const page=buildTalkHistoryPage({worker:'Alice',jobs:[job('steer-0',1,receipt),job('failed-steer',2,{deliveryMode:'steer',status:'failed'})],requests});
 assert.deepEqual(page.supersededRequestIds,['r1']);
 assert.deepEqual(new Set(page.items.map(i=>i.id)),new Set(['failed-steer','r2','r3']));
 assert.ok(!page.items.some(i=>i.request?.id==='r1'));
});

test('steer intent cannot hide independent turns, queued work, or records without delivery evidence',()=>{
 const input=[job('separate',1,{deliveryMode:'steer',turns:1,codexTurnId:'own-turn',outputTokens:2904,summary:'正常回答'}),
   job('queued',2,{deliveryMode:'steer',status:'queued'}),
   job('running',3,{deliveryMode:'steer',status:'running'}),
   job('legacy',4,{deliveryMode:'steer'}),job('receipt',5,receipt)];
 const requests=[{id:'wanted-steer',worker:'Alice',status:'accepted',deliveryMode:'steer',jobId:'separate'},
   {id:'missing-job',worker:'Alice',status:'accepted',deliveryMode:'steer',jobId:'unknown'}];
 const page=buildTalkHistoryPage({worker:'Alice',jobs:input,requests});
 assert.deepEqual(new Set(page.active.map(j=>j.id)),new Set(['queued','running']));
 assert.deepEqual(new Set(page.items.map(i=>i.id)),new Set(['separate','legacy','missing-job']));
 assert.equal(page.hiddenSteerCount,1);
 assert.equal(actualTalkDelivery(input[0]),'standalone');
 assert.equal(actualTalkDelivery(input[4]),'injected');
});

test('success-looking text alone cannot conceal real execution, failure or unknown outcome',()=>{
 for(const extra of [{turns:1},{codexTurnId:'own-turn'},{inputTokens:123},{cachedInputTokens:3},
   {outputTokens:1},{status:'failed'},{status:'running'},{status:'queued'},{turns:undefined},
   {fullOutput:'真实回答，不是接入回执'},{summary:'Steer accepted for active turn test-turn-id\n还有真正的回答'}]){
  assert.notEqual(actualTalkDelivery(job('evidence',0,{...receipt,...extra})),'injected',JSON.stringify(extra));
 }
});

test('same-time items use an ID tie-breaker, other employees and non-talk jobs stay out',()=>{
 const input=Array.from({length:8},(_,i)=>job(`tie-${i}`,1));input.push(job('foreign',5,{worker:'Bob'}),job('not-talk',5,{kind:'task',project:'other'}));
 const first=buildTalkHistoryPage({worker:'Alice',jobs:input,limit:3});
 const second=buildTalkHistoryPage({worker:'Alice',jobs:input,cursor:first.nextCursor,limit:10});
 assert.equal(new Set([...first.items,...second.items].map(i=>i.id)).size,8);
});

test('an old active turn remains retrievable on completion even if it is older than the first page',()=>{
 const page=buildTalkHistoryPage({worker:'Alice',jobs:jobs.map(j=>j.id==='active'?{...j,status:'done'}:j),trackedIds:['active','foreign']});
 assert.equal(page.active.length,0);assert.ok(!page.items.some(i=>i.id==='active'));
 assert.deepEqual(page.tracked.map(j=>j.id),['active']);
});
