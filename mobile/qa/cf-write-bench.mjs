#!/usr/bin/env node
// Both storage adapters exercise the same SQLite transactions. Offline synthetic
// sizes only; never reads the live database, grants, account data or history.
import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createCloudflareStateStorage as current} from '../cloudflare-storage.mjs';
if(!process.argv[2])throw Error('Provide the trusted previous cloudflare-storage.mjs path');
const {createCloudflareStateStorage:prior}=await import(pathToFileURL(resolve(process.argv[2])));
function run(create,coldSize,rounds) {
  const db=new DatabaseSync(':memory:');
  let reads=0,rows=0,bytes=0;
  const sql={exec(q,...args){
    const stmt=db.prepare(q);
    if(q.startsWith('SELECT')){const values=stmt.all(...args);reads+=values.length;return values;}
    const n=stmt.run(...args).changes;rows+=n;bytes+=args[1]?.length||0;return {rowsWritten:n};
  }};
  const storage=create({sql,transactionSync(fn){db.exec('BEGIN');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}});
  const size=1291000;
  const seed={version:1,ownerPrincipalId:'fixture',devices:{pc:{id:'pc',lastSeenAt:1700000000000,
    snapshot:{observedAt:1700000000000,workers:['a'.repeat(37000)],tasks:['b'.repeat(size-37000)]},snapshotKey:'k'.repeat(64)}},
    sessions:{},commands:{cold:{text:'c'.repeat(coldSize)},hot:{result:''}},audit:['d'.repeat(180000)],phoneTools:{},
    linkMeter:{day:'2026-12-20',count:300000}};
  const results={};storage.save(seed); let pending=0;
  for(let i=0;i<rounds;i++){
    const op=['heartbeat','snapshot','heartbeat','receipt','snapshot','heartbeat','command','snapshot','snapshot','heartbeat'][i%10];
    const t=performance.now();reads=0;rows=0;bytes=0;
    const view=storage.exclusiveView?.()??storage;
    const state=view.load(),device=state.devices.pc;
    pending++;
    if(view===storage||op!=='command'){state.linkMeter.count+=pending;pending=0;}
    if(view!==storage&&op!=='command')state.linkMeter.sql={rows:1000+i,counts:{heartbeat:{commits:500,rows:500},snapshot:{commits:500+i,rows:500+i}}};
    if(op!=='command')device.lastSeenAt+=11000;
    if(op==='snapshot'){
      device.snapshot.observedAt+=11000;
      device.snapshot.workers[0]='s'.repeat(37000+i%17);
      device.snapshotKey=String(i).padStart(64,'k');
    }
    if(op==='command')state.commands.hot={result:'',n:i};
    if(op==='receipt')state.commands.hot.result='示'.repeat(10000+i);
    view.save(state);
    const ms=performance.now()-t;
    if(i<10)continue;
    for(const type of [op,'mixed']){
      const a=results[type]??={n:0,reads:0,rows:0,bytes:0,ms:[]};
      a.n++;a.reads+=reads;a.rows+=rows;a.bytes+=bytes;a.ms.push(ms);
    }
  }
  const final=storage.load();delete final.linkMeter.sql;
  const restored=JSON.parse(Buffer.concat(db.prepare('SELECT data FROM hub_state_chunks ORDER BY n').all().map(r=>r.data)));
  delete restored.linkMeter.sql;
  const {deepStrictEqual}=assert;deepStrictEqual(final,restored);db.close();
  for(const a of Object.values(results)){
    a.ms.sort((x,y)=>x-y);a.p50=a.ms[Math.ceil(a.ms.length*.5)-1];a.p95=a.ms[Math.ceil(a.ms.length*.95)-1];delete a.ms;
  }
  return {results,final};
}
import assert from 'node:assert/strict';
for(const cold of [1020000,2124000]){
  const size=cold+1291000+180000;
  const a=run(prior,cold,70),b=run(current,cold,70);
  assert.deepEqual(a.final,b.final);
  for(const [op,x] of Object.entries(a.results)){
    const y=b.results[op];
    console.log(JSON.stringify({size,op,n:x.n,rows:[x.rows,y.rows],reads:[x.reads,y.reads],
      bytes:[x.bytes,y.bytes],p50ms:[x.p50,y.p50].map(v=>+v.toFixed(2)),p95ms:[x.p95,y.p95].map(v=>+v.toFixed(2))}));
  }
}
