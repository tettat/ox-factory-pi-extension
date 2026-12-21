'use strict';
// Only the desktop shell can request this native chooser. No page, worker or
// mirror command can supply a launch URL, a command line or a user's choice.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {keys,uuid,fail}=require('../core/errors.cjs');
const ACCOUNT='https://accounts.google.com';
const active=new WeakSet();
const sourceSites=new WeakMap();

function loginSite(url){
  if(!require('./browser.cjs').allowedUrl(url)||!/^https:\/\/[^/\\?#@]+(?:[/?#]|$)/i.test(url)||/[\x00-\x20\\\x7f]/.test(url))return null;
  const u=new URL(url);
  if(u.hostname.length>253||!u.hostname.split('.').every(s=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)))return null;
  return u.origin;
}

// A 302 to Google often leaves no history entry for the starting site.
// Keep only the origin, only in this view. An explicit new address starts
// a new journey; never infer the target from a login URL's query string.
function rememberSite(view,url,explicit=false){
  const origin=loginSite(url);
  if(!origin||(explicit&&origin===ACCOUNT))sourceSites.delete(view);
  else if(origin!==ACCOUNT)sourceSites.set(view,origin);
}

function installedChrome(){
  if(process.platform!=='win32')return null;
  // No PATH lookup, per-user executable or arbitrary arguments.
  for(const base of [process.env.ProgramFiles,process.env['ProgramFiles(x86)']]){
    if(!base||!/^[a-z]:\\Program Files(?: \(x86\))?$/i.test(base))continue;
    const file=path.join(base,'Google','Chrome','Application','chrome.exe');
    try{if(fs.statSync(file).isFile()&&fs.realpathSync.native(file).toLowerCase()===file.toLowerCase())return file;}catch{}
  }
  return null;
}

function launchChrome(exe,url){
  const env={};
  for(const key of ['SystemRoot','WINDIR','SystemDrive','USERPROFILE','USERNAME','LOCALAPPDATA','APPDATA','ProgramData',
    'ProgramFiles','ProgramFiles(x86)','TEMP','TMP','HOMEDRIVE','HOMEPATH']){
    if(process.env[key])env[key]=process.env[key];
  }
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,['--new-window',url],{cwd:path.dirname(exe),env,shell:false,stdio:'ignore',detached:true});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve();});
  });
}

function nativeUI(){
  const {dialog,shell}=require('electron');
  return {windows:process.platform==='win32',chrome:installedChrome(),
    prompt:(win,options)=>dialog.showMessageBox(win,options),
    open:url=>shell.openExternal(url),launch:launchChrome};
}

function choices(site,prior,platform,ui){
  const browser=ui.chrome?'Chrome':'默认浏览器';
  const entries=[];
  const lines=[];
  if(prior){
    lines.push('此标签的来源站点：'+prior+'。如果从这里跳到了 Google，请从该站首页重新点登录。');
    entries.push({label:'打开来源站点',site:prior});
  }
  entries.push({label:prior?'只打开 Google':'用'+(ui.chrome?' Chrome ':'默认浏览器')+'打开',site});
  lines.push('只打开网站首页，不转发验证链接。登录后请在'+(ui.chrome?' Chrome ':'默认浏览器')+'继续使用，不会同步回工厂。');
  lines.push('手机通行密钥：手机靠近电脑，两端开启蓝牙。选「使用其他设备」后用手机扫码确认。');
  if(site===ACCOUNT)lines.push('留在工厂：取消系统弹窗后，若有「试试其他方式」，可选 Google 提示，在手机上确认。');
  if(ui.windows){
    lines.push(platform===false?'本机暂未检测到可用的 Windows Hello 验证器。':
      platform===true?'本机验证器可用。能否使用还取决于该账号是否有匹配的通行密钥。':
      '可以在 Windows 登录选项中检查 PIN、指纹或人脸识别。');
    entries.push({label:'Windows 登录选项',settings:true});
  }
  const cancelId=entries.length;
  const options={type:'info',title:'登录兼容 · '+browser,message:'当前网站：'+site,
    detail:lines.join('\n\n'),buttons:[...entries.map(e=>e.label),'留在工厂'],defaultId:cancelId,cancelId,noLink:true};
  return {entries,options,browser};
}

async function showLoginOptions(host,input,ui=nativeUI()){
  keys(input,['action','id','expectedOrigin','platformAvailable']);
  const {id,expectedOrigin,platformAvailable}=input;
  if(input.action!=='loginOptions'||typeof id!=='string'||!id.startsWith('browser:')||!uuid(id.slice(8))||
     (platformAvailable!=null&&typeof platformAvailable!=='boolean'))fail('invalid');
  if(active.has(host))fail('loginBusy');
  const view=host.tabs.get(id),wc=view?.webContents;
  const live=()=>host.visible===id&&host.tabs.get(id)===view&&view.webContents===wc&&
    !host.win.isDestroyed()&&!wc.isDestroyed()&&!wc.isLoadingMainFrame();
  if(!wc||view.localOrigin||!live())fail('loginPageChanged');
  const site=loginSite(wc.getURL());
  if(!site||site!==expectedOrigin)fail('loginPageChanged');
  const prior=site===ACCOUNT?sourceSites.get(view):null;
  const {entries,options,browser}=choices(site,prior,platformAvailable,ui);
  let changed=false;
  const invalidate=(event,_url,_sameDocument,mainFrame)=>{
    if((mainFrame??event?.isMainFrame)!==false)changed=true;
  };
  active.add(host);
  wc.on('did-start-navigation',invalidate);
  try{
    const {response}=await ui.prompt(host.win,options);
    const selected=Number.isInteger(response)?entries[response]:null;
    if(!selected)return {id,opened:'none'};
    if(changed||!live()||loginSite(wc.getURL())!==site||(site===ACCOUNT&&sourceSites.get(view)!==prior))fail('loginPageChanged');
    try{
      if(selected.settings){
        await ui.open('ms-settings:signinoptions');
        return {id,opened:'settings'};
      }
      const url=selected.site+'/';
      if(ui.chrome)await ui.launch(ui.chrome,url);else await ui.open(url);
      return {id,opened:'external',browser};
    }catch{fail('nativeOpenFailed');}
  }finally{
    wc.removeListener('did-start-navigation',invalidate);
    active.delete(host);
  }
}
module.exports={showLoginOptions,loginSite,rememberSite,installedChrome};
