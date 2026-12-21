'use strict';
const {uuid,fail}=require('../core/errors.cjs'),fs=require('node:fs'),net=require('node:net'),path=require('node:path');
const {BrowserAgent}=require('./browser-agent.cjs');
const {DebuggerMux}=require('./debugger-mux.cjs');
const {BrowserMirror}=require('./browser-mirror.cjs');
const {rememberSite}=require('./login-compat.cjs');
const configuredSessions=new WeakSet();
const wcRegistry=new WeakMap();
const MIME_EXT=Object.freeze({
  'image/png':'.png','image/jpeg':'.jpg','image/jpg':'.jpg','image/webp':'.webp',
  'image/gif':'.gif','image/svg+xml':'.svg','image/bmp':'.bmp','image/avif':'.avif',
  'image/x-icon':'.ico','image/vnd.microsoft.icon':'.ico','application/pdf':'.pdf',
  'text/plain':'.txt','text/html':'.html','text/markdown':'.md','application/json':'.json',
  'text/csv':'.csv','application/xml':'.xml','text/xml':'.xml','application/zip':'.zip',
  'application/gzip':'.gz','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'.xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'.docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':'.pptx',
  'audio/mpeg':'.mp3','audio/wav':'.wav','video/mp4':'.mp4','video/webm':'.webm'
});
function allowedUrl(value,websocket=false){
  if(typeof value!=='string'||value.length>8192)return false;try{const u=new URL(value),h=u.hostname.toLowerCase();
    if(!(u.protocol==='https:'||websocket&&u.protocol==='wss:')||u.username||u.password||h.endsWith('.')||!h.includes('.')||
       /(?:^|\.)(?:localhost|local|internal|test|invalid|home|lan|arpa)$/.test(h)||u.port&&u.port!=='443')return false;
    // Public web guests never inherit an operator's local browsing access.
    return !net.isIP(h.replace(/^\[|\]$/g,''))&&/^[a-z0-9.-]+$/.test(h)&&/[a-z]/.test(h.split('.').at(-1));
  }catch{return false;}
}
// Explicit operator navigation is not the same privilege as a request from a page.
// Keep ordinary Internet tabs on their existing network policy. A local tab has
// no preload/IPC, and gets its own cookie jar and an exact, pinned local origin.
function localOrigin(value,ws=false){
  if(typeof value!=='string'||value.length>8192||!/^(?:https?|wss?):\/\/(?!\/)/i.test(value)||/[\s\\\x00-\x1f\x7f]/.test(value))return null;
  try{
    const u=new URL(value);if(u.username||u.password||!(['http:','https:'].includes(u.protocol)||ws&&['ws:','wss:'].includes(u.protocol)))return null;
    const h=u.hostname.toLowerCase().replace(/\.$/,''),ip=h.replace(/^\[|\]$/g,'');
    const lanName=/^(?:[a-z0-9-]+\.)+(?:local|lan|home|internal)$/.test(h);
    if(!(h==='localhost'||h.endsWith('.localhost')||lanName||net.isIPv4(ip)&&/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip)||net.isIPv6(ip)&&(ip==='::1'||/^f[cd]/.test(ip))))return null;
    return u.origin.replace(/^ws(s?):/,'http$1:');
  }catch{return null;}
}
const PLUGIN_STATIC_MIME=Object.freeze({
  '.html':'text/html; charset=UTF-8','.htm':'text/html; charset=UTF-8','.css':'text/css; charset=UTF-8',
  '.js':'application/javascript; charset=UTF-8','.mjs':'application/javascript; charset=UTF-8',
  '.json':'application/json; charset=UTF-8','.svg':'image/svg+xml','.png':'image/png',
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif',
  '.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf',
  '.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg','.txt':'text/plain; charset=UTF-8'
});
function pluginStaticOrigin(value){
  if(typeof value!=='string'||value.length>2048||/[\s\\\x00-\x1f\x7f]/.test(value))return null;
  const m=/^oxplugin:\/\/([a-z][a-z0-9-]{0,47})\//i.exec(value);
  if(!m)return null;
  try{
    const u=new URL(value);
    if(u.protocol!=='oxplugin:'||u.username||u.password)return null;
    const pid=m[1].toLowerCase();
    return 'oxplugin://'+pid;
  }catch{return null;}
}
function interactiveUrl(value){return Boolean(localOrigin(value)||allowedUrl(value));}
function guestRequest(url,type,origin){
  if(typeof url!=='string')return false;
  if(url==='about:blank')return true;
  if(origin&&origin.startsWith('oxplugin://')){
    if(pluginStaticOrigin(url)===origin)return true;
    if(type==='mainFrame'||type==='subFrame')return false;
    if(allowedUrl(url,true)||url.startsWith('data:'))return true;
    if(url.startsWith('blob:')){
      if(/^blob:null\/[0-9a-z-]+$/i.test(url))return true;
      try{const inner=new URL(url.slice(5));return inner.origin===origin;}catch{}
    }
    return false;
  }
  if(origin && localOrigin(url,true)===origin)return true;
  if(type==='mainFrame'||type==='subFrame')return !origin&&allowedUrl(url);
  if(allowedUrl(url,true)||url.startsWith('data:'))return true;
  if(url.startsWith('blob:')){
    if(/^blob:null\/[0-9a-z-]+$/i.test(url))return true;
    try{const inner=new URL(url.slice(5));return origin?inner.origin===origin:allowedUrl(inner.href);}catch{}
  }
  return false;
}
const reservedDownloadPaths=new Set();
function uniqueDownloadPath(dir,filename){
  const baseDir=dir||process.cwd();
  const ext=path.extname(filename);
  const stem=ext?filename.slice(0,-ext.length):filename;
  const taken=p=>reservedDownloadPaths.has(p.toLowerCase())||fs.existsSync(p);
  let candidate=path.join(baseDir,filename);
  if(!taken(candidate)){reservedDownloadPaths.add(candidate.toLowerCase());return candidate;}
  for(let n=1;n<=999;n++){
    candidate=path.join(baseDir,`${stem} (${n})${ext}`);
    if(!taken(candidate)){reservedDownloadPaths.add(candidate.toLowerCase());return candidate;}
  }
  const fallback=path.join(baseDir,`${stem}-${Date.now()}-${Math.random().toString(36).slice(2,6)}${ext}`);
  reservedDownloadPaths.add(fallback.toLowerCase());
  return fallback;
}
function releaseDownloadPath(p){
  if(typeof p==='string'&&p)reservedDownloadPaths.delete(p.toLowerCase());
}
function moveFileSafe(src,dest){
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  try{fs.renameSync(src,dest);}
  catch(err){
    if(err&&err.code==='EXDEV'){fs.copyFileSync(src,dest);try{fs.unlinkSync(src);}catch{}}
    else throw err;
  }
}
function guestBounds(b,size){if(!b||!['x','y','width','height'].every(k=>Number.isFinite(b[k])))fail('invalid');
  const x=Math.max(0,Math.round(b.x)),y=Math.max(36,Math.round(b.y));
  return {x,y,width:Math.max(0,Math.min(Math.round(b.width),size[0]-x)),height:Math.max(0,Math.min(Math.round(b.height),size[1]-y))};
}
function mimeFromDataUrl(url){
  if(typeof url!=='string'||!url.startsWith('data:'))return '';
  const m=/^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)/i.exec(url);
  return m?m[1].toLowerCase():'';
}
function suggestDownloadFilename(rawName,mimeType,url){
  const cleanMime=String(mimeType||'').split(';')[0].trim().toLowerCase()||mimeFromDataUrl(url);
  const extFromMime=MIME_EXT[cleanMime]||'';
  let base=typeof rawName==='string'?rawName.trim():'';
  if(!base&&typeof url==='string'&&!/^(?:data|blob):/i.test(url)){
    try{const seg=decodeURIComponent(new URL(url).pathname.split('/').pop()||'');if(seg)base=seg;}catch{}
  }
  base=base.replace(/^.*[\\/]/,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/^\.+/, '').trim();
  if(cleanMime.startsWith('image/')&&/^download(\.[a-z0-9]+)?$/i.test(base))base='image'+path.extname(base);
  if(!base||base==='download')base=cleanMime.startsWith('image/')?'image':'download';
  if(base.length>120){
    const ext=path.extname(base);
    base=base.slice(0,Math.max(1,120-ext.length))+ext;
  }
  if(!path.extname(base)&&extFromMime)base+=extFromMime;
  return base;
}
function canDownloadRequest(url,origin){
  return guestRequest(url,'subResource',origin);
}
function buildBrowserContextMenuSpec(params={},nav={},origin=null){
  const items=[];
  const pushSep=()=>{if(items.length&&items[items.length-1].type!=='separator')items.push({type:'separator'});};
  const srcURL=typeof params.srcURL==='string'?params.srcURL:'';
  const linkURL=typeof params.linkURL==='string'?params.linkURL:'';
  const sel=typeof params.selectionText==='string'?params.selectionText.trim():'';
  const flags=params.editFlags||{};
  if(params.mediaType==='image'&&srcURL){
    if(canDownloadRequest(srcURL,origin))items.push({id:'save-image',label:'图片另存为…'});
    items.push({id:'copy-image',label:'复制图片'});
    if(!srcURL.startsWith('data:')||srcURL.length<=16384)items.push({id:'copy-image-url',label:'复制图片地址'});
  }
  if(linkURL){
    pushSep();
    if(interactiveUrl(linkURL))items.push({id:'open-link-external',label:'在默认浏览器中打开链接'});
    items.push({id:'copy-link-url',label:'复制链接地址'});
    if(canDownloadRequest(linkURL,origin))items.push({id:'save-link',label:'链接另存为…'});
  }
  if(params.isEditable){
    pushSep();
    items.push({id:'undo',label:'撤销',enabled:Boolean(flags.canUndo)});
    items.push({id:'redo',label:'重做',enabled:Boolean(flags.canRedo)});
    pushSep();
    items.push({id:'cut',label:'剪切',enabled:Boolean(flags.canCut)});
    items.push({id:'copy',label:'复制',enabled:Boolean(flags.canCopy)});
    items.push({id:'paste',label:'粘贴',enabled:Boolean(flags.canPaste)});
    items.push({id:'select-all',label:'全选',enabled:flags.canSelectAll!==false});
  }else if(sel){
    pushSep();
    items.push({id:'copy',label:'复制',enabled:flags.canCopy!==false});
  }
  pushSep();
  items.push({id:'back',label:'后退',enabled:Boolean(nav.canBack)});
  items.push({id:'forward',label:'前进',enabled:Boolean(nav.canForward)});
  items.push({id:'reload',label:'刷新',enabled:true});
  if(nav.pageUrl&&interactiveUrl(nav.pageUrl))items.push({id:'copy-page-url',label:'复制页面网址',enabled:true});
  return items;
}
class Browsers{
  constructor(win,notify,opts={}){
    this.win=win;this.notify=notify;this.tabs=new Map();this.visible=null;
    this.pendingSaves=new Map();this.savePromptOpen=false;
    this.pluginsDir=typeof opts.pluginsDir==='string'?opts.pluginsDir:'';
    this.onBeforeSaveDialog=typeof opts.onBeforeSaveDialog==='function'?opts.onBeforeSaveDialog:null;
    this.mux=new DebuggerMux();
    this.agent=new BrowserAgent({interactiveUrl,captureDir:opts.captureDir,mux:this.mux,onCdpEvent:opts.onCdpEvent});
    this.mirror=new BrowserMirror({mux:this.mux,interactiveUrl,onDirty:opts.onMirrorDirty,getPersistedBrowserTabs:opts.getPersistedBrowserTabs});
  }
  _consumePendingSave(wc,url,urlChain=[]){
    const list=this.pendingSaves.get(wc);
    if(!list||!list.length)return null;
    const now=Date.now();
    const fresh=list.filter(x=>now-x.at<30000);
    const urls=new Set([url,...(Array.isArray(urlChain)?urlChain:[])]);
    const idx=fresh.findIndex(x=>urls.has(x.url));
    if(idx>=0){
      const match=fresh.splice(idx,1)[0];
      if(fresh.length)this.pendingSaves.set(wc,fresh);else this.pendingSaves.delete(wc);
      return match;
    }
    if(fresh.length)this.pendingSaves.set(wc,fresh);else this.pendingSaves.delete(wc);
    return null;
  }
  _hasPendingSave(wc,url){
    const list=this.pendingSaves.get(wc);
    if(!list||!list.length)return false;
    const now=Date.now();
    return list.some(x=>now-x.at<30000&&x.url===url);
  }
  requestSave(wc,url,origin,kind='file',opts={}){
    if(!wc||wc.isDestroyed()||!canDownloadRequest(url,origin))return false;
    const list=this.pendingSaves.get(wc)||[];
    list.push({
      url,
      kind,
      prompt:opts?.prompt===true,
      savePath:typeof opts?.savePath==='string'&&opts.savePath?opts.savePath:null,
      at:Date.now()
    });
    this.pendingSaves.set(wc,list.slice(-8));
    wc.downloadURL(url);
    return true;
  }
  _promptAndSave(wc,url,origin,kind='file'){
    if(!wc||wc.isDestroyed()||!canDownloadRequest(url,origin))return false;
    if(this.onBeforeSaveDialog)return this.requestSave(wc,url,origin,kind);
    if(this.savePromptOpen||!this.win||this.win.isDestroyed())return false;
    return this.requestSave(wc,url,origin,kind,{prompt:true});
  }
  _showContextMenu(id,wc,origin,params){
    if(!wc||wc.isDestroyed()||!this.win||this.win.isDestroyed())return;
    const {Menu,clipboard,shell}=require('electron');
    const pageUrl=wc.getURL();
    const spec=buildBrowserContextMenuSpec(params,{
      canBack:wc.navigationHistory.canGoBack(),
      canForward:wc.navigationHistory.canGoForward(),
      pageUrl
    },origin);
    if(!spec.length)return;
    const template=spec.map(item=>{
      if(item.type==='separator')return {type:'separator'};
      return {
        label:item.label,
        enabled:item.enabled!==false,
        click:()=>{
          if(wc.isDestroyed())return;
          if(item.id==='save-image')void this._promptAndSave(wc,params.srcURL,origin,'image');
          else if(item.id==='copy-image')wc.copyImageAt(params.x,params.y);
          else if(item.id==='copy-image-url')clipboard.writeText(params.srcURL);
          else if(item.id==='open-link-external'&&interactiveUrl(params.linkURL))void shell.openExternal(params.linkURL).catch(()=>{});
          else if(item.id==='copy-link-url')clipboard.writeText(params.linkURL);
          else if(item.id==='save-link')void this._promptAndSave(wc,params.linkURL,origin,'file');
          else if(item.id==='undo')wc.undo();
          else if(item.id==='redo')wc.redo();
          else if(item.id==='cut')wc.cut();
          else if(item.id==='copy')wc.copy();
          else if(item.id==='paste')wc.paste();
          else if(item.id==='select-all')wc.selectAll();
          else if(item.id==='back'&&wc.navigationHistory.canGoBack())wc.navigationHistory.goBack();
          else if(item.id==='forward'&&wc.navigationHistory.canGoForward())wc.navigationHistory.goForward();
          else if(item.id==='reload')wc.reload();
          else if(item.id==='copy-page-url'&&interactiveUrl(pageUrl))clipboard.writeText(pageUrl);
        }
      };
    });
    Menu.buildFromTemplate(template).popup({window:this.win});
  }
  setup(origin){
    const isPluginStatic=Boolean(origin&&origin.startsWith('oxplugin://'));
    const pluginId=isPluginStatic?origin.slice('oxplugin://'.length):'';
    const partition=isPluginStatic
      ? 'persist:ox-plugin-static-'+pluginId
      : (origin?'persist:ox-browser-local-'+require('node:crypto').createHash('sha256').update(origin).digest('hex'):'persist:ox-browser-only-v1');
    const {app,session}=require('electron');
    const s=session.fromPartition(partition);
    if(configuredSessions.has(s))return s;
    if(isPluginStatic){
      const {resolvePluginEntryFile}=require('../tools/plugins.cjs');
      s.protocol.handle('oxplugin',async request=>{
        if(request.method!=='GET'||pluginStaticOrigin(request.url)!==origin)return new Response(null,{status:403});
        let rel='';
        try{rel=decodeURIComponent(new URL(request.url).pathname).replace(/^\/+/,'');}catch{return new Response(null,{status:400});}
        const file=resolvePluginEntryFile(this.pluginsDir,pluginId,rel);
        if(!file)return new Response(null,{status:404});
        const ext=path.extname(file).toLowerCase();
        const mime=PLUGIN_STATIC_MIME[ext]||'application/octet-stream';
        try{
          const body=await fs.promises.readFile(file);
          return new Response(body,{headers:{'Content-Type':mime,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'}});
        }catch{return new Response(null,{status:404});}
      });
    }
    s.setPermissionCheckHandler((_wc,permission)=>permission==='clipboard-sanitized-write');
    s.setPermissionRequestHandler((_wc,permission,done)=>done(permission==='clipboard-sanitized-write'));
    s.setDevicePermissionHandler(()=>false);
    s.on('will-download',(event,item,wc)=>{
      const meta=wcRegistry.get(wc);
      if(!meta||!meta.browser||wc.isDestroyed()){event.preventDefault();return;}
      const url=item.getURL();
      const chain=typeof item.getURLChain==='function'?item.getURLChain():[];
      const explicit=meta.browser._consumePendingSave(wc,url,chain);
      // Never allow background tabs or cross-boundary URLs to trigger downloads.
      const isVisibleTab=meta.browser.visible===meta.id;
      if(!canDownloadRequest(url,meta.origin)||(!explicit&&!isVisibleTab)){
        event.preventDefault();return;
      }
      const filename=suggestDownloadFilename(item.getFilename(),item.getMimeType(),url);
      let downloadsDir='';
      try{downloadsDir=app.getPath('downloads');}catch{}
      const defaultPath=downloadsDir?path.join(downloadsDir,filename):filename;
      const title=explicit?.kind==='image'?'图片另存为':'保存文件';
      let savePath=explicit?.savePath||null;
      let reservedPath=null;
      if(!savePath&&meta.browser.onBeforeSaveDialog){
        const customPath=meta.browser.onBeforeSaveDialog({item,url,filename,defaultPath,title,explicit:Boolean(explicit)});
        if(customPath===false){event.preventDefault();return;}
        if(typeof customPath==='string'&&customPath)savePath=customPath;
      }
      if(!savePath&&explicit?.prompt&&!meta.browser.savePromptOpen&&meta.browser.win&&!meta.browser.win.isDestroyed()){
        const tempPath=uniqueDownloadPath(app.getPath('temp'),`.ox-save-${Date.now()}-${filename}`);
        reservedPath=tempPath;
        try{fs.mkdirSync(path.dirname(tempPath),{recursive:true});}catch{}
        item.setSavePath(tempPath);
        const donePromise=new Promise(ok=>item.once('done',(_e,state)=>ok(state)));
        meta.browser.savePromptOpen=true;
        const {dialog}=require('electron');
        const dialogPromise=dialog.showSaveDialog(meta.browser.win,{title,defaultPath})
          .catch(()=>({canceled:true}))
          .finally(()=>{meta.browser.savePromptOpen=false;});
        void Promise.all([donePromise,dialogPromise]).then(([state,picked])=>{
          try{
            if(state==='completed'&&!picked?.canceled&&picked?.filePath){
              moveFileSafe(tempPath,picked.filePath);
              const savedName=path.basename(picked.filePath);
              if(!wc.isDestroyed())meta.browser.notify({id:meta.id,downloadNotice:{tone:'ok',text:`已保存文件：${savedName}`,path:picked.filePath,filename:savedName}});
            }else{
              try{fs.unlinkSync(tempPath);}catch{}
              if(state==='interrupted'&&!wc.isDestroyed()){
                meta.browser.notify({id:meta.id,downloadNotice:{tone:'warn',text:`下载失败：${filename}`,filename}});
              }
            }
          }catch{
            try{fs.unlinkSync(tempPath);}catch{}
            if(!wc.isDestroyed())meta.browser.notify({id:meta.id,downloadNotice:{tone:'warn',text:`保存失败：${filename}`,filename}});
          }finally{
            releaseDownloadPath(reservedPath);
          }
        });
        return;
      }
      if(!savePath){
        savePath=uniqueDownloadPath(downloadsDir||app.getPath('temp'),filename);
        reservedPath=savePath;
      }
      try{fs.mkdirSync(path.dirname(savePath),{recursive:true});}catch{}
      item.setSavePath(savePath);
      const savedName=path.basename(savePath);
      item.once('done',(_e,state)=>{
        releaseDownloadPath(reservedPath);
        if(wc.isDestroyed())return;
        if(state==='completed'){
          meta.browser.notify({id:meta.id,downloadNotice:{tone:'ok',text:`已保存文件：${savedName}`,path:savePath,filename:savedName}});
        }else if(state==='interrupted'){
          meta.browser.notify({id:meta.id,downloadNotice:{tone:'warn',text:`下载失败：${savedName}`,path:savePath,filename:savedName}});
        }
      });
    });
    s.webRequest.onBeforeRequest((d,cb)=>{
      let ok=guestRequest(d.url,d.resourceType,origin);
      if(!ok&&d.resourceType==='mainFrame'&&d.webContents&&wcRegistry.get(d.webContents)?.browser?._hasPendingSave(d.webContents,d.url)){
        ok=canDownloadRequest(d.url,origin);
      }
      cb({cancel:!ok});
    });
    configuredSessions.add(s);
    return s;
  }
  send(id,error){const v=this.tabs.get(id);if(!v||v.webContents.isDestroyed())return;const wc=v.webContents;
    this.notify({id,url:wc.getURL(),title:wc.getTitle().slice(0,120),canBack:wc.navigationHistory.canGoBack(),canForward:wc.navigationHistory.canGoForward(),...this.agent.status(id),...this.mirror.statusForTab(id),...(error?{error}:{})});}
  hide(){if(this.visible){const v=this.tabs.get(this.visible);if(v&&this.win.contentView.children.includes(v))this.win.contentView.removeChildView(v);this.visible=null;}}
  state(id){const wc=this.tabs.get(id)?.webContents;if(!wc||wc.isDestroyed())fail('notFound');let origin=null;
    try{const u=new URL(wc.getURL());if(interactiveUrl(u.href))origin=u.origin;}catch{}
    return {id,origin,title:wc.getTitle().slice(0,120),canBack:wc.navigationHistory.canGoBack(),canForward:wc.navigationHistory.canGoForward(),...this.agent.status(id),...this.mirror.statusForTab(id)};}
  async operate(name,input={}){
    if(name==='browser.granted')return this.agent.listGranted(this);
    if(name==='browser.claimPrepare')return this.agent.claimPlan(this,input.id,allowedUrl);
    if(name==='browser.claim'||name==='browser.claimApproved'||name==='browser.release'){
      const {id}=input,v=this.tabs.get(id),wc=v?.webContents;
      if(!wc||wc.isDestroyed())fail('notFound');
      let result;
      if(name!=='browser.release')result=this.agent.claim(this,id,allowedUrl,name==='browser.claimApproved'?input.plan:null);
      else{
        if(!this.agent.grants.get(id)?.selfClaimed)fail('denied');
        result=this.agent.revoke(id,wc);
      }
      this.send(id);
      return result;
    }
    // Self-claim permits normal page actions, not raw debugger or storage access.
    if(this.agent.grants.get(input.id)?.selfClaimed&&
      (name==='browser.eval'||name==='browser.storage'||name.startsWith('browser.cdp.')))fail('denied');
    if(name==='browser.snapshot')return await this.agent.snapshot(this,input);
    if(name==='browser.click')return await this.agent.click(this,input);
    if(name==='browser.type')return await this.agent.type(this,input);
    if(name==='browser.scroll')return await this.agent.scroll(this,input);
    if(name==='browser.screenshot')return await this.agent.screenshot(this,input);
    if(name==='browser.eval')return await this.agent.eval(this,input);
    if(name==='browser.storage')return await this.agent.storage(this,input);
    if(name==='browser.handoff')return this.agent.handoff(this,input);
    if(name==='browser.cdp.send')return await this.agent.cdpSend(this,input);
    if(name==='browser.cdp.subscribe')return await this.agent.cdpSubscribe(this,input);
    if(name==='browser.cdp.poll')return await this.agent.cdpPoll(this,input);
    if(name==='browser.cdp.unsubscribe')return await this.agent.cdpUnsubscribe(this,input);
    fail('unsupported');
  }
  async mirrorCall(payload){return await this.mirror.call(this,payload);}
  async mirrorRelease(payload){return await this.mirror.release(this,payload);}
  async mirrorDisconnect(connectorId){return await this.mirror.onConnectorDisconnect(this,connectorId);}
  action(i){
    if(typeof i?.id!=='string'||!i.id.startsWith('browser:')||!uuid(i.id.slice(8)))fail('invalid');
    const {id,action}=i;let v=this.tabs.get(id);
    const targetOrigin=u=>localOrigin(u)||pluginStaticOrigin(u);
    const openableUrl=u=>interactiveUrl(u)||Boolean(pluginStaticOrigin(u));
    if(action==='navigate'&&v&&openableUrl(i.url)&&v.localOrigin!==targetOrigin(i.url)){
      // User changed the trust boundary in the address bar. Do not lend the old
      // WebContents the new session (or let redirects change the pinned origin).
      const bounds=this.visible===id?v.getBounds():null;
      const hadMirror=this.mirror.active&&this.mirror.active.tabId===id;
      const hadAgentGrant=this.agent.grants.has(id)&&!this.agent.grants.get(id).selfClaimed;
      if(id===this.visible)this.hide();
      this.agent.onClose(id,v.webContents);
      this.mux.onClose(id,v.webContents);
      this.tabs.delete(id);this.pendingSaves.delete(v.webContents);
      v.webContents.close({waitForBeforeUnload:false});
      this.action({id,action:'open',url:i.url});
      if(bounds)this.action({id,action:'show',bounds});
      const nv=this.tabs.get(id);
      if(nv){
        if(hadAgentGrant){try{this.agent.grant(id,nv.webContents,i.url);this.send(id);}catch{}}
        if(hadMirror)this.mirror.onTabRebound(this,id,nv.webContents);
      }
      return {id};
    }
    if(action==='open'){
      if(!openableUrl(i.url))fail('invalid');
      if(!v){
        const {WebContentsView}=require('electron');
        const origin=targetOrigin(i.url);
        v=new WebContentsView({webPreferences:{session:this.setup(origin),preload:path.join(__dirname,'browser-webgl-preload.cjs'),backgroundThrottling:false,nodeIntegration:false,nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false,allowRunningInsecureContent:false,devTools:false,enableWebSQL:false,safeDialogs:true}});
        v.localOrigin=origin;
        rememberSite(v,i.url,true);
        this.tabs.set(id,v);const wc=v.webContents;
        wcRegistry.set(wc,{browser:this,origin,id});
        wc.setWindowOpenHandler(({url,disposition,referrer})=>{
          const isActiveOrMirrored = this.visible===id || this.mirror.active?.tabId===id;
          if(isActiveOrMirrored&&typeof url==='string'&&!wc.isDestroyed()){
            let samePageOrigin=false;
            try{
              const pageOrigin=new URL(wc.getURL()).origin;
              const refOrigin=referrer?.url?new URL(referrer.url).origin:pageOrigin;
              samePageOrigin=Boolean(pageOrigin&&pageOrigin!=='null'&&refOrigin===pageOrigin);
            }catch{}
            if(disposition==='save-to-disk'&&canDownloadRequest(url,origin)){
              setImmediate(()=>{if(!wc.isDestroyed())this.requestSave(wc,url,origin,'file');});
            }else if(samePageOrigin&&guestRequest(url,'mainFrame',origin)){
              setImmediate(()=>{if(!wc.isDestroyed())void wc.loadURL(url).catch(()=>{});});
            }else if(origin&&allowedUrl(url)){
              setImmediate(()=>{if(!wc.isDestroyed())this.notify({id,openExternalTabUrl:url});});
            }else if(samePageOrigin&&canDownloadRequest(url,origin)){
              setImmediate(()=>{if(!wc.isDestroyed())this.requestSave(wc,url,origin,'file');});
            }
          }
          return {action:'deny'};
        });wc.on('will-attach-webview',e=>e.preventDefault());
        wc.on('will-navigate',(e,url)=>{
          const nextUrl=typeof url==='string'?url:e.url;
          if(!guestRequest(nextUrl,'mainFrame',origin)){
            e.preventDefault();
            if(origin&&allowedUrl(nextUrl)&&(this.visible===id||this.mirror.active?.tabId===id)){
              this.notify({id,openExternalTabUrl:nextUrl});
            }
          }
        });
        wc.on('context-menu',(_e,params)=>this._showContextMenu(id,wc,origin,params));
        wc.on('did-start-navigation',(e,url,isInPlace,isMainFrame)=>{
          const main=typeof isMainFrame==='boolean'?isMainFrame:Boolean(e?.isMainFrame);
          const sameDoc=typeof isInPlace==='boolean'?isInPlace:Boolean(e?.isSameDocument);
          if(main&&!sameDoc){
            const navUrl=typeof url==='string'?url:(e?.url||wc.getURL());
            this.agent.onNavigation(id,wc,navUrl);
            this.mirror.onTabNavigation(this,id,wc,navUrl);
          }
        });
        wc.on('did-navigate',(_e,url)=>{const navUrl=typeof url==='string'?url:wc.getURL();rememberSite(v,navUrl);this.agent.onNavigation(id,wc,navUrl);this.mirror.onTabNavigation(this,id,wc,navUrl,false);this.send(id);});
        wc.on('did-navigate-in-page',(_e,url)=>{const navUrl=typeof url==='string'?url:wc.getURL();this.agent.onNavigation(id,wc,navUrl);this.mirror.onTabNavigation(this,id,wc,navUrl,true);this.send(id);});
        for(const ev of ['page-title-updated','did-finish-load'])wc.on(ev,()=>this.send(id));
        wc.on('did-fail-load',(_e,code,_desc,_url,main)=>{if(main&&code!==-3)this.send(id,'此网页未能打开');});
        void wc.loadURL(i.url).catch(()=>this.send(id,'此网页未能打开'));
      }
    }else if(action==='close'){if(id===this.visible)this.hide();if(v){this.mirror.onTabClose(this,id);this.agent.onClose(id,v.webContents);this.mux.onClose(id,v.webContents);this.tabs.delete(id);this.pendingSaves.delete(v.webContents);v.webContents.close({waitForBeforeUnload:false});}}
    else if(action==='hide'){if(id===this.visible)this.hide();}
    else {if(!v)fail('notFound');
      if(action==='show'){const b=guestBounds(i.bounds,this.win.getContentSize());if(!b.width||!b.height){this.hide();return {id};}
        if(this.visible!==id)this.hide();
        if(!this.win.contentView.children.includes(v))this.win.contentView.addChildView(v);
        this.visible=id;v.setBounds(b);}
      else if(action==='grant'){const res=this.agent.grant(id,v.webContents);this.send(id);return res;}
      else if(action==='revoke'){const res=this.agent.revoke(id,v.webContents,'',{pauseSelfClaim:true});this.send(id);return res;}
      else if(action==='revokeMirror'){void this.mirror.revokeForTab(this,id,'desktop_revoked');return {id,revoked:true};}
      else if(action==='clearNotice'){this.agent.clearNotice(id);this.send(id);return {id};}
      else if(action==='navigate'){if(!openableUrl(i.url))fail('denied');rememberSite(v,i.url,true);this.agent.onNavigation(id,v.webContents,i.url);this.mirror.onTabNavigation(this,id,v.webContents,i.url);this.send(id);void v.webContents.loadURL(i.url).catch(()=>this.send(id,'此网页未能打开'));}
      else if(action==='reload')v.webContents.reload();
      else if(action==='back'&&v.webContents.navigationHistory.canGoBack())v.webContents.navigationHistory.goBack();
      else if(action==='forward'&&v.webContents.navigationHistory.canGoForward())v.webContents.navigationHistory.goForward();
      else if(!['back','forward'].includes(action))fail('invalid');
    }return {id};
  }
  close(){for(const [id,v] of this.tabs){this.mirror.onTabClose(this,id);this.agent.onClose(id,v.webContents);this.mux.onClose(id,v.webContents);this.tabs.delete(id);this.pendingSaves.delete(v.webContents);if(!v.webContents.isDestroyed())v.webContents.close({waitForBeforeUnload:false});}}
}
module.exports={Browsers,allowedUrl,interactiveUrl,localOrigin,pluginStaticOrigin,guestRequest,guestBounds,suggestDownloadFilename,uniqueDownloadPath,releaseDownloadPath,moveFileSafe,canDownloadRequest,buildBrowserContextMenuSpec};
