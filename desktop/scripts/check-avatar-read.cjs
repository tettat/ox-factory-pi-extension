'use strict';
// Explicit, read-only smoke of the real preload, source-verified roster, image
// protocol and Chromium decode; no send, external URLs, names or image exports.
const {app}=require('electron'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const workers=fs.realpathSync(process.argv[2]);
if(path.basename(workers)!=='workers'||path.basename(path.dirname(workers))!=='.pi')throw Error('expected explicit local workers dir');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'oxdesk-portrait-read-'));
app.setPath('appData',temp);
const work=path.join(temp,'OxFactoryDesktopPreview','workspace-v1');
fs.mkdirSync(work,{recursive:true});fs.writeFileSync(path.join(work,'factory-source.json'),JSON.stringify({root:workers}));
app.on('browser-window-created',(_event,win)=>{
  win.show=()=>{};
  win.webContents.once('did-finish-load',async()=>{
    try {
      const result=await win.webContents.executeJavaScript(`(async()=>{
        const r=await window.oxDesktop.library.list({limit:100});if(!r.ok)throw Error('directory');
        const rows=r.value.items.filter(x=>x.avatarUrl);
        if(!rows.length)throw Error('no registered raster avatars');
        async function until(fn){const end=Date.now()+24000;while(Date.now()<end){const v=fn();if(v)return v;await new Promise(r=>setTimeout(r,80));}throw Error('timeout');}
        document.getElementById('nav-tab-library').click();
        const choice=await until(()=>rows.filter(x=>x.title.length<=6).map(x=>({x,b:document.querySelector('#library-list button[data-library-id="'+x.id+'"]')})).find(o=>o.b));
        choice.b.click();
        await until(()=>{
          const tab=document.querySelector('#tab-strip [data-tab-kind="library"][aria-selected="true"]');
          const label=tab?.querySelector('.tab-title'),img=tab?.querySelector('img');
          return img?.src===choice.x.avatarUrl&&img.naturalWidth===64&&img.naturalHeight===64&&label?.textContent===choice.x.title&&label.scrollWidth<=label.clientWidth+1;
        });
        return {listed:rows.length,decoded:true};
      })()`);
      if(!result.decoded)throw Error('image size');
      console.log('PASS: real roster portraits='+result.listed+', active tab shows the correct 64px portrait and untruncated display name. No talk sent.');
      await shell.finishFixture();app.exit(0);
    } catch { console.error('FAIL: directory, source verification or image decode unavailable');app.exit(1); }
  });
});
const shell=require('../src/entry.cjs');
