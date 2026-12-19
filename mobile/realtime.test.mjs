import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import WebSocket from 'ws';
import { createMobileHub, initialState } from './hub.mjs';
import { createRealtimeServer } from './realtime-server.mjs';
import { RealtimeClient } from './realtime-client.mjs';
import { createConnector } from './connector.mjs';
import { VERSION } from './protocol.mjs';

const secret='a'.repeat(43), pairing='fixture-pairing-only', device='factory_fixture', principal='principal_fixture';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(f,ms=2500){const end=Date.now()+ms;while(Date.now()<end){if(f())return;await sleep(10);}assert.ok(f(),'condition before deadline');}
async function fixture(t){
  const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');const port=reserve.address().port;await new Promise(r=>reserve.close(r));
  const origin=`http://127.0.0.1:${port}`;
  const state=initialState({principalId:principal,deviceId:device,deviceName:'Fixture PC',deviceSecret:secret,pairingCode:pairing});
  const hub=createMobileHub({origin,allowInsecureLoopback:true,stateStore:{read:()=>state,write:()=>{}},nextPollMs:10000});
  const realtime=createRealtimeServer({hub,heartbeatMs:200});hub.server.on('upgrade',realtime.upgrade);
  hub.server.listen(port,'127.0.0.1');await once(hub.server,'listening');
  t.after(async()=>{await realtime.close();await new Promise(r=>{hub.server.close(r);hub.server.closeAllConnections();});});
  async function http(path,body,cookie='',csrf=''){
    const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{origin,...(cookie?{cookie}:{}),...(csrf?{'x-ox-csrf':csrf}:{}),'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  }
  const login=await http('/api/login',{code:pairing,name:'fixture'}),cookie=login.cookie;
  const me=(await http('/api/me',undefined,cookie)).body;
  const snapshot={protocolVersion:VERSION,observedAt:new Date().toISOString(),reachable:true,workers:[],jobs:[],tasks:[],requests:[],grants:{[principal]:'owner'}};
  const client=new RealtimeClient({hub:origin,credential:secret});t.after(()=>client.close());
  await client.request('/connector/sync',{version:VERSION,snapshot,results:[]});
  async function phone(custom={}){
    const ws=new WebSocket(origin.replace('http:','ws:')+'/api/realtime',{headers:{origin,cookie,...custom}});
    const events=[],pending=new Map();let seq=0,ready=false;
    ws.on('error',()=>{});ws.on('message',raw=>{const v=JSON.parse(raw);if(v.type==='ready')ready=true;else if(v.type==='event')events.push(v);else{pending.get(v.id)?.(v);pending.delete(v.id);}});
    await until(()=>ready);t.after(()=>ws.terminate());
    return {ws,events,rpc(path,body,csrf=me.csrf){return new Promise(resolve=>{const id=`test_${++seq}`;pending.set(id,resolve);ws.send(JSON.stringify({id,path,method:body===undefined?'GET':'POST',...(body===undefined?{}:{body}),csrf}));});}};
  }
  return {origin,hub,realtime,http,cookie,me,snapshot,client,phone};
}
test('WS preserves cookie/bearer auth, CSRF, namespace, limits and revocation',async t=>{
  const f=await fixture(t);
  for(const headers of [{origin:f.origin},{origin:'https://evil.test',cookie:f.cookie},{origin:f.origin,cookie:f.cookie,host:'evil.test'}]){
    const ws=new WebSocket(f.origin.replace('http:','ws:')+'/api/realtime',{headers});ws.on('error',()=>{});
    const [,response]=await once(ws,'unexpected-response');assert.equal(response.statusCode,403);response.resume();ws.terminate();
  }
  const p=await f.phone();
  assert.equal((await p.rpc('/api/me')).body.id,f.me.id);
  assert.equal((await p.rpc('/api/device-tools/register',{name:'test'},'wrong')).status,403);
  assert.equal((await p.rpc('/connector/sync',{})).status,400);
  assert.equal((await p.rpc('/api/../management/pairing',{})).status,400);
  assert.equal((await p.rpc('/api/login',{})).status,400);
  const concurrent=await Promise.all(Array.from({length:10},()=>p.rpc('/api/state')));assert.ok(concurrent.every(r=>r.status===200));
  const closed=once(p.ws,'close');Object.values(f.hub.state.sessions)[0].revokedAt=new Date().toISOString();f.hub.persist();
  assert.equal((await closed)[0],4001);
});
test('phone operation wake/result push, idempotence, receipt recovery and scoped hints',async t=>{
  const f=await fixture(t),p=await f.phone();
  const phone=(await p.rpc('/api/device-tools/register',{name:'test'})).body.device.id;
  await p.rpc('/api/device-tools/control-config',{enabled:true,allowedDeviceIds:[device]});
  await p.rpc('/api/device-tools/sync',{results:[],availableActions:['control.apps'],accepting:true});
  const operation={operationId:'operation_fixture_1',deviceId:phone,action:'control.apps',body:{},createdAt:Date.now()};
  const start=Date.now();assert.equal((await f.client.request('/connector/device-tools/call',operation)).status,202);
  await until(()=>p.events.some(v=>v.topic==='phone-tools'));assert.ok(Date.now()-start<1000);
  const c=(await p.rpc('/api/device-tools/sync',{results:[],availableActions:['control.apps'],accepting:true})).body.commands[0];assert.equal(c.operationId,operation.operationId);
  assert.equal((await p.rpc('/api/device-tools/authorize',{operationId:c.operationId,deliveryToken:c.deliveryToken,digest:c.digest})).status,200);
  let event;f.client.onEvent=v=>{if(v.topic==='phone-receipt')event=v;};
  await p.rpc('/api/device-tools/sync',{results:[{operationId:c.operationId,deliveryToken:c.deliveryToken,digest:c.digest,ok:true,data:{apps:[]}}],availableActions:['control.apps'],accepting:true});
  await until(()=>event);assert.equal(event.id,c.operationId);assert.ok(!('body'in event));
  const result=await f.client.request('/connector/device-tools/result',{operationId:c.operationId});assert.equal(result.body.command.state,'done');
  assert.equal((await f.client.request('/connector/device-tools/call',operation)).body.command.state,'done');
  assert.equal((await f.client.request('/connector/device-tools/call',{...operation,createdAt:operation.createdAt+1})).status,409);
  const reconnected=await f.phone();assert.equal((await reconnected.rpc('/api/me')).body.id,f.me.id);
  assert.equal((await reconnected.rpc('/api/device-tools/sync',{results:[],availableActions:['control.apps'],accepting:true})).body.commands.length,0);
  const another={id:'other_session',principalId:'other_principal',role:'viewer',devices:[],expiresAt:Date.now()+50000};
  f.hub.state.sessions['irrelevant']=another;
  assert.equal(f.hub.realtime.visible({headers:{host:new URL(f.origin).host,origin:f.origin,cookie:f.cookie}},'phone',{topic:'receipt',sessionId:another.id,id:'other'}),false);
});
test('connector receives idle commands and flushes receipts immediately over one socket',async t=>{
  const f=await fixture(t),p=await f.phone();
  const dir=mkdtempSync(join(tmpdir(),'ox-realtime-'));
  t.after(()=>{assert.equal(dirname(resolve(dir)),resolve(tmpdir()));assert.match(dir,/ox-realtime-/);rmSync(dir,{recursive:true,force:true});});
  let executed=0;const connector=createConnector({hub:f.origin,credential:secret,allowInsecureLoopback:true,realtime:true,stateDir:dir,adapter:{snapshot:async()=>f.snapshot,execute:async()=>{executed++;return {accepted:true};}}});
  const abort=new AbortController();const running=connector.run(abort.signal);t.after(async()=>{abort.abort();await running;});
  await until(()=>connector.realtime.ready);await sleep(150);
  const start=Date.now(),body={id:'message_realtime_fixture',deviceId:device,action:'talk.send',body:{worker:'fixture',message:'synthetic fixture only',mode:'queue'},createdAt:start};
  const accepted=await p.rpc('/api/commands',body);assert.equal(accepted.status,202);
  await until(()=>p.events.some(v=>v.topic==='receipt'&&v.id===body.id));assert.equal(executed,1);assert.ok(Date.now()-start<1800);
  assert.equal((await p.rpc('/api/commands/'+body.id)).body.command.state,'done');
  await p.rpc('/api/commands',body);assert.equal(executed,1);
  assert.equal((await f.http('/api/me',undefined,f.cookie)).body.id,f.me.id,'HTTP lane keeps same session');
});
test('unsupported WS falls back only before an RPC is sent',async()=>{
  const server=httpServer((_req,res)=>{res.writeHead(404,{'connection':'close'});res.end();});server.listen(0,'127.0.0.1');await once(server,'listening');
  const c=new RealtimeClient({hub:`http://127.0.0.1:${server.address().port}`,credential:secret,connectTimeout:200});
  try{assert.equal(await c.request('/connector/directory',{}),null);}finally{c.close();await new Promise(r=>server.close(r));}
});
