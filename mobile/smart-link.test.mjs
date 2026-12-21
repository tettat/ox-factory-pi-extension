import test from 'node:test';
import assert from 'node:assert/strict';
import {join,dirname,resolve} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {smartLink,relayGate} from './smart-link.mjs';
import {writeJson} from './store.mjs';
import {SmartSockets,decodeRpc,packState,budgetLevel} from './cloudflare/smart-socket.mjs';
import {createMobileHub,initialState} from './hub.mjs';
import {createConnector} from './connector.mjs';
import {createRealtimeServer} from './realtime-server.mjs';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {token} from './protocol.mjs';

function stateDir(t){
  const root=mkdtempSync(join(tmpdir(),'ox-smart-fixture-'));
  t.after(()=>{ assert.equal(dirname(resolve(root)),resolve(tmpdir()));assert.ok(root.startsWith(join(tmpdir(),'ox-smart-fixture-')));rmSync(root,{recursive:true,force:true}); });
  writeJson(join(root,'smart-enabled.json'),{enabled:true});
  return root;
}
test('relay sleeps with a healthy smart connector, wakes only requested channel, retains live peers and supports rollback', t=>{
  const dir=stateDir(t),link=smartLink(dir),desk=relayGate(dir,'desktop'),browser=relayGate(dir,'browser');
  let now=1_800_000_000_000;t.mock.method(Date,'now',()=>now);
  const tick=(budget=0)=>link.update({commands:[],relayDemand:{},linkBudget:budget},true);
  assert.ok(desk.awake());tick();assert.ok(!desk.awake());assert.ok(!browser.awake());
  assert.equal(link.interval(),11000);link.event({topic:'interest'});assert.equal(link.interval(),3000);
  link.event({topic:'wake-desktop'});assert.ok(desk.awake());assert.ok(!browser.awake());
  assert.equal(link.interval(),1600);tick(2);assert.equal(link.interval(),3900);
  now+=55000;desk.touch();tick();
  now+=6100;assert.ok(desk.awake());now+=41000;tick();assert.ok(!desk.awake());
  link.update({commands:[],relayDemand:{browser:50000}},false);assert.ok(browser.awake());assert.ok(!desk.awake());
  now+=80000;assert.ok(desk.awake());tick();assert.ok(!desk.awake());
  link.update({commands:[]},false);assert.ok(desk.awake());
});
test('phone/PC RPC namespaces, path normalization and authorization boundaries',()=>{
  const r=(path,kind='phone',method='POST',body={})=>decodeRpc(JSON.stringify({id:'request1',path,method,body}),kind);
  for(const path of ['/api/login','/api/logout','/api/../management','/connector/authorize','/api/state?q=1','/api//login','/api/%2E%2E'])assert.ok(!r(path),path);
  assert.ok(!r('/api/state','connector'));
  assert.ok(!r('/connector/enroll','connector'));assert.ok(!r('/connector/sync','connector','GET'));
  assert.ok(r('/connector/sync','connector'));assert.ok(r('/api/commands'));
  assert.equal(decodeRpc(new ArrayBuffer(32),'phone'),undefined);
});
test('state patch cannot reuse an inaccessible device, deleted row or changed worker; eviction restores full sync',()=>{
  const rows=[{id:'A',read:1},{id:'B'},{id:'X'}];
  const old={devices:[{id:'d',snapshot:{workers:rows}},{id:'private',snapshot:{workers:rows}}]};
  const current={devices:[{id:'d',snapshot:{workers:[rows[0],{id:'C'}]}},{id:'new',snapshot:{workers:rows}}]};
  const packed=packState(current,old);
  assert.deepEqual(packed.devices[0].snapshot.workers,[null,{id:'C'}]);
  assert.deepEqual(packed.devices[1],current.devices[1]);assert.ok(!JSON.stringify(packed).includes('private'));
  assert.equal(current.devices[0].snapshot.workers[0].id,'A');
});
test('Hub traffic counter rolls over in UTC, only throttles non-essential work',()=>{
  const s = new SmartSockets({},'https://test.example');
  const state={linkMeter:{day:'2000-01-01',count:98765432}};
  for(let i=0;i<20;i++)assert.equal(s.meter(state,'/api/state',true).units,1);
  assert.equal(s.meter(state,'/connector/sync',false).units,2);
  assert.deepEqual([69999,70000,84999,85000].map(budgetLevel),[0,1,1,2]);
});
test('real connector wakes on legacy HTTPS command, returns ACK and does not retransmit an unchanged snapshot',async t=>{
  const dir=stateDir(t),reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');
  const origin='http://127.0.0.1:'+reserve.address().port;await new Promise(r=>reserve.close(r));
  const principalId='owner_fixture',deviceId='connector_fixture',credential=token(),code=token();
  const state=initialState({principalId,deviceId,deviceName:'testPC',deviceSecret:credential,pairingCode:code});
  const hub=createMobileHub({origin,allowInsecureLoopback:true,stateStore:{read:()=>state,write:()=>{}}});
  const rt=createRealtimeServer({hub});hub.server.on('upgrade',rt.upgrade);
  hub.server.listen(new URL(origin).port,'127.0.0.1');await once(hub.server,'listening');
  const deadline=async fn=>{for(let i=0;i<250;i++){if(fn())return;await delay(20)}throw Error('missing notification')};
  let calls=0,snapshots=0;
  const adapter={snapshot:async()=>{snapshots++;return {protocolVersion:1,observedAt:new Date().toISOString(),reachable:true,workers:[],jobs:[],tasks:[],requests:[],grants:{[principalId]:'owner'}}},
    execute:async()=>{calls++;return {workers:[]}}};
  const connector=createConnector({hub:origin,credential,smart:true,stateDir:dir,allowInsecureLoopback:true,adapter});
  const ac=new AbortController();const main=connector.run(ac.signal);
  t.after(async()=>{ac.abort();await main;await rt.close();hub.server.closeAllConnections();await new Promise(r=>hub.server.close(r))});
  await deadline(()=>connector.realtime.ready && hub.state.devices[deviceId].snapshot);
  const stamp=hub.state.devices[deviceId].snapshot.observedAt;
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{origin},body:JSON.stringify({code,name:'fixture'})});
  const cookie=login.headers.get('set-cookie').split(';')[0],me=await (await fetch(origin+'/api/me',{headers:{cookie}})).json();
  const headers={'x-ox-csrf':me.csrf,origin,cookie,'content-type':'application/json'};
  const command={id:'cmd_smart_001',createdAt:Date.now(),action:'worker.attention.read',deviceId,body:{}};
  let begin=Date.now();
  const post=()=>fetch(origin+'/api/commands',{headers,method:'POST',body:JSON.stringify(command)});
  assert.equal((await post()).status,202);
  await deadline(()=>state.commands[command.id]?.state==='done');
  assert.ok(Date.now()-begin<1800);
  await post();await delay(500);assert.equal(calls,1);
  await deadline(()=>snapshots>1);await delay(100);
  assert.equal(hub.state.devices[deviceId].snapshot.observedAt,stamp);
});

