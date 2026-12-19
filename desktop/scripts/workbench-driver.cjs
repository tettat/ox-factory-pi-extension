'use strict';
const { app }=require('electron');
const path=require('node:path'),fs=require('node:fs');
const [target,tmp,leg]=process.argv.slice(2);
if(!['create','reopen'].includes(leg) || !path.isAbsolute(target) || !path.isAbsolute(tmp))throw Error('Expected a temporary test profile');
const markerFile=path.join(tmp,'fixture-id');
const fileSample=require('./check-opening-fixture.cjs').make();
process.once('exit',()=>{try{fileSample.close();}catch{}});
const fixture=path.join(tmp,'prior-test-factory','.pi','workers'),workspace=path.join(tmp,'OxFactoryDesktopPreview','workspace-v1');
fs.mkdirSync(path.join(fixture,'jobs'),{recursive:true});fs.mkdirSync(workspace,{recursive:true});
fs.writeFileSync(path.join(workspace,'factory-source.json'),JSON.stringify({root:fixture}));
fs.writeFileSync(path.join(fixture,'projects.jsonl'),JSON.stringify({type:'project:upsert',projectId:'fixture-project',updatedAt:'2026-01-01',
  patch:{name:'合成项目工作台',truth:{type:'doc',ref:'https://guest.example.com/project-guide'},links:[{type:'doc',label:'合成项目文档',ref:'https://guest.example.com/project-guide'}]}})+'\n');
