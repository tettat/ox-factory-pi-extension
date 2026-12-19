'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{pathToFileURL}=require('node:url'),{randomUUID}=require('node:crypto');
const {Files}=require('../src/workspace/files.cjs'),{Links,classify}=require('../src/workspace/links.cjs'),{mimeFor,previewKey}=require('../src/workspace/raster.cjs');
const {SessionStore}=require('../src/core/store.cjs'),{Usage}=require('../src/core/usage.cjs'),{DeskError}=require('../src/core/errors.cjs');
function tmp(t){const dir=fs.mkdtempSync(path.join(__dirname,'public-nav-fixture-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
function kit(t){
  const root=tmp(t),db=new SessionStore(':memory:'),files=new Files(),events=[];t.after(()=>db.close());let allow=true,folder=root;
  const links=new Links(db.db,files,{ask:async(type,name,input)=>{
    events.push({type,name,input});
    if(type==='approval'&&!allow)throw new DeskError('denied');
    if(name==='files.choose')return folder?files.grant(folder):null;
    return {applied:true};
  }});return {root,db,files,events,links,consent:v=>{allow=v;},folder:v=>{folder=v;}};
}
test('link routing defaults to app tabs, persists independent preferences, and never silently falls back',async t=>{
  const k=kit(t),{links:l,events}=k;assert.deepEqual(l.prefs.get(),{files:'tab',web:'tab'});
  assert.deepEqual(await l.open({target:'https://example.com/path'}),{opened:'browser'});assert.equal(events.at(-1).name,'ui.tab.open');
  assert.throws(()=>l.prefs.set({web:'system',files:'bogus'}));assert.equal(l.prefs.get().web,'tab');
  assert.deepEqual(l.prefs.set({web:'system'}),{web:'system',files:'tab'});
  assert.equal((await l.open({target:'https://example.com/path'})).opened,'system');assert.equal(events.at(-1).name,'links.systemWeb');
  k.consent(false);await assert.rejects(l.open({target:'https://example.com/path'},'plugin:demo'),{code:'denied'});assert.equal(events.at(-1).type,'approval');
  const before=events.length;
  for(const s of ['file://other-host/drive/a','javascript:noop','shell:appsFolder','data:text/plain,hi','https://u:p@example.com','C:relative','\\\\server\\share\\a.txt']){
    await assert.rejects(l.open({target:s}));}assert.equal(events.length,before);
});
test('single file grant shows only that file; navigation uses the original file, optional lines and exact local consent',async t=>{
  const {links:l,events,root,files,consent}=kit(t),doc=path.join(root,'中文 笔记.md'),other=path.join(root,'next.txt');
  fs.writeFileSync(doc,'# 笔记\n');fs.writeFileSync(other,'next');consent(false);
  await assert.rejects(l.open({target:pathToFileURL(doc).href}),{code:'denied'});assert.equal(files.roots.size,0);
  consent(true);assert.equal((await l.open({target:pathToFileURL(doc).href+'#L2'})).opened,'files');
  const e=events.at(-1);assert.equal(e.name,'files.reveal');const {rootId}=e.input;assert.equal(e.input.line,2);assert(e.input.singleFile);assert.equal(e.input.path,path.basename(doc));
  assert.equal((await files.list({rootId,path:''})).entries.length,1);
  await assert.rejects(files.read({rootId,path:'next.txt'}),{code:'denied'});
  assert.match((await files.preview({rootId,path:e.input.path})).text,/# 笔记/);
  const n=events.length;await l.open({target:doc});assert.equal(events.length,n+1,'existing grant needs no second modal');
  consent(false);await assert.rejects(l.open({target:'next.txt',rootId}),{code:'denied'});consent(true);
  await l.open({target:'next.txt',rootId});assert.equal(events.at(-2).type,'approval');assert.notEqual(events.at(-1).input.rootId,rootId);
  if(process.platform==='win32'){assert.equal(classify('/'+doc.replace(/\\/g,'/')+':12').line,12);assert.throws(()=>classify('C:/Windows/notepad.exe'));}
  assert.equal((await l.open({target:'next.txt',destination:'system',rootId:(await files.grant(root)).rootId})).opened,'system');
  assert.equal(events.at(-1).name,'links.systemFile');assert.equal(events.at(-1).input.path,other);
  fs.writeFileSync(path.join(root,'source.js'),'// display as text only');await assert.rejects(l.open({target:path.join(root,'source.js'),destination:'system'}),{code:'nativeFileUnsupported'});
});
test('relative Markdown links require a base selected by the user; cancel creates no tab and target cannot escape grant',async t=>{
  const {links:l,events,root,folder}=kit(t);fs.mkdirSync(path.join(root,'docs'));fs.writeFileSync(path.join(root,'README.md'),'hello');
  folder(null);await assert.rejects(l.open({target:'./README.md'}),{code:'cancelled'});assert.equal(events.length,1);assert.equal(events[0].name,'files.choose');
  folder(root);await l.open({target:'./README.md'});const {rootId}=events.at(-1).input;
  await l.open({target:'../README.md',rootId,basePath:'docs'});assert.equal(events.at(-1).input.path,'README.md');
  await assert.rejects(l.open({target:'../README.md',rootId,basePath:''}),{code:'denied'});
  await l.open({target:'README.md',rootId:randomUUID()});assert.equal(events.at(-2).name,'files.choose');assert.equal(events.at(-1).name,'files.reveal');
});
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZkF0AAAAASUVORK5CYII=','base64');
test('image preview serves only matched raster bytes under revocable same-origin references; no HTML renderer for local code',async t=>{
  const {root,files}=kit(t),{rootId}=await files.grant(root);
  for(const [name,body] of [['one.png',pixel],['not.png','<svg></svg>'],['page.html','<script>no</script>']])fs.writeFileSync(path.join(root,name),body);
  const p=await files.preview({rootId,path:'one.png'});assert.equal(p.kind,'image');const key=previewKey(p.url,'GET');assert(key);assert(!previewKey(p.url+'?x','GET'));assert(!previewKey(p.url,'POST'));
  const img=await files.image(key);assert.equal(img.mime,'image/png');assert(Buffer.from(img.data,'base64').equals(pixel));assert(!await files.image(randomUUID()));
  assert.equal((await files.preview({rootId,path:'not.png'})).kind,'unsupported');
  const html=await files.preview({rootId,path:'page.html'});assert.equal(html.kind,'text');assert(!html.canOpenSystem);
  const huge=Buffer.from(pixel);huge.writeUInt32BE(65535,16);assert(!mimeFor(huge,'.png'));assert(!mimeFor(pixel,'.jpg'));
  files.roots.delete(rootId);assert.equal(await files.image(key),null);
});
const after=ms=>new Promise(r=>setTimeout(r,ms));
test('an enabled plugin uses the same links.open API; authoring never launches it, OS use stays an explicit native boundary',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-link-plugin-check-')),opened=[],approvals=[];let h;
  h=require('../src/service/business.cjs').openBusiness(path.join(dir,'workspace'),{isolated:true,changed:e=>{
    if(!e.requestId)return;
    setImmediate(()=>{if(e.type==='approval'){approvals.push(e.name);void h.dispatch('native.approval',{requestId:e.requestId,ok:true});}
      else if(e.type==='ui.command'){opened.push(e.input.url);void h.dispatch('workspace.reply',{requestId:e.requestId,ok:true});}
      else if(e.type==='native.command'){opened.push(e.name);void h.dispatch('native.approval',{requestId:e.requestId,ok:true,value:true});}});
  }});t.after(()=>{h.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:80});});await h.dispatch('workspace.publish',{activeTabId:'workbench',tabs:[]});
  const call=(name,input={})=>h.dispatch('tools.call',{name,input}),manifest={id:'link-action',name:'Fixture',schemaVersion:1,capabilities:['links.open'],commands:{open:[{tool:'links.open',input:{target:{$arg:'target'}}}]},contributes:{pages:[{id:'home',title:'入口',actions:[{id:'open',title:'查看'}]}]}};
  await call('plugins.propose',{manifest});assert(!opened.length);await assert.rejects(call('plugins.run',{id:manifest.id,action:'open'}));
  await call('plugins.enable',{id:manifest.id});assert(!opened.length);
  const run=()=>call('plugins.run',{id:manifest.id,action:'open',params:{target:'https://example.com/'}});assert.equal((await run()).result.opened,'browser');assert.deepEqual(opened,['https://example.com/']);
  await assert.rejects(h.dispatch('agent.tools.call',{name:'settings.opening.set',input:{web:'system'}}),{code:'denied'});
  await call('settings.opening.set',{web:'system'});assert.equal((await run()).result.opened,'system');assert(approvals.includes('links.open'));assert.equal(opened.at(-1),'links.systemWeb');
});
test('new and old UI attach to an API-compatible core without restarting it',async()=>{
  const {CoreManager,older}=require('../src/service/manager.cjs');assert(!older('0.1.0-alpha.10','0.1.0-alpha.8'));
  assert(older('0.1.0-alpha.12','0.1.0'));assert(!older('0.1.0','0.1.0-alpha.12'));assert(older('0.1.0','0.1.1'));
  for(const mode of ['legacy-health','idle','native-busy','newer']){
    let current=mode==='newer'?'0.1.0-alpha.10':undefined,launches=0,stops=0;
    const m=new CoreManager({expectedBuild:'0.1.0-alpha.8',launch:async()=>{launches++;current='0.1.0-alpha.8';},onAttach:async p=>p.call('workspace.publish'),connect:async({onClose})=>({
      call:async name=>{
        if(name==='health')return {api:1,instance:'fixture',build:current,nativeRunning:mode==='native-busy'?1:0};
        if(name==='stopIdle'){stops++;onClose();return {stopped:true};}
        if(name==='workspace.publish'||name==='service.status'&&mode==='legacy-health')throw new DeskError('unsupported');
        if(name==='service.status')return {core:'online'};
        if(name==='list')return ['history'];throw Error(name);
      },close:()=>onClose()
    })});await m.start();const st=await m.status();assert.equal(launches,0);assert.equal(stops,0);
    assert.equal(st.core,'online');assert.equal(st.updatePending,mode!=='newer');
    if(mode==='legacy-health')assert.equal(st.nativeRunning,0);
    assert.deepEqual(await m.call('list'),['history']);
    m.detach();
  }
});
test('an offline status check cannot steal a concurrent explicit start',async()=>{
  const {CoreManager}=require('../src/service/manager.cjs');let launches=0;
  const m=new CoreManager({launch:async()=>{launches++;},connect:async()=>{
    if(!launches)throw Object.assign(Error('absent'),{code:'ENOENT'});
    return {call:async()=>({api:1,instance:'fixture'}),close:()=>{}};
  }});
  const [status,start]=await Promise.all([m.status(),m.start()]);
  assert.equal(status.core,'offline');assert.equal(start.started,true);assert.equal(launches,1);m.detach();
});
test('truly incompatible protocol is reported without relaunching a live service',async()=>{
  const {CoreManager}=require('../src/service/manager.cjs');let launches=0;
  const m=new CoreManager({launch:async()=>{launches++;},connect:async()=>({
    call:async()=>({api:9,instance:'different-protocol'}),close:()=>{}
  })});
  await assert.rejects(m.start(),{code:'coreProtocol'});
  assert.equal((await m.status()).coreError,'coreProtocol');assert.equal(launches,0);m.detach();
});
async function until(f){for(let i=0;i<200;i++){if(f())return;await after(5);}assert(f());}
test('usage first paint returns before a slow trend; failures and retry never erase independent daily results; disk cache reused',async t=>{
  const store=new SessionStore(':memory:');t.after(()=>store.close());const lib={root:'source-a',init:async()=>{}},pending={},hits=[],notifications=[],rt={store};
  const bridge={verified:async()=>true,request:async r=>{const kind=r.includes('trend')?'trend':'daily';hits.push(kind);return new Promise(res=>{pending[kind]=res;});}};
  const u=new Usage(rt,lib,bridge,{budget:8,changed:x=>notifications.push(x)});const date='2026-10-01',first=await u.read({date});
  assert.equal(first.factory.reportState,'loading');assert.equal(first.factory.trendState,'loading');assert.equal(first.unit,'tokens');assert.equal(first.desktop.totalTurns,0);
  await u.read({date});assert.equal(hits.length,2);
  const vals={totalTokens:12000,inputTokens:10000,cachedInputTokens:1000,outputTokens:2000};
  pending.daily({code:200,value:{totals:vals,workers:Array.from({length:9},(_,i)=>({worker:'w'+i,source:'job',reported:vals}))}});
  await until(()=>notifications.length===1);const partial=await u.read({date});assert.equal(partial.factory.reportState,'ready');assert.equal(partial.factory.trendState,'loading');assert.equal(partial.factory.totals.total,12000);
  pending.trend({code:503,value:{}});await until(()=>notifications.length===2);
  const failed=await u.read({date});assert(failed.factory.available);assert.equal(failed.factory.trendState,'unavailable');assert.equal(failed.factory.workers.length,9);
  const p1=await u.workers({date,limit:4}),p2=await u.workers({date,limit:4,cursor:p1.next}),p3=await u.workers({date,limit:4,cursor:p2.next});
  const preview=(await u.read({date,workerLimit:4})).factory;assert.deepEqual(preview.workers,p1.items);assert.equal(preview.workersCount,9);assert.equal(preview.workersNext,p1.next);
  await assert.rejects(()=>u.read({date,workerLimit:0}),e=>e.code==='invalid');
  await assert.rejects(()=>u.workers({date,limit:4,cursor:'000000000000000000000000.4'}),e=>e.code==='conflict');
  assert.equal(new Set([...p1.items,...p2.items,...p3.items].map(x=>x.name)).size,9);assert.equal(p3.next,null);assert.equal(hits.length,2);
  u.close();const reboot=new Usage(rt,lib,bridge,{budget:3});const cached=await reboot.read({date});assert.equal(cached.factory.totals.total,12000);assert.equal(hits.filter(x=>x==='daily').length,1);
  pending.trend({code:200,value:{days:[]}});await after(1);lib.root='source-b';const scoped=await reboot.read({date});assert.equal(scoped.factory.workers.length,0);reboot.close();
});
