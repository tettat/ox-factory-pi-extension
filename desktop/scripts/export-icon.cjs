'use strict';
// Build-time format conversion of the UI designer's packaged vector, not a second design.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.join(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-desktop-icon-'));
app.setPath('userData',tmp);app.enableSandbox();
app.whenReady().then(async()=>{
  const svg=fs.readFileSync(path.join(root,'renderer','logo.svg'),'utf8');
  if(!/^\s*<svg\b/.test(svg) || /<(?:script|foreignObject|image|style)\b|(?:href\s*=|url\s*\()/i.test(svg))throw Error('Expected a self-contained static vector');
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_d,done)=>done({cancel:true}));
  await win.loadURL('about:blank');
  const data='data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64');
  const png=await win.webContents.executeJavaScript('(async()=>{let i=new Image();i.src='+JSON.stringify(data)+';await i.decode();let c=document.createElement("canvas");c.width=c.height=512;let x=c.getContext("2d");x.drawImage(i,0,0,512,512);return c.toDataURL("image/png").split(",")[1];})()');
  fs.mkdirSync(path.join(root,'build'),{recursive:true});
  fs.writeFileSync(path.join(root,'build','icon.png'),Buffer.from(png,'base64'));
  console.log('Exported desktop/build/icon.png');app.quit();
}).catch(e=>{console.error(e.message);app.exit(1);});