test('large live directories can delta, keep the shared cap and never borrow another link base',async()=>{
  const sockets=new SmartSockets({},'https://test.example');
  let n=900000;
  async function view(link,base){
    let result;
    const ws={readyState:1,deserializeAttachment:()=>({kind:'phone',ip:'127.0.0.1',key:'test',link}),
      send:msg=>{result=JSON.parse(msg)},close(){throw new Error('unexpected close')}};
    const data={devices:[{id:'d',snapshot:{workers:[{id:'one'}],tasks:[{text:'a'.repeat(n)}]}}]};
    await sockets.message(ws,JSON.stringify({id:'abc',method:'GET',path:'/api/state',base,delta:1}),async()=>Response.json(data));
    return result;
  }
  const a=await view('a'); assert.ok(a.token);
  const b=await view('b',a.token);assert.equal(b.base,undefined);assert.ok(b.body.devices[0].snapshot.tasks[0]);
  const again=await view('a',a.token);assert.equal(again.base,a.token);assert.equal(again.body.devices[0].snapshot.tasks[0],null);
  await view('c');assert.deepEqual([...sockets.bases.keys()],['a','c']);
  assert.equal((await view('b',b.token)).base,undefined);
  n=2200001;assert.equal((await view('c')).token,undefined);assert.ok(!sockets.bases.has('c'));
});
