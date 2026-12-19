import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';import {randomUUID} from 'node:crypto';
import {validateAction,commandDigest,hash,token} from './protocol.mjs';import {createFactoryAdapter} from './factory-adapter.mjs';
import {initialState,createMobileHub} from './hub.mjs';import {createConnector} from './connector.mjs';import {captureHubRequest} from './cloudflare-runtime.mjs';
test('session schemas close over local ids, preserve prompt bytes, never take a path, credentials or command',()=>{
 const o=randomUUID(),w=randomUUID();assert.deepEqual(validateAction('session.send',{id:w,operationId:o,text:'\n x '}),{id:w,operationId:o,text:'\n x '});
 for(const [method,body] of [['session.send',{id:w,operationId:o,text:'x',fullAccess:true}],['session.branch',{id:w,worker:'a',operationId:o}],['session.branch',{worker:'../elsewhere',operationId:o}],['session.get',{id:w,beforeSeq:-1}],['session.text',{id:w,seq:1,field:'context',offset:0}],['session.list',{limit:500}],['session.create',{operationId:o,workersDir:'elsewhere'}]])assert.throws(()=>validateAction(method,body));
});
test('paired owner only, gated on both ends; durable history never appears in snapshot or ordinary status',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'phone-hub-s-')),workersDir=path.join(root,'.pi','workers');fs.mkdirSync(path.join(workersDir,'jobs'),{recursive:true});let stopDesktop=()=>{};t.after(()=>{stopDesktop();fs.rmSync(root,{recursive:true,force:true,maxRetries:5});});
 const owner='session_owner',deviceId='session_device',credential=token(),code=token(),origin='https://sessions.test.invalid',viewer='session_viewer',viewCode=token();
 const state=initialState({principalId:owner,deviceId,deviceName:'fixture',deviceSecret:credential,pairingCode:code});state.invitations[hash(viewCode)]={principalId:viewer,role:'viewer',devices:[deviceId],expiresAt:Date.now()+60000};
 const hub=createMobileHub({origin,stateStore:{read:()=>state,write:()=>{}}});t.after(()=>hub.server.removeAllListeners());
 const fetchImpl=async(url,options={})=>{const req=new Request(url,options),r=await captureHubRequest(hub,req,Buffer.from(await req.arrayBuffer()),'127.0.0.1');return new Response(r.body,{status:r.status,headers:r.headers})};
 let handle;const id=randomUUID();
 if(process.env.OX_TEST_DESKTOP_SESSIONS){
   fs.writeFileSync(path.join(workersDir,'jobs','example.json'),JSON.stringify({
     id:'example',kind:'talk',worker:'示例',backend:'codex',task:'公开问题',fullOutput:'公开答复',
     reasoning:'PRIVATE-MUST-NOT-BRANCH',status:'done',createdAt:'2026-01-01',finishedAt:'2026-01-02'
   }));
   const load=createRequire(path.join(process.env.OX_TEST_DESKTOP_SESSIONS,'package.json'));
   const rt=load('./src/core/runtime.cjs').openRuntime(root,{accounts:{selection:()=> 'default'},scan:async()=>[{id:'codex',found:true,file:'fixture'}],check:async()=>{},run:async i=>{i.onBind(i.nativeId||randomUUID());return 'fixture-answer'}});
   const L=load('./src/core/library.cjs').Library,lib=new L(root,{roots:[]});await lib.choose(workersDir);handle=load('./src/service/phone-sessions.cjs').createPhoneSessions(rt,lib);stopDesktop=()=>rt.close();
 } else handle=async({method})=>method==='info'?{version:1}:method==='create'?{session:{id,title:'test-title'}}:{};
 const grants={[owner]:{actor:'用户',role:'owner'},[viewer]:{actor:'用户',role:'viewer'}};
 const adapter=createFactoryAdapter({hub:origin,workersDir,stateDir:path.join(root,'adapter'),grants,registry:async()=>[{id:'示例',name:'示例',status:'idle'}],desktopBridge:{phoneSession:(method,body,dir,principal)=>handle({method,body,workersDir:dir,principal})}});
 const connector=createConnector({hub:origin,credential,stateDir:path.join(root,'connector'),adapter,fetchImpl});t.after(()=>connector.close());
 const req=(endpoint,body,h={})=>fetchImpl(origin+endpoint,{method:body?'POST':'GET',headers:{origin,...(body?{'content-type':'application/json'}:{}),...h},...(body?{body:JSON.stringify(body)}:{})});
 async function login(code){const r=await req('/api/login',{code,name:'test phone'}),cookie=r.headers.get('set-cookie').split(';')[0];return {cookie,'x-ox-csrf':(await(await req('/api/me',null,{cookie})).json()).csrf};}
 const a=await login(code),v=await login(viewCode);
 const submit=(method,body,h=a,cmd=randomUUID(),device=deviceId)=>req('/api/commands',{id:cmd,deviceId:device,action:'session.'+method,body,createdAt:Date.now()},h);
 const readState=async h=>(await(await req('/api/state',null,h)).json());
 await connector.cycle();assert.equal((await readState(a)).devices[0].desktopSessions,false);assert.equal((await submit('list',{})).status,409);
 // Normal snapshot cadence fields; no live authorization files/read access outside tmp.
 state.devices[deviceId].snapshot=await adapter.snapshot();assert.equal((await readState(a)).devices[0].desktopSessions,true);assert.equal((await readState(v)).devices[0].desktopSessions,false);
 assert.equal((await submit('list',{},v)).status,403);assert.equal((await submit('list',{},a,randomUUID(),'other_device')).status,403);
 const run=async(method,body,cb)=>{const cmd=randomUUID(),s=await submit(method,body,a,cmd);assert.equal(s.status,202);for(let i=0;i<8;i++){await connector.cycle();const res=await req('/api/commands/'+cmd,null,a),c=(await res.json()).command;if(c?.state==='failed')assert.fail(method+': '+c.result.error);if(c?.state==='done'){cb?.(cmd);return c.result.data;}await new Promise(r=>setTimeout(r,10));}assert.fail('no receipt');};
 const seed={operationId:randomUUID(),title:'test-title'};let first;const made=await run('create',seed,cmd=>first=cmd);assert.ok(made.session.id);assert.equal((await run('create',seed)).session.id,made.session.id);
 if(process.env.OX_TEST_DESKTOP_SESSIONS){
   const branchBody={worker:'示例',operationId:randomUUID()};
   const employee=await run('branch',branchBody);
   assert.notEqual(employee.session.id,made.session.id);
   assert.equal((await run('branch',branchBody)).session.id,employee.session.id);
   const transcript=await run('get',{id:employee.session.id});
   assert.equal(transcript.turns[0].answer,'公开答复');
   assert.doesNotMatch(JSON.stringify(transcript),/PRIVATE-MUST-NOT-BRANCH/);
   assert.ok((await run('list',{})).items.some(row=>row.id===employee.session.id));
   assert.deepEqual((await run('get',{id:made.session.id})).turns,[]);
   await run('send',{id:made.session.id,operationId:randomUUID(),text:'paired phone'});assert.equal((await run('get',{id:made.session.id})).turns[0].answer,'fixture-answer');const fork=await run('branch',{id:made.session.id,operationId:randomUUID()});assert.notEqual(fork.session.id,made.session.id);}
 assert.deepEqual((await readState(a)).commands,[]);assert.ok(!JSON.stringify((await readState(v)).devices).includes('test-title'));
 state.devices[deviceId].snapshot.grants[owner]='viewer';assert.equal((await req('/api/commands/'+first,null,a)).status,403);
 grants[owner].role='viewer';const b=validateAction('session.get',{id:made.session.id});await assert.rejects(adapter.execute({id:randomUUID(),principalId:owner,role:'owner',action:'session.get',body:b,digest:commandDigest('session.get',b),expiresAt:Date.now()+10000}),{code:'LOCAL_GRANT_DENIED'});
});
