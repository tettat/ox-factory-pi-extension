'use strict';
// A real Electron guest rendering only a disposable loopback fixture. No factory
// services, remote sites, real browser profiles or personal files are involved.
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
if(!process.versions.electron){
  const qa=path.join(__dirname,'..','.qa');fs.mkdirSync(qa,{recursive:true});
  const tmp=fs.mkdtempSync(path.join(qa,'loopback-browser-'));
  try{
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    const r=require('node:child_process').spawnSync(require('electron'),['--user-data-dir='+tmp,__filename,...process.argv.slice(2,3)],{env,stdio:'inherit',timeout:35000,windowsHide:true});
    if(r.error)throw r.error;process.exitCode=r.status??1;
  }finally{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:200});}
}else{
  const assert=require('node:assert/strict'),http=require('node:http'),{once}=require('node:events');
  const {app,BrowserWindow}=require('electron');
  const payload=process.argv.find(arg=>path.isAbsolute(arg)&&arg.toLowerCase().endsWith('.asar'));
  const {Browsers}=require(payload?path.join(payload,'src/workspace/browser.cjs'):'../src/workspace/browser.cjs');
  const pngBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const server=http.createServer((req,res)=>{
    if(req.url==='/api/hello'){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end('已连接');}
    if(req.url==='/sample.png'){res.writeHead(200,{'Content-Type':'image/png'});return res.end(pngBytes);}
    if(req.url==='/export-file'){res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="blank-export.csv"'});return res.end('k,v\n1,ok\n');}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end('<title>本地预览</title><main></main><img id="pic" src="/sample.png"><script>window.ready=Promise.all([fetch("/api/hello").then(r=>r.text()), new Promise((ok,no)=>{const ws=new WebSocket("ws://"+location.host+"/ws");ws.onopen=()=>ok("ws");ws.onerror=()=>no(Error("ws"));})]).then(parts=>document.querySelector("main").textContent=parts.join(" / "));</script>');
  });
  server.on('upgrade',(req,socket)=>{
    const accept=crypto.createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.on('error',()=>{});
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
  });
  const timer=setTimeout(()=>{console.error('local preview test timeout');app.exit(1);},23000);
  async function run(){
    await app.whenReady();server.listen(0,'127.0.0.1');await once(server,'listening');
    const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    const savedDir=fs.mkdtempSync(path.join(app.getPath('userData'),'saved-'));
    const savedEvents=[];
    const notices=[];
    const b=new Browsers(win,ev=>{if(ev&&ev.downloadNotice)notices.push(ev.downloadNotice);},{
      onBeforeSaveDialog:info=>{
        const dest=path.join(savedDir,`${savedEvents.length}-${info.filename}`);
        savedEvents.push({...info,dest});
        return dest;
      }
    }),id='browser:'+crypto.randomUUID(),url='http://127.0.0.1:'+server.address().port;
    try{
      b.action({id,action:'open',url});
      b.action({id,action:'show',bounds:{x:0,y:36,width:600,height:400}});
      const wc=b.tabs.get(id).webContents;
      await once(wc,'did-finish-load');assert.equal(await wc.executeJavaScript('window.ready'),'已连接 / ws');
      assert.equal(b.state(id).origin,url);
      const prefs=wc.getLastWebPreferences();assert.equal(prefs.nodeIntegration,false);assert.equal(prefs.sandbox,true);assert.equal(prefs.contextIsolation,true);
      assert.equal(await wc.executeJavaScript('typeof require'),'undefined');
      // Verify clipboard permission check permits clipboard-sanitized-write.
      const clipPerm=await wc.executeJavaScript('(async()=>{const s=await navigator.permissions.query({name:"clipboard-write"});return s.state;})()');
      assert.equal(clipPerm,'granted');
      // Verify explicit image save (both HTTP image and data: URI) writes exact bytes via safe download flow.
      const waitDownload=item=>new Promise((ok,no)=>item.once('done',(_e,st)=>st==='completed'?ok():no(Error('download '+st))));
      assert.equal(b.requestSave(wc,url+'/sample.png',url,'image'),true);
      for(let i=0;i<40&&savedEvents.length<1;i++)await new Promise(r=>setTimeout(r,50));
      assert.equal(savedEvents.length,1);assert.equal(savedEvents[0].title,'图片另存为');assert.equal(savedEvents[0].filename,'sample.png');
      await waitDownload(savedEvents[0].item);
      assert.deepEqual(fs.readFileSync(savedEvents[0].dest),pngBytes);
      const dataUrl='data:image/png;base64,'+pngBytes.toString('base64');
      assert.equal(b.requestSave(wc,dataUrl,url,'image'),true);
      for(let i=0;i<40&&savedEvents.length<2;i++)await new Promise(r=>setTimeout(r,50));
      assert.equal(savedEvents.length,2);assert.equal(savedEvents[1].filename,'image.png');
      await waitDownload(savedEvents[1].item);
      assert.deepEqual(fs.readFileSync(savedEvents[1].dest),pngBytes);
      // Verify page-initiated blob: export (<a download>) and _blank attachment download both work cleanly.
      await wc.executeJavaScript('(()=>{const b=new Blob(["col1,col2\\na,1\\n"],{type:"text/csv"});const u=URL.createObjectURL(b);const a=document.createElement("a");a.href=u;a.download="blob-export.csv";document.body.appendChild(a);a.click();setTimeout(()=>URL.revokeObjectURL(u),2000);})()',true);
      for(let i=0;i<40&&savedEvents.length<3;i++)await new Promise(r=>setTimeout(r,50));
      assert.equal(savedEvents.length,3);assert.equal(savedEvents[2].filename,'blob-export.csv');
      await waitDownload(savedEvents[2].item);
      assert.equal(fs.readFileSync(savedEvents[2].dest,'utf8'),'col1,col2\na,1\n');
      await wc.executeJavaScript('(()=>{const a=document.createElement("a");a.href="/export-file";a.target="_blank";document.body.appendChild(a);a.click();})()',true);
      for(let i=0;i<40&&savedEvents.length<4;i++)await new Promise(r=>setTimeout(r,50));
      assert.equal(savedEvents.length,4);assert.equal(savedEvents[3].filename,'blank-export.csv');
      await waitDownload(savedEvents[3].item);
      assert.equal(fs.readFileSync(savedEvents[3].dest,'utf8'),'k,v\n1,ok\n');
      for(let i=0;i<20&&notices.length<4;i++)await new Promise(r=>setTimeout(r,50));
      assert(notices.length>=4,'expected download completion notices');
      // Disallowed cross-origin local image save is rejected immediately.
      assert.equal(b.requestSave(wc,'http://127.0.0.1:9/forbidden.png',url,'image'),false);
      // Changing host from an explicitly typed address opens an independent guest.
      const second=url.replace('127.0.0.1','localhost');b.action({id,action:'navigate',url:second});
      const next=b.tabs.get(id).webContents;assert.notEqual(wc.id,next.id);await once(next,'did-finish-load');
      assert.equal(await next.executeJavaScript('window.ready'),'已连接 / ws');assert.equal(b.state(id).origin,second);
      console.log('PASS: real Electron tab -> loopback HTTP, localhost, same-origin fetch & WebSocket, clipboard, blob/blank export, image save-as, isolated guest');
    }finally{b.close();win.destroy();}
  }
  run().then(()=>{clearTimeout(timer);server.close();app.exit(0);},err=>{console.error(err.message);clearTimeout(timer);server.close();app.exit(1);});
}
