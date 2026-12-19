'use strict';
// End-to-end acceptance test through the REAL employee CLI (`desktop-tools.cjs`),
// real desktop core pipe (`agent` actor), real Registry, real desktop-shell host,
// and real Electron WebContentsView on isolated loopback fixture pages.
// No real accounts, no real transactions, no user profile touched, no focus stolen.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {spawnSync,spawn}=require('node:child_process');

if(!process.versions.electron){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-workbench-test-'));
  const target=path.resolve(process.argv[2]||path.join(__dirname,'..'));
  try{
    const env={...process.env,TMP:tmp,TEMP:tmp,TMPDIR:tmp,OX_DESK_FIXTURE_NODE:process.execPath};
    delete env.ELECTRON_RUN_AS_NODE;
    const r=spawnSync(require('electron'),[__filename,target,tmp],{
      env,cwd:tmp,stdio:'inherit',shell:false,windowsHide:true,timeout:90000
    });
    if(r.error)throw r.error;
    process.exitCode=r.status??1;
  }finally{
    if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('ox-workbench-test-')){
      try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:12,retryDelay:300});}catch{}
    }
  }
}else{
  const assert=require('node:assert/strict'),http=require('node:http'),{once}=require('node:events');
  const {app}=require('electron');
  const [target,tmp]=process.argv.slice(2);
  if(!path.isAbsolute(target)||!path.isAbsolute(tmp))throw Error('Expected isolated temp profile');

  const nodeBin=process.env.OX_DESK_FIXTURE_NODE||'node';
  const cliPath=target.toLowerCase().endsWith('.asar')
    ? path.join(path.dirname(target),'desktop-tools','cli.cjs')
    : path.join(__dirname,'desktop-tools.cjs');
  const wait=ms=>new Promise(r=>setTimeout(r,ms));

  function runCli(cliArgs){
    return new Promise((resolve,reject)=>{
      const cp=spawn(nodeBin,[cliPath,...cliArgs],{
        env:{...process.env,APPDATA:tmp},
        windowsHide:true,
        shell:false
      });
      let stdout='',stderr='';
      cp.stdout.on('data',d=>{stdout+=d;});
      cp.stderr.on('data',d=>{stderr+=d;});
      const t=setTimeout(()=>{try{cp.kill();}catch{}reject(Error('CLI timeout: '+cliArgs.join(' ')));},25000);
      cp.once('error',e=>{clearTimeout(t);reject(e);});
      cp.once('close',code=>{clearTimeout(t);resolve({status:code??1,stdout:stdout.trim(),stderr:stderr.trim()});});
    });
  }

  function callEmployeeTool(toolName,arg){
    const args=['call',toolName];
    if(arg!==undefined)args.push('--json',JSON.stringify(arg));
    return runCli(args);
  }

  async function okTool(toolName,arg){
    const r=await callEmployeeTool(toolName,arg);
    if(r.status!==0)throw Error(`Employee tool ${toolName} failed (${r.status}): ${r.stderr||r.stdout}`);
    return JSON.parse(r.stdout);
  }

  const page1Html=`<!doctype html><meta charset="utf-8"><title>隔离检索夹具</title>
    <style>body{font-family:sans-serif;margin:16px;min-height:1600px;} button{padding:8px 14px;}</style>
    <h1>资料检索</h1>
    <form id="f"><label>搜索词 <input id="q" type="search" aria-label="搜索词"></label><button id="go" type="submit">查询</button></form>
    <h2 id="result">尚未查询</h2>
    <p><a id="next" href="/page2">进入第二页</a> · <a id="login-link" href="/login">去登录页</a></p>
    <div style="margin-top:900px"><h3>底部内容</h3></div>
    <script>
      localStorage.setItem('ox_fixture_key', JSON.stringify({ score: 99, label: '蓝莓存档' }));
      sessionStorage.setItem('ox_session_key', 'active-tab-1');
      document.getElementById('f').addEventListener('submit', e => {
        e.preventDefault();
        document.getElementById('result').textContent = '结果：' + document.getElementById('q').value;
      });
    </script>`;
  const page2Html=`<!doctype html><meta charset="utf-8"><title>第二页夹具</title><h1>第二页详情</h1><p>已成功跳转</p>`;
  const loginHtml=`<!doctype html><meta charset="utf-8"><title>登录校验夹具</title><h1>账户登录</h1><form><label>密码<input type="password" value="never-leak"></label><button type="submit">登录</button></form>`;
  const otherHtml=`<!doctype html><meta charset="utf-8"><title>未授权站点</title><h1>外部隔离页</h1>`;

  const serverA=http.createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    if(req.url==='/page2')return res.end(page2Html);
    if(req.url==='/login')return res.end(loginHtml);
    res.end(page1Html);
  });
  const serverB=http.createServer((_req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end(otherHtml);
  });

  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-features','CalculateNativeWinOcclusion');
  app.setPath('appData',tmp);
  let shell=null;
  const hardTimer=setTimeout(()=>{console.error('browser-agent e2e check timed out');app.exit(1);},75000);

  app.on('browser-window-created',(_e,win)=>{
    // Show inactive so Chromium composes real surfaces without stealing user focus!
    const realShowInactive=()=>win.showInactive();
    win.show=realShowInactive;
    win.webContents.once('did-finish-load',async()=>{
      try{
        await new Promise(r=>serverA.listen(0,'127.0.0.1',r));
        await new Promise(r=>serverB.listen(0,'127.0.0.1',r));
        const originA='http://127.0.0.1:'+serverA.address().port;
        const originB='http://127.0.0.1:'+serverB.address().port;

        // Wait until core health & desktop-tools channel are online
        let toolsList=null;
        for(let i=0;i<40&&!toolsList;i++){
          const r=await runCli(['list']);
          if(r.status===0){toolsList=JSON.parse(r.stdout);}else await wait(200);
        }
        assert.ok(toolsList&&Array.isArray(toolsList.tools),'desktop-tools list did not become ready');
        const toolNames=toolsList.tools.map(t=>t.name);
        for(const req of ['browser.granted','browser.snapshot','browser.click','browser.type','browser.scroll','browser.screenshot','browser.eval','browser.storage','browser.handoff']){
          assert.ok(toolNames.includes(req),'desktop-tools missing '+req);
        }

        // Open Tab B (ungranted) and Tab A (active visible tab) via real UI controls
        const ids=await win.webContents.executeJavaScript(`(async()=>{
          const q=id=>document.getElementById(id);
          async function until(f,label){const end=Date.now()+12000;while(!f()){if(Date.now()>end)throw Error('UI timeout: '+label);await new Promise(r=>setTimeout(r,40));}}
          await until(()=>window.oxDesktop?.version===1 && !!q('tab-add-btn'),'bridge+tab-add-btn');

          async function openWebTab(url){
            const old=document.querySelector('.tab-item[aria-selected="true"]')?.dataset.tabId;
            q('tab-add-btn').click();
            await until(()=>!q('tab-launcher-popover').hidden,'launcher-open');
            const btn=[...q('tab-launcher-popover').querySelectorAll('button')].find(b=>b.textContent.includes('网页')||b.textContent.includes('浏览器'));
            if(!btn)throw Error('no browser launcher button: '+q('tab-launcher-popover').textContent);
            btn.click();
            const tab=()=>document.querySelector('.tab-item[aria-selected="true"]')?.dataset.tabId;
            await until(()=>!q('view-browser').hidden&&tab()?.startsWith('browser:')&&tab()!==old,'new browser tab');
            const inp=q('browser-url-input');
            inp.value=url;
            inp.dispatchEvent(new Event('input',{bubbles:true}));
            q('browser-go-btn').click();
            return tab();
          }

          const tabB=await openWebTab(${JSON.stringify(originB+'/')});
          const tabA=await openWebTab(${JSON.stringify(originA+'/')});
          return {tabA,tabB};
        })()`);
        assert.ok(ids.tabA.startsWith('browser:')&&ids.tabB.startsWith('browser:')&&ids.tabA!==ids.tabB);

        // Give guest page a moment to finish load & compose
        await wait(450);

        // 1. Before grant: browser.granted is empty, snapshot on Tab A and Tab B both fail!
        assert.deepEqual((await okTool('browser.granted',{})).items,[]);
        assert.notEqual((await callEmployeeTool('browser.snapshot',{id:ids.tabA})).status,0,'ungranted Tab A must fail');
        assert.notEqual((await callEmployeeTool('browser.snapshot',{id:ids.tabB})).status,0,'ungranted Tab B must fail');

        // 2. The isolated operator grants A via normal workspace IPC. Today's toolbar is revoke-only.
        await win.webContents.executeJavaScript(`(async()=>{
          const r=await window.oxDesktop.workspace.browser({id:${JSON.stringify(ids.tabA)},action:'grant'});
          if(!r?.ok)throw Error('operator grant failed: '+r?.error?.code);
        })()`);

        // 3. Employee queries browser.granted -> sees ONLY Tab A, NOT Tab B!
        const granted=await okTool('browser.granted',{});
        assert.equal(granted.items.length,1);
        assert.equal(granted.items[0].id,ids.tabA);
        assert.equal(granted.items[0].origin,originA);
        assert.equal(granted.items[0].visible,true);

        // 4. Ungranted Tab B is STILL blocked!
        const deniedB=await callEmployeeTool('browser.snapshot',{id:ids.tabB});
        assert.notEqual(deniedB.status,0);
        assert.ok(deniedB.stderr.includes('尚未授权'),'expected clear ungranted error on Tab B');

        // Leave A open but work in B. Exercise the actual employee pipe, not
        // a DOM helper on the shell's selected tab.
        async function selectTab(id){
          await win.webContents.executeJavaScript(`(async()=>{
            document.querySelector('.tab-item[data-tab-id="'+CSS.escape(${JSON.stringify(id)})+'"]').click();
            const end=Date.now()+5000;while((await window.oxDesktop.tools.call({name:'ui.state',input:{}})).value.activeTabId!==${JSON.stringify(id)}){if(Date.now()>end)throw Error('switch fixture tab');await new Promise(r=>setTimeout(r,50));}
          })()`);
        }
        await selectTab(ids.tabB);await wait(150);
        assert.equal((await okTool('browser.granted',{})).items.find(i=>i.id===ids.tabA).visible,false);
        // 5. Background employee flow on Tab A: snapshot -> type -> click -> readback.
        const snap1=await okTool('browser.snapshot',{id:ids.tabA});
        assert.ok(snap1.text.includes('资料检索'));
        const searchCtrl=snap1.controls.find(c=>c.role==='searchbox'&&c.name.includes('搜索词'));
        const submitCtrl=snap1.controls.find(c=>c.role==='button'&&c.name.includes('查询'));
        const nextLink=snap1.controls.find(c=>c.role==='link'&&c.name.includes('进入第二页'));
        assert.ok(searchCtrl&&submitCtrl&&nextLink,'controls not found: '+JSON.stringify(snap1.controls));

        const typed=await okTool('browser.type',{id:ids.tabA,ref:searchCtrl.ref,text:'蓝莓',snapshotId:snap1.snapshotId});
        assert.equal(typed.typed,searchCtrl.ref);

        const clicked=await okTool('browser.click',{id:ids.tabA,ref:submitCtrl.ref,snapshotId:snap1.snapshotId});
        assert.equal(clicked.clicked,submitCtrl.ref);

        let snap2=null;
        for(let i=0;i<15;i++){
          snap2=await okTool('browser.snapshot',{id:ids.tabA});
          if(snap2.text.includes('结果：蓝莓'))break;
          await wait(100);
        }
        assert.ok(snap2.text.includes('结果：蓝莓'),'Chinese search result not observed: '+snap2.text);

        // 6. Scroll the page and verify scrollY increased
        const scrolled=await okTool('browser.scroll',{id:ids.tabA,deltaY:500});
        assert.equal(scrolled.scrolled,true);
        assert.ok(scrolled.scroll.y>0,'expected page to scroll down');

        // 7. Capture screenshot via tool -> verify small JSON (no giant base64!) + valid real PNG file on disk
        const shot=await okTool('browser.screenshot',{id:ids.tabA});
        assert.ok(JSON.stringify(shot).length<1200,'screenshot tool output must never dump giant base64 into logs');
        assert.ok(shot.width>=400&&shot.height>=200&&shot.bytes>1000);
        const pngBuf=fs.readFileSync(shot.path);
        assert.equal(pngBuf.subarray(1,4).toString(),'PNG');
        assert.equal(await win.webContents.executeJavaScript("(async()=>(await window.oxDesktop.tools.call({name:'ui.state',input:{}})).value.activeTabId)()"),ids.tabB);
        await selectTab(ids.tabA);

        // 7b. Verify browser.storage & browser.eval on granted Tab A, and rejection on ungranted Tab B!
        const storA=await okTool('browser.storage',{id:ids.tabA,area:'both'});
        assert.deepEqual(JSON.parse(storA.localStorage.ox_fixture_key),{score:99,label:'蓝莓存档'});
        assert.equal(storA.sessionStorage.ox_session_key,'active-tab-1');
        const evalA=await okTool('browser.eval',{id:ids.tabA,expression:'({heading:document.querySelector("h1")?.textContent, result:document.getElementById("result")?.textContent})'});
        assert.equal(evalA.ok,true);
        assert.equal(evalA.value.heading,'资料检索');
        assert.equal(evalA.value.result,'结果：蓝莓');
        assert.notEqual((await callEmployeeTool('browser.storage',{id:ids.tabB})).status,0,'ungranted Tab B must reject storage');
        assert.notEqual((await callEmployeeTool('browser.eval',{id:ids.tabB,expression:'1+1'})).status,0,'ungranted Tab B must reject eval');

        // 8. Navigate to /page2 via clicking link -> OLD control ref from page1 MUST fail (browserStaleRef)!
        const nextCtrl=snap2.controls.find(c=>c.role==='link'&&c.name.includes('进入第二页'));
        await okTool('browser.click',{id:ids.tabA,ref:nextCtrl.ref,snapshotId:snap2.snapshotId});
        await wait(350);
        const staleAttempt=await callEmployeeTool('browser.click',{id:ids.tabA,ref:submitCtrl.ref,snapshotId:snap1.snapshotId});
        assert.notEqual(staleAttempt.status,0,'stale ref after navigation must be rejected');
        assert.ok(staleAttempt.stderr.includes('失效')||staleAttempt.stderr.includes('snapshot'));

        const snapPage2=await okTool('browser.snapshot',{id:ids.tabA});
        assert.ok(snapPage2.text.includes('第二页详情'),'re-fetching controls after navigation must succeed');

        // 9. Operator clicks "收回" -> ALL subsequent employee operations MUST fail!
        await win.webContents.executeJavaScript(`(async()=>{
          const q=id=>document.getElementById(id);
          q('browser-agent-btn').click();
          const end=Date.now()+6000;
          while(!q('browser-agent-btn').hidden){
            if(Date.now()>end)throw Error('revoke button did not reset');
            await new Promise(r=>setTimeout(r,40));
          }
        })()`);
        assert.deepEqual((await okTool('browser.granted',{})).items,[]);
        assert.notEqual((await callEmployeeTool('browser.snapshot',{id:ids.tabA})).status,0,'revoked tab must reject snapshot');
        assert.notEqual((await callEmployeeTool('browser.screenshot',{id:ids.tabA})).status,0,'revoked tab must reject screenshot');
        assert.notEqual((await callEmployeeTool('browser.storage',{id:ids.tabA})).status,0,'revoked tab must reject storage');
        assert.notEqual((await callEmployeeTool('browser.eval',{id:ids.tabA,expression:'1+1'})).status,0,'revoked tab must reject eval');

        // 10. Navigate to /login, re-grant, verify password input refusal + handoff back to user!
        await win.webContents.executeJavaScript(`(async()=>{
          const q=id=>document.getElementById(id);
          const inp=q('browser-url-input');
          inp.value=${JSON.stringify(originA+'/login')};
          inp.dispatchEvent(new Event('input',{bubbles:true}));
          q('browser-go-btn').click();
          await new Promise(r=>setTimeout(r,350));
          const r=await window.oxDesktop.workspace.browser({id:${JSON.stringify(ids.tabA)},action:'grant'});
          if(!r?.ok)throw Error('operator re-grant failed: '+r?.error?.code);
        })()`);
        const loginSnap=await okTool('browser.snapshot',{id:ids.tabA});
        assert.equal(loginSnap.needsHuman,true);
        const pwdCtrl=loginSnap.controls.find(c=>c.sensitive);
        assert.ok(pwdCtrl&&pwdCtrl.value===undefined,'password value must never leak');
        const pwdType=await callEmployeeTool('browser.type',{id:ids.tabA,ref:pwdCtrl.ref,text:'test-pass'});
        assert.notEqual(pwdType.status,0,'typing into password input must be refused');
        const handoff=await okTool('browser.handoff',{id:ids.tabA,reason:'登录页需用户亲自输入密码'});
        assert.equal(handoff.handedOff,true);
        const noticeVisible=await win.webContents.executeJavaScript(`(async()=>{
          const q=id=>document.getElementById(id);
          const end=Date.now()+5000;
          while(q('browser-agent-notice').hidden){
            if(Date.now()>end)return '';
            await new Promise(r=>setTimeout(r,40));
          }
          return q('browser-agent-notice-text').textContent;
        })()`);
        assert.ok(noticeVisible.includes('登录页需用户亲自输入密码'));

        console.log('PASS: real desktop-tools employee CLI -> grant, Chinese search/click/readback, scroll, PNG screenshot, stale-ref rejection, ungranted-tab block, revoke, password refusal, and handoff');
        await shell.finishFixture();
        clearTimeout(hardTimer);
        serverA.close();serverB.close();
        app.exit(0);
      }catch(err){
        console.error(err?.stack||err);
        try{await shell?.finishFixture();}catch{}
        clearTimeout(hardTimer);
        serverA.close();serverB.close();
        app.exit(1);
      }
    });
  });

  shell=require(path.join(target,'src','desktop-shell.cjs'));
}