fs.writeFileSync(path.join(fixture,'jobs','20261129000000-fixture-abc.json'),JSON.stringify({id:'20261129000000-fixture-abc',worker:'合成员工',kind:'talk',task:'SYNTHETIC QUESTION',fullOutput:'SYNTHETIC PUBLIC ANSWER\n\n**夹具加粗**\n\n| 列一 | 列二 |\n| --- | --- |\n| 甲 | 乙 |\n\n[测试链接](https://guest.example.com/from-chat)\n\n[本地测试文档](<'+fileSample.url+'>)\n\n<img src=x onerror=alert(1)>',status:'done',backend:'codex',createdAt:'2026-01-01'}));
app.setPath('appData',tmp);
const employeeFixture=path.join(fixture,'jobs','20261129000000-fixture-abc.json'),syntheticJob=JSON.parse(fs.readFileSync(employeeFixture,'utf8'));
fs.mkdirSync(path.join(fixture,'sessions'),{recursive:true});fs.writeFileSync(path.join(fixture,'sessions','无历史夹具.jsonl'),'');
syntheticJob.model='fixture-chat-model';
require('./check-chat-fixture.cjs').seed(fixture,syntheticJob);syntheticJob.fullOutput+='\n\n'+require('./check-math-fixture.cjs').sample;fs.writeFileSync(employeeFixture,JSON.stringify(syntheticJob));
app.on('browser-window-created',(_e,win)=>{
  // Test-owned BrowserWindow: exercise UI without taking the user's keyboard or focus.
  win.show=()=>{};
  const errors=[];
  win.webContents.on('console-message',e=>{if(e.level==='error')errors.push('renderer error');});
  win.webContents.once('did-finish-load',async()=>{
    try {
      if(leg==='reopen'){
        await require('./check-layout-fixture.cjs').check(win,tmp,'reopen');
        await require('./check-project-photos-fixture.cjs').verify(win,'reopen');
      }
      const action=leg==='create' ? [
        'await until(()=>!q("new-session-btn").disabled); q("new-session-btn").click();',
        'await until(()=>!q("new-menu-popover").hidden&&!q("new-menu-session-btn").disabled); q("new-menu-session-btn").click();',
        'await until(()=>q("create-dialog").open); const field=q("create-title-input"); field.value=title;',
        'field.dispatchEvent(new Event("input",{bubbles:true})); q("create-submit-btn").click();',
        'await until(()=>q("session-title").textContent===title);'
      ].join('') : [
        'await until(()=>q("sessions-list").querySelector("button") && q("sessions-list").textContent.includes(title));',
        'q("sessions-list").querySelector("button").click(); await until(()=>q("session-title").textContent===title);'
      ].join('');
      const id=await win.webContents.executeJavaScript([
        '(async()=>{const q=id=>document.getElementById(id),title="合成验收 · 独立桌面";',
        'async function until(f){const end=Date.now()+9500;while(!f()){if(Date.now()>end)throw Error("UI timeout: "+String(f).slice(0,130));await new Promise(r=>setTimeout(r,40));}}',
        'await until(()=>window.oxDesktop?.version===1 && !!q("new-session-btn"));',action,
        'const a=await window.oxDesktop.sessions.list();if(!a.ok||a.value.items.length!==1)throw Error("wrong history");',
        'if(!q("tab-strip")||!(await window.oxDesktop.window.getState()).ok)throw Error("missing custom frame");',
        'q("nav-tab-library").click();const list=q("library-list"),emp=()=>[...list.querySelectorAll("button")].find(n=>n.textContent.includes("合成员工"));',
        'await until(()=>emp()?.textContent.includes("SYNTHETIC PUBLIC ANSWER") && list.textContent.includes("无历史夹具"));',
        'const noEpoch=()=>{if(/1970/.test(list.textContent)||[...list.querySelectorAll("[title]")].some(n=>/1970/.test(n.title)))throw Error("unknown employee time shown as Unix epoch");};noEpoch();',
        'const search=q("library-search-input");search.value="合成";search.dispatchEvent(new Event("input",{bubbles:true}));await until(()=>emp()?.textContent.includes("SYNTHETIC PUBLIC ANSWER")&&!list.textContent.includes("无历史夹具"));noEpoch();',
        'search.value="";search.dispatchEvent(new Event("input",{bubbles:true}));await until(()=>list.textContent.includes("无历史夹具")&&emp());emp().click();',
        'await until(()=>q("library-messages-list").textContent.includes("SYNTHETIC PUBLIC ANSWER"));',
        'await until(()=>q("view-library").innerText.includes("fixture-chat-model"));',
        'const body=q("library-messages-list");if(body.querySelector("strong")?.textContent!=="夹具加粗"||!body.querySelector("table td")||body.querySelector("img[onerror]"))throw Error("product rich-text rendering missing or unsafe");',
        'const l=await window.oxDesktop.library.list();const st=await window.oxDesktop.library.status({id:l.value.items[0].id});if(!st.ok||st.value.canSend)throw Error("wrong-factory bridge not locked");',
        'return a.value.items[0].id;})()'
      ].join(''));
      if(errors.length)throw Error('Product renderer logged an error');
      // Real installed preload -> shell -> authenticated core and disk. No model call, no operator profile.
      const optsFile=path.join(tmp,'fixture-codex-options-id');
      const optsId=await win.webContents.executeJavaScript('('+(async function(existing){
        const s=window.oxDesktop.sessions,ok=async p=>{const r=await p;if(!r.ok)throw Error('Codex options IPC: '+r.error?.code);return r.value;};
        if(existing){const {session,turns}=await ok(s.get({id:existing}));if(session.id!==existing||session.model!==null||session.effort!=='high'||turns.length)throw Error('Codex options changed after reopen');return existing;}
        const a=await ok(s.create({providerId:'codex',model:'fixture-local',effort:'low',title:'思考深度验收'}));
        if(a.effort!=='low')throw Error('create lost effort');
        const b=await ok(s.configure({id:a.id,model:null,effort:'high'}));if(b.id!==a.id||b.effort!=='high'||b.model!==null)throw Error('configure forked or lost settings');
        await ok(s.archive({id:a.id,archived:true}));return a.id;
      }).toString()+')('+JSON.stringify(leg==='reopen'?fs.readFileSync(optsFile,'utf8'):null)+')');
      if(leg==='create')fs.writeFileSync(optsFile,optsId);
      const health=await shell.fixtureHealth();
      if(leg==='create'){
        await require('./check-tab-return-fixture.cjs').verify(win,id);
        await require('./check-chat-fixture.cjs').verify(win,id);
        await require('./check-math-fixture.cjs').verify(win,'library-messages-list');
        await require('./check-opening-fixture.cjs').verify(win,fileSample,shell);
        const screen=require('electron').screen.getPrimaryDisplay().workArea;
        win.setSize(Math.min(909,screen.width),Math.min(601,screen.height));await new Promise(r=>setTimeout(r,300));
        const size=win.getSize();
        fs.writeFileSync(markerFile,JSON.stringify({id,instance:health.instance,size}),{flag:'wx'});
        const partition=require('electron').session.fromPartition('persist:ox-browser-only-v1');
        partition.protocol.handle('https',()=>new Response('<title>Isolated guest</title><p>Local fixture</p>',{headers:{'content-type':'text/html'}}));
        const tab=await win.webContents.executeJavaScript("(async()=>{const link=document.querySelector('#library-messages-list a[href=\"https://guest.example.com/from-chat\"]');if(!link)throw Error('Markdown link missing');link.click();const end=Date.now()+5500;while(Date.now()<end){const r=await window.oxDesktop.tools.call({name:'ui.state'});if(r.ok&&r.value.activeTabId?.startsWith('browser:'))return r.value.activeTabId;await new Promise(r=>setTimeout(r,40));}throw Error('click did not open a real browser tab');})()");
        const invoke=i=>win.webContents.executeJavaScript('window.oxDesktop.workspace.browser('+JSON.stringify({id:tab,...i})+')');
        await invoke({action:'show',bounds:{x:160,y:95,width:550,height:370}});
        const guest=win.contentView.children.find(v=>v.webContents?.session===partition);if(!guest)throw Error('guest missing');
        const until=Date.now()+5000;while(guest.webContents.getTitle()!=='Isolated guest'&&Date.now()<until)await new Promise(r=>setTimeout(r,30));
        if(guest.webContents.getTitle()!=='Isolated guest'||!await guest.webContents.executeJavaScript('typeof window.oxDesktop==="undefined"&&typeof require==="undefined"&&typeof process==="undefined"'))throw Error('guest not isolated');
        if((await invoke({action:'navigate',url:'file:///C:/Windows/'})).ok)throw Error('unsafe browser URL accepted');
        await invoke({action:'hide'});if(win.contentView.children.includes(guest))throw Error('guest did not detach');
        // Submit the real address bar, not an IPC bypass. Only a local synthetic service is contacted.
        const fixtureWeb=require('node:http').createServer((_req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end('<title>Loopback address bar fixture</title>');});
        try{
          fixtureWeb.listen(0,'127.0.0.1');await require('node:events').once(fixtureWeb,'listening');
          const address='localhost:'+fixtureWeb.address().port+'/preview';
          await invoke({action:'show',bounds:{x:160,y:95,width:550,height:370}});
          await win.webContents.executeJavaScript("document.getElementById('browser-url-input').value="+JSON.stringify(address)+";document.getElementById('browser-url-form').requestSubmit();true");
          const loaded=()=>win.contentView.children.some(v=>v.webContents&&!v.webContents.isDestroyed()&&v.webContents.getURL()==='http://'+address&&v.webContents.getTitle()==='Loopback address bar fixture');
          const deadline=Date.now()+8000;while(!loaded()&&Date.now()<deadline)await new Promise(r=>setTimeout(r,40));
          if(!loaded())throw Error('bare localhost address bar did not display the actual web page');
        }finally{fixtureWeb.closeAllConnections();fixtureWeb.close();}
        await invoke({action:'close'});
        const cli=target.endsWith('.asar')?path.join(path.dirname(target),'desktop-tools','cli.cjs'):path.join(target,'scripts','desktop-tools.cjs');
        const list=require('node:child_process').spawnSync(process.env.OX_DESK_FIXTURE_NODE,[cli,'list'],{env:{...process.env,APPDATA:tmp},encoding:'utf8',timeout:7000,windowsHide:true});
        if(list.status!==0||!JSON.parse(list.stdout).tools.some(t=>t.name==='callAI'))throw Error('standalone local agent CLI failed');
        const pageCLI=slug=>new Promise(resolve=>require('node:child_process').execFile(process.env.OX_DESK_FIXTURE_NODE,[cli,'page',slug],{env:{...process.env,APPDATA:tmp},timeout:8500,windowsHide:true},(e,s)=>resolve(!e&&JSON.parse(s).applied===true)));
        if(!await pageCLI('usage')||await pageCLI('files'))throw Error('limited factory connector page command');
        await win.webContents.executeJavaScript("(async()=>{const b=window.oxDesktop;const s=await b.tools.call({name:'ui.state'});if(s.value.activeTabId!=='usage')throw Error('connector did not open usage');const l=await b.library.list();await b.tools.call({name:'ui.tab.open',input:{kind:'library',id:l.value.items[0].id}});})()");
        await require('./check-project-photos-fixture.cjs').verify(win,'create');
        await require('./check-layout-fixture.cjs').check(win,tmp,'create');
      }
      else{
        const previous=JSON.parse(fs.readFileSync(markerFile,'utf8'));
        if(previous.id!==id||previous.instance!==health.instance)throw Error('Window did not reattach to the same core and session');
        if(!previous.size.every((n,i)=>Math.abs(win.getSize()[i]-n)<=1))throw Error('window size not restored: expected '+JSON.stringify(previous.size)+'; actual '+JSON.stringify(win.getSize())+'; saved '+fs.readFileSync(path.join(tmp,'OxFactoryDesktopPreview','window-frame-v1.json'),'utf8'));
        const dialog=require('electron').dialog;let dialogs=0;const original=dialog.showMessageBox;
        dialog.showMessageBox=async()=>{dialogs++;return {response:0};};
        try{
          await win.webContents.executeJavaScript(`(async()=>{
            const el=id=>document.getElementById(id),until=Date.now()+6000;
            if(el('service-panel').hidden)el('service-toggle-btn').click();
            const b=el('service-restart-btn');
            while((b.disabled||b.hidden)&&Date.now()<until)await new Promise(r=>setTimeout(r,50));
            if(b.disabled||b.hidden)throw Error('restart control unavailable');
            b.click();const modal=el('service-restart-dialog');
            if(!modal.open||!el('service-restart-detail').textContent.includes('不重启'))throw Error('in-app restart confirmation missing');
            el('service-restart-cancel').click();
            await new Promise(r=>setTimeout(r,80));
            if(modal.open)throw Error('cancel did not close confirmation');
            return true;
          })()`);
          if(health.instance!==(await shell.fixtureHealth()).instance)throw Error('cancel did not protect core');
          await win.webContents.executeJavaScript("document.getElementById('service-restart-btn').click();document.getElementById('service-restart-confirm').click();true");
          let replaced=false;
          for(let i=0;i<140&&!replaced;i++){
            await new Promise(r=>setTimeout(r,100));
            try{replaced=health.instance!==(await shell.fixtureHealth()).instance;}catch{}
          }
          if(!replaced||dialogs!==0)throw Error('idle core not replaced using the app-only confirmation');
          const saved=await win.webContents.executeJavaScript('window.oxDesktop.sessions.list()');if(!saved.ok||saved.value.items[0].id!==id)throw Error('restart lost history');
          const grant=await win.webContents.executeJavaScript('window.oxDesktop.workspace.fileAccess()');
          if(!grant.ok||grant.value.mode!=='allowed')throw Error('core restart lost remembered operator file permission');
          const revoke=await win.webContents.executeJavaScript("window.oxDesktop.workspace.configureFileAccess({action:'revoke'})");
          if(!revoke.ok||revoke.value.mode!=='declined')throw Error('operator file permission not revocable');
          await win.webContents.executeJavaScript("(async()=>{const b=window.oxDesktop,call=async(name,input={})=>{const r=await b.tools.call({name,input});if(!r.ok)throw Error(name+': '+r.error.code);return r.value;};"+
            "await call('settings.models.set',{purpose:'session',providerId:'codex',model:'fixture-only'});"+
            "const s=await b.sessions.create({});if(!s.ok||s.value.title!=='新会话'||s.value.model!=='fixture-only')throw Error('untitled or model defaults missing');"+
            "for(const kind of ['settings','usage']){await call('ui.tab.open',{kind});const end=Date.now()+4000;while(document.getElementById('view-'+kind)?.hidden&&Date.now()<end)await new Promise(r=>setTimeout(r,40));if(document.getElementById('view-'+kind)?.hidden!==false)throw Error('tool did not open '+kind);}"+
            "const u=await call('usage.read',{date:'1999-02-01',days:3});if(!u.desktop.available||u.desktop.totalTurns!==0||u.factory.available)throw Error('wrong usage source');})()");
          await require('./check-usage-fixture.cjs').verify(win);
        }finally{dialog.showMessageBox=original;await shell.finishFixture();}
      }
      app.quit();
    } catch (e) {await shell.finishFixture().catch(()=>{});process.stderr.write('Window check failed: '+e.message+'\n');app.exit(1);}
  });
});
const shell=require(path.join(target,'src','entry.cjs'));
