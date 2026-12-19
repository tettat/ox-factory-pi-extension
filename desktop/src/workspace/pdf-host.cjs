'use strict';

// PDF documents are deliberately not loaded in the factory renderer. This host owns a
// private, preload-free WebContentsView and exposes only an opaque core-issued ticket URL.
const {WebContentsView,session}=require('electron');
const {randomUUID}=require('node:crypto');
const {uuid,keys,integer,fail}=require('../core/errors.cjs');
const PDF_URL=/^oxpdf:\/\/app\/pdf\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
const BUILTIN_READER='mhjfbmdgcfjbbpaeojofohoefgiehjai';
function allowedUrl(raw,id,resource=false){
  try{const u=new URL(raw);return PDF_URL.exec(raw)?.[1]?.toLowerCase()===id||
    (u.protocol==='chrome-extension:'&&u.hostname===BUILTIN_READER)||
    (resource&&u.protocol==='chrome:'&&u.hostname==='resources');}catch{return false;}
}
const CHUNK=512*1024;
const noStore={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes'};

function boundsOf(v){
  if(!v||typeof v!=='object'||Array.isArray(v)||!['x','y','width','height'].every(k=>integer(v[k],0,100000))||
    v.width<1||v.height<1)fail('invalid');
  return {x:v.x,y:v.y,width:v.width,height:v.height};
}
function rangeOf(value,size){
  if(!value)return {start:0,end:size-1};
  const m=/^bytes=(\d*)-(\d*)$/i.exec(String(value).trim());
  if(!m||(!m[1]&&!m[2]))return null;
  let start,end;
  if(m[1]){start=Number(m[1]);end=m[2]?Number(m[2]):size-1;}
  else{const suffix=Number(m[2]);if(!Number.isSafeInteger(suffix)||suffix<1)return null;start=Math.max(0,size-suffix);end=size-1;}
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return null;
  return {start,end:Math.min(end,size-1)};
}
function filenameHeader(name){
  const ascii=String(name||'document.pdf').replace(/[^\x20-\x7e]/g,'_').replace(/["\\]/g,'_').slice(0,120)||'document.pdf';
  return `inline; filename="${ascii}"`;
}

class PdfHost{
  constructor({win,business,csp="default-src 'none'; object-src 'none'; frame-ancestors 'none'"}){
    this.win=win;this.business=business;this.csp=csp;this.views=new Map();this.active=null;
  }
  async response(request,id){
    const miss=(status=404,extra={})=>new Response(null,{status,headers:{...noStore,...extra}});
    if(request.method!=='GET'&&request.method!=='HEAD')return miss(405,{'Allow':'GET, HEAD'});
    if(request.signal?.aborted)return miss();
    let meta;
    try{meta=await this.business('files.pdfSource',{action:'meta',pdfId:id});}catch{return miss();}
    if(!meta||meta.mime!=='application/pdf'||!Number.isSafeInteger(meta.size)||meta.size<5)return miss();
    const range=rangeOf(request.headers.get('range'),meta.size);
    if(!range)return miss(416,{'Content-Range':`bytes */${meta.size}`});
    const partial=Boolean(request.headers.get('range')),length=range.end-range.start+1;
    const headers={'Content-Type':'application/pdf','Content-Length':String(length),'Content-Disposition':filenameHeader(meta.name),
      'Content-Security-Policy':this.csp,...noStore};
    if(partial)headers['Content-Range']=`bytes ${range.start}-${range.end}/${meta.size}`;
    if(request.method==='HEAD')return new Response(null,{status:partial?206:200,headers});
    let offset=range.start,stopped=false;const business=this.business;
    const body=new ReadableStream({
      async pull(controller){
        if(stopped||request.signal?.aborted){stopped=true;controller.close();return;}
        try{
          const want=Math.min(CHUNK,range.end-offset+1),part=await business('files.pdfSource',{action:'chunk',pdfId:id,offset,length:want});
          if(stopped)return;
          if(!part||typeof part.data!=='string'||part.offset!==offset||part.nextOffset!==offset+want||part.nextOffset>range.end+1||part.data.length>4*Math.ceil(CHUNK/3))throw Error('invalid pdf chunk');
          const bytes=Buffer.from(part.data,'base64');if(bytes.length!==want)throw Error('invalid pdf bytes');
          offset=part.nextOffset;controller.enqueue(bytes);if(offset>range.end){stopped=true;controller.close();}
        }catch{if(!stopped){stopped=true;controller.error(new Error('PDF preview is no longer available'));}}
      },
      cancel(){stopped=true;}
    });
    return new Response(body,{status:partial?206:200,headers});
  }
  privateSession(id){
    const ses=session.fromPartition('pdf-preview-'+randomUUID(),{cache:false});
    ses.setPermissionRequestHandler((_wc,_permission,done)=>done(false));
    ses.setPermissionCheckHandler(()=>false);
    ses.on('will-download',event=>event.preventDefault());
    ses.protocol.handle('oxpdf',request=>{
      const match=PDF_URL.exec(request.url);return match&&match[1].toLowerCase()===id.toLowerCase()?this.response(request,id):new Response(null,{status:404,headers:noStore});
    });
    ses.webRequest.onBeforeRequest((details,done)=>{
      done({cancel:!allowedUrl(details.url,id,true)});
    });
    return ses;
  }
  async show(input){
    keys(input,['action','id','bounds']);if(input.action!=='show'||!uuid(input.id))fail('invalid');
    const bounds=boundsOf(input.bounds),id=input.id.toLowerCase();
    if(this.active&&this.active!==id)this.views.get(this.active)?.view?.setVisible(false);
    this.active=id;
    let entry=this.views.get(id);
    if(!entry){
      entry={bounds};this.views.set(id,entry);
      entry.ready=(async()=>{
        const meta=await this.business('files.pdfSource',{action:'meta',pdfId:id});
        if(!meta||meta.mime!=='application/pdf'||this.views.get(id)!==entry)fail('fileContextExpired');
        const ses=entry.ses=this.privateSession(id),view=entry.view=new WebContentsView({webPreferences:{session:ses,sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false}});
        view.setBounds(entry.bounds);view.setVisible(false);
        view.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        const guard=(event,url)=>{if(!allowedUrl(event.url??url,id))event.preventDefault();};
        view.webContents.on('will-navigate',guard);view.webContents.on('will-redirect',guard);
        this.win.contentView.addChildView(view);
        await view.webContents.loadURL(`oxpdf://app/pdf/${id}`);
        return meta;
      })();
    }
    entry.bounds=bounds;
    try{
      const meta=await entry.ready;
      if(this.views.get(id)!==entry)fail('fileContextExpired');
      const shown=this.active===id;entry.view.setBounds(entry.bounds);entry.view.setVisible(shown);
      return {shown,pdfId:id,name:meta.name,size:meta.size};
    }catch(e){if(this.views.get(id)===entry)this.close({id});throw e;}
  }
  handle(input){
    keys(input,['action','id','bounds']);if(!uuid(input.id))fail('invalid');
    if(input.action==='show')return this.show(input);
    if(input.action==='hide'){const item=this.views.get(input.id.toLowerCase());item?.view?.setVisible(false);if(this.active===input.id.toLowerCase())this.active=null;return {hidden:true,pdfId:input.id.toLowerCase()};}
    if(input.action==='close'){this.close(input);return {closed:true,pdfId:input.id.toLowerCase()};}
    fail('invalid');
  }
  close(input){
    const id=input.id.toLowerCase(),item=this.views.get(id);if(!item)return;
    try{this.win.contentView.removeChildView(item.view);}catch{}
    try{item.view.webContents.close();}catch{}
    try{item.ses.protocol.unhandle('oxpdf');}catch{}
    this.views.delete(id);if(this.active===id)this.active=null;
  }
  hideAll(){for(const item of this.views.values())item.view?.setVisible(false);this.active=null;}
  closeAll(){for(const id of [...this.views.keys()])this.close({id});}
  workspacePublished(input){
    const active=typeof input?.activeTabId==='string'?input.activeTabId:'';
    if(!active.startsWith('files'))this.hideAll();
    if(Array.isArray(input?.tabs)&&!input.tabs.some(t=>t?.kind==='files'||String(t?.id||'').startsWith('files')))this.hideAll();
  }
}
module.exports={PdfHost,rangeOf,boundsOf,PDF_URL,CHUNK};
