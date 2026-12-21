import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCloudflareStateStorage} from './cloudflare-storage.mjs';
import {createCloudflareHubHandler} from './cloudflare-runtime.mjs';
import {SmartSockets} from './cloudflare/smart-socket.mjs';
import {smartLink} from './smart-link.mjs';
import {initialState} from './hub.mjs';
import {token} from './protocol.mjs';

function database(t){
  const db=new DatabaseSync(':memory:'); t.after(()=>db.close());
  const counters={reads:0,writes:0,failAt:Infinity};
  const sql={exec(q,...args){
    const stmt=db.prepare(q);
    if(q.startsWith('SELECT')){counters.reads++;return stmt.all(...args);}
    if(!q.startsWith('CREATE') && counters.writes+1===counters.failAt)throw Error('IO simulation');
    const {changes}=stmt.run(...args);counters.writes+=changes;return {rowsWritten:changes};
  }};
  const storage=createCloudflareStateStorage({sql,transactionSync(fn){
    db.exec('BEGIN');try{const out=fn();db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}
  }});
  const legacyLoad=()=>JSON.parse(Buffer.concat(db.prepare('SELECT data FROM hub_state_chunks ORDER BY n').all().map(r=>r.data)).toString('utf8'));
  return {db,counters,storage,legacyLoad};
}
function large(){
  return {version:1,devices:{a:{lastSeenAt:123,snapshot:{workers:['测试🌏'.repeat(125000)]}},b:{lastSeenAt:122}},
    commands:{c:{body:{text:'y'.repeat(2100000)},state:'delivering',digest:'unchanged'}},
    audit:[{v:1}],linkMeter:{day:'x',count:99}};
}
test('legacy state upgrades atomically and still rolls back to concatenated JSON; header growth leaves ledger bytes unchanged',t=>{
  const {db,storage,legacyLoad,counters}=database(t);
  const s=large(),b=Buffer.from(JSON.stringify(s));let n=0;
  for(let i=0;i<b.length;i+=1048576)db.prepare('INSERT INTO hub_state_chunks VALUES (?,?)').run(n++,b.subarray(i,i+1048576));
  const turn=storage.exclusiveView();assert.deepEqual(turn.load(),s);
  counters.failAt=2;assert.throws(()=>turn.save(s));assert.deepEqual(legacyLoad(),s);
  counters.failAt=Infinity;turn.save(s);assert.deepEqual(legacyLoad(),s);
  assert.equal(turn.save(s).written,0);
  const cold=()=>db.prepare('SELECT n,data FROM hub_state_chunks WHERE n>0 ORDER BY n').all();
  const first=cold();
  s.devices.b.lastSeenAt++;s.linkMeter.count++;s.devices.a.snapshot.workers.push('新增');
  assert.equal(turn.save(s).written,1);assert.deepEqual(cold(),first);assert.equal(counters.reads,1);
  assert.deepEqual(legacyLoad(),s);assert.deepEqual(storage.load(),s);
  s.commands={};s.devices={};
  assert.equal(turn.save(s).written,first.length+1);assert.deepEqual(legacyLoad(),s);
  assert.equal(db.prepare('SELECT count(*) AS n FROM hub_state_chunks').get().n,1);
});
test('independent exclusive turns re-read committed state; giant devices keep row headroom and Unicode',t=>{
  const {db,storage,legacyLoad}=database(t),s=large();
  s.devices.b.note='消息'.repeat(300000);
  storage.save(s);
  const t1=storage.exclusiveView(),u=t1.load();u.devices.b.revokedAt=123;t1.save(u);
  assert.deepEqual(storage.exclusiveView().load(),u);assert.deepEqual(legacyLoad(),u);
  assert.ok(db.prepare('SELECT max(length(data)) AS n FROM hub_state_chunks').get().n<2000000);
});
function fixture(t){
  const {counters,storage}=database(t), origin='https://cf.example.com';
  const deviceId='device_fixture',principalId='owner_fixture',deviceSecret=token();
  const state={...initialState({deviceId,principalId,deviceName:'test',deviceSecret,pairingCode:token()}),sharedLogin:{synthetic:true}};
  const sockets=new SmartSockets({getWebSockets:()=>[]},origin);
  let day='2026-12-19';
  const meter=sockets.meter.bind(sockets);
  sockets.meter=(...args)=>({...meter(...args),day});
  const handler=createCloudflareHubHandler({origin,storage,sockets,exclusive:fn=>fn(),initialize:()=>state});
  const sync=(body={},auth=deviceSecret)=>handler(new Request(origin+'/connector/sync',{
    method:'POST',headers:{authorization:'Bearer '+auth},body:JSON.stringify({version:1,results:[],...body})}),'192.0.2.1');
  const heartbeat=async(body={})=>{const r=await sync(body);assert.equal(r.status,200);return r.json();};
  return {storage,sync,heartbeat,counters,deviceId,principalId,sockets,handler,deviceSecret,origin,next:()=>{day='2026-12-20';}};
}
test('sync ledger only counts committed rows, no standalone writes or duplicate SELECT, rejects unauthenticated reads and strips counters for other owners',async t=>{
  const f=fixture(t),snap={protocolVersion:1,observedAt:new Date().toISOString(),reachable:true,workers:[],jobs:[],tasks:[],requests:[],grants:{[f.principalId]:'owner'}};
  const data=await f.heartbeat({snapshot:snap});assert.equal(data.linkEstimate.sql.counts.snapshot.rows,1);
  const before={...f.counters};
  const next=await f.heartbeat();
  assert.equal(next.linkEstimate.sql.rows,2);assert.equal(next.linkEstimate.sql.counts.heartbeat.rows,1);
  assert.equal(f.counters.writes-before.writes,1);assert.equal(f.counters.reads-before.reads,1);
  f.counters.failAt=f.counters.writes+1;
  assert.equal((await f.sync()).status,503);
  f.counters.failAt=Infinity;assert.equal((await f.heartbeat()).linkEstimate.sql.rows,3);
  const denied=await f.sync({},token());assert.equal(denied.status,401);assert.ok(!(await denied.text()).includes('linkEstimate'));
  f.next();assert.equal((await f.heartbeat()).linkEstimate.sql.rows,1);
  const state=f.storage.load();state.devices[f.deviceId].ownerPrincipalId='someone_else';f.storage.save(state);
  assert.equal((await f.heartbeat()).linkEstimate.sql,undefined);
});
test('SQL triggers existing pressure levels without changing request units, leases or requiring a new Android client',async t=>{
  for(const [rows,level] of [[70000,1],[85000,2]]){
    const f=fixture(t);
    const state={...initialState({deviceId:f.deviceId,principalId:f.principalId,deviceName:'test',deviceSecret:f.deviceSecret,pairingCode:token()}),sharedLogin:{synthetic:true}};
    state.linkMeter={day:'2026-12-19',count:0,sql:{counts:{other:{commits:45000,rows}}}};f.storage.save(state);
    const r=await f.heartbeat();assert.equal(r.linkBudget,level);assert.ok(r.linkEstimate.units<10);
    assert.deepEqual(r.commands,[]);
  }
});
test('smart-link status file keeps numeric categories only and accepts legacy response',t=>{
  const dir=mkdtempSync(join(tmpdir(),'ox-cfsql-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'smart-enabled.json'),'{"enabled":true}');
  const read=()=>JSON.parse(readFileSync(join(dir,'smart-link.json'),'utf8'));
  const link=smartLink(dir),reply={commands:[],relayDemand:{},linkEstimate:{day:'2026-12-20',units:22}};
  link.update(reply,true);assert.equal(read().estimatedHubSql,undefined);
  reply.linkEstimate.sql={rows:3,counts:{snapshot:{rows:3,commits:1,detail:'ECHO_NOT_ALLOWED'},otherKey:'ECHO_NOT_ALLOWED'}};
  link.update(reply,false);assert.deepEqual(read().estimatedHubSql,{rows:3,counts:{snapshot:{rows:3,commits:1}}});
  assert.equal(JSON.stringify(read()).includes('ECHO_NOT_ALLOWED'),false);
});
test('unchanged tool list calls do not write telemetry; next sync includes pending counters',async t=>{
  const f=fixture(t);
  const first=await f.heartbeat();
  const list=()=>f.handler(new Request(f.origin+'/connector/device-tools/list',{method:'POST',
    headers:{authorization:'Bearer '+f.deviceSecret},body:'{}'}),'192.0.2.1');
  assert.equal((await list()).status,200);
  const prior=f.counters.writes;
  assert.equal((await list()).status,200);
  assert.equal(f.counters.writes,prior);
  assert.equal(f.sockets.pending,40);
  const r=await f.heartbeat();
  assert.equal(r.linkEstimate.sql.counts.deviceTools.commits,2);
  assert.equal(r.linkEstimate.sql.counts.deviceTools.rows,0);
  assert.equal(r.linkEstimate.sql.rows,first.linkEstimate.sql.rows+1);
  assert.equal(f.sockets.pending,0);
});
