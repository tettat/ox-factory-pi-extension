'use strict';
// Offline cross-project acceptance. Usage: node mirror-cdp.integration.cjs <desktop source dir>
// New profile, same real Electron guest for employee CDP and mobile operations.
// Test-only IPC key and phone identity. This is not a physical phone or a production login.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
if(!process.versions.electron){
  const desktop=fs.realpathSync(process.argv[2]);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-mirror-agent-test-'));
  try {
    const usb=process.argv[3]==='--usb';
    const asarIndex=process.argv.indexOf('--guest-asar'),asar=asarIndex<0?'':fs.realpathSync(process.argv[asarIndex+1]);
    if(asar)assert.equal(path.basename(asar),'app.asar');
    const env={...process.env,OX_MIRROR_FIXTURE_DESKTOP:desktop,OX_TEST_GUEST_ASAR:asar,OX_TEST_USB_HOST:usb?process.argv[4]:'',OX_TEST_MIRROR_RELAY:process.argv[3]==='--relay'?'yes':'no'};delete env.ELECTRON_RUN_AS_NODE;
    const exe=require(require.resolve('electron',{paths:[desktop]}));
    const r=require('node:child_process').spawnSync(exe,['--user-data-dir='+tmp,__filename],{env,windowsHide:true,timeout:usb?120000:45000,stdio:'inherit'});
    if(r.error)throw r.error;process.exitCode=r.status??1;
  } finally {
    if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('ox-mirror-agent-test-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:120});
  }
} else {
  const {app,BrowserWindow}=require('electron'),{once}=require('node:events'),http=require('node:http');
  const timer=setTimeout(()=>app.exit(1),process.env.OX_TEST_USB_HOST?110000:38000);
  (async()=>{
    await app.whenReady();assert(!app.commandLine.hasSwitch('remote-debugging-port'));
    const src=path.join(process.env.OX_TEST_GUEST_ASAR||process.env.OX_MIRROR_FIXTURE_DESKTOP,'src');
    const {Browsers}=require(path.join(src,'workspace/browser.cjs'));
    const {listen,keyFor,address}=require(path.join(src,'service/channel.cjs'));
    const {mirrorDriver}=await import('./embedded-mirror.mjs');
    const {companionBridge}=await import('./embedded-sdk.mjs');
    const sdk=require('./desktop-mirror-sdk/index.cjs');
    if(process.env.OX_TEST_GUEST_ASAR){
      const root=path.dirname(process.env.OX_TEST_GUEST_ASAR);
      for(const [v,p] of [['index.cjs','connector-mirror-bridge.cjs'],...['src/service/profile-key.cjs','src/service/channel.cjs','src/core/errors.cjs'].map(n=>[n,n])]){
        assert(fs.readFileSync(path.join(__dirname,'desktop-mirror-sdk',v)).equals(fs.readFileSync(path.join(root,'desktop-tools',p))),'wrong packaged SDK: '+v);
      }
    }
    const pause=ms=>new Promise(r=>setTimeout(r,ms));
    const page='<!doctype html><meta charset=utf-8><title>同步测试</title><h1>审核</h1><button id="b">确认</button><p id="r">等待</p><canvas width="96" height="60"></canvas><script>const c=document.querySelector("canvas").getContext("2d");c.fillRect(2,2,20,20);document.querySelector("#b").onclick=()=>{document.querySelector("#r").textContent="已选择";c.fillRect(30,2,20,20)}</script>';
    const httpd=http.createServer((_q,r)=>{r.writeHead(200,{'content-type':'text/html;charset=utf-8'});r.end(page)});
    httpd.listen(0,'127.0.0.1');await once(httpd,'listening');
    const win=new BrowserWindow({show:false,skipTaskbar:true,width:780,height:580,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    const {randomUUID}=require('node:crypto'),target=randomUUID(),id='browser:'+target,view='fixtureview';
    const changed=[];let server,bridge,driver;
    const browser=new Browsers(win,()=>{},{onMirrorDirty:m=>server?.notify({type:'mirrorDirty',...m})});
    try {
      browser.action({id,action:'open',url:'http://127.0.0.1:'+httpd.address().port+'/'});
      const wc=browser.tabs.get(id).webContents,loaded=once(wc,'did-finish-load');
      browser.action({id,action:'show',bounds:{x:0,y:36,width:710,height:460}});win.showInactive();await loaded;
      browser.action({id,action:'grant'}); // employee's grant for this fixture only
      const profileDir=app.getPath('userData');assert(path.basename(profileDir).startsWith('ox-mirror-agent-test-'));
      const key=keyFor(profileDir,require(path.join(src,'service/profile-key.cjs')),'connector'),file=address(profileDir,key);
      server=await listen({file,key,handle:async(n,i,ctx)=>{
        try {
          if(n==='mirror.call')return await browser.mirrorCall({...i,connectorId:ctx.clientId});
          if(n==='mirror.release')return await browser.mirrorRelease({...i,connectorId:ctx.clientId});
          throw Error('unexpected request');
        } catch(e){console.error('fixture '+(i.request?.action||n)+': '+e.stack);throw e}
      }});
      bridge=companionBridge(async()=>({createConnectorMirrorBridge:()=>sdk.createConnectorMirrorBridge({profileDir})}));
      bridge.subscribe(m=>changed.push(m));
      driver=mirrorDriver({grant:()=> 'control',bridge});
      const req=(action,extra={})=>driver.execute('testpeer','testphone','operator',{type:'request',id:randomUUID(),action,...extra});
      const tab={target,view};
      const cdp=(name,input={})=>browser.operate('browser.cdp.'+name,{id,...input});
      const send=async(method,params={})=>{const reply=await cdp('send',{method,params});assert(reply.ok,reply.error);return reply.result};
      assert((await req('mirrorList')).tabs.some(t=>t.target===target));
      const sub=await cdp('subscribe',{domains:['DOM','Performance'],events:['*']});
      await send('DOM.getDocument',{depth:-1});
      const full=await req('mirrorOpen',{...tab,width:390,height:720});assert.equal(full.kind,'full');
      const button=full.nodes.find(n=>n.kind==='button'&&n.text==='确认');
      const raster=full.nodes.find(n=>n.kind==='raster'&&n.image);assert(button&&raster,'semantic control and local canvas must coexist');
      await req('mirrorAct',{...tab,epoch:full.epoch,rev:full.rev,ref:button.ref,op:'click'});
      const selected=(await send('Runtime.evaluate',{expression:'document.querySelector("#r").textContent',returnByValue:true})).result.value;
      assert.equal(selected,'已选择');
      const after=await req('mirrorSync',{...tab,epoch:full.epoch,rev:full.rev});
      assert((after.nodes||[]).some(n=>n.text==='已选择'),'phone sees selected value');
      const event=await cdp('poll',{subscriptionId:sub.subscriptionId,afterSeq:0,waitMs:1000});
      assert(event.events.some(e=>e.method.startsWith('DOM.')));assert(event.mirrorStats?.payloadBytes>0);
      for(let i=0;i<20&&!changed.some(m=>m.view===view);i++)await pause(30);
      assert(changed.some(m=>m.view===view),'phone receives invalidations');
      await req('mirrorClose',tab);
      assert((await send('Performance.getMetrics')).metrics.some(m=>m.name==='LayoutCount'),'mobile release did not detach employee CDP');
      let hardware;
      if(process.env.OX_TEST_USB_HOST||process.env.OX_TEST_MIRROR_RELAY==='yes'){
        await send('Runtime.evaluate',{expression:'document.querySelector("#r").textContent="等待"'});
        hardware=await (await import('./mirror-usb-fixture.mjs')).usbFixture({host:process.env.OX_TEST_USB_HOST||'127.0.0.1',wireOnly:!process.env.OX_TEST_USB_HOST,profile:profileDir,bridge});
        assert.equal((await send('Runtime.evaluate',{expression:'document.querySelector("#r").textContent',returnByValue:true})).result.value,'已选择');
      }
      await cdp('unsubscribe',{subscriptionId:sub.subscriptionId});
      console.log(JSON.stringify({sameGuest:true,phoneFixtureClick:selected,phoneUpdateKind:after.kind,individualCanvas:true,
        realDomEvents:event.events.filter(e=>e.method.startsWith('DOM.')).length,mirrorStatsViaAgent:true,agentCdpStillWorksAfterClose:true,
        shippedAsarAndSdk:!!process.env.OX_TEST_GUEST_ASAR,physicalPhone:hardware?.physicalAndroid===true,...hardware}));
    } finally {try{await driver?.close()}finally{await bridge?.close();await server?.close();browser.close();win.destroy();httpd.close()}}
  })().then(()=>{clearTimeout(timer);app.exit(0)},e=>{console.error(e.stack);clearTimeout(timer);app.exit(1)});
}
