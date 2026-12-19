// Explicit opt-in hardware fixture. A synthetic Hub and a single isolated guest;
// no factory config, existing sessions, browser profiles, messages or passwords.
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {networkInterfaces} from 'node:os';
import assert from 'node:assert/strict';
import {createMobileHub,initialState} from './hub.mjs';
import {createBrowserRelay} from './browser-relay-node.mjs';
import {runBrowserAgent} from './browser-agent.mjs';
import {writeJson} from './store.mjs';
import WebSocket from 'ws';
const run=promisify(execFile),secret=()=>randomBytes(32).toString('base64url');
async function protocolPhone(origin,code,deviceId) {
  const post=(route,body,headers={})=>fetch(origin+route,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(6000)});
  const login=await post('/api/login',{code,name:'QA test phone'});assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const me=await (await fetch(origin+'/api/me',{headers:{origin,cookie},redirect:'error'})).json();
  const tr=await post('/api/browser-ticket',{deviceId},{cookie,'x-ox-csrf':me.csrf});assert.equal(tr.status,200);
  const ticket=await tr.json();const ws=new WebSocket(origin.replace(/^http:/,'ws:')+'/connect',['ox-browser-v1','t.'+ticket.ticket],{origin});
  let ready;const up=new Promise(r=>ready=r),wait=new Map();let i=0;let dirty=false;
  ws.on('message',data=>{const v=JSON.parse(data);if(v.type==='ready'&&v.agentOnline)ready();
    if(v.type==='mirrorDirty')dirty=true;if(v.type==='reply'&&wait.has(v.id)){wait.get(v.id)(v);wait.delete(v.id)}});
  ws.on('error',()=>{});let timer;
  const call=async(action,body={})=>{const id='qa'+(++i);let to;
    try{return await new Promise((res,rej)=>{to=setTimeout(()=>rej(Error('wire timeout: '+action)),6500);
      wait.set(id,v=>v.ok?res(v.data):rej(Error(String(v.error))));ws.send(JSON.stringify({type:'request',id,action,...body}))})}
    finally{clearTimeout(to);wait.delete(id)}};
  try{
    await Promise.race([up,new Promise((_,rej)=>timer=setTimeout(()=>rej(Error('wire not ready')),6500))]);
    const t=(await call('mirrorList')).tabs.find(t=>t.title==='同步测试');assert(t);
    const tab={target:t.target,view:'wirefixture'};
    const d=await call('mirrorOpen',{...tab,width:390,height:720});assert(d.nodes.some(n=>n.kind==='raster'&&n.image));
    const b=d.nodes.find(n=>n.kind==='button'&&n.text==='确认');assert(b);
    await call('mirrorAct',{...tab,rev:d.rev,epoch:d.epoch,ref:b.ref,op:'click'});
    const next=await call('mirrorSync',{...tab,rev:d.rev,epoch:d.epoch});
    assert.equal(next.kind,'delta');assert(next.nodes.some(n=>n.text==='已选择'));
    for(let i=0;i<40&&!dirty;i++)await new Promise(r=>setTimeout(r,30));
    assert(dirty);await call('mirrorClose',tab);
  }finally{clearTimeout(timer);ws.terminate()}
}
export async function usbFixture({host,profile,bridge,wireOnly=false}){
  if(wireOnly){assert.equal(host,'127.0.0.1')}else if(!/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)||!Object.values(networkInterfaces()).flat().some(i=>i?.address===host))throw Error('fixture requires the test phone and computer on the configured home LAN');
  const adb=join(process.env.LOCALAPPDATA,'Android','Sdk','platform-tools','adb.exe');
  let phone=host;
  if(!wireOnly){
    const device=await run(adb,['-d','shell','ip','route','get',host],{windowsHide:true,timeout:5000});
    phone=/\bsrc (192\.168\.\d{1,3}\.\d{1,3})\b/.exec(device.stdout)?.[1];
    if(!phone||!device.stdout.match(/\bdev wlan\d+\b/))throw Error('USB test handset is not on the configured home Wi-Fi');
  }
  const reachable=s=>[host,phone].includes(s.remoteAddress);
  const paths=new Set(['/api/login','/api/me','/api/browser-ticket','/connector/browser-authorize','/connector/browser-ticket']);
  let hub,relay,task;const stop=new AbortController();
  const gate=http.createServer((q,r)=>{if(hub&&reachable(q.socket)&&paths.has(q.url))return hub.handle(q,r);r.writeHead(404);r.end()});
  gate.on('upgrade',(q,s,h)=>{if(!relay||!reachable(s)||q.url!=='/connect')return s.destroy();relay.server.emit('upgrade',q,s,h)});
  gate.listen(0,host);await once(gate,'listening');
  try{
    const origin='http://'+host+':'+gate.address().port,code=secret(),credential=secret(),owner='fixtureowner',deviceId='fixturedevice';
    const state=initialState({principalId:owner,deviceId,deviceName:'USB Fixture',deviceSecret:credential,pairingCode:code});
    state.devices[deviceId].snapshot={grants:{[owner]:'owner'}};
    hub=createMobileHub({stateStore:{read:()=>state,write:()=>{}},origin,browserRelay:origin,allowInsecureLanOrigin:origin,allowInsecureLoopback:wireOnly});
    relay=createBrowserRelay({hub:origin,phoneOrigin:origin,allowInsecureLanOrigin:origin,allowLoopback:wireOnly});
    const cfg=join(profile,'usb.fixture.json'),agent=join(profile,'usb.browser.json');
    writeJson(cfg,{hub:origin,credential,allowInsecureLanOrigin:origin,allowInsecureLoopback:wireOnly,grants:{[owner]:{role:'owner'}}});
    writeJson(agent,{enabled:true,connectorConfig:cfg,grants:{[owner]:'control'}});
    let connected;const up=new Promise(r=>connected=r);
    task=runBrowserAgent({configFile:agent,stateDir:join(profile,'usbstate'),mirrorBridge:bridge,signal:stop.signal,onStatus:s=>{if(s==='connected')connected()}});
    let timer;try{await Promise.race([up,task,new Promise((_,rej)=>{timer=setTimeout(()=>rej(Error('fixture browser agent did not connect')),10000)})])}finally{clearTimeout(timer)}
    if(wireOnly){await protocolPhone(origin,code,deviceId);return {physicalAndroid:false,realPairedSocket:true,network:'loopback'};}
    // No UI is launched. The code is new, short-lived, and accepted by this
    // fixture only. Do not log adb command lines or raw instrumentation output.
    let output='';
    try{
      ({stdout:output}=await run(adb,['-d','shell','am','instrument','-w','-e','mirrorFixtureOrigin',origin,'-e','mirrorFixtureCode',code,
        '-e','class','cn.oxfactory.mobile.preview.MirrorUsbTest','cn.oxfactory.mobile.viewerqa.test/androidx.test.runner.AndroidJUnitRunner'],{windowsHide:true,timeout:60000}));
    }catch{throw Error('USB fixture instrumentation did not finish')}
    if(!/OK \(1 test\)/.test(output)){
      const line=output.split(/\r?\n/).find(l=>/AssertionError|IOException|Exception|Error in|does not exist|Unable to find/.test(l))||'no passing instrumentation result';
      throw Error('USB native test: '+line.replaceAll(code,'[fixture]').replaceAll(credential,'[fixture]').slice(0,240));
    }
    assert.equal(Object.keys(state.sessions).length,1);  // no skipped-test false positives
    return {physicalAndroid:true,realPairedSocket:true,network:'home Wi-Fi',separateQaPackage:true};
  }finally{
    stop.abort();try{await task}finally{
      if(relay)await relay.close();gate.closeAllConnections();await new Promise(r=>gate.close(r));
    }
  }
}
