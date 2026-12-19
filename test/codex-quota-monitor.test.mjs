import test from 'node:test';
import assert from 'node:assert/strict';
import { quotaSnapshot, readQuota } from '../codex-quota-monitor.mjs';

test('quota snapshot preserves official limits without account identifiers or reset voucher IDs',()=>{
  const s=quotaSnapshot({accountId:'private',ordinaryUsageAllowed:true,
    rateLimits:{planType:'pro',primary:{usedPercent:0,windowDurationMins:10080,resetsAt:123},credits:{balance:'40'}},
    rateLimitResetCredits:{availableCount:1,credits:[{id:'private-voucher'}]}},new Date('2026-10-14T16:00:00Z'));
  assert.equal(s.limits.codex.primary.usedPercent,0);assert.equal(s.availableResets,1);
  assert.equal(s.at,'2026-10-14T16:00:00.000Z');assert.ok(!JSON.stringify(s).includes('private'));
});

test('polling performs only initialize and account rate limit reads',async()=>{
  const original=globalThis.WebSocket,sent=[];
  class FakeSocket{
    constructor(){queueMicrotask(()=>this.onopen());}
    send(s){const r=JSON.parse(s);sent.push(r.method);if(r.id)queueMicrotask(()=>this.onmessage({data:JSON.stringify({id:r.id,result:r.id===1?{}:{rateLimits:{primary:{usedPercent:7}}}})}));}
    close(){}
  }
  globalThis.WebSocket=FakeSocket;
  try{
    const s=await readQuota('ws://example.invalid');assert.equal(s.limits.codex.primary.usedPercent,7);
    assert.deepEqual(sent,['initialize','initialized','account/rateLimits/read']);
  }finally{globalThis.WebSocket=original;}
});
