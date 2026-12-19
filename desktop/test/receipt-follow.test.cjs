'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {makeReceiptFollower}=require('../renderer/state.js');
test('receipt follower: visible targets only, one read at a time, backoff, bounded; no idle timer',async()=>{
  let t=0,targets=[],event,nextId=0;const reads=[],delays=[];
  const follow=makeReceiptFollower({targets:()=>targets,now:()=>t,later:(fn,ms)=>{assert(!event);delays.push(ms);event={fn,ms,id:++nextId};return nextId;},
    cancel:id=>{if(event?.id===id)event=null;},read:async r=>{reads.push(r.op);follow.sync();assert.equal(event,null);}});
  const tick=async()=>{const row=event;event=null;t+=row.ms;await row.fn();};
  follow.sync();assert(!event);targets=[{id:'worker',op:'original'}];follow.sync();await tick();assert.deepEqual(reads,['original']);
  assert(delays[1]>delays[0]);targets=[];follow.sync();assert(!event);
  targets=[{id:'other',op:'other-op'}];follow.sync();for(let n=0;event&&n<30;n++)await tick();
  assert.equal(reads.length,23);assert(!event);follow.sync();assert(!event);follow.dispose();assert(!event);
});
