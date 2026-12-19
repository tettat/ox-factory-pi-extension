'use strict';

// Product renderer -> files entry -> same-window PDFium surface, using a synthetic
// two-colour document and a disposable profile (no user files, network or model).
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
if(!process.versions.electron){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-workbench-test-'));
  try{
    const env={...process.env,TMP:tmp,TEMP:tmp,TMPDIR:tmp};delete env.ELECTRON_RUN_AS_NODE;
    const r=spawnSync(require('electron'),[__filename,path.resolve(process.argv[2]||path.join(__dirname,'..')),tmp],{cwd:tmp,env,stdio:'inherit',shell:false,windowsHide:true,timeout:90000});
    process.exitCode=r.status??1;
  }finally{if(fs.existsSync(tmp))try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:12,retryDelay:300});}catch{}}
  return;
}

const {app,dialog,nativeImage,BrowserWindow}=require('electron');
const target=path.resolve(process.argv[2]||path.join(__dirname,'..')),tmp=path.resolve(process.argv[3]);
app.setPath('appData',tmp);
function pdfFixture(){
  const objects=[];
  const add=s=>{objects.push(Buffer.from(s,'ascii'));return objects.length;};
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>');
  add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>');
  add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const stream=(text,color)=>{const content=`q ${color} rg 0 0 612 792 re f Q\nBT /F1 34 Tf 72 650 Td 0 0 0 rg (${text}) Tj ET\n`;return `<< /Length ${content.length} >>\nstream\n${content}endstream`;};
  add(stream('OX PDF PAGE ONE','0.93 0.97 1'));
  add(stream('OX PDF PAGE TWO','1 0.96 0.90'));
  const chunks=[Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n','binary')],offsets=[0];let offset=chunks[0].length;
  for(let i=0;i<objects.length;i++){const h=Buffer.from(`${i+1} 0 obj\n`,'ascii'),tail=Buffer.from('\nendobj\n','ascii');offsets.push(offset);chunks.push(h,objects[i],tail);offset+=h.length+objects[i].length+tail.length;}
  const xref=offset,table=['xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'];for(let i=1;i<offsets.length;i++)table.push(String(offsets[i]).padStart(10,'0')+' 00000 n \n');
  chunks.push(Buffer.from(table.join(''),'ascii'),Buffer.from(`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,'ascii'));
  return Buffer.concat(chunks);
}
function ink(image){
  const {width,height}=image.getSize(),b=image.toBitmap();let dark=0,one=0,two=0;
  for(let i=0;i<b.length;i+=4){if(b[i]<90&&b[i+1]<90&&b[i+2]<90)dark++;
    if(Math.abs(b[i]-255)<5&&Math.abs(b[i+1]-247)<5&&Math.abs(b[i+2]-237)<5)one++;
    if(Math.abs(b[i]-230)<5&&Math.abs(b[i+1]-245)<5&&Math.abs(b[i+2]-255)<5)two++;
  }
  return {width,height,dark,one,two,bytes:b};
}
async function until(fn,label,ms=16000){const end=Date.now()+ms;let v;while(Date.now()<end){v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,120));}throw Error('Timed out: '+label);}
function changed(a,b){let n=0;for(let i=0;i<Math.min(a.length,b.length);i+=4){if(Math.abs(a[i]-b[i])>24||Math.abs(a[i+1]-b[i+1])>24||Math.abs(a[i+2]-b[i+2])>24)n++;}return n;}
async function captureView(view){
  const d=view.webContents.debugger;if(!d.isAttached())d.attach('1.3');
  const {data}=await d.sendCommand('Page.captureScreenshot',{format:'png'});return nativeImage.createFromBuffer(Buffer.from(data,'base64'));
}
let phase='startup';
async function main(){
  const fixtureDir=path.join(tmp,'pdf-fixture');fs.mkdirSync(fixtureDir,{recursive:true});const file=path.join(fixtureDir,'two-page.pdf');fs.writeFileSync(file,pdfFixture());
  const shell=require(path.join(target,'src','entry.cjs')),win=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Electron window did not load')),20000);app.once('browser-window-created',(_e,w)=>{w.show=()=>w.showInactive();w.webContents.once('did-finish-load',()=>{clearTimeout(timer);resolve(w);});});
  });
  const original=dialog.showOpenDialog;dialog.showOpenDialog=async()=>({canceled:false,filePaths:[fixtureDir]});
  try{
    shell.setFixtureFileAccessPrompt(async()=>true);
    const js=code=>win.webContents.executeJavaScript(`(async()=>{${code}})()`);
    phase='preload-and-preview';
    await js(`
      const b=window.oxDesktop,access=await b.workspace.configureFileAccess({action:'request'});
      if(!access.ok||access.value.mode!=='allowed')throw Error('file access grant failed');
      const open=await b.tools.call({name:'links.open',input:{target:${JSON.stringify(require('node:url').pathToFileURL(fixtureDir).href)},destination:'tab'}});
      if(!open.ok||open.value.opened!=='files')throw Error('could not open fixture folder: '+open.error?.code);
    `);
    phase='click-actual-directory-entry';
    await until(()=>js(`const row=document.querySelector('#files-entries-list button[data-entry-name="two-page.pdf"]');if(row&&row.getBoundingClientRect().width){row.click();return true;}`),'visible PDF file row');
    const first=await until(()=>js(`const s=document.getElementById('files-pdf-stage');if(!s?.hidden&&s?.dataset.pdfId){const b=s.getBoundingClientRect();if(b.width>20&&b.height>20)return {pdfId:s.dataset.pdfId,bounds:{x:Math.round(b.x),y:Math.round(b.y),width:Math.round(b.width),height:Math.round(b.height)}};}`),'visible in-tab reader slot');
    const view=await until(()=>win.contentView.children.find(v=>v.webContents&&v.webContents.session!==win.webContents.session&&!v.webContents.isLoading()&&v.getBounds().width>20&&v.getVisible()),'visible child WebContentsView');
    if(BrowserWindow.getAllWindows().length!==1)throw Error('PDF opened a second window');
    const bounds=view.getBounds();if(Object.keys(bounds).some(k=>Math.abs(bounds[k]-first.bounds[k])>2))throw Error('PDF bounds did not match document pane');
    if(view.webContents.session===win.webContents.session)throw Error('PDF view reused factory session');
    const bridge=await view.webContents.executeJavaScript('typeof window.oxDesktop');if(bridge!=='undefined')throw Error('PDF view unexpectedly has factory preload');
    phase='capture-first-page';let last;
    const before=await until(async()=>{const shot=last=ink(await captureView(view));return shot.one>8000&&shot.one>shot.two*1.15&&shot;},'actual blue first page').catch(async e=>{
      const h=new Map();if(last)for(let i=0;i<last.bytes.length;i+=400){const rgb=last.bytes.subarray(i,i+3).toString('hex');h.set(rgb,(h.get(rgb)||0)+1);}
      const frames=view.webContents.mainFrame.framesInSubtree.map(f=>{try{const u=new URL(f.url);return u.protocol+'//'+u.host;}catch{return 'opaque';}});
      throw Error(e.message+'; frames='+JSON.stringify(frames)+'; colours(BGR)='+JSON.stringify([...h].sort((a,b)=>b[1]-a[1]).slice(0,9))+'; bounds='+JSON.stringify(bounds));
    });
    const pdfFrame=view.webContents.mainFrame.framesInSubtree.find(f=>f.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'));
    if(!pdfFrame)throw Error('PDFium frame missing');
    const inner=fn=>pdfFrame.executeJavaScript(`(()=>{const all=[];function walk(root){for(const e of root.querySelectorAll('*')){all.push(e);if(e.shadowRoot)walk(e.shadowRoot);}}walk(document);return (${fn.toString()})(all);})()`);
    const zoom=()=>inner(nodes=>nodes.filter(e=>e.tagName==='INPUT').find(e=>/zoom|缩放/i.test([e.id,e.title,e.ariaLabel,e.value?.includes('%')?'zoom':''].join(' ')))?.value||'');
    const zoomBefore=await zoom();
    const zoomClick=await inner(nodes=>{const buttons=nodes.filter(e=>e.offsetWidth&&(e.tagName.includes('BUTTON')||e.getAttribute('role')==='button'));const label=e=>[e.id,e.title,e.ariaLabel,e.getAttribute('iron-icon'),e.getAttribute('icon')].filter(Boolean).join(' ');
      const el=buttons.find(e=>/zoom[\s_-]*in|放大|add[-_ ]?circle|^zoomIn$/.test(label(e)));if(!el)return buttons.slice(0,50).map(e=>[e.tagName,label(e)]);el.click();return true;});
    if(zoomClick!==true)throw Error('native reader zoom control not found: '+JSON.stringify(zoomClick));
    await until(async()=>{const v=await zoom();return v&&v!==zoomBefore;},'native toolbar zoom changed');
    view.webContents.focus();
    phase='capture-second-page';
    const pageClick=await inner(nodes=>{
      const page=nodes.find(e=>e.tagName==='INPUT'&&(e.id==='pageselector'||/page|页码/i.test([e.ariaLabel,e.title,e.id].join(' '))));
      if(page){page.focus();page.value='2';page.dispatchEvent(new Event('input',{bubbles:true,composed:true}));page.dispatchEvent(new Event('change',{bubbles:true,composed:true}));return 'toolbar';}
      const thumbs=nodes.filter(e=>e.tagName==='VIEWER-THUMBNAIL'&&e.offsetWidth);
      if(thumbs.length>1){(thumbs[1].shadowRoot?.querySelector('button,[role="button"],#thumbnail')||thumbs[1]).click();return 'thumbnail';}
      return nodes.filter(e=>e.tagName==='INPUT'||e.tagName.includes('THUMBNAIL')).slice(0,12).map(e=>[e.tagName,e.id,e.title,e.ariaLabel]);
    });
    if(!['thumbnail','toolbar'].includes(pageClick))throw Error('page controls not found: '+JSON.stringify(pageClick));
    if(pageClick==='toolbar'){view.webContents.sendInputEvent({type:'keyDown',keyCode:'Return'});view.webContents.sendInputEvent({type:'keyUp',keyCode:'Return'});}
    const after=await until(async()=>{const shot=last=ink(await captureView(view));return shot.two>8000&&shot.two>shot.one*1.15&&shot;},'actual peach second page').catch(async e=>{
      const d=await inner(nodes=>nodes.filter(e=>e.tagName==='INPUT'||e.tagName==='VIEWER-PAGE-SELECTOR'||e.tagName==='VIEWER-THUMBNAIL').slice(0,15).map(e=>[e.tagName,e.id,e.title,e.value,String(e.pageNo),String(e.isActive)]));
      throw Error(e.message+'; control='+pageClick+' before/after blue,peach='+[before.one,before.two,last?.one,last?.two].join(',')+'; controls='+JSON.stringify(d));
    });
    const loadCount={n:0};view.webContents.on('did-start-loading',()=>loadCount.n++);
    const moved=await js(`return await window.oxDesktop.workspace.pdf({action:'show',id:${JSON.stringify(first.pdfId)},bounds:{x:35,y:35,width:600,height:500}})`);
    if(!moved.ok||loadCount.n!==0)throw Error('bounds re-layout reloaded the PDF');
    phase='switch-tabs-with-document-open';
    await js("return await window.oxDesktop.tools.call({name:'ui.tab.open',input:{kind:'settings'}})");
    await until(()=>!view.getVisible(),'PDF hidden outside file tab');
    await js("return await window.oxDesktop.tools.call({name:'ui.tab.activate',input:{id:'files'}})");
    await until(()=>view.getVisible()&&!view.webContents.isLoading(),'same document visible on return');
    if(loadCount.n!==0||BrowserWindow.getAllWindows().length!==1)throw Error('returning to PDF recreated the document or window');
    const revoked=await js(`return await window.oxDesktop.workspace.configureFileAccess({action:'revoke'})`);if(!revoked.ok||revoked.value.mode!=='declined')throw Error('file permission revoke failed');
    if(win.contentView.children.includes(view)&&view.getBounds().width>0)throw Error('revocation left PDF view attached');
    const replay=await js(`return await window.oxDesktop.workspace.pdf({action:'show',id:${JSON.stringify(first.pdfId)},bounds:{x:1,y:1,width:10,height:10}})`);if(replay.ok||replay.error?.code!=='fileContextExpired')throw Error('revoked PDF ticket remained usable');
    console.log(JSON.stringify({pdf:'Chromium PDFium',openedFromFileRow:true,sameWindow:true,paneBounds:true,nativeZoom:true,tabRoundTrip:true,size:fs.statSync(file).size,firstPagePixels:before.one,secondPagePixels:after.two,pixelDelta:changed(before.bytes,after.bytes),isolated:true,revoked:true}));
  }finally{dialog.showOpenDialog=original;shell.setFixtureFileAccessPrompt(null);await shell.finishFixture();app.quit();}
}
app.on('browser-window-created',()=>{});
main().catch(async e=>{console.error('PDF preview check failed at '+phase+': '+e.stack);try{await require(path.join(target,'src','entry.cjs')).finishFixture();}catch{}app.exit(1);});
