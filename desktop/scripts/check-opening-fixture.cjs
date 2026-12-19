'use strict';
// This helper runs ONLY inside the isolated workbench harness. No actual web browser, OS handler,
// phone or model is invoked. Native pickers/confirmations are replaced on the test Electron instance only.
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZkF0AAAAASUVORK5CYII=','base64');
function make(){
  const dir=fs.mkdtempSync(path.join(__dirname,'public-opening-fixture-')),doc=path.join(dir,'本地文档.md');
  fs.writeFileSync(doc,'# 文档\n\n**磁盘里的加粗**\n\n[测试图片](photo.png)');fs.writeFileSync(path.join(dir,'photo.png'),pixel);
  const fixtures=['a','b'].map(n=>{const d=path.join(dir,n);fs.mkdirSync(d);const target=path.join(d,'note.md');
    fs.writeFileSync(target,'**accepted-'+n+'**');return pathToFileURL(target).href;});
  return {dir,doc,url:pathToFileURL(doc).href,fixtures,close:()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})};
}
async function verify(win,f,host){
  const {dialog,shell}=require('electron'),original=[dialog.showMessageBox,dialog.showOpenDialog,shell.openExternal,shell.openPath];
  let picked=0,web=0,file=0,cancelled=true;
  const modal=await require('./check-approval-modal-fixture.cjs').observe(win,[{name:'links.open',match:[f.doc,path.join(f.dir,'photo.png')],max:4}]);
  const run=(body)=>win.webContents.executeJavaScript("(async()=>{const b=window.oxDesktop,q=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));"+
    "const until=async(fn,label)=>{const end=Date.now()+9000;while(!await fn()){if(Date.now()>end)throw Error(label);await wait(45);}};"+
    "const call=async(name,input={})=>{const r=await b.tools.call({name,input});if(!r.ok)throw Error(name+': '+r.error.code);return r.value;};"+body+"})()");
  try{
    dialog.showMessageBox=async()=>{throw Error('unexpected operating-system prompt in file link test');};
    dialog.showOpenDialog=async(_win,opts)=>{if(!opts.properties.includes('openDirectory'))throw Error('unexpected native picker');picked++;return {canceled:cancelled,filePaths:cancelled?[]:[f.dir]};};
    shell.openExternal=async url=>{if(url!=='https://guest.example.com/fixture-native')throw Error('unexpected OS URL');web++;};
    shell.openPath=async p=>{if(p!==f.doc)throw Error('unexpected OS file');file++;return '';};
    await run("const l=[...q('library-messages-list').querySelectorAll('a,[role=link]')].find(a=>a.textContent==='本地测试文档');if(!l)throw Error('no file anchor');l.click();"+
      "await until(()=>q('files-preview-md')?.querySelector('strong')?.textContent==='磁盘里的加粗','file did not open in a tab');"+
      "const imgLink=[...q('files-preview-md').querySelectorAll('a,[role=link]')].find(a=>a.textContent==='测试图片');if(!imgLink)throw Error('no relative file link');imgLink.click();"+
      "await until(()=>q('files-preview-img').naturalWidth===1&&q('files-preview-img').src.startsWith('oxdesk://app/file-preview/'),'local image did not decode');");
    if(await modal.count('links.open')!==2)throw Error('file link opened without independent per-file consent');
    await run("await call('settings.opening.set',{web:'system',files:'system'});"+
      "await call('links.open',{target:'https://guest.example.com/fixture-native'});await call('links.open',{target:"+JSON.stringify(f.url)+"});"+
      "await call('settings.opening.set',{web:'tab',files:'tab'});const lib=await b.library.list();await call('ui.tab.open',{kind:'library',id:lib.value.items[0].id});");
    if(web!==1||file!==1)throw Error('system preferences did not reach native boundary');
    const openPlus="q('tab-add-btn').click();await until(()=>!q('tab-launcher-popover').hidden,'no launcher');const btn=q('tab-launcher-body').querySelector('[data-launcher-kind=files]');if(!btn)throw Error('no files option');btn.click();";
    await run(openPlus+"await until(()=>!q('view-files').hidden&&!q('files-computer-view').hidden&&!q('files-computer-auth').hidden,'new file tab should open This PC');"+
      "if(q('files-computer-view').querySelector('h2').textContent!=='此电脑')throw Error('wrong default file landing');");
    if(picked!==0)throw Error('This PC opened an unsolicited native picker');
    await run("q('files-computer-pick-btn').click();await wait(200);if(q('files-computer-view').hidden)throw Error('cancelled picker lost This PC');");
    if(picked!==1)throw Error('explicit chooser was unavailable');
    cancelled=false;
    await run("q('files-computer-pick-btn').click();await until(()=>!q('view-files').hidden&&q('view-files').textContent.includes('本地文档.md'),'chosen folder did not load');"+
      "const lib=await b.library.list();await call('ui.tab.open',{kind:'library',id:lib.value.items[0].id});");
    if(picked!==2)throw Error('accepted picker missing');
    // The earlier picker scoped the first directory. Use a DIFFERENT fixture tree which
    // has never been selected, so these clicks cannot match a prior narrow folder/file grant.
    const fresh=make();let decisions=0;
    try{
      host.setFixtureFileAccessPrompt(async()=>{decisions++;return true;});
      await run("const r=await b.workspace.configureFileAccess({action:'request'});if(!r.ok||r.value.mode!=='allowed')throw Error('operator consent failed');");
      await run("const pc=await call('files.computer');if(pc.mode!=='allowed'||!pc.drives?.length||pc.drives.some(d=>!/^[A-Z]:$/.test(d.id)))throw Error('fixed-drive discovery failed');");
      const before=await modal.count('links.open'),pickedBefore=picked;
      // Render links through the product Markdown and use real DOM clicks in this QA window.
      const marked=path.join(fresh.dir,'index.md');
      fs.writeFileSync(marked,fresh.fixtures.map((url,i)=>'[文件'+i+'](<'+url+'>)').join('\n\n'));
      for(const [i,expected] of ['accepted-a','accepted-b'].entries()){
        await run("await call('links.open',{target:"+JSON.stringify(pathToFileURL(marked).href)+"});"+
          "await until(()=>q('files-preview-md')?.querySelectorAll('a,[role=link]').length===2,'fixture links missing');"+
          "q('files-preview-md').querySelectorAll('a,[role=link]')["+i+"].click();await until(()=>q('files-preview-md')?.querySelector('strong')?.textContent==="+JSON.stringify(expected)+",'cross-folder Markdown click');");
      }
      if(decisions!==1||await modal.count('links.open')!==before||picked!==pickedBefore)throw Error('repeated prompt for trusted human links');
      await require('./check-image-fixture.cjs').verify(win,fresh.dir,run);
      let selected=0,launched=0;const originalShow=shell.showItemInFolder;
      try{
        shell.showItemInFolder=p=>{if(p!==path.join(fresh.dir,'ordinary.webp'))throw Error('incorrect Explorer selection');selected++;};
        host.setFixtureTerminalLauncher((exe,args,options,done)=>{if(options.cwd!==fresh.dir||options.shell!==false||args.join(' ').includes(fresh.dir))throw Error('incorrect terminal working directory');
          launched++;setImmediate(()=>done(null));});
        await run("const scope=await call('links.open',{target:"+JSON.stringify(pathToFileURL(path.join(fresh.dir,'ordinary.webp')).href)+"});"+
          "const folder=q('files-open-folder-btn'),terminal=q('files-open-terminal-btn');if(!folder||!terminal)throw Error('file location buttons missing');"+
          "await until(()=>!folder.hidden&&!folder.disabled&&q('files-preview-img')?.naturalWidth===5,'location target not ready');folder.click();"+
          "await until(()=>!terminal.hidden&&!terminal.disabled,'first location action did not settle');terminal.click();");
        for(let t=Date.now()+4000;(selected<1||launched<1)&&Date.now()<t;)await new Promise(r=>setTimeout(r,40));
        if(selected!==1||launched!==1)throw Error('native location clicks did not reach the two host boundaries: '+selected+'/'+launched);
      }finally{shell.showItemInFolder=originalShow;host.setFixtureTerminalLauncher(null);}
      if(await modal.count('links.open')!==before||picked!==pickedBefore)throw Error('local image preview requested another grant');
      await run("const r=await b.workspace.fileAccess();if(!r.ok||r.value.mode!=='allowed')throw Error('lost file preference');"+
        "const lib=await b.library.list();await call('ui.tab.open',{kind:'library',id:lib.value.items[0].id});");
    }finally{host.setFixtureFileAccessPrompt(null);fresh.close();}
  }finally{[dialog.showMessageBox,dialog.showOpenDialog,shell.openExternal,shell.openPath]=original;await modal.close();}
}
module.exports={make,verify};
