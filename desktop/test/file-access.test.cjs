'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');
const {Files,safeAbsolute,createFileAccessHost}=require('../src/workspace/files.cjs');
const {Links}=require('../src/workspace/links.cjs'),{previewKey}=require('../src/workspace/raster.cjs');
const {openBusiness}=require('../src/service/business.cjs'),{SessionStore}=require('../src/core/store.cjs'),{publicError,DeskError}=require('../src/core/errors.cjs');

const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZkF0AAAAASUVORK5CYII=','base64');

function makeSyntheticWinFs(tree={}){
  const W=path.win32,norm=p=>W.resolve(p).toLowerCase();
  const entries=new Map();
  function putDir(p,{real=p,symlink=false,acl=null}={}){
    entries.set(norm(p),{kind:'dir',path:W.resolve(p),real:W.resolve(real),symlink,acl});
  }
  function putFile(p,body='',{real=p,symlink=false,acl=null}={}){
    const buf=Buffer.isBuffer(body)?body:Buffer.from(String(body),'utf8');
    entries.set(norm(p),{kind:'file',path:W.resolve(p),real:W.resolve(real),symlink,acl,buf});
  }
  for(const [k,v] of Object.entries(tree)){
    if(v&&typeof v==='object'&&!Buffer.isBuffer(v)){
      if(v.kind==='dir')putDir(k,v);
      else putFile(k,v.body??'',v);
    }else putFile(k,v);
  }
  function get(p){
    const e=entries.get(norm(p));
    if(!e){const err=new Error('ENOENT: '+p);err.code='ENOENT';throw err;}
    if(e.acl){const err=new Error(e.acl+': '+p);err.code=e.acl;throw err;}
    return e;
  }
  function statObj(e,follow=true){
    return {
      size:e.kind==='file'?e.buf.length:0,
      isDirectory:()=>e.kind==='dir'&&(!e.symlink||follow),
      isFile:()=>e.kind==='file'&&(!e.symlink||follow),
      isSymbolicLink:()=>!follow&&Boolean(e.symlink),
      isSocket:()=>false
    };
  }
  return {
    putDir,putFile,
    async realpath(p){return get(p).real;},
    async lstat(p){return statObj(get(p),false);},
    async stat(p){const e=get(p);return statObj(e.real&&norm(e.real)!==norm(p)?get(e.real):e,true);},
    async opendir(p){
      const dir=get(p);if(dir.kind!=='dir'){const err=new Error('ENOTDIR');err.code='ENOTDIR';throw err;}
      const base=norm(dir.path),prefix=base.endsWith('\\')?base:base+'\\';
      const children=[];
      for(const [k,e] of entries.entries()){
        if(!k.startsWith(prefix))continue;
        const rest=e.path.slice(prefix.length);
        if(!rest||rest.includes('\\'))continue;
        children.push({
          name:rest,
          isDirectory:()=>e.kind==='dir'&&!e.symlink,
          isFile:()=>e.kind==='file'&&!e.symlink,
          isSymbolicLink:()=>Boolean(e.symlink)
        });
      }
      return children;
    },
    async open(p){
      const e=get(p);
      return {
        async stat(){return statObj(e,true);},
        async read(buf,offset,length,position){
          const slice=e.buf.subarray(position,position+length);
          slice.copy(buf,offset);
          return {bytesRead:slice.length};
        },
        async close(){}
      };
    }
  };
}

