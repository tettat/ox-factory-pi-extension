'use strict';
const { app, BrowserWindow, ipcMain, protocol, session, Menu,dialog,shell:systemShell } = require('electron');
const {previewKey}=require('./workspace/raster.cjs'),{nativeCandidate,createFileAccessHost}=require('./workspace/files.cjs');
const { mkdirSync, mkdtempSync } = require('node:fs');
const { readFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {spawn}=require('node:child_process');
const {CoreManager}=require('./service/manager.cjs'),channel=require('./service/channel.cjs');
const {openBusiness}=require('./service/business.cjs');
const { publicError, DeskError,keys,fail } = require('./core/errors.cjs');
const { ENTRY, CSP, assetFor, trustedSender } = require('./host-policy.cjs');
const {avatarKey}=require('./core/employee-avatar.cjs');
const chatImageRoute=require('./workspace/chat-image-response.cjs');
const projectPhotoRoute=require('./core/project-home-image.cjs');
const {PdfHost}=require('./workspace/pdf-host.cjs');
const {TileServer,tileKey}=require('./workspace/large-image.cjs'),tiles=new TileServer();
const diagnostic = app.commandLine.hasSwitch('self-check');
const profileLogin=require('./core/codex-profile-login.cjs').loginController();
const {legacyBuild}=require('./service/account-transfer-routes.cjs');
const accountLifecycle={},legacyAccounts=()=>!!manager?.peer&&legacyBuild(manager.remoteBuild);
const scratch = diagnostic ? mkdtempSync(path.join(os.tmpdir(), 'ox-desktop-check-')) : null;
const profile = scratch ? path.join(scratch, 'first-install') : path.join(app.getPath('appData'), 'OxFactoryDesktopPreview');
const usageBridge=require('./service/usage-window.cjs').legacyUsage({dir:path.join(profile,'workspace-v1'),legacyConnected:legacyAccounts,changed:push});
mkdirSync(profile, { recursive: true, mode: 0o700 });
const shellProfile=path.join(profile,'ui-v2');mkdirSync(shellProfile,{recursive:true,mode:0o700});
const layout=new (require('./workspace/layout.cjs').LayoutStore)(profile,require('electron').safeStorage);
const {ApprovalPrefs,ruleForApproval}=require('./core/approval-prefs.cjs');
const approvalPrefs=new ApprovalPrefs(profile);
const pendingUiApprovals=new Map();
app.setPath('userData', shellProfile);
app.setPath('sessionData', shellProfile);
app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  { scheme: 'oxdesk', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // Only the isolated, preload-free PDF WebContentsView receives this scheme.
  { scheme: 'oxpdf', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // Only isolated plugin static WebContentsViews receive this scheme (pinned per pluginId).
  { scheme: 'oxplugin', privileges: { standard: true, secure: true, supportFetchAPI: true } }
]);
let win = null, manager=null, local=null,browsers=null,pdfHost=null,lastWorkspace=null,fixtureFileAccessPrompt=null,fixtureTerminalLaunch=null;
const isFixture=()=>!app.isPackaged&&process.defaultApp&&(app.commandLine.hasSwitch('ox-test-home')||/^(?:ox-(?:workbench-test|core-check)|oxdesk-portrait-read)-[a-z0-9]+$/i.test(path.basename(app.getPath('appData'))));
const trustedWindow=()=>Boolean(win&&!win.isDestroyed()&&win.webContents.getURL().split('#')[0]===ENTRY);
const business=(n,i)=>local?local.dispatch(n,i):manager.call(n,i);
const windowState=()=>({maximized:Boolean(win?.isMaximized())});
const fileAccessHost=createFileAccessHost({
  getAccess:()=>business('workspace.fileAccess'),
  setAccess:allowed=>allowed?business('native.fileAccess',{allowed:true}):(pdfHost?.closeAll(),business('workspace.configureFileAccess',{action:'revoke'})),
  isReady:trustedWindow,
  isSuppressed:()=>(diagnostic||isFixture())&&!fixtureFileAccessPrompt,
  prompt:async()=>{
    if(fixtureFileAccessPrompt)return (await fixtureFileAccessPrompt())===true;
    if(diagnostic||isFixture()||!trustedWindow())return false;
    const r=await dialog.showMessageBox(win,{type:'question',title:'本机文件只读访问',message:'允许在此窗口只读浏览这台电脑上的磁盘和文件夹？',
      detail:'按你的 Windows 权限只读浏览本地磁盘和可移动盘。此授权仅供你在客户端使用，不授予员工、插件或网页，也不执行文件。你可随时撤销。',
      buttons:['暂不','允许'],defaultId:0,cancelId:0,noLink:true});
    return r.response===1;
  }
});
async function pick(title){if(diagnostic)fail('denied');const v=await dialog.showOpenDialog(win,{title,properties:['openDirectory']});return v.canceled?null:v.filePaths[0];}
let folderPicking;
function requestFolderGrant(actor='operator'){
  const isOp=actor==='operator'||actor==='ui';
  const run=async()=>{const p=await pick('选择允许浏览的文件夹');return p?await business('files.grant',isOp?p:{path:p,actor:'tool',allowBroad:false}):null;};
  if(!isOp)return run();
  if(!folderPicking)folderPicking=run().finally(()=>{folderPicking=null;});
  return folderPicking;
}
function closePrompt(requestId){
  if(!pendingUiApprovals.delete(requestId))return;
  if(trustedWindow())win.webContents.send('desktop:approval',{type:'closed',requestId});
}
// Reconcile pending IDs only while a dialog is visible. This also works with
// an older, still-running background service without restarting any sessions.
let checkingApproval=false;
async function reconcileApprovals(){
  if(checkingApproval||!pendingUiApprovals.size||!trustedWindow())return;
  checkingApproval=true;
  try{
    const before=[...pendingUiApprovals.keys()];
    const list=(await business('approvals.list',{}))?.approvals;
    if(!Array.isArray(list))return;
    const live=new Set(list.map(item=>item.requestId));
    for(const id of before)if(!live.has(id))closePrompt(id);
  }catch{}finally{
    checkingApproval=false;
    if(pendingUiApprovals.size){const t=setTimeout(reconcileApprovals,1250);t.unref?.();}
  }
}
function push(data) {
  if(data.type==='approval.closed'){closePrompt(data.requestId);return;}
  if(!win||win.isDestroyed()||win.webContents.getURL().split('#')[0]!==ENTRY)return;
  if(data.type==='approval'){
    const i=data.input||{};
    const rule=ruleForApproval(data.name,i);
    if(i.once!==true&&approvalPrefs.isAutoApproved(rule.key)){
      void business('native.approval',{requestId:data.requestId,ok:true}).catch(()=>{});
      win.webContents.send('desktop:approval',{type:'auto',name:data.name,ruleKey:rule.key,ruleLabel:rule.label,label:String(i.label||rule.label).slice(0,120)});
      return;
    }
    const capLine=Array.isArray(i.capabilities)&&i.capabilities.length?'\n能力：'+i.capabilities.join('、'):'';
    const detail=data.name==='agy.commandOnce'?String(i.detail||''):data.name==='links.open'?String(i.detail||'').slice(0,8192)+(/^https:\/\//i.test(String(i.detail||''))?'':'\n文件仅限该文件；文件夹仅允许只读浏览。'):String(i.detail||'').slice(0,1200)+(capLine&&!Array.isArray(i.capabilities)?capLine:'');
    pendingUiApprovals.set(data.requestId,{ruleKey:rule.key,ruleLabel:rule.label,at:Date.now(),once:i.once===true});
    void reconcileApprovals();
    if(pendingUiApprovals.size>64){const first=pendingUiApprovals.keys().next().value;if(first)pendingUiApprovals.delete(first);}
    win.webContents.send('desktop:approval',{
      type:'request',
      requestId:data.requestId,
      name:String(data.name||''),
      ruleKey:rule.key,
      ruleLabel:i.once===true?null:rule.label,
      label:String(i.label||'需要你的确认').slice(0,120),
      detail,
      capabilities:Array.isArray(i.capabilities)?i.capabilities.slice(0,8).map(c=>String(c||'').slice(0,80)):[]
    });
  }else if(data.type==='native.command'){
    void (async()=>{
      let value;const n=data.name,i=data.input;
      if(n==='files.choose'){value=await requestFolderGrant(i?.actor||'ui');}
      else if(n==='files.location'){value=await require('./workspace/location.cjs').openLocation(i,{shell:systemShell,launch:fixtureTerminalLaunch||undefined});}
      else if(n==='links.systemWeb'){if(!require('./workspace/browser.cjs').interactiveUrl(i.url))fail('denied');
        try{await systemShell.openExternal(i.url);}catch{fail('nativeOpenFailed');}value=true;}
      else if(n==='links.systemFile'){const p=await nativeCandidate(i.path,{allowBroad:true,operatorRead:true});if(await systemShell.openPath(p))fail('nativeOpenFailed');value=true;}
      else if(n==='window.state')value={maximized:win.isMaximized(),bounds:win.getBounds()};
      else if(n==='window.toggleMaximize'){if(win.isMaximized())win.unmaximize();else win.maximize();value=windowState();}
      else if(n==='browser.state')value=browsers.state(i.id);
      else if(['browser.back','browser.forward','browser.reload','browser.navigate'].includes(n))value=browsers.action({...i,action:n.slice(8)});
      else if(['browser.granted','browser.claim','browser.claimPrepare','browser.claimApproved','browser.release','browser.snapshot','browser.click','browser.type','browser.scroll','browser.screenshot','browser.eval','browser.storage','browser.handoff','browser.cdp.send','browser.cdp.subscribe','browser.cdp.poll','browser.cdp.unsubscribe'].includes(n))value=await browsers.operate(n,i);
      else if(n==='mirror.call')value=await browsers.mirrorCall(i);
      else if(n==='mirror.release')value=await browsers.mirrorRelease(i);
      else if(n==='mirror.connectorDisconnect')value=await browsers.mirrorDisconnect(i?.connectorId);
      else fail('denied');
      return business('native.approval',{requestId:data.requestId,ok:true,value});
    })().catch(e=>business('native.approval',{requestId:data.requestId,ok:false,errorCode:publicError(e).code}).catch(()=>{}));
  }else if(['ui.command','plugins.changed','usage.changed','library.directoryChanged','projects.app.changed'].includes(data.type))win.webContents.send('desktop:tool-event',data);
  else win.webContents.send('desktop:change',data);
}
function installIpc() {
  const recover=require('./service/recovery.cjs').createRecovery({manager,appDir:path.dirname(process.execPath),
    script:app.isPackaged?path.join(process.resourcesPath,'factory-tools','recover-factory.ps1'):path.join(__dirname,'service','recover-factory.ps1'),
    enabled:!diagnostic&&!!manager&&process.platform==='win32'});
  const routes=Object.fromEntries(['providers','check','models','list','get','create','archive','configureSession','setEffort','send','library.list','library.get','library.live','library.assignedTasks','library.assignedTaskDetail',
    'library.status','library.talk','library.receipt','library.modelSwitchStatus','library.modelSwitch','library.queueControl','library.refreshUnread','library.markRead','library.branch','service.pair','tools.call','tools.list','workspace.publish','workspace.reply'].map(n=>[n,i=>business(n,i)]));
  Object.assign(routes,{
    ...require('./service/account-transfer-routes.cjs').accountTransferRoutes({
      business,dir:path.join(profile,'workspace-v1'),changed:push,diagnostic,
      legacyConnected:legacyAccounts,ensurePeer:()=>manager.ensure(),lifecycle:accountLifecycle,monitor:true
    }),
    create:async input=>{
      const record=await business('create',input);
      // The older runtime flattened explicit choices and inherited defaults.
      // Metadata failure must never turn a successful create into a replay.
      if(legacyAccounts())await accountLifecycle.created(input,record).catch(()=>{});
      return record;
    },
    'tools.call':async input=>{
      const fallback=()=>business('tools.call',input);
      if(diagnostic||!['usage.read','usage.workers'].includes(input?.name))return fallback();
      await manager.ensure();
      return usageBridge.call(input,fallback);
    },
    'library.branch':async input=>{
      const record=await business('library.branch',input);
      if(legacyAccounts())try{return accountLifecycle.branched(record);}catch{/* already created; never duplicate it */}
      return record;
    },
    'projectHome.add':i=>business('projectHome.add',projectPhotoRoute.fromRenderer(i)),
    'approvals.reply':async i=>{
      keys(i,['requestId','ok','remember']);
      if(!require('./core/errors.cjs').uuid(i.requestId)||typeof i.ok!=='boolean')fail('invalid');
      const meta=pendingUiApprovals.get(i.requestId)||null;
      if(!meta)return {ok:false,rules:approvalPrefs.list()};
      const won=await business('native.approval',{requestId:i.requestId,ok:i.ok});
      closePrompt(i.requestId);
      if(won===true&&i.ok&&i.remember===true&&!meta.once){
        approvalPrefs.setAutoApprove(meta.ruleKey,true,meta.ruleLabel);
      }
      return {ok:won===true&&i.ok,rules:approvalPrefs.list()};
    },
    'approvals.rules':()=>({rules:approvalPrefs.list()}),
    'accounts.login':i=>{if(diagnostic)fail('denied');return profileLogin.login(i);},
    ...require('./service/profile-catalog-compat.cjs').profileCatalogRoutes({
      call:business,accounts:require('./core/codex-accounts.cjs').codexAccounts(),
      legacyConnected:()=>!!manager?.peer && /^0\.1\.30-accounts\.[1-8]$/.test(manager.remoteBuild)
    }),
    'accounts.profileQuota':i=>business('accounts.profileQuota',i),
    'accounts.quota':i=>business('accounts.quota',i),
    'approvals.revoke':i=>{
      keys(i,['key']);
      if(typeof i.key!=='string'||!i.key.trim())fail('invalid');
      return {rules:approvalPrefs.revoke(i.key.trim())};
    },
    ...Object.fromEntries(['send','library.talk'].map(n=>[n,i=>require('./core/long-chat.cjs').sendText(business,n,i)])),
    ...Object.fromEntries(['get','library.get','library.live'].map(n=>[n,i=>require('./core/long-chat.cjs').readText(business,n,i)])),
    'chatImages.drafts':i=>business('chatImages.drafts',i),
    'chatImages.discard':i=>business('chatImages.discard',i),
    'chatImages.stage':i=>{
      keys(i,['scope','name','mimeType','bytes']);
      const b=i.bytes,len=b?.byteLength;
      if(!Number.isSafeInteger(len)||len<1||len>require('./core/chat-images.cjs').MAX)fail('chatImageLimit');
      if(!(b instanceof Uint8Array)&&!(b instanceof ArrayBuffer))fail('chatImageInvalid');
      const data=b instanceof ArrayBuffer?Buffer.from(b):Buffer.from(b.buffer,b.byteOffset,b.byteLength);
      return business('chatImages.stage',{scope:i.scope,name:i.name,mimeType:i.mimeType,data:data.toString('base64')});
    },
    'workspace.publish':async i=>{const r=await business('workspace.publish',i);lastWorkspace=i;pdfHost?.workspacePublished(i);return r;},
    'workspace.folder':()=>requestFolderGrant('operator'),
    'workspace.fileAccess':i=>fileAccessHost.fileAccess(i),
    'workspace.configureFileAccess':async i=>{const r=await fileAccessHost.configureFileAccess(i);if(i?.action==='revoke'||r?.mode!=='allowed')pdfHost?.closeAll();return r;},
    'workspace.pdf':i=>pdfHost?.handle(i),
    'workspace.restoreLayout':()=>layout.load(),
    // Native login choices are exclusive to the trusted shell, not the
    // browser action router shared by agents and phone mirrors.
    'workspace.browser':i=>i?.action==='loginOptions'
      ? require('./workspace/login-compat.cjs').showLoginOptions(browsers,i)
      : browsers.action(i),
    'service.status':()=>manager?manager.status():business('service.status'),
    'service.start':()=>manager?manager.start():{started:false},
    'service.recover':()=>recover(),
    'service.restart':async()=>{
      if(!manager||diagnostic)fail('denied');const s=await manager.status();
      if(s.core!=='online'||s.nativeRunning!==0)fail('coreBusy');
      // Confirmation lives in the trusted application window. Recheck here,
      // and again in stopIdle, in case a turn started while the dialog was open.
      return manager.restart();
    },
    'library.choose':async()=>business('library.choose',await pick('选择员工所在的工厂目录或 .pi/workers（历史只读）')),
    'configure':async i=>{keys(i,['id']);if(i.id!=='zcode')fail('unsupported');
      const root=await pick('选择含已安装 ZCode 的可信本机工厂根目录');if(!root)return {configured:false};
      if((await dialog.showMessageBox(win,{type:'question',title:'使用本机 ZCode',message:'允许桌面在你发送普通会话时运行所选目录内的 ZCode 程序？',detail:'仅对你信任的安装启用。不会将凭据复制到桌面。',buttons:['取消','信任此安装'],cancelId:0,defaultId:0})).response!==1)return {configured:false};
      return business('configure',root);},
    'window.state':windowState,'window.minimize':()=>{win.minimize();return windowState();},
    'window.toggleMaximize':()=>{if(win.isMaximized())win.unmaximize();else win.maximize();return windowState();},
    'window.close':()=>{setImmediate(()=>win?.close());return true;}
  });
  ipcMain.on('desktop:layout.remember',(e,i)=>{if(trustedSender(e,win?.webContents))layout.stage(i);});
  ipcMain.on('desktop:layout.flush',(e,i)=>{e.returnValue=Boolean(trustedSender(e,win?.webContents)&&layout.stage(i)&&layout.flush());});
  for (const [name,handler] of Object.entries(routes)) {
    ipcMain.handle('desktop:' + name, async (event, input) => {
      if (!trustedSender(event, win?.webContents)) return { ok: false, error: publicError(new DeskError('denied')) };
      try { return { ok: true, value: await handler(input) }; }
      catch (e) { return { ok: false, error: publicError(e) }; }
    });
  }
}
async function windowReady() {
  // Only the packaged shell owns this partition (theme preferences survive restarts).
  // Future browser tabs must use a different partition with no factory preload.
  const ses = session.fromPartition('persist:desktop-shell', { cache:false });
  const {suggestDownloadFilename,uniqueDownloadPath,releaseDownloadPath,moveFileSafe}=require('./workspace/browser.cjs');
  let pendingShellSave=null;
  let shellSavePromptOpen=false;
  const isShellImageUrl=u=>typeof u==='string'&&(Boolean(avatarKey(u,'GET'))||Boolean(previewKey(u,'GET'))||Boolean(chatImageRoute.keyFor(u,'GET')));
  ses.setPermissionRequestHandler((_wc, perm, done) => done(perm === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, perm) => perm === 'clipboard-sanitized-write');
  ses.on('will-download', (event, item, wc) => {
    const url=item.getURL();
    if(wc!==win?.webContents||!pendingShellSave||pendingShellSave.url!==url||Date.now()-pendingShellSave.at>30000||!isShellImageUrl(url)){
      event.preventDefault();return;
    }
    pendingShellSave=null;
    const filename=suggestDownloadFilename(item.getFilename(),item.getMimeType(),url);
    let downloadsDir='';try{downloadsDir=app.getPath('downloads');}catch{}
    const defaultPath=downloadsDir?path.join(downloadsDir,filename):filename;
    const tempPath=uniqueDownloadPath(app.getPath('temp'),`.ox-shell-img-${Date.now()}-${filename}`);
    try{require('node:fs').mkdirSync(path.dirname(tempPath),{recursive:true});}catch{}
    item.setSavePath(tempPath);
    const donePromise=new Promise(ok=>item.once('done',(_e,state)=>ok(state)));
    shellSavePromptOpen=true;
    const dialogPromise=dialog.showSaveDialog(win,{title:'图片另存为',defaultPath})
      .catch(()=>({canceled:true}))
      .finally(()=>{shellSavePromptOpen=false;});
    void Promise.all([donePromise,dialogPromise]).then(([state,picked])=>{
      try{
        if(state==='completed'&&!picked?.canceled&&picked?.filePath)moveFileSafe(tempPath,picked.filePath);
        else try{require('node:fs').unlinkSync(tempPath);}catch{}
      }catch{
        try{require('node:fs').unlinkSync(tempPath);}catch{}
      }finally{
        releaseDownloadPath(tempPath);
      }
    });
  });
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !assetFor(details.url, details.method) &&
    !(details.resourceType==='image' && (avatarKey(details.url,details.method)||previewKey(details.url,details.method)||tileKey(details.url,details.method)||chatImageRoute.keyFor(details.url,details.method)||projectPhotoRoute.keyFor(details.url,details.method))) &&
    !(pendingShellSave&&details.method==='GET'&&pendingShellSave.url===details.url&&Date.now()-pendingShellSave.at<=30000&&isShellImageUrl(details.url)) }));
  ses.protocol.handle('oxdesk', async request => {
    const photoKey=projectPhotoRoute.keyFor(request.url,request.method);
    if(photoKey)return projectPhotoRoute.response(photoKey,business,request.signal,CSP);
    const chatKey=chatImageRoute.keyFor(request.url,request.method);
    if(chatKey)return chatImageRoute.chatImageResponse(chatKey,business,request.signal,CSP);
    const tile=tileKey(request.url,request.method);
    if(tile)return tiles.response(tile,i=>business('files.largeSource',i),request.signal,CSP);
    const fileKey=previewKey(request.url,request.method);
    if(fileKey)return require('./workspace/image-response.cjs').imageResponse(fileKey,business,{signal:request.signal,csp:CSP});
    const key=avatarKey(request.url,request.method);
    if(key){const data=await business('avatar',key).catch(()=>null),png=data?Buffer.from(data,'base64'):null;return new Response(png,{status:png?200:404,headers:{
      'Content-Type':'image/png','X-Content-Type-Options':'nosniff','Content-Security-Policy':CSP,'Cache-Control':'no-store'}});}
    const asset = assetFor(request.url, request.method);
    if (!asset) return new Response(null, { status: 404 });
    return new Response(await readFile(path.join(__dirname, '..', 'renderer', asset[0])),
      { headers: { 'Content-Type': asset[1], 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
  });
  Menu.setApplicationMenu(null);
  const geometry=require('./workspace/window-frame.cjs').frame(profile,require('electron').screen);
  const {maximized,...bounds}=geometry.state;
  win = new BrowserWindow({ frame:false,...bounds, minWidth: 540, minHeight: 420, show: false, title: '牛马工厂桌面预览版',
    webPreferences: { session: ses, preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false, devTools: !app.isPackaged } });
  browsers=new (require('./workspace/browser.cjs').Browsers)(win,v=>{if(win&&!win.isDestroyed()&&win.webContents.getURL().split('#')[0]===ENTRY)win.webContents.send('desktop:browser',v);},{
    captureDir:path.join(profile,'browser-captures'),
    pluginsDir:path.join(profile,'plugins'),
    getPersistedBrowserTabs:()=>{
      const val=layout.loaded?layout.value:layout.load();
      return Array.isArray(val?.tabs)?val.tabs.filter(t=>t&&t.kind==='browser'&&typeof t.url==='string'&&t.url):[];
    },
    onMirrorDirty:p=>{void business('mirror.dirty',p).catch(()=>{});},
    onCdpEvent:p=>{void business('browser.cdp.pushEvent',p).catch(()=>{});}
  });
  win.once('close',()=>browsers.close());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const n of ['maximize','unmaximize','restore'])win.on(n,()=>{if(win?.webContents.getURL().split('#')[0]===ENTRY)win.webContents.send('desktop:window-state',windowState());});
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-frame-navigate', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.on('context-menu', (_event, params) => {
    if (!trustedWindow()) return;
    const items = [];
    const pushSep = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };
    if (params.mediaType === 'image' && isShellImageUrl(params.srcURL)) {
      items.push({ label: '图片另存为…', click: () => {
        if (!trustedWindow() || shellSavePromptOpen) return;
        pendingShellSave = { url: params.srcURL, at: Date.now() };
        win.webContents.downloadURL(params.srcURL);
      }});
      items.push({ label: '复制图片', click: () => { if (trustedWindow()) win.webContents.copyImageAt(params.x, params.y); }});
    }
    const flags = params.editFlags || {};
    if (params.isEditable) {
      pushSep();
      items.push({ label: '撤销', enabled: Boolean(flags.canUndo), click: () => win?.webContents.undo() });
      items.push({ label: '重做', enabled: Boolean(flags.canRedo), click: () => win?.webContents.redo() });
      pushSep();
      items.push({ label: '剪切', enabled: Boolean(flags.canCut), click: () => win?.webContents.cut() });
      items.push({ label: '复制', enabled: Boolean(flags.canCopy), click: () => win?.webContents.copy() });
      items.push({ label: '粘贴', enabled: Boolean(flags.canPaste), click: () => win?.webContents.paste() });
      items.push({ label: '全选', enabled: flags.canSelectAll !== false, click: () => win?.webContents.selectAll() });
    } else if (typeof params.selectionText === 'string' && params.selectionText.trim()) {
      pushSep();
      items.push({ label: '复制', enabled: flags.canCopy !== false, click: () => win?.webContents.copy() });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  if(!diagnostic){
    geometry.apply(win);
    geometry.track(win);
    const reveal=()=>{
      if(!win||win.isDestroyed())return;
      if(!win.isVisible())win.show();
      if(maximized&&win.isVisible()&&!win.isMaximized())win.maximize();
    };
    win.once('ready-to-show', reveal);
    win.webContents.once('did-finish-load', ()=>setTimeout(reveal, 150));
  }
  pdfHost=new PdfHost({win,business,csp:CSP});
  win.once('closed', () => { pdfHost?.closeAll();pdfHost=null;tiles.clear();fileAccessHost.cancelStartup(); win = null; });
  await win.loadURL(ENTRY);
  if(!diagnostic)fileAccessHost.scheduleStartup();
}
async function selfCheck() {
  // No test command, path, JS or fixture is accepted from a caller. Always an isolated empty profile.
  const result = await win.webContents.executeJavaScript([
    '(async () => { const a=window.oxDesktop; const p=await a.providers.list(); const s=await a.sessions.list();',
    'const c=await a.sessions.create({providerId:"codex",title:"自检"});',
    'const d=await a.sessions.get({id:c.value.id});',
    'return {v:a.version, isolated:typeof require==="undefined" && typeof process==="undefined",',
    'empty:s.ok && s.value.items.length===0, providers:p.value.map(x=>({id:x.id,found:x.found})),',
    'localRoundTrip:d.ok && d.value.session.title==="自检", origin:location.href}; })()'
  ].join(''));
  if (!result.isolated || !result.empty || result.v !== 1 || result.origin !== ENTRY || !result.localRoundTrip || result.providers.map(p=>p.id).sort().join(',')!=='agy,claude,codex,kimi,pi,zcode') throw Error('self-check');
  const metrics = app.getAppMetrics();
  const out = { ...result, processes: metrics.length, workingSetMiB: Math.round(metrics.reduce((s,m) => s + (m.memory?.workingSetSize || 0), 0) / 1024) };
  process.stdout.write('OX_DESKTOP_CHECK ' + JSON.stringify(out) + '\n', () => app.quit());
}
if (!diagnostic && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    if (typeof win.moveTop === 'function') win.moveTop();
    win.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    usageBridge.close();
    accountLifecycle.close?.();
    if(app.isPackaged&&!diagnostic&&legacyAccounts())try{
      if(accountLifecycle.running())require('./service/codex-drain.cjs').launch();
    }catch{}
    profileLogin.close();pdfHost?.closeAll();layout.flush();manager?.detach();local?.close();
  });
  app.whenReady().then(async () => {
    if(diagnostic)local=openBusiness(path.join(profile,'workspace-v1'),{isolated:true,changed:push});
    else{
      const key=channel.keyFor(profile,require('./service/profile-key.cjs')),file=channel.address(profile,key);
      manager=new CoreManager({expectedBuild:require('../package.json').version,onChange:push,onAttach:async p=>{
        if(legacyAccounts())void accountLifecycle.resume?.().catch(()=>{});
        if(lastWorkspace){await p.call('workspace.publish',lastWorkspace);push({type:'plugins.changed'});}
      },onDetach:()=>{void browsers?.mirror?.revokeAll(browsers,'core_disconnected');},
        connect:handlers=>channel.connect({file,key,...handlers}),launch:()=>new Promise((resolve,reject)=>{
        const args=process.defaultApp?[path.resolve(__dirname,'..'),'--factory-core-v1']:['--factory-core-v1'];
        if(!app.isPackaged&&process.defaultApp&&/^(?:ox-(?:workbench-test|core-check)|oxdesk-portrait-read)-[a-z0-9]+$/i.test(path.basename(app.getPath('appData'))))args.push('--ox-test-home='+app.getPath('appData'));
        else if(!app.isPackaged&&process.platform==='win32'&&path.resolve(app.getPath('appData')).toLowerCase()!==path.resolve(process.env.APPDATA).toLowerCase()){reject(new DeskError('denied'));return;}
        const cp=spawn(process.execPath,args,{detached:true,shell:false,windowsHide:true,stdio:'ignore',cwd:path.dirname(process.execPath)});
        cp.once('error',reject);cp.once('spawn',()=>{cp.unref();resolve();});
      })});
      void manager.start().catch(()=>{});
    }
    installIpc();
    await windowReady();
    if(app.isPackaged&&!diagnostic){
      const restore=setTimeout(()=>require('./service/employee-account-transfer.cjs')
        .restoreEmployeeHosts(path.join(profile,'workspace-v1')).catch(()=>{}),3500);
      restore.unref();
    }
    if (diagnostic) await selfCheck();
  }).catch(() => {
    process.stderr.write('Ox Factory Desktop: startup failed.\n');
    if (!diagnostic) require('electron').dialog.showErrorBox('牛马工厂桌面预览版', '无法打开桌面预览版。原工厂和旧记录未改动。');
    app.exit(1);
  });
}
// Developer's isolated window acceptance harness only, never available to a renderer/packaged shell.
function assertFixture(){
  if(app.isPackaged||!process.defaultApp||!/^(?:ox-(?:workbench-test|core-check)|oxdesk-portrait-read)-[a-z0-9]+$/i.test(path.basename(app.getPath('appData'))))fail('denied');
}
module.exports.setFixtureFileAccessPrompt=fn=>{assertFixture();fixtureFileAccessPrompt=typeof fn==='function'?fn:null;};
module.exports.setFixtureTerminalLauncher=fn=>{assertFixture();fixtureTerminalLaunch=typeof fn==='function'?fn:null;};
module.exports.fixtureHealth=async()=>{assertFixture();return manager.call('health');};
module.exports.finishFixture=async()=>{
  assertFixture();
  fileAccessHost.cancelStartup();
  if(manager){await manager.call('stopIdle');await new Promise(r=>setTimeout(r,350));}
};
