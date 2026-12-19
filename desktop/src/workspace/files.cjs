'use strict';
const fs=require('node:fs/promises'),fsSync=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID,createHash}=require('node:crypto');
const {fail,keys,DeskError,uuid}=require('../core/errors.cjs');
const modes=new Set(['ask','allowed','declined']);
const localDrive=(kind,user)=>kind===true||kind==='fixed'||user&&['removable','ram','cdrom'].includes(kind);
const isOperator=actor=>actor==='ui'||actor==='operator';
const pathApi=(platform=process.platform)=>platform==='win32'?path.win32:path;
const norm=(p,platform=process.platform)=>platform==='win32'?path.win32.resolve(p).toLowerCase():path.resolve(p);
const withSep=(p,sep=path.sep)=>p.endsWith(sep)?p:p+sep;
const insideOrEqual=(target,base,sep=path.sep)=>Boolean(base)&&(target===base||target.startsWith(withSep(base,sep)));
const ancestorOrEqual=(target,child,sep=path.sep)=>Boolean(child)&&(child===target||child.startsWith(withSep(target,sep)));
const safeName=s=>typeof s==='string'&&s.length<=255&&s.length>0&&!/^[.$]|[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(s)&&
  !/^(?:con|prn|nul|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)&&!/(?:credential|password|secret|private[-_]?key|access[-_]?token|desktop\.sqlite|\.dpapi\b|id_rsa|id_ed25519|^node_modules$|^appdata$|^system volume information$|^ntuser\.dat|^usrclass\.dat|^pagefile\.sys$|^hiberfil\.sys$|^swapfile\.sys$|^hub-state|connector-config|^lan-config|^mobile-lan$|^local state$|\.(?:pem|pfx|p12|key|jks|clixml|sqlite|db|kdbx)$)/i.test(s);
// Names on operator-only reads follow filesystem syntax, not project-name keywords.
const operatorName=s=>typeof s==='string'&&s.length>0&&s.length<=255&&s!=='.'&&s!=='..'&&
  !/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[. ]$/u.test(s)&&
  !/^(?:con|prn|nul|aux|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(s)&&
  !/^(?:\$Recycle\.Bin|System Volume Information|pagefile\.sys|hiberfil\.sys|swapfile\.sys)$/i.test(s);
const imageExt=/\.(?:png|jpe?g|webp|gif|bmp)$/i, textExt=require('./text-reader.cjs').TEXT;
const nativeExt=/\.(?:txt|md|markdown|pdf|png|jpe?g|webp|gif|bmp|tiff?|avif|hei[cf]|docx|xlsx|pptx|csv)$/i;
const nativeAllowed=(p,operatorRead)=>nativeExt.test(p)||operatorRead===true&&/\.html?$/i.test(p);
const pdfExt=/\.pdf$/i,PDF_CHUNK=512*1024,PDF_MAX=2*1024*1024*1024;
const pdfStamp=st=>createHash('sha256').update([st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.birthtimeMs].join(':')).digest('hex');
function inspectPath(s,opts={}){
  const platform=opts.platform||process.platform,P=pathApi(platform),allowBroad=opts.allowBroad===true;
  if(typeof s!=='string'||!s||s.length>2048||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s))fail('denied');
  if(platform==='win32'){
    if(/^(?:[\\/]{2}|[\\/](?![\\/]))/.test(s)||!/^[a-z]:[\\/]/i.test(s)||/[\\/]{2}/.test(s))fail('denied');
  }else if(!P.isAbsolute(s)||s.startsWith('//')||/[\\/]{2}/.test(s))fail('denied');
  const root=P.parse(s).root;if(!root||platform==='win32'&&!/^[a-z]:[\\/]$/i.test(root))fail('denied');
  const tail=s.slice(root.length).replace(/[\\/]+$/,'');
  const parts=tail?tail.split(/[\\/]/):[];
  if((!allowBroad&&!parts.length)||!parts.every(opts.operatorRead?operatorName:safeName))fail('denied');
  const ans=P.resolve(s),p=norm(ans,platform);
  const rawHome=opts.homedir===undefined?os.homedir():(typeof opts.homedir==='function'?opts.homedir():opts.homedir);
  const h=rawHome?norm(rawHome,platform):'';
  const env=opts.env||process.env;
  const protectedDirs=[env?.SystemRoot,env?.APPDATA,env?.LOCALAPPDATA].filter(Boolean).map(d=>norm(d,platform));
  const protectedPath=protectedDirs.some(k=>insideOrEqual(p,k,P.sep));
  if(protectedPath&&!opts.operatorRead)fail('denied');
  const broad=protectedPath||!parts.every(safeName)||!parts.length||Boolean(h&&ancestorOrEqual(p,h,P.sep))||protectedDirs.some(k=>ancestorOrEqual(p,k,P.sep));
  if(broad&&!allowBroad)fail('denied');
  return {path:ans,norm:p,root,broad};
}
function safeAbsolute(s,opts={}){return inspectPath(s,opts).path;}
function mapFsError(e){
  if(e instanceof DeskError)throw e;
  if(e?.code==='ENOENT'||e?.code==='ENOTDIR')fail('fileMissing');
  if(['EACCES','EPERM','EBUSY','ELOOP','EINVAL','ENOTSUP','UNKNOWN'].includes(e?.code))fail('denied');
  throw e;
}
async function statLocal(p,opts={}){
  const fsImpl=opts.fs||fs,platform=opts.platform||process.platform;
  p=safeAbsolute(p,opts);
  try{
    const real=await fsImpl.realpath(p);
    if(norm(real,platform)!==norm(p,platform))fail('denied');
    safeAbsolute(real,opts);
    const st=await fsImpl.lstat(p);
    if(st.isSymbolicLink()||(typeof st.isSocket==='function'&&st.isSocket())||!st.isFile()&&!st.isDirectory())fail('denied');
    return st;
  }catch(e){mapFsError(e);}
}
async function nativeCandidate(p,opts={}){const st=await statLocal(p,opts);if(!st.isDirectory()&&!nativeAllowed(p,opts.operatorRead))fail('nativeFileUnsupported');return p;}
function rootLabel(p,platform=process.platform){
  const P=pathApi(platform);
  return P.basename(p)||P.parse(p).root.replace(/[\\/]+$/,'')||p;
}
function readPersistedMode(file){
  if(!file)return 'ask';
  try{
    const st=fsSync.lstatSync(file);
    if(!st.isFile()||st.isSymbolicLink()||st.size>4096)return 'ask';
    if(norm(fsSync.realpathSync(file))!==norm(file))return 'ask';
    const obj=JSON.parse(fsSync.readFileSync(file,'utf8'));
    return modes.has(obj?.mode)?obj.mode:'ask';
  }catch{return 'ask';}
}
function writePersistedMode(file,mode){
  if(!file)return;
  const dir=path.dirname(file);
  fsSync.mkdirSync(dir,{recursive:true,mode:0o700});
  const tmp=file+'.'+randomUUID()+'.tmp';
  fsSync.writeFileSync(tmp,JSON.stringify({v:1,mode,updatedAt:Date.now()}),{mode:0o600,flag:'wx'});
  try{fsSync.renameSync(tmp,file);}finally{try{fsSync.unlinkSync(tmp);}catch{}}
}
class Files{
  constructor(options={}){
    const opts=typeof options==='string'?{dir:options}:(options||{});
    this.dir=opts.dir||null;
    this.accessFile=this.dir?path.join(this.dir,'file-access-v1.json'):null;
    this.fs=opts.fs||fs;
    this.platform=opts.platform||process.platform;
    this.homedir=opts.homedir===undefined?()=>os.homedir():(typeof opts.homedir==='function'?opts.homedir:()=>opts.homedir);
    this.env=opts.env||process.env;
    this.driveType=typeof opts.driveType==='function'?opts.driveType:this.platform==='win32'?makeDriveCheck():null;
    this.confirm=typeof opts.confirm==='function'?opts.confirm:null;
    this.mode=modes.has(opts.mode)?opts.mode:readPersistedMode(this.accessFile);
    this.roots=new Map();this.only=new Map();this.broad=new Set();this.revokedBroad=new Set();this.images=new Map();this.pdfs=new Map();
    this.requesting=null;
  }
  pathOpts(extra={}){return {fs:this.fs,platform:this.platform,homedir:this.homedir,env:this.env,...extra};}
  readOpts(actor,allowBroad=false){const operatorRead=isOperator(actor)&&this.mode==='allowed';return this.pathOpts({operatorRead,allowBroad:allowBroad||operatorRead});}
  isBroad(rootId){return this.broad.has(rootId);}
  wasBroad(rootId){return this.broad.has(rootId)||this.revokedBroad.has(rootId);}
  isBroadPath(p){return inspectPath(p,this.pathOpts({allowBroad:true})).broad;}
  saveMode(mode){if(!modes.has(mode))fail('invalid');this.mode=mode;writePersistedMode(this.accessFile,mode);return {mode:this.mode};}
  fileAccess(input){if(input!==undefined)keys(input,[]);return {mode:this.mode};}
  revokeRoot(rootId){
    const was=this.broad.delete(rootId);if(was)this.revokedBroad.add(rootId);
    this.roots.delete(rootId);this.only.delete(rootId);
    for(const [id,ref] of [...this.images.entries()])if(ref.rootId===rootId||!this.roots.has(ref.rootId))this.images.delete(id);
    for(const [id,ref] of [...this.pdfs.entries()])if(ref.rootId===rootId||!this.roots.has(ref.rootId))this.pdfs.delete(id);
  }
  revokeBroad(){
    for(const rootId of [...this.broad])this.revokeRoot(rootId);
    for(const [id,ref] of [...this.images.entries()])if(!this.roots.has(ref.rootId))this.images.delete(id);
  }
  setFileAccess(input){
    const allowed=typeof input==='boolean'?input:(keys(input,['allowed']),input.allowed);
    if(typeof allowed!=='boolean')fail('invalid');
    if(!allowed)this.revokeBroad();
    return this.saveMode(allowed?'allowed':'declined');
  }
  async configureFileAccess(input,{confirm}={}){
    keys(input,['action']);
    if(input.action==='revoke'){
      this.revokeBroad();
      return this.saveMode('declined');
    }
    if(input.action!=='request')fail('invalid');
    if(this.mode==='allowed')return {mode:'allowed'};
    if(!this.requesting){
      const ask=confirm||this.confirm;
      if(typeof ask!=='function')fail('denied');
      this.requesting=(async()=>{
        const ok=(await ask())===true;
        if(!ok)this.revokeBroad();
        return this.saveMode(ok?'allowed':'declined');
      })().finally(()=>{this.requesting=null;});
    }
    return this.requesting;
  }
  register(p,only,broad=false){
    while(this.roots.size>=32){const k=this.roots.keys().next().value;this.revokeRoot(k);}
    const rootId=randomUUID();this.roots.set(rootId,p);
    if(only)this.only.set(rootId,only);
    if(broad)this.broad.add(rootId);
    return {rootId,label:rootLabel(p,this.platform)};
  }
  async grant(input,opts={}){
    let p=input,actor=opts.actor||'operator',allowBroadOpt=opts.allowBroad;
    if(input&&typeof input==='object'&&!Array.isArray(input)){
      keys(input,['path','actor','allowBroad']);
      p=input.path;if(input.actor!==undefined)actor=input.actor;
      if(input.allowBroad!==undefined)allowBroadOpt=input.allowBroad;
    }
    const P=pathApi(this.platform);
    if(typeof p!=='string'||!P.isAbsolute(p)||p.startsWith('\\\\')||p.startsWith('//'))fail('denied');
    const canBroad=this.mode==='allowed'&&isOperator(actor)&&allowBroadOpt!==false;
    const inspected=inspectPath(p,this.pathOpts({allowBroad:canBroad,operatorRead:canBroad}));
    const kind=this.driveType?await this.driveType(inspected.root):true;
    if(!localDrive(kind,canBroad))fail('denied');
    let real,st,lst;
    try{
      lst=await this.fs.lstat(p);
      real=await this.fs.realpath(p);
    }catch(e){mapFsError(e);}
    const dir=norm(real,this.platform);
    if(norm(p,this.platform)!==dir||lst.isSymbolicLink())fail('denied');
    try{st=await this.fs.stat(real);}catch(e){mapFsError(e);}
    if(!st.isDirectory())fail('denied');
    const realInfo=inspectPath(real,this.pathOpts({allowBroad:canBroad,operatorRead:canBroad}));
    const broad=inspected.broad||realInfo.broad||!localDrive(kind,false);
    if(broad&&(!canBroad||this.mode!=='allowed'))fail('denied');
    return this.register(realInfo.path,null,broad);
  }
  scope(p,actor='ui'){
    const canBroad=this.mode==='allowed'&&isOperator(actor);
    p=safeAbsolute(p,this.pathOpts({allowBroad:canBroad,operatorRead:canBroad}));
    const P=pathApi(this.platform);
    let best=null,max=-1;
    for(const [rootId,root] of this.roots){
      if(this.broad.has(rootId)&&!canBroad)continue;
      const rel=P.relative(root,p),only=this.only.get(rootId);
      if(P.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+P.sep)||only&&norm(P.join(root,only),this.platform)!==norm(p,this.platform))continue;
      if(root.length>max){best={rootId,path:only||rel.split(P.sep).join('/')};max=root.length;}
    }
    return best;
  }
  // An interactive click uses the remembered decision, never a transferable file grant.
  // Anchor it at the parent folder, not at C:\, so revealing a document does not scan the drive.
  async operatorTarget(p,actor){
    if(!isOperator(actor)||this.mode!=='allowed')fail('denied');
    const opts=this.readOpts(actor,true),P=pathApi(this.platform),info=inspectPath(p,opts);
    if(this.driveType&&!localDrive(await this.driveType(info.root),true))fail('denied');
    const st=await statLocal(info.path,opts);
    if(this.mode!=='allowed')fail('denied');
    const folder=st.isDirectory()?info.path:P.dirname(info.path),name=st.isDirectory()?'':P.basename(info.path);
    const {rootId}=this.register(folder,null,true);
    return {rootId,path:name};
  }
  async grantTarget(p,actor='ui'){
    const canBroad=this.mode==='allowed'&&isOperator(actor);
    const opts=this.pathOpts({allowBroad:canBroad,operatorRead:canBroad}),info=inspectPath(p,opts);
    const kind=this.driveType?await this.driveType(info.root):true;
    if(!localDrive(kind,canBroad))fail('denied');
    const st=await statLocal(info.path,opts);
    if(st.isDirectory()){
      const g=await this.grant(p,{actor,allowBroad:canBroad});
      return {rootId:g.rootId,path:''};
    }
    const P=pathApi(this.platform),resolved=info.path;
    const broad=info.broad||!localDrive(kind,false);
    if(broad&&(!canBroad||this.mode!=='allowed'))fail('denied');
    const g=this.register(P.dirname(resolved),P.basename(resolved),broad);
    return {rootId:g.rootId,path:P.basename(resolved)};
  }
  relative(rootId,base,raw,actor='ui'){
    if(this.wasBroad(rootId)&&!isOperator(actor))fail('denied');
    const root=this.roots.get(rootId);if(!root)fail('folderGrantExpired');
    if(this.broad.has(rootId)&&this.mode!=='allowed')fail('folderGrantExpired');
    const nameOK=this.readOpts(actor).operatorRead?operatorName:safeName;
    if(typeof base!=='string'||base.length>2048||base!==''&&!base.split('/').every(nameOK)||typeof raw!=='string'||raw.length>2048)fail('invalid');
    const parts=base?base.split('/'):[];for(const name of raw.replace(/\\/g,'/').split('/')){
      if(name==='.')continue;if(name==='..'){if(!parts.length)fail('denied');parts.pop();continue;}if(!nameOK(name))fail('denied');parts.push(name);
    }return {rootId,path:parts.join('/')};
  }
  async open(i,actor='ui'){
    keys(i,['rootId','path']);
    if(this.wasBroad(i.rootId)&&!isOperator(actor))fail('denied');
    const root=this.roots.get(i.rootId);if(!root)fail('folderGrantExpired');
    const broad=this.broad.has(i.rootId);
    if(broad&&this.mode!=='allowed')fail('folderGrantExpired');
    const rel=i.path??'';if(typeof rel!=='string'||rel.length>2048)fail('invalid');
    const parts=rel===''?[]:rel.split('/');if(!parts.every(this.readOpts(actor).operatorRead?operatorName:safeName))fail('denied');
    if(this.only.has(i.rootId)&&this.only.get(i.rootId)!==rel)fail('denied');
    const P=pathApi(this.platform),p=P.join(root,...parts);
    if(this.driveType&&!localDrive(await this.driveType(P.parse(root).root),this.readOpts(actor).operatorRead))fail('denied');
    await statLocal(p,this.readOpts(actor,broad||this.only.has(i.rootId)));
    return p;
  }
  async describe(i,actor='ui'){
    const p=await this.open(i,actor),broad=this.broad.has(i.rootId);
    const st=await statLocal(p,this.readOpts(actor,broad||this.only.has(i.rootId)));
    return {rootId:i.rootId,label:rootLabel(this.roots.get(i.rootId),this.platform),path:i.path,entry:st.isDirectory()?'folder':'file',singleFile:this.only.has(i.rootId)};
  }
  async list(i,actor='ui'){
    if(this.only.has(i.rootId)&&(i?.path??'')===''){
      keys(i,['rootId','path']);
      const name=this.only.get(i.rootId),p=await this.open({rootId:i.rootId,path:name},actor);
      let st;try{st=await this.fs.stat(p);}catch(e){mapFsError(e);}
      return {entries:[{name,type:'file',size:st.size}],truncated:false};
    }
    const p=await this.open(i,actor),P=pathApi(this.platform),entries=[];let d,truncated=false;
    try{d=await this.fs.opendir(p);}catch(e){mapFsError(e);}
    try{
      for await(const f of d){
        if(!(this.readOpts(actor).operatorRead?operatorName:safeName)(f.name)||f.isSymbolicLink()||!f.isDirectory()&&!f.isFile())continue;
        if(entries.length>=400){truncated=true;break;}
        const child=P.join(p,f.name);
        const st=await this.fs.lstat(child).catch(()=>null);if(!st||st.isSymbolicLink())continue;
        entries.push({name:f.name,type:f.isDirectory()?'folder':'file',size:f.isFile()?st.size:0});
      }
    }catch(e){mapFsError(e);}
    entries.sort((a,b)=>Number(a.type==='file')-Number(b.type==='file')||a.name.localeCompare(b.name));return {entries,truncated};
  }
  async read(i,actor='ui'){
    const {text,...page}=await this.textPage({...i,offset:0},actor);
    return {text,truncated:page.nextOffset!==null,page};
  }
  async textPage(i,actor='ui'){
    keys(i,['rootId','path','offset','version']);
    try{return await require('./text-reader.cjs').page(this,{rootId:i.rootId,path:i.path},actor,i.offset,i.version);}
    catch(e){mapFsError(e);}
  }
  async preview(i,actor='ui'){
    const p=await this.open(i,actor),broad=this.broad.has(i.rootId);
    const st=await statLocal(p,this.readOpts(actor,broad||this.only.has(i.rootId)));if(!st.isFile())fail('invalid');
    const P=pathApi(this.platform),base={kind:'unsupported',name:P.basename(p),size:st.size,canOpenSystem:nativeAllowed(p,this.readOpts(actor).operatorRead)};
    if(pdfExt.test(p)){
      if(st.size<5||st.size>PDF_MAX)return base;
      let f;try{f=await this.fs.open(p,'r');const head=Buffer.alloc(5),{bytesRead}=await f.read(head,0,5,0);
        if(bytesRead!==5||head.toString('ascii')!=='%PDF-')return base;
      }catch{return base;}finally{await f?.close().catch(()=>{});}
      const pdfId=randomUUID();this.pdfs.set(pdfId,{rootId:i.rootId,path:i.path,name:P.basename(p),size:st.size,stamp:pdfStamp(st)});
      return {...base,kind:'pdf',pdfId,mime:'application/pdf'};
    }
    if(textExt.test(p)||this.readOpts(actor).operatorRead&&!imageExt.test(p)&&!nativeExt.test(p)){try{return {...base,kind:/\.(?:md|markdown)$/i.test(p)?'markdown':'text',...await this.read(i,actor)};}catch(e){if(e.code!=='unsupported')throw e;}}
    if(imageExt.test(p)){const raster=require('./raster.cjs');if(st.size<=raster.MAX_RASTER_BYTES){
      const info=await raster.inspectRaster(p,()=>this.open(i,actor).catch(()=>null),this.fs,{rootId:i.rootId});if(info){
        if(this.images.size>=48)this.images.delete(this.images.keys().next().value);const id=randomUUID();
        this.images.set(id,{rootId:i.rootId,path:i.path,stamp:info.stamp,mime:info.mime,size:info.size,activeStamp:info.stamp,nextOffset:0});
        return {...base,kind:'image',url:'oxdesk://app/file-preview/'+id};}}}
    return base;
  }
  async pdfTicket(pdfId){
    if(!uuid(pdfId))fail('invalid');
    const ref=this.pdfs.get(pdfId);if(!ref||!this.roots.has(ref.rootId)){this.pdfs.delete(pdfId);fail('fileContextExpired');}
    try{
      const p=await this.open({rootId:ref.rootId,path:ref.path},'ui'),st=await statLocal(p,this.readOpts('ui',this.broad.has(ref.rootId)));
      if(!st.isFile()||st.size!==ref.size||pdfStamp(st)!==ref.stamp)fail('fileContextExpired');
      return {ref,p,st};
    }catch(e){this.pdfs.delete(pdfId);throw e;}
  }
  async pdfSource(input){
    keys(input,['action','pdfId','offset','length']);
    if(input.action==='meta'){
      const {ref}=await this.pdfTicket(input.pdfId);
      return {pdfId:input.pdfId,name:ref.name,size:ref.size,mime:'application/pdf'};
    }
    if(input.action!=='chunk'||!Number.isSafeInteger(input.offset)||input.offset<0||
      !Number.isSafeInteger(input.length)||input.length<1||input.length>PDF_CHUNK)fail('invalid');
    const {ref,p,st}=await this.pdfTicket(input.pdfId);
    if(input.offset>=st.size)fail('invalid');
    const length=Math.min(input.length,st.size-input.offset),buf=Buffer.allocUnsafe(length);let got=0;
    try{const f=await this.fs.open(p,'r');try{while(got<length){const r=await f.read(buf,got,length-got,input.offset+got);if(!r.bytesRead)break;got+=r.bytesRead;}}finally{await f.close();}
      if(got!==length)fail('fileContextExpired');
      const st2=await statLocal(p,this.readOpts('ui',this.broad.has(ref.rootId)));if(st2.size!==ref.size||pdfStamp(st2)!==ref.stamp)fail('fileContextExpired');
      return {data:buf.toString('base64'),offset:input.offset,nextOffset:input.offset+length,done:input.offset+length===st.size};
    }catch(e){if(e.code==='ENOENT'||e.code==='EACCES')fail('fileContextExpired');throw e;}
  }
  async imageInfo(id){
    if(typeof id!=='string')return null;
    const ref=this.images.get(id);
    if(!ref||!this.roots.has(ref.rootId)){this.images.delete(id);return null;}
    if(this.broad.has(ref.rootId)&&this.mode!=='allowed'){this.images.delete(id);return null;}
    const target={rootId:ref.rootId,path:ref.path};
    const p=await this.open(target,'ui').catch(()=>null);if(!p)return null;
    const info=await require('./raster.cjs').inspectRaster(p,()=>this.open(target,'ui').catch(()=>null),this.fs,{rootId:ref.rootId});
    if(!info)return null;
    ref.stamp=info.stamp;ref.mime=info.mime;ref.size=info.size;ref.activeStamp=info.stamp;ref.nextOffset=0;
    return {mime:info.mime,size:info.size,stamp:info.stamp};
  }
  async imageChunk(input){
    if(!input||typeof input!=='object'||Array.isArray(input))return null;
    for(const k of Object.keys(input))if(k!=='id'&&k!=='stamp'&&k!=='offset')return null;
    const {id,stamp,offset}=input;
    if(typeof id!=='string'||typeof stamp!=='string'||!stamp||!Number.isSafeInteger(offset)||offset<0)return null;
    const ref=this.images.get(id);
    if(!ref||!this.roots.has(ref.rootId)){this.images.delete(id);return null;}
    if(this.broad.has(ref.rootId)&&this.mode!=='allowed'){this.images.delete(id);return null;}
    if(ref.stamp&&ref.stamp!==stamp){ref.nextOffset=-1;ref.activeStamp=null;return null;}
    if(offset>0&&(ref.activeStamp!==stamp||ref.nextOffset!==offset))return null;
    const target={rootId:ref.rootId,path:ref.path};
    const p=await this.open(target,'ui').catch(()=>null);if(!p){ref.nextOffset=-1;ref.activeStamp=null;return null;}
    const chunk=await require('./raster.cjs').readRasterChunk(p,()=>this.open(target,'ui').catch(()=>null),{stamp,offset,rootId:ref.rootId,verifiedStamp:ref.stamp},this.fs);
    if(!chunk){ref.nextOffset=-1;ref.activeStamp=null;return null;}
    ref.stamp=stamp;ref.activeStamp=stamp;ref.nextOffset=chunk.done?-1:chunk.nextOffset;
    return chunk;
  }
  async image(id){
    if(typeof id!=='string')return null;
    const ref=this.images.get(id);
    if(!ref||!this.roots.has(ref.rootId)){this.images.delete(id);return null;}
    if(this.broad.has(ref.rootId)&&this.mode!=='allowed'){this.images.delete(id);return null;}
    const target={rootId:ref.rootId,path:ref.path};
    const p=await this.open(target,'ui').catch(()=>null);if(!p)return null;
    const raster=require('./raster.cjs');
    const r=await raster.readRaster(p,()=>this.open(target,'ui').catch(()=>null),false,this.fs);
    if(!r)return null;
    const data=r.bytes.toString('base64');
    return Buffer.byteLength(data)<=raster.MAX_PIPE_BASE64_BYTES?{mime:r.mime,data}:null;
  }
}
function createFileAccessHost({getAccess,setAccess,prompt,isReady=()=>true,isSuppressed=()=>false,delay=900,setTimer=setTimeout,clearTimer=clearTimeout}){
  let timer=null,startupDone=false,inflight=null;
  function cancelStartup(){if(timer){clearTimer(timer);timer=null;}}
  async function fileAccess(input){if(input!==undefined)keys(input,[]);return getAccess();}
  async function configureFileAccess(input){
    keys(input,['action']);
    if(input.action==='revoke'){
      cancelStartup();startupDone=true;
      return setAccess(false);
    }
    if(input.action!=='request')fail('invalid');
    cancelStartup();startupDone=true;
    const cur=await getAccess();
    if(cur?.mode==='allowed')return cur;
    if(isSuppressed())fail('denied');
    if(!inflight){
      inflight=(async()=>{
        if(!isReady())fail('noWindow');
        const ok=(await prompt())===true;
        return setAccess(ok);
      })().finally(()=>{inflight=null;});
    }
    return inflight;
  }
  function scheduleStartup(){
    if(startupDone||timer||isSuppressed())return false;
    timer=setTimer(async()=>{
      timer=null;
      if(startupDone||isSuppressed()||!isReady())return;
      const cur=await getAccess().catch(()=>null);
      if(!cur||cur.mode!=='ask'||startupDone||!isReady()){startupDone=true;return;}
      startupDone=true;
      await configureFileAccess({action:'request'}).catch(()=>{});
    },delay);
    timer?.unref?.();
    return true;
  }
  return {fileAccess,configureFileAccess,scheduleStartup,cancelStartup};
}
// DriveInfo distinguishes C:/F: fixed volumes from a mapped network letter, without probing
// shares or enumerating directories. No shell, profile, user-supplied script or elevation.
function makeDriveCheck(){
  const {execFile}=require('node:child_process'),pending=new Map();
  const win=process.env.SystemRoot,exe=win&&path.win32.join(win,'System32','WindowsPowerShell','v1.0','powershell.exe');
  return async root=>{
    if(!exe||!/^[A-Za-z]:[\\/]$/.test(root))return 'unknown';
    const letter=root[0].toUpperCase(),old=pending.get(letter);
    if(old&&old.until>Date.now())return old.check;
    const script="[Console]::Write([IO.DriveInfo]::new('"+letter+":\\').DriveType.ToString())";
    const check=new Promise(resolve=>execFile(exe,['-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true,timeout:5000,maxBuffer:1024},(err,s)=>resolve(!err&&({Fixed:'fixed',Removable:'removable',Ram:'ram',CDRom:'cdrom'})[s.trim()]||'unknown')));
    pending.set(letter,{until:Date.now()+3000,check});return check;
  };
}
module.exports={Files,safeName,operatorName,safeAbsolute,inspectPath,statLocal,nativeCandidate,rootLabel,createFileAccessHost};