test('startup file-access gate: waits for calm-down after ready, asks once, never defaults to allow, remembers decline/allow, and suppresses in QA fixtures',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-file-access-gate-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let answer=false,prompts=0,scheduled=null,ready=true,suppressed=false;
  const files=new Files({dir});
  assert.deepEqual(files.fileAccess(),{mode:'ask'});

  const makeGate=f=>createFileAccessHost({
    getAccess:async()=>f.fileAccess(),
    setAccess:async ok=>f.setFileAccess(ok),
    prompt:async()=>{prompts++;return answer;},
    isReady:()=>ready,
    isSuppressed:()=>suppressed,
    delay:600,
    setTimer:(fn,ms)=>{scheduled={fn,ms};return {unref(){}};},
    clearTimer:()=>{scheduled=null;}
  });

  // QA / fixture suppression: never schedules or pops a real user dialog.
  suppressed=true;
  const qaGate=makeGate(files);
  assert.equal(qaGate.scheduleStartup(),false);
  assert.equal(scheduled,null);
  await assert.rejects(qaGate.configureFileAccess({action:'request'}),{code:'denied'});
  assert.equal(prompts,0);
  suppressed=false;

  // Startup schedules once after window ready, does not prompt before calm-down timer fires.
  const gate1=makeGate(files);
  assert.equal(gate1.scheduleStartup(),true);
  assert.equal(gate1.scheduleStartup(),false,'duplicate schedule is ignored');
  assert.equal(prompts,0);
  assert.equal(scheduled.ms,600);

  // Non-boolean truthy return never defaults to allow; user cancel/decline persists 'declined'.
  answer='truthy-not-true';
  await scheduled.fn();
  assert.equal(prompts,1);
  assert.deepEqual(await gate1.fileAccess(),{mode:'declined'});

  // Reopening profile remembers 'declined' and never nags on startup again.
  const files2=new Files({dir});
  assert.deepEqual(files2.fileAccess(),{mode:'declined'});
  const gate2=makeGate(files2);
  assert.equal(gate2.scheduleStartup(),true);
  await scheduled.fn();
  assert.equal(prompts,1,'declined profile is not prompted again on startup');

  // Explicit re-application via configureFileAccess({action:'request'}) can grant access and persist 'allowed'.
  answer=true;
  assert.deepEqual(await gate2.configureFileAccess({action:'request'}),{mode:'allowed'});
  assert.equal(prompts,2);
  assert.deepEqual(await gate2.configureFileAccess({action:'request'}),{mode:'allowed'});
  assert.equal(prompts,2,'already allowed does not re-prompt');

  const files3=new Files({dir});
  assert.deepEqual(files3.fileAccess(),{mode:'allowed'});

  // Revoke switches back to 'declined', persists, and does not nag on next startup.
  const gate3=makeGate(files3);
  assert.deepEqual(await gate3.configureFileAccess({action:'revoke'}),{mode:'declined'});
  const files4=new Files({dir});
  assert.deepEqual(files4.fileAccess(),{mode:'declined'});
  const gate4=makeGate(files4);
  gate4.scheduleStartup();
  await scheduled.fn();
  assert.equal(prompts,2);

  await assert.rejects(gate4.configureFileAccess({action:'allow'}),{code:'invalid'});
  await assert.rejects(gate4.configureFileAccess({action:'request',allowed:true}),{code:'invalid'});
  await assert.rejects(gate4.fileAccess({extra:true}),{code:'invalid'});
});

