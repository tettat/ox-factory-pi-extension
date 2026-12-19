// Repeatable *offline* CDP experiment against a synthetic page in the shipped
// Electron guest. No personal session, account, external site or debugging port.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
if(!process.versions.electron){
  const desktop=process.argv[3]?path.resolve(process.argv[3]):path.resolve(__dirname,'../projects/factory-desktop/desktop'),payload=fs.realpathSync(process.argv[2]);
  assert.equal(path.basename(payload),'app.asar');const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-render-bench-'));
  try{const env={...process.env,OX_BENCH_ASAR:payload};delete env.ELECTRON_RUN_AS_NODE;
    const r=require('node:child_process').spawnSync(require(path.join(desktop,'node_modules/electron')),['--user-data-dir='+tmp,__filename],{env,timeout:35000,stdio:'inherit',windowsHide:true});
    if(r.error)throw r.error;process.exitCode=r.status??1;
  }finally{if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('ox-render-bench-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:120});}
}else{
  const {app,BrowserWindow}=require('electron'),{once}=require('node:events'),http=require('node:http'),{performance}=require('node:perf_hooks');
  const hold=setTimeout(()=>app.exit(1),24000);
  (async()=>{
    await app.whenReady();assert(!app.commandLine.hasSwitch('remote-debugging-port'));
    const book=Array.from({length:24},(_,i)=>'<p>项目进度 '+(i+1)+'：待审核的条目</p>').join('');
    const html='<!doctype html><meta charset=utf-8><style>*{box-sizing:border-box}body{font:18px sans-serif}canvas{display:block;width:140px;height:76px}p{margin:6px}</style><h1>资料审核</h1><button id=b>确认</button><h2 id=r>未选中</h2><canvas width=140 height=76></canvas>'+book+'<script>const ctx=document.querySelector("canvas").getContext("2d");ctx.fillStyle="navy";ctx.fillRect(0,0,140,76);b.onclick=()=>{r.textContent="已选择";ctx.fillStyle="orange";ctx.fillRect(5,5,40,30)}</script>';
    const server=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html;charset=utf-8'});res.end(html)});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const win=new BrowserWindow({show:false,skipTaskbar:true,width:720,height:540,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    const {Browsers}=require(path.join(process.env.OX_BENCH_ASAR,'src/workspace/browser.cjs'));
    const b=new Browsers(win,()=>{}),id='browser:'+require('node:crypto').randomUUID();
    try{
      b.action({id,action:'open',url:'http://127.0.0.1:'+server.address().port+'/'});const wc=b.tabs.get(id).webContents;
      const load=once(wc,'did-finish-load');b.action({id,action:'show',bounds:{x:0,y:40,width:630,height:410}});win.showInactive();await load;
      const dbg=wc.debugger;dbg.attach('1.3');const call=(m,p)=>dbg.sendCommand(m,p);
      try{
        await call('Performance.enable');await call('DOM.enable');await call('DOM.getDocument',{depth:-1});
        const events={};const listener=(_,method)=>{if(method.startsWith('DOM.'))events[method]=(events[method]||0)+1};
        dbg.on('message',listener);
        const snapshot=async()=>{
          const t=performance.now(),ax=(await call('Accessibility.getFullAXTree')).nodes;
          const nodes=ax.filter(n=>!n.ignored && ['heading','button','paragraph','StaticText'].includes(n.role?.value)&&n.name?.value).map(n=>({ref:'n'+n.backendDOMNodeId,kind:n.role.value==='heading'?'heading':n.role.value==='button'?'button':'text',text:n.name.value}));
          return {nodes,ms:performance.now()-t};
        };
        const init=await snapshot(),doc=(await call('DOM.getDocument')).root.nodeId;
        const find=async sel=>(await call('DOM.querySelector',{nodeId:doc,selector:sel})).nodeId;
        const quad=async sel=>(await call('DOM.getBoxModel',{nodeId:await find(sel)})).model.content;
        const btn=await quad('#b'); const x=(btn[0]+btn[4])/2,y=(btn[1]+btn[5])/2;
        let painted=false;for(let i=0;i<20&&!painted;i++){try{painted=!(await wc.capturePage()).isEmpty();}catch{}if(!painted)await new Promise(r=>setTimeout(r,60));}assert(painted);
        const start=performance.now();
        for(const [type,buttons] of [['mousePressed',1],['mouseReleased',0]])await call('Input.dispatchMouseEvent',{type,button:'left',buttons,x,y,clickCount:1});
        let after;for(let i=0;i<20;i++){after=await snapshot();if(after.nodes.some(n=>n.text==='已选择'))break;await new Promise(r=>setTimeout(r,25));}
        assert(after.nodes.some(n=>n.text==='已选择'));const actionObservedMs=Math.round(performance.now()-start);
        const before=new Map(init.nodes.map(n=>[n.ref,n])),refs=new Set(after.nodes.map(n=>n.ref));
        const puts=after.nodes.filter(n=>JSON.stringify(n)!==JSON.stringify(before.get(n.ref)));
        const base={epoch:'fixture',rev:2};
        const delta={...base,kind:'delta',base:1,nodes:puts,remove:[...before.keys()].filter(ref=>!refs.has(ref))};
        if(init.nodes.map(n=>n.ref).join()!==after.nodes.map(n=>n.ref).join())delta.order=after.nodes.map(n=>n.ref);
        const q=await quad('canvas'),clip={x:q[0],y:q[1],width:q[4]-q[0],height:q[5]-q[1],scale:1};
        const capture=(extra)=>call('Page.captureScreenshot',{format:'jpeg',quality:65,captureBeyondViewport:false,...extra});
        const patch=(await capture({clip})).data,frame=(await capture({})).data;
        const metrics=(await call('Performance.getMetrics')).metrics;assert(metrics.some(m=>m.name==='LayoutCount'));
        assert(Object.keys(events).length>0);assert(patch.length<frame.length);dbg.removeListener('message',listener);
        const bytes=v=>Buffer.byteLength(JSON.stringify(v));
        console.log(JSON.stringify({fixture:true,device:'local Electron guest',actionsObserved:1,documentEvents:events,
          firstSemanticBytes:bytes({kind:'full',epoch:'fixture',rev:1,nodes:init.nodes}),textDeltaBytes:bytes(delta),canvasJpegBase64Bytes:patch.length,
          deltaPlusCanvasBase64Bytes:bytes(delta)+patch.length,fullJpegBase64Bytes:frame.length,actionObservedMs,firstAXms:Math.round(init.ms),wireOverheadIncluded:false,phoneMeasured:false}));
      }finally{if(dbg.isAttached())dbg.detach()}
    }finally{b.close();win.destroy();server.close()}
  })().then(()=>{clearTimeout(hold);app.exit(0)},e=>{console.error(e.message);clearTimeout(hold);app.exit(1)});
}
