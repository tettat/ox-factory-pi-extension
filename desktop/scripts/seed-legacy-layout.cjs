'use strict';
// One-time, operator-side upgrade utility, not shipped inside the application. No IPC endpoint,
// model calls or arbitrary paths. Only an explicitly selected current-user encrypted backup.
const path=require('node:path'),os=require('node:os'),fs=require('node:fs'),{app,safeStorage}=require('electron');
const {LayoutStore,clean}=require('../src/workspace/layout.cjs');
const [mode,basename,testBase,...extra]=process.argv.slice(2);
const fixture=['--fixture','--verify-fixture'].includes(mode);
if(extra.length||!/^window-handoff-[a-f0-9]{32}\.dpapi$/.test(basename)||!(fixture?testBase&&path.dirname(fs.realpathSync(testBase))===fs.realpathSync(os.tmpdir())&&/^ox-layout-import-[\w-]+$/.test(path.basename(testBase)):mode==='--current-profile'&&!testBase))app.exit(2);
else {
  const profile=path.join(fixture?testBase:app.getPath('appData'),'OxFactoryDesktopPreview'),ui=path.join(profile,'ui-v2');
  fs.mkdirSync(ui,{recursive:true,mode:0o700});app.setPath('userData',ui);app.setPath('sessionData',ui);app.disableHardwareAcceleration();
  let stage='input';
  if(!app.requestSingleInstanceLock())app.exit(3);
  else app.whenReady().then(async()=>{
    const name=path.join(profile,basename),st=fs.lstatSync(name);if(!st.isFile()||st.size>2200000)throw Error('bad backup');
    stage='decode';const b=require('./legacy-protect.cjs').dpapi(fs.readFileSync(name),false);
    const input=clean(JSON.parse(b.toString('utf8').replace(/^\uFEFF/,''))),store=new LayoutStore(profile,safeStorage);b.fill(0);
    const previous=store.load();
    stage='keystore';if(!store.encrypted())throw Error('OS keystore not ready');
    stage='save-or-compare';
    if(mode==='--verify-fixture'){if(JSON.stringify(previous)!==JSON.stringify(input))throw Error('fixture mismatch');}
    else{if(fs.existsSync(store.file))throw Error('private layout already present');
      if(!store.stage(input)||!store.flush()||fs.readFileSync(store.file).subarray(0,4).toString()!=='OXE1')throw Error('save failed');}
    process.stdout.write('private layout verified\n',()=>app.quit());
  }).catch(e=>{process.stderr.write('Layout handoff not committed ('+stage+(fixture?': '+String(e.code||e.name):'')+'). Original recovery copy is retained.\n');app.exit(1);});
}
