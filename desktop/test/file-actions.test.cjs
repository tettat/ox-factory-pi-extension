'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {openBusiness}=require('../src/service/business.cjs'),{pathToFileURL}=require('node:url');
const demo=require('../examples/file-reader/plugin.json'),pause=n=>new Promise(r=>setTimeout(r,n));
async function fixture(t,{scan}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-file-plugin-')),folder=fs.mkdtempSync(path.join(__dirname,'public-read-fixture-'));
  const input=[],approvals=[],native=[];let h,agree=true;
  const rows=[{id:'codex',name:'Codex'},{id:'claude',name:'Claude'}].map(p=>({...p,found:true,file:'synthetic',adapter:'chat'}));
  function start(){h=openBusiness(path.join(dir,'workspace-v1'),{isolated:true,fileAccessOptions:{driveType:()=>true},runtimeOptions:{scan:scan|| (async()=>rows),check:async()=>({}),
    run:async({onBind,row,model,text})=>{input.push({id:row.id,model,text});onBind(randomUUID());return '合成答复';}},
    changed:e=>{if(e.type==='approval'){approvals.push(e);setImmediate(()=>h.dispatch('native.approval',{requestId:e.requestId,ok:agree}));}
      if(e.type==='native.command'){native.push(e);setImmediate(()=>h.dispatch('native.approval',{requestId:e.requestId,ok:true,value:true}));}
      if(e.type==='ui.command'){native.push(e);setImmediate(()=>h.dispatch('workspace.reply',{requestId:e.requestId,ok:true}));}}});}
  start();
  const call=(name,input={},source='ui')=>h.dispatch(source==='ui'?'tools.call':'agent.tools.call',{name,input});
  const page=async(active='files')=>h.dispatch('workspace.publish',{activeTabId:active,tabs:[{kind:'files',id:'files',title:'文件'},{kind:'usage',id:'usage',title:'用量'}]});
  await page();fs.writeFileSync(path.join(folder,'a.md'),'正文标记\n'+('甲'.repeat(13000))+'不应出现在模型输入');fs.writeFileSync(path.join(folder,'b.txt'),'另一个文件');
  // An operator click using a remembered permission: no narrow plugin folder grant.
  await h.dispatch('native.fileAccess',{allowed:true});
  const preview=async(name='a.md')=>{await call('links.open',{target:pathToFileURL(path.join(folder,name)).href});
    const loc=native.filter(e=>e.name==='files.reveal').at(-1).input;
    const ref={rootId:loc.rootId,path:loc.path};return {ref,v:await call('files.preview',ref)};};
  const proposal=()=>call('plugins.propose',{manifest:demo}),enable=()=>call('plugins.enable',{id:demo.id});
  const launch=(ctx,op=randomUUID(),source='ui')=>call('plugins.runFileAction',{id:demo.id,action:'summarize',contextId:ctx,operationId:op},source);
  t.after(()=>{h.close();for(const f of [dir,folder])fs.rmSync(f,{recursive:true,force:true,maxRetries:5});});
  return {call,page,folder,preview,proposal,enable,launch,input,approvals,native,allow:v=>{agree=v;},restart:async()=>{h.close();start();await page();},get h(){return h;}};
}
test('optional file plugin: approve once, pick a provider, preview sends nothing; action sends just clicked excerpt exactly once',async t=>{
  const k=await fixture(t),id=demo.id;
  assert.deepEqual((await k.call('plugins.list')).plugins,[],'no mandatory example plugins');
  const catalog=(await k.h.dispatch('tools.list')).tools.map(t=>t.name);assert(catalog.includes('providers.list')&&catalog.includes('connectors.list'));
  assert.equal((await k.proposal()).enabled,false);
  const {ref,v}=await k.preview();assert(v.contextId);assert.equal(k.input.length,0);
  await assert.rejects(k.launch(v.contextId),{code:'denied'});k.allow(false);await assert.rejects(k.enable(),{code:'denied'});
  k.allow(true);await k.enable();assert.match(k.approvals.at(-1).input.detail,/AI/);
  const choice={providerId:'claude',model:'fixture-model'};assert.deepEqual((await k.call('plugins.settings.set',{id,key:'assistant',value:choice})).values.assistant,choice);
  const op=randomUUID();await assert.rejects(k.launch(v.contextId,op,'agent'),{code:'denied'});
  await assert.rejects(k.call('plugins.run',{id,action:'summarize',params:{contextId:v.contextId}}),{code:'denied'});
  await assert.rejects(k.call('files.askAI',{instruction:'不可访问'}),{code:'denied'});
  const [a,b]=await Promise.all([k.launch(v.contextId,op),k.launch(v.contextId,op)]);assert.deepEqual(a,b);assert.equal(a.truncated,true);
  await k.launch(v.contextId,op);for(let i=0;i<40&&!k.input.length;i++)await pause(10);
  assert.equal(k.input.length,1);assert.equal(k.input[0].id,choice.providerId);assert.equal(k.input[0].model,choice.model);
  assert.match(k.input[0].text,/正文标记/);assert(!k.input[0].text.includes('不应出现在模型输入'));assert(!k.input[0].text.includes(k.folder));assert(!k.input[0].text.includes(ref.rootId));
  assert.deepEqual(k.approvals.map(x=>x.name),['plugins.enable','plugins.enable']);
  const r=await k.call('plugins.fileResult',{id,operationId:op});assert.equal(r.answer,'合成答复');assert.equal(r.state,'completed');
  await assert.rejects(k.call('plugins.fileResult',{id,operationId:op},'agent'),{code:'denied'});
  await assert.rejects(k.call('plugins.fileResult',{id:'model-shelf',operationId:op}),{code:'notFound'});
  await k.restart();assert.deepEqual((await k.call('plugins.settings.get',{id})).values.assistant,choice);
  assert.equal((await k.call('plugins.fileResult',{id,operationId:op})).sessionId,r.sessionId);
  await assert.rejects(k.launch(v.contextId),{code:'fileContextExpired'});assert.equal(k.input.length,1);
});
test('current-file context checks changed text, selection, view, grants, invalid settings and disabled plugin',async t=>{
  const k=await fixture(t),id=demo.id;await k.proposal();await k.enable();const a=await k.preview();
  await assert.rejects(k.call('plugins.settings.set',{id,key:'assistant',value:{providerId:'claude'}},'agent'),{code:'denied'});
  await assert.rejects(k.call('plugins.settings.set',{id,key:'bogus',value:null}),{code:'invalid'});
  await assert.rejects(k.call('plugins.settings.set',{id,key:'assistant',value:{providerId:'unknown'}}),{code:'invalid'});
  await k.page('usage');await assert.rejects(k.launch(a.v.contextId),{code:'fileContextExpired'});await k.page();
  fs.appendFileSync(path.join(k.folder,'a.md'),'修改');await assert.rejects(k.launch(a.v.contextId),{code:'fileContextExpired'});
  const b=await k.preview('b.txt');await assert.rejects(k.launch(a.v.contextId),{code:'fileContextExpired'});
  await k.h.dispatch('workspace.configureFileAccess',{action:'revoke'});await assert.rejects(k.launch(b.v.contextId),{code:'fileContextExpired'});
  await k.call('plugins.disable',{id});await assert.rejects(k.launch(b.v.contextId),{code:'denied'});assert.equal(k.input.length,0);
});
test('changed executable surface is not auto-enabled; simple file commands receive metadata only',async t=>{
  const k=await fixture(t);const old=await k.proposal();await k.enable();const m=structuredClone(demo);m.contributes.fileActions[0].title='另一种操作';
  const replaced=await k.call('plugins.propose',{expectedRevision:old.revision,manifest:m});assert.equal(replaced.enabled,false);
  const bad=structuredClone(demo);bad.id='bad';bad.capabilities=['files.selectedText'];
  await assert.rejects(k.call('plugins.propose',{manifest:bad}),{code:'denied'});
  const meta={schemaVersion:1,id:'file-nav',name:'文件入口',capabilities:['ui.control'],commands:{open:[{tool:'ui.tab.open',input:{kind:'usage'}}]},
    contributes:{fileActions:[{id:'open',title:'查看用量',for:'text'}]}};
  await k.call('plugins.propose',{manifest:meta});await k.call('plugins.enable',{id:meta.id});const {v}=await k.preview();
  const out=await k.call('plugins.runFileAction',{id:meta.id,action:'open',contextId:v.contextId,operationId:randomUUID()});
  assert.deepEqual(out.result,{applied:true});assert.equal(k.input.length,0);
});
test('native location: only operator may open selected scope; never accept caller commands or ungranted paths',async t=>{
  const k=await fixture(t),a=await k.preview();
  for(const where of ['folder','terminal']){const r=await k.call('files.openLocation',{...a.ref,where});assert.deepEqual(r,{opened:where});
    const n=k.native.at(-1);assert.equal(n.name,'files.location');assert.equal(n.input.target,path.join(k.folder,'a.md'));}
  await assert.rejects(k.call('files.openLocation',{...a.ref,where:'terminal'},'agent'),{code:'denied'});
  await assert.rejects(k.call('files.openLocation',{...a.ref,where:'terminal',command:'x'}),{code:'invalid'});
  await assert.rejects(k.call('files.openLocation',{...a.ref,where:'folder',path:'../a.md'}),{code:'denied'});
  const {openLocation}=require('../src/workspace/location.cjs');let opened,selected,terminal;
  // No actual terminal or Explorer launch: validate EXACT executable, static startup script and separate working directory.
  const fakeDir='C:\\Public\\中文 & (文档)',fakeFile=fakeDir+'\\note.txt';
  const opts={platform:'win32',systemRoot:'C:\\Windows',shell:{showItemInFolder:s=>{selected=s;},openPath:async d=>{opened=d;return '';}},
    verify:async p=>({isDirectory:()=>p===fakeDir,isFile:()=>p===fakeFile}),
    launch:(exe,args,options,done)=>{terminal={exe,args,options};done(null);}};
  await openLocation({target:fakeDir,where:'folder'},opts);assert.equal(opened,fakeDir);
  await openLocation({target:fakeFile,where:'folder'},opts);assert.equal(selected,fakeFile);
  await openLocation({target:fakeFile,where:'terminal'},opts);assert.equal(terminal.options.cwd,fakeDir);assert.equal(terminal.options.shell,false);
  assert.match(terminal.exe,/^C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe$/);
  assert(!terminal.args.join(' ').includes(fakeDir));assert(terminal.args.at(-1).includes('-NoProfile'));
});
