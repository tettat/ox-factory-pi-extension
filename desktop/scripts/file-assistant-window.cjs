'use strict';
// Developer-only: real product main, preload and DOM, on a disposable authenticated pipe.
// No fixture models, credentials or command overrides are added to the application.
const {app,dialog}=require('electron'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto'),{pathToFileURL}=require('node:url'),assert=require('node:assert/strict');
const target=path.resolve(process.argv[2]||path.join(__dirname,'..')),tmp=path.resolve(process.argv[3]||'');
if(!/^ox-workbench-test-[a-z0-9]+$/i.test(path.basename(tmp))||fs.realpathSync(tmp)!==tmp||
   (os.tmpdir()!==tmp&&path.dirname(tmp)!==fs.realpathSync(os.tmpdir())))throw Error('isolated profile required');
app.setPath('appData',tmp);
const profile=path.join(tmp,'OxFactoryDesktopPreview');fs.mkdirSync(profile,{recursive:true});
const {address,keyFor,listen}=require(path.join(target,'src/service/channel.cjs')),key=keyFor(profile,require(path.join(target,'src/service/profile-key.cjs')));
const fixture=require('./check-opening-fixture.cjs').make();process.once('exit',()=>{try{fixture.close();}catch{}});
const math=require('./check-math-fixture.cjs');
const sample=path.join(fixture.dir,'optional-file.md');fs.writeFileSync(sample,'**专用合成文档**\n\n'+math.sample+'\n\n'+'甲'.repeat(14000)+'末尾不发出');
const sent=[];let server,stopped=false;
const h=require(path.join(target,'src/service/business.cjs')).openBusiness(path.join(profile,'workspace-v1'),{isolated:true,changed:v=>server?.notify(v),
  fileAccessOptions:{driveType:async()=>true},runtimeOptions:{scan:async()=>['codex','claude','agy'].map(id=>({id,name:id,found:true,file:'synthetic-only',adapter:'chat'})),
    check:async()=>({}),run:async({onBind,nativeId,row,model,text,askOnce,cwd})=>{
      onBind(nativeId||randomUUID());
      if(row.id==='agy'){if(!await askOnce?.({command:'echo SYNTHETIC-PROBE',cwd}))throw Error('synthetic command was not approved');return '模拟审批已完成';}
      sent.push({provider:row.id,model,text});return '**合成答复标记**\n\n'+math.sample;}}});
const ready=listen({file:address(profile,key),key,handle:h.dispatch}).then(s=>(server=s));
async function finish(code,e){if(stopped)return;stopped=true;if(e)console.error('Optional file action check: '+e.message);
  try{await ready;await server.close();h.close();}finally{app.exit(code);}}
app.on('browser-window-created',(_,win)=>{win.show=()=>{};
  win.webContents.once('did-finish-load',async()=>{try{
    await ready;assert.equal((await host.fixtureHealth()).instance,(await h.dispatch('health')).instance,'synthetic runtime was not attached; abort without model invocation');
    const demo=require('../examples/file-reader/plugin.json');
    const modal=await require('./check-approval-modal-fixture.cjs').observe(win,[
      {name:'plugins.enable',label:demo.name,match:['AI'],max:1},{name:'agy.commandOnce',match:['echo SYNTHETIC-PROBE'],max:1}]);
    dialog.showMessageBox=async()=>{throw Error('unexpected OS approval');};
    await h.dispatch('native.fileAccess',{allowed:true});
    const run=code=>win.webContents.executeJavaScript("(async()=>{const q=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));"+
      "const until=async(fn,label)=>{const end=Date.now()+12000;while(!await fn()){if(Date.now()>end)throw Error(label);await wait(60);}};"+
      "const b=window.oxDesktop,call=async(name,input={})=>{const r=await b.tools.call({name,input});if(!r.ok)throw Error(name+': '+r.error.code);return r.value;};"+code+"})()");
    await run("await until(()=>!!b?.tools,'preload');const p=await call('plugins.list');if(p.plugins.length)throw Error('unexpected installed defaults');"+
      "await call('links.open',{target:"+JSON.stringify(pathToFileURL(sample).href)+"});await until(()=>q('files-preview-md')?.textContent.includes('专用合成文档'),'document');"+
      "if(!q('files-assistant-dock').hidden)throw Error('an unsolicited plugin action was visible');");
    assert.equal(sent.length,0);assert.equal(await modal.count('plugins.enable'),0);
    await math.verify(win,'files-preview-md');
    await run("await call('plugins.propose',{manifest:"+JSON.stringify(demo)+"});await call('plugins.enable',{id:'file-reader-example'});"+
      "await call('plugins.settings.set',{id:'file-reader-example',key:'assistant',value:{providerId:'claude',model:'chosen-fixture'}});"+
      "await call('ui.tab.open',{kind:'plugins'});await until(()=>!q('view-plugins').hidden,'plugins page');"+
      "await call('links.open',{target:"+JSON.stringify(pathToFileURL(sample).href)+"});"+
      "await until(()=>!q('files-assistant-dock').hidden,'enabled action did not appear');q('files-assistant-fab').click();"+
      "await until(()=>!q('files-assistant-panel').hidden,'file action panel');const btn=q('files-assistant-actions').querySelector('[data-file-action-id=summarize]');"+
      "if(!btn||!btn.textContent.includes('总结这个文件'))throw Error('missing contributed action');btn.click();"+
      "await until(()=>q('files-assistant-answer').querySelector('strong')?.textContent==='合成答复标记','no rendered model answer');"+
      "if(q('files-assistant-truncated').hidden)throw Error('missing excerpt disclosure');");
    assert.equal(await modal.count('plugins.enable'),1);assert.equal(sent.length,1);assert.equal(sent[0].provider,'claude');assert.equal(sent[0].model,'chosen-fixture');
    await math.verify(win,'files-assistant-answer');
    await run("q('files-assistant-open-session-btn').click();await until(()=>!q('view-session').hidden&&q('turns-list').textContent.includes('合成答复标记'),'actual session reply did not open');");
    await math.verify(win,'turns-list');
    assert(sent[0].text.includes('专用合成文档'));assert(!sent[0].text.includes('末尾不发出'));assert(!sent[0].text.includes(fixture.dir));
    await run("const s=await b.sessions.create({providerId:'agy',title:'合成 AGY'});if(!s.ok)throw Error('fixture create');await call('ui.tab.open',{kind:'session',id:s.value.id});"+
      "await until(async()=>(await call('ui.state')).activeTabId==='session:'+s.value.id,'ordinary AGY foreground');"+
      "const r=await b.sessions.send({sessionId:s.value.id,operationId:crypto.randomUUID(),text:'模拟工具请求'});if(!r.ok)throw Error('fixture submit');"+
      "await until(()=>q('turns-list').textContent.includes('模拟审批已完成'),'ordinary AGY did not return from native consent');");
    assert.equal(await modal.count('agy.commandOnce'),1);await modal.close();
    console.log('PASS: actual file action button, scoped approval and selected synthetic model; no real model or personal file.');await finish(0);
  }catch(e){await finish(1,e);}});});
const host=require(path.join(target,'src/entry.cjs'));
