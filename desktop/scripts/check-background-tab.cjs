'use strict';
// Standalone desktop acceptance, never connects to the live factory or uses its browser profile.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
if(!process.versions.electron){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-background-tab-'));
  try {
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    const p=require('node:child_process').spawnSync(require('electron'),[__filename,dir,...process.argv.slice(2)],{env,windowsHide:true,stdio:'inherit',timeout:65000});
    if(p.error)throw p.error;process.exitCode=p.status??1;
  }finally{if(path.dirname(dir)===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('ox-background-tab-'))fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:250});}
}else{
  const {app,BrowserWindow,WebContentsView,nativeImage}=require('electron'),http=require('node:http');
  const {BrowserAgent}=require(path.join(process.argv[3]||path.join(__dirname,'..'),'src/workspace/browser-agent.cjs'));
  const dir=process.argv[2];app.setPath('userData',dir);
  const timeout=setTimeout(()=>{console.error('fixture exceeded deadline');app.exit(1);},50000);
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  app.whenReady().then(async()=>{
    const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(req.url==='/operator'?
      '<title>Operator</title><input id="draft" value="未发送的草稿">':
      '<title>Agent</title><style>html{background:#16834d}body{height:2500px}</style><label>查询<input id="q"></label><button onclick="if(event.isTrusted){out.textContent=q.value;document.body.dataset.clicks=String(+(document.body.dataset.clicks||0)+1)}">执行</button><p id="out"></p>');});
    await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port;
    const win=new BrowserWindow({show:false,width:760,height:520,webPreferences:{sandbox:true}}), wcB=win.webContents;
    const v=new WebContentsView({webPreferences:{sandbox:true,backgroundThrottling:false}}),wc=v.webContents;
    const id='tab-A',b={win,tabs:new Map([[id,v]]),visible:id};const agent=new BrowserAgent({captureDir:path.join(dir,'png'),interactiveUrl:u=>u.startsWith(url+'/')});
    try{
      await wcB.loadURL(url+'/operator');win.contentView.addChildView(v);v.setBounds({x:10,y:30,width:640,height:400});win.showInactive();
      await wc.loadURL(url+'/agent');agent.grant(id,wc);
      win.contentView.removeChildView(v);b.visible=null;
      await wcB.executeJavaScript('draft.focus(); draft.setSelectionRange(2,2)');
      let activations=0;win.on('focus',()=>activations++);
      for(const [iteration,minimized,attached] of [[1,false,false],[2,true,false],[3,true,true]]){
        if(attached){win.contentView.addChildView(v);b.visible=id;v.setBounds({x:10,y:30,width:640,height:400});}
        if(minimized){win.minimize();await wait(180);assert(win.isMinimized());}
        const text='后台输入'+iteration;const snap=await agent.snapshot(b,{id});const box=snap.controls.find(x=>x.role==='textbox'),button=snap.controls.find(x=>x.role==='button');assert(box&&button);
        console.log('snapshot',minimized);
        await agent.type(b,{id,ref:box.ref,snapshotId:snap.snapshotId,text,clear:true});
        await agent.click(b,{id,ref:button.ref,snapshotId:snap.snapshotId});
        for(let n=0;n<20 && (await wc.executeJavaScript('out.textContent'))!==text;n++)await wait(75); assert.deepEqual(await wc.executeJavaScript('[q.value,out.textContent]'),[text,text]);assert.equal(await wc.executeJavaScript('+document.body.dataset.clicks'),iteration);
        console.log('click and input',minimized);
        await agent.scroll(b,{id,deltaY:350});for(let i=0;i<20 && !(await wc.executeJavaScript('scrollY>0'));i++)await wait(50);
        assert(await wc.executeJavaScript('scrollY>0'));await wc.executeJavaScript('scrollTo(0,0)');
        const shot=await agent.screenshot(b,{id}),img=nativeImage.createFromPath(shot.path);
        const rgb=img.resize({width:1,height:1}).toBitmap();assert(rgb[1]>rgb[0]+15&&rgb[1]>rgb[2]+15,'expected green target page, not a blank or operator surface');
        assert.deepEqual(await wcB.executeJavaScript('[draft.value,document.activeElement.id,draft.selectionStart]'),['未发送的草稿','draft',2]);
        assert.equal(win.contentView.children.includes(v),attached);if(minimized)assert(win.isMinimized());
        assert.equal(activations,0,'background actions activated the native window');
        console.log('scroll, screenshot, operator draft and selection preserved',minimized);
      }
      agent.revoke(id,wc);await assert.rejects(()=>agent.snapshot(b,{id}),e=>e.code==='browserNotGranted');
    }finally{agent.onClose(id,wc);wc.close();win.destroy();server.close();}
  }).then(()=>{clearTimeout(timeout);app.exit(0);},err=>{console.error(err.stack||err);app.exit(1);});
}
