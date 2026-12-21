#!/usr/bin/env node
// Local Wrangler dry-run bundle + local Miniflare only. No deployment or production state.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {initialState} from '../hub.mjs';
import {token} from '../protocol.mjs';
const {Miniflare,convertV4MiniflareOptions=opts=>opts}=createRequire(import.meta.url)(resolve(process.argv[2]));
const origin='https://factory.example.com',principalId='owner_fixture',deviceId='fixture_device',deviceSecret=token();
const fake={...initialState({principalId,deviceId,deviceName:'fixture',deviceSecret,pairingCode:token()}),sharedLogin:{synthetic:true}};
fake.audit=[{kind:'padding',text:'z'.repeat(1198000)}];
const mf=new Miniflare(convertV4MiniflareOptions({
  host:'127.0.0.1',port:0,durableObjectsPersist:false,workers:[{
  name:'fixture',modules:true,scriptPath:resolve(process.argv[3]),compatibilityDate:'2026-10-01',
  compatibilityFlags:['nodejs_compat','enable_nodejs_http_server_modules'],
  durableObjects:{HUB:{className:'MobileHub',useSQLite:true}},
  bindings:{ORIGIN:origin,HUB_BOOTSTRAP_JSON:JSON.stringify(fake)},
  outboundService:()=>new Response('offline',{status:503})}]
}));
try{
  const sync=async(body={},key=deviceSecret)=>mf.dispatchFetch(origin+'/connector/sync',{method:'POST',headers:{
    'cf-connecting-ip':'192.0.2.11',authorization:'Bearer '+key,'content-type':'application/json'
  },body:JSON.stringify({version:1,results:[],...body})});
  const snapshot={protocolVersion:1,observedAt:new Date().toISOString(),reachable:true,workers:[],jobs:[],tasks:[{label:'测试'.repeat(215000)}],requests:[],grants:{[principalId]:'owner'}};
  assert.equal((await sync({},token())).status,401);
  const r=await sync({snapshot});assert.equal(r.status,200);
  const before=(await r.json()).linkEstimate.sql;
  const heart=await sync();assert.equal(heart.status,200);
  const after=(await heart.json()).linkEstimate.sql;
  assert.equal(after.rows-before.rows,1);
  snapshot.tasks[0].label+='变长';
  const changed=await sync({snapshot});assert.equal(changed.status,200);
  const end=(await changed.json()).linkEstimate.sql;
  assert.equal(end.rows-after.rows,1);
  assert.equal((await sync({},token())).status,401);
  console.log('PASS: workerd SQLite 2.49 MB, denied/authorized, heartbeat +1, changed snapshot +1, denied');
}finally{await mf.dispose();}
