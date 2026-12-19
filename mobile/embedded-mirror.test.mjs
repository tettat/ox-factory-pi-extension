import test from 'node:test';
import assert from 'node:assert/strict';
import {requestMessage,isInput} from './browser-protocol.mjs';
import {mirrorDriver} from './embedded-mirror.mjs';
import {BrowserRoom} from './browser-relay-core.mjs';
import {companionBridge} from './embedded-sdk.mjs';
const req=(action,rest={})=>({type:'request',action,id:'r1',...rest});
const tab={target:'t',view:'v'},open=req('mirrorOpen',{...tab,width:390,height:800});
const tap=req('mirrorAct',{...tab,epoch:'e',rev:2,ref:'canvas',op:'tap',frame:'f2',x:0.5,y:1});
test('phone mirror payload never supplies a caller identity or a debug instruction',()=>{
  assert.equal(requestMessage(tap),tap);assert(isInput(open));
  for(const m of [{...tap,x:1.1},{...tap,principal:'owner'},{...open,width:0},{...tap,method:'Page.enable'},{...tap,action:'mirrorClose'}]) assert.throws(()=>requestMessage(m));
});
test('active view bound to trusted peer, principal, control grant and target; revoke tears it down',async()=>{
  const releases=[];let g='control';let calls=0;
  const d=mirrorDriver({grant:()=>g,bridge:{call:async()=>({n:++calls}),release:async(p,v)=>releases.push([p,v])}});
  const run=(m,p='p',w='owner',r='operator')=>d.execute(p,w,r,m);
  await run(open);await run(tap);
  for(const [q,p,w] of [[tap,'other','owner'],[{...tap,target:'next'},'p','owner'],[tap,'p','other']])await assert.rejects(run(q,p,w),/VIEW_CHANGED/);
  g='view';await assert.rejects(run(tap),/LOCAL_GRANT/);assert.deepEqual(releases,[['p','v']]);assert.equal(calls,2);
  g='control';await assert.rejects(run(tap),/VIEW_CHANGED/);
});
test('disconnect during open cannot leave a watch installed',async()=>{
  let done;const events=[];const d=mirrorDriver({grant:()=> 'control',bridge:{release:async(p,v)=>events.push([p,v]),call:()=>new Promise(r=>done=r)}});
  const p=d.execute('p','owner','owner',open);await new Promise(r=>setImmediate(r));await d.release('p');done({});
  await assert.rejects(p,/VIEW_CHANGED/);await assert.rejects(d.execute('p','owner','owner',tap),/VIEW_CHANGED/);assert(events.length);
});
test('relay passes an invalidation only for a successfully opened view; viewers cannot take over',()=>{
  const peer=(kind,role,id)=>({meta:{kind,role,connectionId:id,leaseUntil:1e12,principalId:'paired'},ws:{readyState:1,data:[],send(s){this.data.push(JSON.parse(s))}}});
  const ph=peer('phone','operator','peer1'),ag=peer('agent','agent','agent1');
  const room=new BrowserRoom({peers:()=>[ph,ag],save(){},now:()=>100});
  const send=(p,m)=>room.receive(p,JSON.stringify(m)),dirty=(v)=>send(ag,{type:'mirrorDirty',peer:'peer1',view:v});
  dirty('v');assert.equal(ph.ws.data.length,0);send(ph,open);assert.equal(ag.ws.data.at(-1).principalId,'paired');
  send(ag,{type:'reply',peer:'peer1',id:'r1',ok:true,data:{}});dirty('other');assert.equal(ph.ws.data.length,1);
  dirty('v');assert.equal(ph.ws.data.at(-1).type,'mirrorDirty');
  send(ph,req('mirrorClose',tab));dirty('v');assert.equal(ph.ws.data.length,2);
  ph.meta.role='viewer';send(ph,open);assert.equal(ph.ws.data.at(-1).error,'BROWSER_READ_ONLY');
});
test('use the first-party SDK on demand; do not reconnect for unused/closed views',async()=>{
  let active=0,loads=0,shutdown=0;const notices=[];
  const bridge=companionBridge(async()=>{loads++;return {createConnectorMirrorBridge:()=>({
    subscribe(fn){active++;fn({peer:'p',view:'v'});return ()=>active--},
    call:async()=>({ok:true}),release:async()=>{},close(){shutdown++}
  })}});
  bridge.subscribe(m=>notices.push(m));assert.equal(loads,0);
  await bridge.call({peer:'p'},req('mirrorList'));assert.equal(active,0);
  await bridge.call({peer:'p'},open);assert.equal(active,1);assert.equal(notices[0].view,'v');
  await bridge.release('p','v');assert.equal(active,0);await bridge.close();assert.equal(shutdown,1);
  await assert.rejects(bridge.call({peer:'p'},open),/OFFLINE/);
});
test('late open ACK after close or a lost desktop connection cannot restore a dead view',()=>{
  const msg=[];
  const peer=(kind,id)=>({meta:{kind,role:'owner',connectionId:id,leaseUntil:1e12,principalId:'paired'},ws:{readyState:1,send(s){if(kind==='phone')msg.push(JSON.parse(s))}}});
  const ph=peer('phone','phone'),ag=peer('agent','agent');
  const room=new BrowserRoom({peers:()=>[ph,ag],save(){},now:()=>100});const route=(p,m)=>room.receive(p,JSON.stringify(m));
  route(ph,open);route(ph,{...req('mirrorClose',tab),id:'close'});
  route(ag,{type:'reply',id:'r1',peer:'phone',ok:true,data:{}});assert.equal(ph.meta.view,undefined);
  ph.meta.view='v';ag.ws.readyState=3;room.disconnected(ag);assert.equal(ph.meta.view,undefined);
  assert.deepEqual(msg.at(-1),{type:'agent',online:false});
});
