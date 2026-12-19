'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {localOrigin,interactiveUrl,allowedUrl,guestRequest,suggestDownloadFilename,uniqueDownloadPath,canDownloadRequest,buildBrowserContextMenuSpec}=require('../src/workspace/browser.cjs');
const {classify,Links}=require('../src/workspace/links.cjs'),{safeGuest}=require('../src/workspace/layout.cjs');
const {Files}=require('../src/workspace/files.cjs'),{SessionStore}=require('../src/core/store.cjs');
test('operator opens local services by hostname or IP; the local guest is scoped to its chosen HTTP and WebSocket origin',()=>{
  for(const host of ['localhost:3000','dev.localhost:8080','127.0.0.1:5173','[::1]:8000','192.168.1.2','10.0.3.4:8443','172.27.11.22','[fd00::2]','printer.local:8080']){
    const target=host+'/demo?view=1',url='http://'+target,origin='http://'+host;
    assert.deepEqual(classify(target),{kind:'web',url});
    assert.equal(localOrigin(url),origin);
    assert(interactiveUrl(url));assert(!allowedUrl(url));
    assert(guestRequest(url,'mainFrame',origin));assert(guestRequest('ws://'+target,'webSocket',origin));
    assert(!guestRequest(url,'xhr',null));assert(!guestRequest(url,'xhr','http://localhost:1234'));
  }
  const pin='https://localhost:444';
  assert(guestRequest('wss://localhost:444/ws','webSocket',pin));
  for(const other of ['http://localhost:444','https://localhost:445','file:///C:/test','oxdesk://app/','https://example.com']){
    assert(!guestRequest(other,'mainFrame',pin));
  }
  for(const bad of ['javascript:void(0)','file:///a','http://example.com','http://name:password@localhost:3435','http://172.32.0.1'])assert(!interactiveUrl(bad));
  assert.equal(safeGuest('http://localhost:5173/app?a=1'),'http://localhost:5173/app?a=1');
  assert.equal(safeGuest('http://localhost:5173/cb?token=fixture'),'http://localhost:5173/');
});
test('local file URI, dotfile & extensionless previews are user-readable, not an implicit grant to automation',async t=>{
  const root=fs.mkdtempSync(path.join(__dirname,'operator-local-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  for(const [name,content] of Object.entries({'.gitignore':'out/\n','README':'说明','asset.unusual':'自定义文本','doc.html':'<p>本地示例</p>',binary:Buffer.from([0,1,2,0])}))fs.writeFileSync(path.join(root,name),content);
  const files=new Files();await files.configureFileAccess({action:'request'},{confirm:async()=>true});
  const g=await files.grant(root),ref=name=>({rootId:g.rootId,path:name});
  for(const name of ['README','.gitignore','asset.unusual'])assert.equal((await files.preview(ref(name),'ui')).kind,'text');
  assert.equal((await files.preview(ref('binary'),'ui')).kind,'unsupported');
  const html=await files.preview(ref('doc.html'),'ui');assert.equal(html.kind,'text');assert.equal(html.canOpenSystem,true);
  await assert.rejects(files.read(ref('.gitignore'),'agent'),{code:'denied'});
  const file=path.join(root,'.gitignore'),uri=pathToFileURL(file).href.replace('file:///','file://localhost/');
  assert.deepEqual(classify(uri+'#L2',files.readOpts('ui')),{kind:'absolute',path:file,line:2});
  assert.throws(()=>classify(uri,files.readOpts('plugin:example')));
  assert.throws(()=>classify(uri.replace('localhost','remote.invalid'),files.readOpts('ui')));
  const store=new SessionStore(':memory:'),calls=[];t.after(()=>store.close());
  const links=new Links(store.db,files,{ask:async(tag,name,input)=>{calls.push([tag,name,input]);if(tag==='approval')throw Error('declined');}});
  await links.open({target:'localhost:7667'},'ui');
  assert.deepEqual(calls.pop(),['ui.command','ui.tab.open',{kind:'browser',url:'http://localhost:7667/'}]);
  await assert.rejects(links.open({target:'localhost:7667'},'plugin:demo'),/declined/);
  assert.equal(calls.length,1);assert.equal(calls[0][0],'approval');
});
test('browser context menu exposes image save/copy actions and sanitizes download filenames safely',()=>{
  assert.equal(suggestDownloadFilename('','image/png','data:image/png;base64,AAAA'),'image.png');
  assert.equal(suggestDownloadFilename('download','image/webp','https://example.com/photo?id=1'),'image.webp');
  assert.equal(suggestDownloadFilename('../../evil:name?.png','image/png','https://example.com/a.png'),'evil_name_.png');
  assert.equal(suggestDownloadFilename('report','application/pdf','https://example.com/report'),'report.pdf');
  assert.equal(canDownloadRequest('https://cdn.example.com/pic.png',null),true);
  assert.equal(canDownloadRequest('data:image/png;base64,AAAA','http://127.0.0.1:8080'),true);
  assert.equal(canDownloadRequest('blob:http://127.0.0.1:8080/abc','http://127.0.0.1:8080'),true);
  assert.equal(canDownloadRequest('http://127.0.0.1:9999/secret.png','http://127.0.0.1:8080'),false);
  assert.equal(canDownloadRequest('file:///C:/Windows/win.ini',null),false);

  const imgMenu=buildBrowserContextMenuSpec(
    {mediaType:'image',srcURL:'https://cdn.example.com/hero.png',x:10,y:20},
    {canBack:true,canForward:false,pageUrl:'https://example.com/'},
    null
  );
  assert.deepEqual(imgMenu.filter(x=>x.id).map(x=>x.id),['save-image','copy-image','copy-image-url','back','forward','reload','copy-page-url']);

  const badImgMenu=buildBrowserContextMenuSpec(
    {mediaType:'image',srcURL:'file:///C:/secret.png',x:10,y:20},
    {canBack:false,canForward:false,pageUrl:'https://example.com/'},
    null
  );
  assert(!badImgMenu.some(x=>x.id==='save-image'),'disallowed URL must not offer save-image');
  assert.equal(canDownloadRequest('blob:null/1234-abcd',null),true);
  assert.equal(suggestDownloadFilename('sheet','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','blob:null/1'),'sheet.xlsx');
  assert.equal(suggestDownloadFilename('archive','application/zip','https://example.com/archive'),'archive.zip');
  const dlDir=fs.mkdtempSync(path.join(__dirname,'dl-uniq-'));
  try{
    const p0=uniqueDownloadPath(dlDir,'export.csv');
    assert.equal(path.basename(p0),'export.csv');
    fs.writeFileSync(p0,'a,b\n');
    const p1=uniqueDownloadPath(dlDir,'export.csv');
    assert.equal(path.basename(p1),'export (1).csv');
    fs.writeFileSync(p1,'c,d\n');
    const p2=uniqueDownloadPath(dlDir,'export.csv');
    assert.equal(path.basename(p2),'export (2).csv');
  }finally{fs.rmSync(dlDir,{recursive:true,force:true});}
});
