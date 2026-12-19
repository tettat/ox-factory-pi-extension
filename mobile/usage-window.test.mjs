import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFactoryAdapter } from './factory-adapter.mjs';
import { commandDigest, validateAction } from './protocol.mjs';
import { readLocalUsage } from './usage-window.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ox-token-read-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const workersDir = join(root, 'workers');
  for (const v of ['jobs','token-usage','sessions','events']) mkdirSync(join(workersDir, v), { recursive:true });
  const put = (file, ...entries) => writeFileSync(join(workersDir, file), entries.map(e => JSON.stringify(e)).join('\n')+'\n');
  const grants = { viewer_test: {actor:'fixture',role:'viewer'} };
  let now = Date.parse('2026-12-13T16:20:00Z'), scans = 0, quotaCalls = 0;
  const adapter = createFactoryAdapter({workersDir, stateDir:join(root,'state'), grants, now:()=>now,
    registry: async()=>[], factoryFetch: async()=>assert.fail('unexpected HTTP'),
    accountQuota:async()=>{quotaCalls++;return {schema:1,accounts:[]};},
    localUsage:args=>{ scans++;return readLocalUsage(args); }
  });
  const read = (input={}) => {
    const action='usage.read',body=validateAction(action,input);
    return adapter.execute({id:randomUUID(),principalId:'viewer_test',role:'viewer',action,body,
      digest:commandDigest(action,body),expiresAt:now+60000});
  };
  return {read, put, grants, workersDir, scans:()=>scans, quotaCalls:()=>quotaCalls, setTime:ms=>{now=ms;}};
}

test('local window: Beijing day, journal deltas, no duplicated cached input or raw data; cache still reauthorizes', async t=>{
  const f=fixture(t);
  const time='2026-12-13T15:59:00Z',after='2026-12-13T16:01:00Z';
  const point=(time,inputTokens,cachedInputTokens,outputTokens)=>({schema:'factory-usage-v1',time,total:{inputTokens,cachedInputTokens,uncachedInputTokens:inputTokens-cachedInputTokens,outputTokens},note:'must-not-forward'});
  f.put('jobs/job_1.json',{id:'job_1',worker:'test-worker',startedAt:time,inputTokens:100000,task:'must-not-forward'});
  f.put('token-usage/job_1.jsonl',point(time,700,100,50),point(after,1300,400,110),point(after,1300,400,110));
  const [a,b]=await Promise.all([f.read(),f.read({days:7})]);
  assert.deepEqual(a,b);
  assert.equal(a.report.date,'2026-12-14');
  assert.equal(a.report.workers[0].source,'job');
  assert.equal(a.report.totals.totalTokens,660);
  assert.equal(a.report.totals.cachedInputTokens,300);
  assert.equal(a.trend.days.length,7);
  assert.equal(a.trend.days.at(-2).totalTokens,750);
  assert.equal(a.trend.days.at(-1).totalTokens,660);
  assert.ok(Date.parse(a.trend.generatedAt));
  assert.doesNotMatch(JSON.stringify(a),/must-not-forward|job_1|task|sessionFile|warningPath/);
  await f.read(); assert.equal(f.scans(),1);
  const old=await f.read({date:'2026-12-13',days:30});
  assert.equal(old.trend.days.length,30);
  assert.equal(old.report.totals.totalTokens,750);
  assert.equal(old.trend.days.at(-1).date,'2026-12-14');
  assert.equal(f.scans(),2);
  assert.equal(f.quotaCalls(),0);
  await f.read({section:'accountQuota',refresh:true});
  assert.equal(f.quotaCalls(),1); assert.equal(f.scans(),2);
  f.grants.viewer_test.revoked=true;
  await assert.rejects(f.read(),e=>e.code==='LOCAL_GRANT_DENIED');
});

test('local window: Pi session overlap and event fallback use canonical sibling files only',async t=>{
  const f=fixture(t), time='2026-12-13T16:05:00Z';
  const sessionFile=join(f.workersDir,'sessions','pi.jsonl');
  const row={type:'message',timestamp:time,message:{role:'assistant',usage:{inputTokens:4,outputTokens:3}}};
  f.put('sessions/pi.jsonl',row);
  f.put('sessions/separate.jsonl',row,{type:'message',message:row.message});
  f.put('jobs/session.json',{id:'session',worker:'pi',sessionFile,startedAt:time});
  f.put('events/session.jsonl',{time,type:'usage',inputTokens:4,outputTokens:3});
  f.put('jobs/extra.json',{id:'extra',worker:'fallback',eventFile:join(f.workersDir,'events','session.jsonl'),startedAt:time,inputTokens:1});
  const {report}=await f.read();
  assert.equal(report.totals.totalTokens,15);
  assert.equal(report.workers.find(w=>w.worker==='separate').source,'session');
  assert.equal(report.workers.find(w=>w.worker==='fallback').reported.totalTokens,1);
});

test('local window: querying the same historical date after Beijing midnight rolls the trend forward',async t=>{
  const f=fixture(t);
  const query={date:'2026-12-10',days:7};
  f.setTime(Date.parse('2026-12-13T15:59:58Z'));
  const before=await f.read(query);
  f.setTime(Date.parse('2026-12-13T16:00:02Z'));
  const after=await f.read(query);
  assert.equal(before.trend.days.at(-1).date,'2026-12-13');
  assert.equal(after.trend.days.at(-1).date,'2026-12-14');
  assert.equal(after.report.date,query.date);
  assert.equal(f.scans(),2);
});

test('local window: missing ledger is an error, never synthetic zero usage or an HTTP retry',async t=>{
  const f=fixture(t);
  rmSync(join(f.workersDir,'jobs'),{recursive:true,force:true});
  await assert.rejects(f.read(),e=>e.code==='FACTORY_UNAVAILABLE'&&!e.message.includes(f.workersDir));
  await assert.rejects(f.read(),e=>e.code==='USAGE_BUSY');
  assert.equal(f.scans(),1);
});
