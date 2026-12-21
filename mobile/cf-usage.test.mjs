import test from 'node:test';
import assert from 'node:assert/strict';
import {report,queryFor,summarize} from './cf-usage.mjs';
const day='2026-12-20',now=Date.parse(day+'T02:10:00Z'),account='a'.repeat(32);
const ns=[{id:'n1',script:'hub',class:'H'},{id:'n2',script:'co-worker',class:'C'},{id:'n3',script:'idle',class:'I'}];
const one=(id,rows)=>({dimensions:{namespaceId:id,datetimeHour:day+'T01:00:00Z'},sum:{rowsWritten:rows,rowsRead:12}});
const metrics=()=>({period:[one('n1',69000),one('n2',2000)],totals:[{sum:{rowsWritten:71000,rowsRead:24}}],
  perf:[{dimensions:one('n1',0).dimensions,sum:{requests:100,errors:8},quantiles:{cpuTimeP95:1234,wallTimeP95:5678}}],
  alarms:[{dimensions:{namespaceId:'n1'},sum:{requests:11}}]});
test('UTC day never leaks into next day, future days and malformed values fail closed',()=>{
  const q=queryFor(account,day,now+86400000);
  assert.match(q,/datetime_geq:"2026-12-20T00:00:00Z"/);
  assert.match(q,/datetime_lt:"2026-12-21T00:00:00Z"/);
  for(const t of ['2026-02-30','2026-12-21','2026-12-20"'])assert.throws(()=>queryFor(account,t,now));
  assert.throws(()=>queryFor('account"',day,now));
});
test('one account, multiple apps: SQL rows are not requests, alarms or latency',async()=>{
  const hits=[];
  const r=await report({account,day,now,request:async(path,q)=>{
    hits.push(path);
    if(!q)return {success:true,result:ns};
    assert.match(q,/datetime_lt:"2026-12-20T02:10:00Z"/);assert.doesNotMatch(q,/mutation|objectId/);
    return {data:{viewer:{accounts:[metrics()]}}};
  }});
  assert.equal(hits.length,2);assert.equal(r.verified,true);assert.equal(r.written,71000);
  assert.equal(r.writeRisk,'WATCH');assert.equal(r.paceWarning,true);
  assert.equal(r.objects[0].hourly[0].cpuP95ms,1.234);assert.equal(r.objects[0].hourly[0].wallP95ms,5.678);
  assert.equal(r.objects[0].errorPct,8);assert.equal(r.objects[0].alarmInvocations,11);
  assert.equal(r.callAlerts[0][3],'ELEVATED');assert.equal(r.objects[2].written,null);
  assert.ok(!JSON.stringify(r).includes(account));
});
test('no samples, mismatched totals, absent namespaces, truncation and permission failures cannot claim healthy usage',async()=>{
  const r=d=>summarize(day,now,ns,d);
  const m=metrics();m.period[0].dimensions.namespaceId='deleted-namespace';
  assert.equal(r(m).objects[0].app,'unmapped');assert.ok(!JSON.stringify(r(m)).includes('deleted-namespace'));
  m.totals[0].sum.rowsWritten++;assert.equal(r(m).writeRisk,'UNKNOWN');
  assert.equal(r({...m,period:[],totals:[]}).written,null);
  assert.throws(()=>r({...m,perf:Array(1000).fill(m.perf[0])}));
  await assert.rejects(report({account,day,now,request:async()=>({errors:[{}]})}),/INCOMPLETE/);
});
test('zero SQL activity and complete transport failure coexist after UTC reset',()=>{
  const m=metrics();m.period=[one('n1',0)];m.totals=[{sum:{rowsWritten:0,rowsRead:12}}];m.perf[0].sum.errors=100;
  const r=summarize(day,now,ns,m);
  assert.equal(r.written,0);assert.equal(r.callAlerts[0][3],'ALL_FAILED');
  for(const [n,level] of [[85000,'HIGH'],[100000,'OVER']]){
    m.period[0].sum.rowsWritten=m.totals[0].sum.rowsWritten=n;
    assert.equal(summarize(day,now,ns,m).writeRisk,level);
  }
});