test('Windows root & path validation without enumerating real disks: fixed drives, ACL errors, protected locations, UNC/network/reparse rejection',async()=>{
  const env={SystemRoot:'C:\\Windows',APPDATA:'C:\\Users\\alice\\AppData\\Roaming',LOCALAPPDATA:'C:\\Users\\alice\\AppData\\Local'};
  const homedir='C:\\Users\\alice';
  const vfs=makeSyntheticWinFs({
    'C:\\':{kind:'dir'},
    'C:\\Users':{kind:'dir'},
    'C:\\Users\\alice':{kind:'dir'},
    'C:\\Users\\alice\\Desktop':{kind:'dir'},
    'C:\\Users\\alice\\Desktop\\note.md':'# 桌面笔记',
    'C:\\Users\\alice\\AppData':{kind:'dir'},
    'C:\\Users\\alice\\AppData\\Roaming':{kind:'dir'},
    'C:\\Users\\alice\\AppData\\Local':{kind:'dir'},
    'C:\\Users\\alice\\.ssh':{kind:'dir'},
    'C:\\Users\\alice\\id_rsa':'PRIVATE',
    'C:\\Windows':{kind:'dir'},
    'C:\\Windows\\System32':{kind:'dir'},
    'C:\\$Recycle.Bin':{kind:'dir'},
    'C:\\System Volume Information':{kind:'dir'},
    'C:\\pagefile.sys':'swap',
    'C:\\Documents and Settings':{kind:'dir',real:'C:\\Users',symlink:true},
    'C:\\LockedByAcl':{kind:'dir',acl:'EACCES'},
    'C:\\Users\\alice\\Desktop\\locked.txt':{kind:'file',body:'secret',acl:'EPERM'},
    'D:\\':{kind:'dir'},
    'D:\\readme.txt':'D盘根目录说明',
    'D:\\Work':{kind:'dir'},
    'D:\\Work\\plan.txt':'工作计划',
    'D:\\JunctionDir':{kind:'dir',real:'D:\\TargetDir',symlink:true},
    'D:\\MappedEscape':{kind:'dir',real:'\\\\server\\share\\folder'},
    'Z:\\':{kind:'dir'}
  });
  const driveCalls=[];
  const files=new Files({
    fs:vfs,platform:'win32',homedir,env,
    driveType:root=>{driveCalls.push(root.toUpperCase());return root.toUpperCase()==='Z:\\'?'remote':'fixed';}
  });

  // Before broad fileAccess is allowed, selecting drive roots or homedir fails with descriptive Windows/protected message.
  for(const p of ['C:\\','D:\\','C:\\Users','C:\\Users\\alice']){
    await assert.rejects(files.grant(p),err=>{
      const pub=publicError(err);
      assert.equal(pub.code,'denied');
      assert.match(pub.message,/Windows/);
      assert.match(pub.message,/权限|受保护/);
      assert(!pub.message.includes('无权访问桌面服务'));
      assert(!pub.message.includes('暂时不可用'));
      return true;
    });
  }
  // Narrow normal subfolder works even before broad access is allowed.
  const narrow=await files.grant('D:\\Work');
  assert.equal(narrow.label,'Work');
  assert.equal(files.isBroad(narrow.rootId),false);

  // Enable broad file access for operator.
  await files.configureFileAccess({action:'request'},{confirm:async()=>true});
  assert.deepEqual(files.fileAccess(),{mode:'allowed'});

  // Drive roots C:\ and D:\ and homedir can now be granted directly without scanning all drives.
  driveCalls.length=0;
  const cRoot=await files.grant('C:\\');
  const dRoot=await files.grant('D:\\');
  const homeRoot=await files.grant('C:\\Users\\alice');
  assert.equal(cRoot.label,'C:');
  assert.equal(dRoot.label,'D:');
  assert.equal(homeRoot.label,'alice');
  assert(files.isBroad(cRoot.rootId));
  assert(files.isBroad(dRoot.rootId));
  assert(files.isBroad(homeRoot.rootId));
  assert.deepEqual(driveCalls,['C:\\','D:\\','C:\\']);

  // Listing C:\ filters $Recycle.Bin, System Volume Information, pagefile.sys, junctions; does not scan recursively.
  const cList=await files.list({rootId:cRoot.rootId,path:''});
  const cNames=cList.entries.map(e=>e.name);
  assert(cNames.includes('Users'));
  assert(!cNames.includes('$Recycle.Bin'));
  assert(!cNames.includes('System Volume Information'));
  assert(!cNames.includes('pagefile.sys'));
  assert(!cNames.includes('Documents and Settings'));

  // Operator can read files at drive root D:\ and inside C:\Users\alice\Desktop.
  assert.equal((await files.read({rootId:dRoot.rootId,path:'readme.txt'})).text,'D盘根目录说明');
  assert.equal((await files.describe({rootId:dRoot.rootId,path:''})).label,'D:');
  assert.equal((await files.read({rootId:cRoot.rootId,path:'Users/alice/Desktop/note.md'})).text,'# 桌面笔记');

  // A user with local read access may inspect hidden folders, application data
  // and system files they can already read in Explorer. No root is shared with agents/plugins.
  for(const folder of ['C:\\Windows','C:\\Windows\\System32','C:\\Users\\alice\\AppData','C:\\Users\\alice\\AppData\\Roaming','C:\\Users\\alice\\AppData\\Local','C:\\Users\\alice\\.ssh']){
    const g=await files.grant(folder);
    assert(files.isBroad(g.rootId),folder);
    assert(Array.isArray((await files.list({rootId:g.rootId,path:''},'ui')).entries));
    for(const actor of ['agent','plugin'])await assert.rejects(files.list({rootId:g.rootId,path:''},actor),{code:'denied'});
  }
  // Reparse points, UNC, network drives, OS-managed devices/files and Windows ACLs remain enforced.
  for(const badRoot of [
    '\\\\server\\share','\\\\server\\share\\folder','//server/share','\\\\?\\C:\\','\\\\.\\C:\\',
    'C:','C:relative','\\Windows','/Users','C:\\\\Users','Z:\\',
    'C:\\$Recycle.Bin','C:\\System Volume Information',
    'C:\\Documents and Settings','D:\\JunctionDir','D:\\MappedEscape','C:\\LockedByAcl'
  ]){
    await assert.rejects(files.grant(badRoot),{code:'denied'});
  }
  for(const badSub of ['$Recycle.Bin','System Volume Information','Documents and Settings','LockedByAcl','Users/alice/Desktop/locked.txt']){
    await assert.rejects(files.list({rootId:cRoot.rootId,path:badSub}).catch(e=>files.read({rootId:cRoot.rootId,path:badSub})),err=>{
      const pub=publicError(err);
      assert.equal(pub.code,'denied');
      assert(!pub.message.includes('暂时不可用'));
      return true;
    });
  }
});

