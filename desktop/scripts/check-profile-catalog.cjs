'use strict';
// Windows Electron acceptance against an actual legacy ASAR and the candidate
// shell. Both use one synthetic operator home and a private, test-only pipe.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const transfer=process.argv.includes('--transfer');
const {randomUUID}=require('node:crypto');
if(!process.versions.electron){
  const [legacy,candidate]=process.argv.slice(2).map(x=>path.resolve(x));
  if(!legacy||!candidate)throw Error('Usage: node check-profile-catalog.cjs <legacy ASAR> <candidate ASAR or source>');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-core-check-')),home=path.join(tmp,'operator');
  fs.mkdirSync(home);
  try{
    const env={...process.env,USERPROFILE:home,HOME:home,APPDATA:tmp,LOCALAPPDATA:tmp,OX_CODEX_ISOLATED_HOME:path.join(home,'.ox-factory-codex')};
    delete env.ELECTRON_RUN_AS_NODE;
    env.OX_FACTORY_MAIN_SESSION_FILE=path.join(tmp,'.pi','service','main.jsonl');
    const r=require('node:child_process').spawnSync(require('electron'),[__filename,tmp,home,legacy,candidate,...(transfer?['--transfer']:[])],{env,cwd:tmp,stdio:'inherit',windowsHide:true,timeout:60000});
    if(r.error)throw r.error;process.exitCode=r.status??1;
  }finally{if(path.dirname(tmp)===path.resolve(os.tmpdir())&&/^ox-core-check-[a-z0-9]+$/i.test(path.basename(tmp)))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:200});}
}else{
  const {app}=require('electron'),[tmp,home,legacy,candidate]=process.argv.slice(2);
  assert(/^ox-core-check-[a-z0-9]+$/i.test(path.basename(tmp)));assert.equal(home,path.join(tmp,'operator'));assert.equal(fs.realpathSync(os.homedir()),fs.realpathSync(home));assert.equal(process.env.APPDATA,tmp);
  app.setPath('appData',tmp);
  const load=(base,file)=>require(path.join(base,file)),oldBuild=load(legacy,'package.json').version;
  assert(/^0\.1\.30-accounts\.[1-8]$/.test(oldBuild));
  fs.mkdirSync(process.env.OX_CODEX_ISOLATED_HOME);
  const a=load(candidate,'src/core/codex-accounts.cjs').codexAccounts();a.create('second','第二账号');
  const orphan=path.join(home,'.ox-factory-codex-accounts','factory-probe');fs.mkdirSync(orphan);
  const profile=path.join(tmp,'OxFactoryDesktopPreview');fs.mkdirSync(profile);
  const ch=load(legacy,'src/service/channel.cjs'),key=ch.keyFor(profile,load(legacy,'src/service/profile-key.cjs'));
  let server,mutations=0,listFailures=0,writeFailures=0;
  const turns=[],runtimeOptions={scan:async()=>[]};
  if(transfer){
    assert(/^0\.1\.30-accounts\.[3-8]$/.test(oldBuild));
    // Use a deterministic CLI and identity probe in this scratch Electron
    // instance only; exercise the real preload, pipe, transactions and runtime.
    runtimeOptions.scan=async()=>[{id:'codex',found:true,file:'synthetic'}];
    runtimeOptions.identifyAccount=async(_row,p)=>({state:'available',key:(p.id==='second'?'2':'1').repeat(64)});
    runtimeOptions.check=async()=>{};
    runtimeOptions.run=async input=>{
      turns.push({account:input.row.account?.id,text:input.text,old:input.nativeId});
      input.onBind(input.nativeId||randomUUID());return 'SCRATCH-REPLY';
    };
    load(candidate,'src/core/providers.cjs').discover=runtimeOptions.scan;
    load(candidate,'src/core/codex-identity.cjs').identity=runtimeOptions.identifyAccount;
  }
  const host=load(legacy,'src/service/business.cjs').openBusiness(path.join(profile,'workspace-v1'),{isolated:true,runtimeOptions,changed:x=>server?.notify(x)});
  async function checkTransfer(win){
    const {id}=await host.dispatch('create',{providerId:'codex',title:'fixture',codexAccount:'default'});
    const send=async text=>{
      await host.dispatch('send',{sessionId:id,operationId:randomUUID(),text});
      for(let i=0;i<150;i++){
        const detail=await host.dispatch('get',{id});
        if(detail.turns.at(-1)?.state!=='running'){assert.equal(detail.turns.at(-1)?.state,'completed');return detail;}
        await new Promise(r=>setTimeout(r,10));
      }
      throw Error('Timed out waiting for fixture turn');
    };
    await send('fixture-prior');
    const result=await win.webContents.executeJavaScript(`(async()=>{
      const p=window.oxDesktop.accounts,t={kind:'session',id:${JSON.stringify(id)}};
      const b=await p.binding(t);
      if(!b.ok)return b;
      const r=await p.switch({...t,accountId:'second',expected:b.value.expected});
      if(!r.ok)return r;
      const reloaded=await p.binding(t);
      return [b.value.accountId,r.value.accountId,reloaded.value.accountId];
    })()`);
    assert.deepEqual(result,['default','second','second']);assert.equal(turns.length,1);
    const next=await send('fixture-next');
    assert.equal(next.turns.length,2);assert.equal(turns.length,2);assert.equal(turns[1].account,'second');
    assert.equal(turns[1].old,null);assert.match(turns[1].text,/fixture-prior/);assert.match(turns[1].text,/SCRATCH-REPLY/);assert.match(turns[1].text,/fixture-next$/);
    // Check that the ASAR can load the shipped ESM worker registry, not a
    // module from a developer's local factory source tree.
    const root=path.join(tmp,'.pi','workers'),fake=path.join(tmp,'fixture-employee'),name='测试';
    for(const sub of [path.join(root,'jobs'),path.join(tmp,'.pi','service'),fake])fs.mkdirSync(sub,{recursive:true});
    assert.equal(process.env.OX_FACTORY_MAIN_SESSION_FILE,path.join(tmp,'.pi','service','main.jsonl'));
    fs.writeFileSync(process.env.OX_FACTORY_MAIN_SESSION_FILE,JSON.stringify({type:'custom',customType:'ox-worker-hire',data:{id:name,workerId:name,backend:'codex',model:'demo',codexServerUrl:'ws://127.0.0.1:49150',codexThreadId:randomUUID()}})+'\n');
    fs.writeFileSync(path.join(fake,'factory-source.json'),JSON.stringify({root}));
    const {digest,norm}=load(candidate,'src/core/library.cjs');
    const emp=await load(candidate,'src/service/employee-account-transfer.cjs').employeeAction({
      dir:fake,accounts:a,direct:{route:async()=>({version:2,workersDir:root}),matchesWorker:()=>true,request:async()=>({code:200,value:{worker:name,backend:'codex',version:2,model:'demo',canSend:true,codexBound:true}})}
    },{kind:'employee',id:digest(digest(norm(root))+'\0'+name)},false);
    assert.equal(emp.accountId,'factory');assert(emp.items.some(v=>v.id==='second'));
    const fleet=await win.webContents.executeJavaScript(`(async()=>{
      const {accounts:p,sessions}=window.oxDesktop;
      if(!p.factoryStatus)return 'previous build';
      const unwrap=r=>{if(!r.ok)throw Error(r.error.code);return r.value;};
      const make=async opt=>unwrap(await sessions.create({providerId:'codex',title:'fixture',...opt})).id;
      const x=await make({}),y=await make({codexAccount:'second'});
      const binding=async id=>unwrap(await p.binding({kind:'session',id}));
      const status=async()=>unwrap(await p.factoryStatus({}));
      const prev=await status();
      const r=unwrap(await p.switchFactory({accountId:'factory',expected:prev.expected}));
      let s=r;
      for(let i=0;s.running&&i<200;i++){await new Promise(resolve=>setTimeout(resolve,25));s=await status();}
      const inherit=await binding(x),pinned=await binding(y);
      const resumed=unwrap(await p.setFollow({kind:'session',id:y,expected:pinned.expected,follow:true}));
      const current=unwrap(await p.profiles());
      return [r.accountId,s.running,s.applied,s.pinned,s.failed,inherit.accountId,inherit.follow,pinned.accountId,pinned.follow,resumed.accountId,resumed.follow,current.defaultId];
    })()`);
    if(fleet!=='previous build'){
      assert.deepEqual(fleet,['factory',false,1,2,0,'factory',true,'second',false,'factory',true,'factory']);
      assert.equal(turns.length,2);
      console.log('PASS: packaged factory switch via IPC, explicit pin, inherited new default and rejoin without replay');
      const transfer=load(candidate,'src/service/account-transfer-routes.cjs');
      const lifecycle={},routes=transfer.accountTransferRoutes({dir:path.join(profile,'workspace-v1'),business:host.dispatch,accounts:a,lifecycle,legacyConnected:()=>true,auto:false});
      const before=await routes['accounts.factoryStatus']({});
      const pending=await routes['accounts.switchFactory']({accountId:'second',expected:before.expected});
      assert(pending.waiting>=1);
      lifecycle.close();
      const peer=await ch.connect({file:ch.address(profile,key),key});
      try{
        await load(candidate,'src/service/codex-drain.cjs').drain(profile,peer);
        const out=await routes['accounts.factoryStatus']({});
        assert.equal(out.waiting,0);assert.equal(out.failed,0);assert.equal(turns.length,2);
        console.log('PASS: post-window queue drain on authenticated legacy pipe without another model turn');
      }finally{peer.close();}
      const space=path.join(profile,'workspace-v1');
      fs.writeFileSync(path.join(space,'factory-source.json'),JSON.stringify({root}));
      fs.writeFileSync(path.join(space,'employee-kernel.json'),JSON.stringify({version:2,workers:'*',root,workersDir:root,port:65525,secret:require('node:crypto').randomBytes(32).toString('hex')}));
      const date=load(candidate,'src/core/usage.cjs').local(new Date());
      const usageJob={id:'fixture-usage',worker:name,status:'done',model:'fixture',createdAt:date+'T00:00:00+08:00',inputTokens:17,outputTokens:9};
      fs.writeFileSync(path.join(root,'jobs','fixture-usage.json'),JSON.stringify(usageJob));
      const usage=await win.webContents.executeJavaScript(`(async()=>{
        for(let i=0;i<120;i++){
          const r=await window.oxDesktop.tools.call({name:'usage.read',input:{date:${JSON.stringify(date)},days:7,workerLimit:10}});
          if(!r.ok)return r.error;
          const f=r.value.factory;
          if(!f.updating)return [f.reportState,f.trendState,f.totals.total,f.workersCount,f.trend.length];
          await new Promise(ok=>setTimeout(ok,60));
        }
      })()`);
      assert.deepEqual(usage,['ready','ready',26,1,7]);
      console.log('PASS: packaged usage worker, factory totals and trend without a Web listener');
    }
    console.log('PASS: Electron preload + legacy authenticated pipe + fresh thread + public handoff + packaged employee registry');
  }
  const listening=ch.listen({file:ch.address(profile,key),key,handle:async(n,i)=>{
    if(n==='accounts.setDefault')mutations++;
    try{return await host.dispatch(n,i);}catch(e){if(n==='accounts.profiles')listFailures++;if(n==='accounts.setDefault')writeFailures++;throw e;}
  }}).then(s=>server=s);
  const timer=setTimeout(()=>{console.error('Isolated account-catalog acceptance timed out');app.exit(1);},45000);
  app.once('browser-window-created',(_e,win)=>{
    win.show=()=>{};
    win.webContents.once('did-finish-load',async()=>{
      let code=1;
      try{
        await listening;const health=await shell.fixtureHealth();assert.equal(health.build,oldBuild);
        const out=await win.webContents.executeJavaScript(`(async()=>{
          const p=window.oxDesktop.accounts, before=await p.profiles(), changed=await p.setDefault({id:'second'}), after=await p.profiles();
          return [before,changed,after].map(r=>[r.ok,r.value?.defaultId,r.value?.items?.map(i=>i.id)]);
        })()`);
        assert.deepEqual(out.map(r=>r.slice(0,2)),[[true,'default'],[true,'second'],[true,'second']]);
        for(const r of out)assert.deepEqual(r[2],['default','factory','second']);
        if(transfer)await checkTransfer(win);
        assert.equal((await shell.fixtureHealth()).instance,health.instance);assert(listFailures>=2);assert.equal(mutations,1);assert.equal(writeFailures,1);assert.deepEqual(fs.readdirSync(orphan),[]);
        console.log('PASS: legacy '+oldBuild+' reproduces actual enumeration failures; candidate preload lists 3 profiles and confirms a single committed switch, same core instance');code=0;
      }catch(e){console.error(e.stack||e);}
      finally{clearTimeout(timer);await server?.close();host.close();app.exit(code);}
    });
  });
  const shell=load(candidate,'src/desktop-shell.cjs');
}
