'use strict';
// Real isolated shell, guest, toolbar and IPC. Only example.org fixtures served
// locally in a fresh partition. Native choices and launches are test doubles.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const assert=require('node:assert/strict');
if(!process.versions.electron){
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ox-workbench-test-')));
  const target=path.resolve(process.argv[2]||path.join(__dirname,'..'));
  try{
    const data=path.join(tmp,'empty');fs.mkdirSync(data);
    const env={...process.env,TMP:tmp,TEMP:tmp,TMPDIR:tmp,USERPROFILE:data,HOME:data,APPDATA:data,LOCALAPPDATA:data};
    delete env.ELECTRON_RUN_AS_NODE;
    const r=require('node:child_process').spawnSync(require('electron'),[__filename,target,tmp],
      {env,cwd:tmp,stdio:'inherit',windowsHide:true,timeout:65000});
    if(r.error)throw r.error;
    process.exitCode=r.status??1;
  }finally{
    if(path.dirname(tmp)===fs.realpathSync(os.tmpdir())&&/^ox-workbench-test-[a-z0-9]+$/i.test(path.basename(tmp))){
      try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:300});}catch{}
    }
  }
}else{
  const {app,session}=require('electron'),[target,tmp]=process.argv.slice(2);
  assert(!app.isPackaged&&path.isAbsolute(target)&&fs.realpathSync(os.tmpdir())===tmp);
  assert.match(path.basename(tmp),/^ox-workbench-test-[a-z0-9]+$/i);
  app.setPath('appData',tmp);app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const until=async(check,name)=>{
    for(let i=0;i<150;i++){if(await check())return;await wait(80);}
    throw Error('Timeout: '+name);
  };
  const calls=[],prompts=[];
  const login=require(path.join(target,'src/workspace/login-compat.cjs'));
  const original=login.showLoginOptions;
  console.log('System Chrome detected (not launched):',Boolean(login.installedChrome()));
  login.showLoginOptions=(host,input)=>original(host,input,{
    chrome:'test-chrome',windows:true,prompt:async(_win,opts)=>{
      prompts.push(opts);
      return {response:prompts.length===1?opts.cancelId:0};
    },
    launch:async(exe,url)=>calls.push([exe,url]),open:async url=>calls.push(['settings',url])
  });
  const timer=setTimeout(()=>{console.error('timeout');app.exit(1);},55000);
  app.once('browser-window-created',(_event,win)=>{
    win.show=()=>{}; // no interactive windows
    const wc=win.webContents;
    wc.setBackgroundThrottling(false);
    wc.once('did-finish-load',async()=>{
      let code=1;
      try{
        const run=script=>wc.executeJavaScript(script);
        const guest=session.fromPartition('persist:ox-browser-only-v1');
        guest.protocol.handle('https',request=>{
          if(new URL(request.url).hostname!=='login.example.org')return new Response('',{status:403});
          return new Response('<title>OFFLINE LOGIN FIXTURE</title><main>Local check only</main>',{headers:{'Content-Type':'text/html'}});
        });
        await until(async()=>await desktop.fixtureHealth().then(()=>true,()=>false),'isolated desktop');
        await run(`document.getElementById('tab-add-btn').click()`);
        await until(()=>run(`!!document.querySelector('[data-launcher-kind="browser"]')`),'tab launcher');
        await run(`document.querySelector('[data-launcher-kind="browser"]').click()`);
        await until(()=>run(`!document.getElementById('view-browser').hidden`),'browser tab');
        assert.equal(await run(`document.getElementById('browser-login-btn').hidden`),true);
        await run(`document.getElementById('browser-url-input').value='https://login.example.org/deep?test=omitted#skip';document.getElementById('browser-go-btn').click()`);
        await until(()=>run(`!document.getElementById('browser-login-btn').hidden && document.querySelector('.tab-item[aria-selected=true]')?.textContent.includes('OFFLINE LOGIN FIXTURE')`),'offline fixture');
        await wait(250);
        const click=async()=>{
          const p=await run(`(()=>{const b=document.getElementById('browser-login-btn'); const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),width:r.width,addr:document.getElementById('browser-url-input').offsetWidth};})()`);
          assert(p.x>0&&p.y>0&&p.width>15&&p.addr>30);
          assert.equal(await run(`document.elementFromPoint(${p.x},${p.y})?.closest('button')?.id`),'browser-login-btn');
          wc.sendInputEvent({type:'mouseMove',x:p.x,y:p.y});
          await wait(40);
          for(const type of ['mouseDown','mouseUp'])wc.sendInputEvent({type,x:p.x,y:p.y,button:'left',clickCount:1});
        };
        await click();await until(()=>prompts.length===1,'trusted click');
        assert.equal(calls.length,0);
        assert.doesNotMatch(JSON.stringify(prompts),/omitted|deep|skip/);
        assert.match(prompts[0].message,/login\.example\.org/);
        await until(()=>run(`!document.getElementById('browser-login-btn').disabled`),'button released');
        await click();await until(()=>calls.length===1,'confirmed choice');
        assert.deepEqual(calls,[['test-chrome','https://login.example.org/']]);
        assert.equal(await run(`document.getElementById('browser-url-input').value.endsWith('#skip')`),true);
        const uvpa=/暂未检测到/.test(prompts[0].detail)?'unavailable':/本机验证器可用/.test(prompts[0].detail)?'available':'unknown';
        console.log('PASS: actual Electron shell + tab + trusted click + menu cancel + confirm; URL stripped, guest retained; platform availability: '+uvpa);
        code=0;
      }catch(err){console.error(err.stack);}
      try{await desktop.finishFixture();}catch{code=1;}
      clearTimeout(timer);app.exit(code);
    });
  });
  const desktop=require(path.join(target,'src/desktop-shell.cjs'));
}