test('an operator can open removable media, but a file handle does not survive a remapped/network drive or become a plugin grant',async()=>{
  const fs=makeSyntheticWinFs({'R:\\':{kind:'dir'},'R:\\Project':{kind:'dir'},'R:\\Project\\demo.txt':'demo'});
  let kind='removable',reads=0;const original=fs.realpath.bind(fs);
  fs.realpath=async p=>{reads++;return original(p);};
  const files=new Files({fs,mode:'allowed',platform:'win32',driveType:()=>kind});
  const ref=await files.grantTarget('R:\\Project\\demo.txt','ui');
  assert(files.isBroad(ref.rootId));assert.equal((await files.read(ref,'ui')).text,'demo');
  await assert.rejects(files.read(ref,'plugin:demo'),{code:'denied'});
  kind='remote';reads=0;
  await assert.rejects(files.read(ref,'ui'),{code:'denied'});
  await assert.rejects(files.grantTarget('R:\\Project\\demo.txt','ui'),{code:'denied'});
  await assert.rejects(files.grant('R:\\Project'),{code:'denied'});
  assert.equal(reads,0);
});
test('operator-only isolation: broad drive grants never transfer to agents, plugins, files.choose, links.open or rootId reuse; revoke preserves narrow grants',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-operator-isolation-'));
  const env={SystemRoot:'C:\\Windows',APPDATA:'C:\\Users\\alice\\AppData\\Roaming',LOCALAPPDATA:'C:\\Users\\alice\\AppData\\Local'};
  const homedir='C:\\Users\\alice';
  const vfs=makeSyntheticWinFs({
    'D:\\':{kind:'dir'},
    'D:\\root-notes.md':'# 顶层文档',
    'D:\\chart.png':pixel,
    'D:\\Project':{kind:'dir'},
    'D:\\Project\\public.md':'# 项目文档',
    'D:\\Project\\logo.png':pixel
  });

  let choosePath='D:\\',approveTools=true;
  const uiCommands=[],approvals=[];
  let host;
  host=openBusiness(path.join(tmp,'workspace-v1'),{
    isolated:true,
    confirmFileAccess:async()=>true,
    fileAccessOptions:{fs:vfs,platform:'win32',homedir,env,driveType:()=>'fixed'},
    changed:e=>{
      if(!e.requestId)return;
      setImmediate(()=>{
        if(e.type==='approval'){
          approvals.push(e);
          void host.dispatch('native.approval',{requestId:e.requestId,ok:approveTools});
        }else if(e.type==='ui.command'){
          uiCommands.push(e);
          void host.dispatch('workspace.reply',{requestId:e.requestId,ok:true});
        }else if(e.type==='native.command'){
          if(e.name==='files.choose'){
            void (async()=>{
              if(!choosePath)return host.dispatch('native.approval',{requestId:e.requestId,ok:true,value:null});
              const isOp=!e.input?.actor||e.input.actor==='ui';
              const g=await host.dispatch('files.grant',isOp?choosePath:{path:choosePath,actor:'tool',allowBroad:false});
              return host.dispatch('native.approval',{requestId:e.requestId,ok:true,value:g});
            })().catch(err=>host.dispatch('native.approval',{requestId:e.requestId,ok:false,errorCode:publicError(err).code}));
          }else{
            void host.dispatch('native.approval',{requestId:e.requestId,ok:true,value:true});
          }
        }
      });
    }
  });
  t.after(()=>{host.close();fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5});});
  await host.dispatch('workspace.publish',{activeTabId:'workbench',tabs:[{id:'workbench',kind:'workbench',title:'工作台'}]});

  const uiCall=(name,input={})=>host.dispatch('tools.call',{name,input});
  const agentCall=(name,input={})=>host.dispatch('agent.tools.call',{name,input});

  // Grant both a narrow folder and (after allowing) a broad drive root as operator.
  const narrowGrant=await host.dispatch('files.grant','D:\\Project');
  assert.deepEqual(await host.dispatch('workspace.fileAccess'),{mode:'ask'});
  await assert.rejects(host.dispatch('files.grant','D:\\'),{code:'denied'});
  assert.deepEqual(await host.dispatch('workspace.configureFileAccess',{action:'request'}),{mode:'allowed'});
  const broadGrant=await host.dispatch('files.grant','D:\\');

  // Operator UI can list, read, preview and scope both broad and narrow roots.
  assert.equal((await uiCall('files.read',{rootId:broadGrant.rootId,path:'root-notes.md'})).text,'# 顶层文档');
  const broadPreview=await uiCall('files.preview',{rootId:broadGrant.rootId,path:'chart.png'});
  const narrowPreview=await uiCall('files.preview',{rootId:narrowGrant.rootId,path:'logo.png'});
  const broadImgKey=previewKey(broadPreview.url,'GET'),narrowImgKey=previewKey(narrowPreview.url,'GET');
  assert(await host.dispatch('files.image',broadImgKey));
  assert(await host.dispatch('files.image',narrowImgKey));
  assert.deepEqual(await uiCall('files.scope',{rootId:broadGrant.rootId}),{valid:true});
  assert.deepEqual(await uiCall('files.scope',{rootId:narrowGrant.rootId}),{valid:true});

  // Agent cannot reuse operator's broad rootId for list/read/preview/scope/links.open, nor pick a drive root via files.choose.
  for(const tool of ['files.list','files.read','files.preview']){
    await assert.rejects(agentCall(tool,{rootId:broadGrant.rootId,path:tool==='files.list'?'':'root-notes.md'}),{code:'denied'});
  }
  await assert.rejects(agentCall('files.scope',{rootId:broadGrant.rootId}),{code:'denied'});
  await assert.rejects(agentCall('links.open',{target:'./root-notes.md',rootId:broadGrant.rootId,basePath:''}),{code:'denied'});
  await assert.rejects(agentCall('links.open',{target:'D:\\'}),{code:'denied'});
  choosePath='D:\\';
  await assert.rejects(agentCall('files.choose',{}),{code:'denied'});

  // Agent calling links.open on a file inside D:\ does NOT inherit operator's broad D:\ scope; it requires approval and gets a single-file grant only.
  const approvalsBefore=approvals.filter(a=>a.name==='links.open').length;
  await agentCall('links.open',{target:'D:\\root-notes.md'});
  assert.equal(approvals.filter(a=>a.name==='links.open').length,approvalsBefore+1,'agent link open must still prompt user approval');
  const revealed=uiCommands.at(-1);
  assert.equal(revealed.name,'files.reveal');
  assert.notEqual(revealed.input.rootId,broadGrant.rootId);
  assert.equal(revealed.input.singleFile,true);
  await assert.rejects(agentCall('files.read',{rootId:revealed.input.rootId,path:'chart.png'}),{code:'denied'});

  // An enabled plugin (even when invoked by UI!) cannot reuse operator's broad rootId or pick a drive root.
  const manifest={
    schemaVersion:1,id:'file-helper',name:'文件助手',capabilities:['files.read','links.open'],
    commands:{
      read:[{tool:'files.read',input:{rootId:{$arg:'rootId'},path:{$arg:'path'}}}],
      choose:[{tool:'files.choose',input:{}}],
      'link-rel':[{tool:'links.open',input:{target:{$arg:'target'},rootId:{$arg:'rootId'},basePath:''}}],
      'link-abs':[{tool:'links.open',input:{target:{$arg:'target'}}}]
    },
    contributes:{pages:[{id:'home',title:'助手',actions:[{id:'read',title:'读'},{id:'choose',title:'选'},{id:'link-rel',title:'相对链接'},{id:'link-abs',title:'绝对链接'}]}]}
  };
  await uiCall('plugins.propose',{manifest});
  await uiCall('plugins.enable',{id:manifest.id});
  await assert.rejects(uiCall('plugins.run',{id:manifest.id,action:'read',params:{rootId:broadGrant.rootId,path:'root-notes.md'}}),{code:'denied'});
  await assert.rejects(uiCall('plugins.run',{id:manifest.id,action:'link-rel',params:{rootId:broadGrant.rootId,target:'root-notes.md'}}),{code:'denied'});
  await assert.rejects(uiCall('plugins.run',{id:manifest.id,action:'link-abs',params:{target:'D:\\'}}),{code:'denied'});
  choosePath='D:\\';
  await assert.rejects(uiCall('plugins.run',{id:manifest.id,action:'choose'}),{code:'denied'});
  // Plugin CAN still read the narrow folder grant.
  assert.equal((await uiCall('plugins.run',{id:manifest.id,action:'read',params:{rootId:narrowGrant.rootId,path:'public.md'}})).result.text,'# 项目文档');

  // Operator links.open with broad root works in tab mode, while system destination still requires approval and blocks scripts/executables.
  assert.deepEqual(await uiCall('links.open',{target:'./root-notes.md',rootId:broadGrant.rootId,basePath:''}),{opened:'files'});
  const sysApprovalsBefore=approvals.filter(a=>a.name==='links.open').length;
  assert.deepEqual(await uiCall('links.open',{target:'./root-notes.md',rootId:broadGrant.rootId,basePath:'',destination:'system'}),{opened:'system'});
  assert.equal(approvals.filter(a=>a.name==='links.open').length,sysApprovalsBefore,'operator-selected system destination uses remembered consent');
  vfs.putFile('D:\\run.js','alert(1)');
  await assert.rejects(uiCall('links.open',{target:'./run.js',rootId:broadGrant.rootId,basePath:'',destination:'system'}),{code:'nativeFileUnsupported'});

  // User cancelling folder picker creates no tab and emits no ui.command.
  choosePath=null;
  const cmdCount=uiCommands.length;
  await assert.rejects(uiCall('links.open',{target:'./public.md'}),{code:'cancelled'});
  assert.equal(uiCommands.length,cmdCount,'cancelling folder selection creates no tab');

  // Revoking broad file access removes broad reads, broad image tokens, and broad scope, while keeping narrow folder access and narrow images intact.
  assert.deepEqual(await host.dispatch('workspace.configureFileAccess',{action:'revoke'}),{mode:'declined'});
  assert.deepEqual(await uiCall('files.scope',{rootId:broadGrant.rootId}),{valid:false});
  await assert.rejects(uiCall('files.read',{rootId:broadGrant.rootId,path:'root-notes.md'}),{code:'folderGrantExpired'});
  assert.equal(await host.dispatch('files.image',broadImgKey),null);

  assert.deepEqual(await uiCall('files.scope',{rootId:narrowGrant.rootId}),{valid:true});
  assert.equal((await uiCall('files.read',{rootId:narrowGrant.rootId,path:'public.md'})).text,'# 项目文档');
  assert(await host.dispatch('files.image',narrowImgKey));
  // Even after revoke, agent/plugin attempting to probe the old broad rootId gets denied.
  await assert.rejects(agentCall('files.scope',{rootId:broadGrant.rootId}),{code:'denied'});
});
