'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {fail,integer}=require('../core/errors.cjs');
const {DebuggerMux}=require('./debugger-mux.cjs');
const {withTabSurface,captureFrame}=require('./background-tab-surface.cjs');

const CDP_METHOD_RE=/^[A-Za-z][A-Za-z0-9]{0,40}\.[A-Za-z][A-Za-z0-9]{0,60}$/;
const CDP_DOMAIN_RE=/^[A-Za-z][A-Za-z0-9]{0,40}$/;
// Only block cross-target / browser-wide / cross-profile escapes.
// All guest-scoped CDP domains & methods are allowed for authorized guest diagnostics.
const CROSS_TARGET_CDP_METHODS=new Set([
  'Target.createTarget',
  'Target.createBrowserContext',
  'Target.disposeBrowserContext',
  'Target.attachToBrowserTarget',
  'Target.getTargets',
  'Target.getBrowserContexts',
  'Target.closeTarget',
  'Target.activateTarget'
]);
function isAllowedGuestCdpMethod(method){
  if(typeof method!=='string'||!CDP_METHOD_RE.test(method))return false;
  if(method.startsWith('Browser.'))return false;
  if(CROSS_TARGET_CDP_METHODS.has(method))return false;
  return true;
}
function matchCdpFilter(method,filters){
  if(!Array.isArray(filters)||!filters.length)return true;
  for(const f of filters){
    if(f==='*'||f===method)return true;
    if(f.endsWith('.*')&&method.startsWith(f.slice(0,-1)))return true;
    if(f.endsWith('.')&&method.startsWith(f))return true;
  }
  return false;
}

const INTERACTIVE_ROLES=new Set([
  'textbox','searchbox','combobox','button','link','checkbox','radio','switch',
  'tab','menuitem','menuitemcheckbox','menuitemradio','option','listbox',
  'slider','spinbutton','textarea','treeitem','togglebutton'
]);
const TEXT_ROLES=new Set([
  'heading','paragraph','StaticText','status','alert','listitem','cell',
  'columnheader','rowheader','caption','legend','labelText','DescriptionListTerm','DescriptionListDetail'
]);
const CHALLENGE_PATTERNS=[
  /\b(?:recaptcha|hcaptcha|turnstile|cf-challenge|verify you are human|are you a robot|human verification)\b/i,
  /(?:人机验证|安全验证|滑动验证|拖动滑块|点击图中|行为验证|请完成验证|验证码校验)/
];

const wait=ms=>new Promise(r=>setTimeout(r,ms));
const signInUrl=url=>{
  try{
    const u=new URL(url);
    return u.hostname==='accounts.google.com'||/\/(?:login|sign-in|signin|captcha|oauth2\/authorize)(?:\/|$)/i.test(u.pathname);
  }catch{return true;}
};

function axProp(node,name){
  if(!Array.isArray(node?.properties))return undefined;
  const hit=node.properties.find(p=>p&&p.name===name);
  return hit?hit.value?.value:undefined;
}

function isPasswordControl(node,role){
  if(role==='password')return true;
  const inputType=String(axProp(node,'inputType')||'').toLowerCase();
  if(inputType==='password')return true;
  if(axProp(node,'protected')===true)return true;
  return false;
}

function cleanInline(s,max=240){
  if(typeof s!=='string')return '';
  const t=s.replace(/\s+/g,' ').trim();
  return t.length>max?t.slice(0,max-1)+'…':t;
}

function extractPageSnapshot(axNodes,{maxTextChars=6000,maxControls=120}={}){
  const nodes=Array.isArray(axNodes)?axNodes:[];
  const byId=new Map();
  for(const n of nodes){if(n&&n.nodeId!==undefined)byId.set(n.nodeId,n);}
  const textLines=[];
  let textLen=0,truncatedText=false,lastLine='';
  const controls=[];
  const refMap=new Map();
  let truncatedControls=false;
  const seenBackendIds=new Set();

  const pushText=line=>{
    if(!line||line===lastLine)return;
    if(textLen+line.length+1>maxTextChars){truncatedText=true;return;}
    textLines.push(line);
    textLen+=line.length+1;
    lastLine=line;
  };

  for(const n of nodes){
    if(!n||n.ignored)continue;
    const role=String(n.role?.value||'');
    const name=cleanInline(n.name?.value||'',200);
    const valRaw=n.value?.value;
    const isPwd=isPasswordControl(n,role);

    if(INTERACTIVE_ROLES.has(role)||isPwd){
      const backendId=n.backendDOMNodeId;
      if(Number.isSafeInteger(backendId)&&backendId>0&&!seenBackendIds.has(backendId)){
        if(controls.length>=maxControls){truncatedControls=true;}
        else{
          seenBackendIds.add(backendId);
          const ref='c'+(controls.length+1);
          const ctrl={ref,role:isPwd?'password':role,name:name||cleanInline(axProp(n,'placeholder')||'',120)||role};
          if(!isPwd&&typeof valRaw==='string'&&valRaw.length){
            ctrl.value=cleanInline(valRaw,160);
          }
          const disabled=axProp(n,'disabled');
          if(disabled===true)ctrl.disabled=true;
          const checked=axProp(n,'checked');
          if(checked!==undefined&&checked!=='false'&&checked!==false)ctrl.checked=checked;
          const expanded=axProp(n,'expanded');
          if(typeof expanded==='boolean')ctrl.expanded=expanded;
          const focused=axProp(n,'focused');
          if(focused===true)ctrl.focused=true;
          if(isPwd)ctrl.sensitive=true;
          controls.push(ctrl);
          refMap.set(ref,{backendDOMNodeId:backendId,role:ctrl.role,name:ctrl.name,isPassword:isPwd});
        }
      }
      continue;
    }

    if(role==='heading'&&name){
      const level=axProp(n,'level');
      const prefix=Number.isSafeInteger(level)&&level>=1&&level<=6?'#'.repeat(level)+' ':'# ';
      pushText(prefix+name);
    }else if(role==='StaticText'&&name){
      const parent=n.parentId!==undefined?byId.get(n.parentId):null;
      const parentRole=String(parent?.role?.value||'');
      if(parentRole==='heading'||INTERACTIVE_ROLES.has(parentRole))continue;
      pushText(name);
    }else if(TEXT_ROLES.has(role)&&role!=='heading'&&role!=='StaticText'&&name){
      pushText(name);
    }
  }

  return {
    text:textLines.join('\n'),
    controls,
    refMap,
    truncatedText,
    truncatedControls
  };
}

function detectHumanChallenge({title='',url='',text='',controls=[]}={}){
  const hay=[title,text].filter(Boolean).join('\n');
  for(const rx of CHALLENGE_PATTERNS){
    if(rx.test(hay)){
      return {needsHuman:true,humanReason:'页面出现人机验证或安全校验，请交回用户亲自处理。'};
    }
  }
  if(/\/(?:cdn-cgi\/challenge|captcha|verify)/i.test(String(url||''))){
    return {needsHuman:true,humanReason:'页面进入站点安全校验流程，请交回用户亲自处理。'};
  }
  if(Array.isArray(controls)&&controls.some(c=>c&&c.sensitive)){
    return {needsHuman:true,humanReason:'页面包含密码输入框，涉及登录或凭据时请交回用户亲自输入。'};
  }
  return {needsHuman:false,humanReason:null};
}

function pruneCaptures(dir,keep=30){
  try{
    const files=fs.readdirSync(dir)
      .filter(f=>f.startsWith('tab-')&&f.endsWith('.png'))
      .map(f=>{const full=path.join(dir,f);let m=0;try{m=fs.statSync(full).mtimeMs;}catch{}return {full,m};})
      .sort((a,b)=>b.m-a.m);
    for(const old of files.slice(keep)){
      try{fs.unlinkSync(old.full);}catch{}
    }
  }catch{}
}

class BrowserAgent{
  constructor({interactiveUrl,captureDir,mux,onCdpEvent}={}){
    this.interactiveUrl=interactiveUrl||(()=>false);
    this.captureDir=captureDir||path.join(os.tmpdir(),'ox-desktop-browser-captures');
    this.mux=mux||new DebuggerMux();
    this.onCdpEvent=typeof onCdpEvent==='function'?onCdpEvent:()=>{};
    this.grants=new Map();      // tabId -> { id, origin, grantedAt, pageEpoch }
    this.pausedClaims=new Set();
    this.epochs=new Map();      // tabId -> number
    this.snapshots=new Map();   // tabId -> { pageEpoch, snapshotId, createdAt, refs }
    this.handoffNotes=new Map();// tabId -> string
    this.queues=new WeakMap();  // legacy compatibility
    this.cdpSubs=new Map();     // subscriptionId -> sub state
  }

  _originOf(url){
    if(typeof url!=='string'||!this.interactiveUrl(url))return null;
    try{return new URL(url).origin;}catch{return null;}
  }

  _epoch(id){return this.epochs.get(id)||1;}

  _bumpEpoch(id){
    const next=this._epoch(id)+1;
    this.epochs.set(id,next);
    this.snapshots.delete(id);
    return next;
  }

  _closeSubsForTab(id,wc){
    for(const [subId,sub] of this.cdpSubs){
      if(sub.tabId!==id)continue;
      this.cdpSubs.delete(subId);
      sub.active=false;
      try{sub.unsubCdp?.();}catch{}
      try{sub.unsubTel?.();}catch{}
      for(const w of sub.waiters){clearTimeout(w.timer);w.resolve();}
      sub.waiters.length=0;
      if(wc)void this.mux.release(wc,'cdp:'+subId).catch(()=>{});
    }
  }

  _detach(wc,id){
    if(id)this._closeSubsForTab(id,wc);
    if(wc){
      const e=this.mux.entries.get(wc);
      if(e&&id){
        // Synchronously drop agent & cdp owners so single-owner detach is immediate
        e.owners.delete('agent:'+id);
        for(const owner of [...e.owners]){
          if(owner.startsWith('cdp:'))e.owners.delete(owner);
        }
        if(e.owners.size===0&&e.listeners.size===0){
          this.mux._detachNow(wc,e);
          return;
        }
        return;
      }
      if(!e&&wc&&!wc.isDestroyed()&&wc.debugger?.isAttached()){
        try{wc.debugger.detach();}catch{}
      }
    }
  }

  status(id){
    const g=this.grants.get(id);
    return {
      agentGranted:Boolean(g),
      agentOrigin:g?g.origin:null,
      agentGrantedAt:g?g.grantedAt:null,
      agentHandoffReason:this.handoffNotes.get(id)||''
    };
  }

  grant(id,wc,overrideUrl=null){
    if(!wc||wc.isDestroyed())fail('notFound');
    const origin=this._originOf(overrideUrl||wc.getURL());
    if(!origin)fail('invalid');
    const pageEpoch=this._bumpEpoch(id);
    const g={id,origin,grantedAt:Date.now(),pageEpoch};
    this.grants.set(id,g);
    this.handoffNotes.delete(id);
    return {id,granted:true,origin,grantedAt:g.grantedAt};
  }

  claimPlan(browsers,id,allowedUrl){
    const v=browsers.tabs.get(id),wc=v?.webContents;
    if(!wc||wc.isDestroyed())fail('notFound');
    const win=browsers.win,bounds=v.getBounds(),url=wc.getURL();
    if(!win||win.isDestroyed())fail('notFound');
    const onScreen=browsers.visible===id&&win.isVisible()&&!win.isMinimized()&&bounds.width>0&&bounds.height>0;
    const origin=this._originOf(url);
    if(!origin||browsers.mirror?.active?.tabId===id)fail('denied');
    if(signInUrl(url))fail('browserHumanRequired');
    // Selecting a different tab is never authorization. A previously ungranted
    // background guest goes through the existing per-origin, single-use approval.
    // A second claim for the same live grant is idempotent without reselecting it.
    const existing=this.grants.get(id);
    return {origin,epoch:this._epoch(id),requiresApproval:existing?.origin!==origin&&
      (!onScreen||this.pausedClaims.has(id)||!allowedUrl(url))};
  }

  claim(browsers,id,allowedUrl,approvedPlan=null){
    const plan=this.claimPlan(browsers,id,allowedUrl);
    if(approvedPlan&&(approvedPlan.origin!==plan.origin||approvedPlan.epoch!==plan.epoch))fail('browserStaleRef');
    if(plan.requiresApproval&&!approvedPlan)fail('denied');
    const wc=browsers.tabs.get(id).webContents;
    const url=wc.getURL();
    const current=this.grants.get(id);
    if(current)return {id,granted:true,origin:current.origin,grantedAt:current.grantedAt};
    const result=this.grant(id,wc,url);
    this.grants.get(id).selfClaimed=true;
    this.pausedClaims.delete(id);
    return result;
  }

  revoke(id,wc,reason='',{pauseSelfClaim=false}={}){
    if(pauseSelfClaim)this.pausedClaims.add(id);
    this.grants.delete(id);
    this.snapshots.delete(id);
    this._bumpEpoch(id);
    if(reason)this.handoffNotes.set(id,String(reason).slice(0,160));
    else this.handoffNotes.delete(id);
    this._detach(wc,id);
    return {id,granted:false,reason:reason||null};
  }

  clearNotice(id){
    this.handoffNotes.delete(id);
  }

  onNavigation(id,wc,newUrl){
    const pageEpoch=this._bumpEpoch(id);
    const g=this.grants.get(id);
    if(!g)return {revoked:false};
    const nextOrigin=this._originOf(newUrl);
    if(g.selfClaimed&&nextOrigin!==g.origin){
      this.revoke(id,wc);
      return {revoked:true};
    }
    if(nextOrigin)g.origin=nextOrigin;
    g.pageEpoch=pageEpoch;
    return {revoked:false};
  }

  onClose(id,wc){
    this.pausedClaims.delete(id);
    this.grants.delete(id);
    this.snapshots.delete(id);
    this.handoffNotes.delete(id);
    this.epochs.delete(id);
    this._detach(wc,id);
  }

  listGranted(browsers){
    const items=[];
    for(const [id,g] of this.grants){
      const v=browsers.tabs.get(id);
      const wc=v?.webContents;
      if(!wc||wc.isDestroyed()){
        this.grants.delete(id);this.snapshots.delete(id);continue;
      }
      const url=wc.getURL();
      const curOrigin=this._originOf(url);
      if(g.selfClaimed&&curOrigin!==g.origin){this.revoke(id,wc);continue;}
      if(curOrigin)g.origin=curOrigin;
      const winOk=Boolean(browsers.win&&!browsers.win.isDestroyed()&&browsers.win.isVisible()&&!browsers.win.isMinimized());
      const bounds=v.getBounds();
      const visible=browsers.visible===id&&winOk&&bounds.width>0&&bounds.height>0;
      items.push({
        id,
        title:wc.getTitle().slice(0,120),
        origin:g.origin,
        url,
        visible,
        grantedAt:g.grantedAt
      });
    }
    return {items};
  }

  _requireReady(browsers,id){
    const g=this.grants.get(id);
    if(!g)fail('browserNotGranted');
    const v=browsers.tabs.get(id);
    const wc=v?.webContents;
    if(!wc||wc.isDestroyed()){
      this.revoke(id,wc);
      fail('notFound');
    }
    const url=wc.getURL();
    const curOrigin=this._originOf(url);
    if(g.selfClaimed&&curOrigin!==g.origin){
      this.revoke(id,wc);
      fail('browserNotGranted');
    }
    if(g.selfClaimed&&signInUrl(url))fail('browserHumanRequired');
    if(curOrigin)g.origin=curOrigin;
    return {grant:g,v,wc,origin:g.origin,url};
  }

  _resolveRef(id,grant,ref,snapshotId){
    const snap=this.snapshots.get(id);
    if(!snap||snap.pageEpoch!==grant.pageEpoch)fail('browserStaleRef');
    if(snapshotId!==undefined&&snap.snapshotId!==snapshotId)fail('browserStaleRef');
    const entry=snap.refs.get(ref);
    if(!entry)fail('browserStaleRef');
    return entry;
  }

  async _withDebugger(wc,fn,tabId=null){
    const ownerKey=tabId?('agent:'+tabId):null;
    if(ownerKey)this.mux.acquire(wc,ownerKey);
    const proxy={
      sendCommand:(method,params)=>this.mux.send(wc,method,params,{ownerKey,timeoutMs:15000})
    };
    return await fn(proxy);
  }

  async _layout(dbg,v){
    const bounds=v.getBounds();
    try{
      const m=await dbg.sendCommand('Page.getLayoutMetrics');
      const lv=m.cssLayoutViewport||m.layoutViewport||{};
      const cs=m.cssContentSize||m.contentSize||{};
      return {
        x:Math.round(lv.pageX||0),
        y:Math.round(lv.pageY||0),
        viewportWidth:Math.round(lv.clientWidth||bounds.width||0),
        viewportHeight:Math.round(lv.clientHeight||bounds.height||0),
        contentWidth:Math.round(cs.width||0),
        contentHeight:Math.round(cs.height||0)
      };
    }catch{
      return {x:0,y:0,viewportWidth:bounds.width||0,viewportHeight:bounds.height||0,contentWidth:0,contentHeight:0};
    }
  }

  async _centerOf(dbg,backendNodeId,bounds){
    try{await dbg.sendCommand('DOM.scrollIntoViewIfNeeded',{backendNodeId});await wait(30);}catch{}
    let q=null;
    try{
      const cq=await dbg.sendCommand('DOM.getContentQuads',{backendNodeId});
      if(Array.isArray(cq?.quads)&&cq.quads.length&&Array.isArray(cq.quads[0])&&cq.quads[0].length>=8){
        q=cq.quads[0];
      }
    }catch{}
    if(!q){
      try{
        const res=await dbg.sendCommand('DOM.getBoxModel',{backendNodeId});
        const bm=res?.model?.border||res?.model?.content;
        if(Array.isArray(bm)&&bm.length>=8){
          let sx=0,sy=0;
          try{
            const m=await dbg.sendCommand('Page.getLayoutMetrics');
            const lv=m.cssLayoutViewport||m.layoutViewport||{};
            sx=lv.pageX||0;sy=lv.pageY||0;
          }catch{}
          q=[bm[0]-sx,bm[1]-sy,bm[2]-sx,bm[3]-sy,bm[4]-sx,bm[5]-sy,bm[6]-sx,bm[7]-sy];
        }
      }catch{
        fail('browserStaleRef');
      }
    }
    if(!Array.isArray(q)||q.length<8)fail('browserStaleRef');
    const x=(q[0]+q[4])/2,y=(q[1]+q[5])/2;
    const w=Math.abs(q[2]-q[0]),h=Math.abs(q[5]-q[1]);
    if(!Number.isFinite(x)||!Number.isFinite(y)||w<=0||h<=0)fail('browserStaleRef');
    if(x<0||y<0||x>=bounds.width||y>=bounds.height)fail('browserStaleRef');
    return {x,y};
  }

  async _isSensitiveDomNode(dbg,backendNodeId){
    try{
      const res=await dbg.sendCommand('DOM.describeNode',{backendNodeId,depth:0});
      const attrs=Array.isArray(res?.node?.attributes)?res.node.attributes:[];
      for(let i=0;i+1<attrs.length;i+=2){
        const k=String(attrs[i]||'').toLowerCase(),v=String(attrs[i+1]||'').toLowerCase();
        if(k==='type'&&v==='password')return true;
        if(k==='autocomplete'&&(v==='current-password'||v==='new-password'||v==='one-time-code'))return true;
      }
    }catch{}
    return false;
  }

  _onscreen(browsers,id){
    return browsers.visible===id&&browsers.win&&!browsers.win.isDestroyed()&&browsers.win.isVisible()&&!browsers.win.isMinimized();
  }

  // An unattached WebContentsView silently drops compositor mouse events.
  // Use the exact DOM node from this guest's snapshot, never a desktop mouse,
  // a selector on the active page, or Page.bringToFront.
  async _onNode(dbg,node,fn,guard){
    const r=await dbg.sendCommand('DOM.resolveNode',{backendNodeId:node});
    const objectId=r?.object?.objectId;if(!objectId)fail('browserStaleRef');
    try{
      guard();
      const out=await dbg.sendCommand('Runtime.callFunctionOn',{objectId,functionDeclaration:fn.toString(),returnByValue:true});
      if(out.exceptionDetails||out.result?.value!==true)fail('browserStaleRef');
    }finally{try{await dbg.sendCommand('Runtime.releaseObject',{objectId});}catch{}}
  }

  _stillGranted(id,g,epoch){
    if(this.grants.get(id)!==g)fail('browserNotGranted');
    if(g.pageEpoch!==epoch)fail('browserStaleRef');
  }

  async snapshot(browsers,input){
    const maxTextChars=input.maxTextChars===undefined?6000:input.maxTextChars;
    const maxControls=input.maxControls===undefined?120:input.maxControls;
    if(!integer(maxTextChars,200,12000)||!integer(maxControls,5,250))fail('invalid');
    const {grant,v,wc,origin,url}=this._requireReady(browsers,input.id);
    const epochAtStart=grant.pageEpoch;
    const {axNodes,scroll,extracted}=await this._withDebugger(wc,async dbg=>{
      const ax=await dbg.sendCommand('Accessibility.getFullAXTree');
      const metrics=await this._layout(dbg,v);
      const nodes=ax?.nodes||[];
      const ex=extractPageSnapshot(nodes,{maxTextChars,maxControls});
      // Verify real DOM attributes for textbox inputs so password / OTP fields are never missed or leaked.
      for(const ctrl of ex.controls){
        if(ctrl.sensitive)continue;
        if(ctrl.role==='textbox'){
          const meta=ex.refMap.get(ctrl.ref);
          if(meta&&await this._isSensitiveDomNode(dbg,meta.backendDOMNodeId)){
            ctrl.role='password';
            ctrl.sensitive=true;
            delete ctrl.value;
            meta.role='password';
            meta.isPassword=true;
          }
        }
      }
      return {axNodes:nodes,scroll:metrics,extracted:ex};
    },input.id);
    // Re-check grant & epoch after async CDP call (in case user revoked mid-flight).
    const cur=this.grants.get(input.id);
    if(!cur)fail('browserNotGranted');
    if(cur.pageEpoch!==epochAtStart)fail('browserStaleRef');
    const title=wc.getTitle().slice(0,120);
    const challenge=detectHumanChallenge({title,url,text:extracted.text,controls:extracted.controls});
    if(cur.selfClaimed&&challenge.needsHuman){
      this.handoff(browsers,{id:input.id,reason:challenge.humanReason});
      fail('browserHumanRequired');
    }
    const snapshotId=randomUUID();
    this.snapshots.set(input.id,{pageEpoch:cur.pageEpoch,snapshotId,createdAt:Date.now(),refs:extracted.refMap});
    const bounds=v.getBounds();
    return {
      id:input.id,
      snapshotId,
      title,
      url,
      origin,
      viewport:{width:bounds.width,height:bounds.height},
      scroll,
      text:extracted.text,
      controls:extracted.controls,
      truncatedText:extracted.truncatedText,
      truncatedControls:extracted.truncatedControls,
      needsHuman:challenge.needsHuman,
      humanReason:challenge.humanReason
    };
  }

  async click(browsers,input){
    const {grant,v,wc,origin}=this._requireReady(browsers,input.id);
    const entry=this._resolveRef(input.id,grant,input.ref,input.snapshotId);
    const epochBefore=grant.pageEpoch;
    // Never move native focus: input is addressed to this granted guest, not the window.
    await withTabSurface(browsers,input.id,v,()=>this._withDebugger(wc,async dbg=>{
      const guard=()=>this._stillGranted(input.id,grant,epochBefore);
      const {x,y}=await this._centerOf(dbg,entry.backendDOMNodeId,v.getBounds());
      // Confirm composition after scrolling/reparenting BEFORE the only click.
      // A fixed sleep alone can lose the first input on a busy machine.
      await captureFrame(wc,{x:Math.floor(x),y:Math.floor(y),width:1,height:1});
      guard();
      await dbg.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,button:'none',buttons:0,clickCount:0});
      await dbg.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
      await dbg.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
    },input.id));
    await wait(80);
    const alive=!wc.isDestroyed();
    const curUrl=alive?wc.getURL():'';
    const curOrigin=this._originOf(curUrl);
    const currentGrant=this.grants.get(input.id);
    if(currentGrant&&!currentGrant.selfClaimed&&curOrigin)currentGrant.origin=curOrigin;
    return {
      id:input.id,
      clicked:input.ref,
      navigated:this._epoch(input.id)!==epochBefore,
      grantRevoked:!this.grants.has(input.id),
      title:alive?wc.getTitle().slice(0,120):'',
      url:curUrl
    };
  }

  async type(browsers,input){
    const {grant,v,wc,origin}=this._requireReady(browsers,input.id);
    const entry=this._resolveRef(input.id,grant,input.ref,input.snapshotId);
    if(entry.isPassword)fail('browserHumanRequired');
    const text=input.text;
    const clear=Boolean(input.clear);
    const submit=Boolean(input.submit);
    const epochBefore=grant.pageEpoch;
    const bounds=v.getBounds();
    await this._withDebugger(wc,async dbg=>{
      if(await this._isSensitiveDomNode(dbg,entry.backendDOMNodeId))fail('browserHumanRequired');
      let coords=null;
      if(this._onscreen(browsers,input.id))try{coords=await this._centerOf(dbg,entry.backendDOMNodeId,bounds);}catch{}
      this._stillGranted(input.id,grant,epochBefore);
      if(coords){
        await dbg.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:coords.x,y:coords.y,button:'none',buttons:0,clickCount:0});
        await dbg.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',x:coords.x,y:coords.y,button:'left',buttons:1,clickCount:1});
        await dbg.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',x:coords.x,y:coords.y,button:'left',buttons:0,clickCount:1});
      }
      try{await dbg.sendCommand('DOM.focus',{backendNodeId:entry.backendDOMNodeId});}catch{fail('browserStaleRef');}
      this._stillGranted(input.id,grant,epochBefore);
      if(clear){
        await dbg.sendCommand('Input.dispatchKeyEvent',{type:'rawKeyDown',modifiers:2,key:'a',code:'KeyA',windowsVirtualKeyCode:65});
        await dbg.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',modifiers:2,key:'a',code:'KeyA',windowsVirtualKeyCode:65});
        await dbg.sendCommand('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
        await dbg.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
      }
      if(text.length){
        await dbg.sendCommand('Input.insertText',{text});
      }
      if(submit){
        await dbg.sendCommand('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
        await dbg.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
      }
    },input.id);
    await wait(80);
    const alive=!wc.isDestroyed();
    const curUrl=alive?wc.getURL():'';
    const curOrigin=this._originOf(curUrl);
    if(this.grants.has(input.id)&&curOrigin){
      this.grants.get(input.id).origin=curOrigin;
    }
    return {
      id:input.id,
      typed:input.ref,
      length:text.length,
      submitted:submit,
      navigated:this._epoch(input.id)!==epochBefore,
      grantRevoked:!this.grants.has(input.id),
      title:alive?wc.getTitle().slice(0,120):'',
      url:curUrl
    };
  }

  async scroll(browsers,input){
    const {grant,v,wc}=this._requireReady(browsers,input.id);
    const epoch=grant.pageEpoch;
    const bounds=v.getBounds();
    const metrics=await this._withDebugger(wc,async dbg=>{
      if(!this._onscreen(browsers,input.id)){
        if(input.ref){
          const entry=this._resolveRef(input.id,grant,input.ref,input.snapshotId);
          await this._onNode(dbg,entry.backendDOMNodeId,function(){
            if(!this.isConnected)return false;this.scrollIntoView({block:'nearest',behavior:'instant'});return true;
          },()=>this._stillGranted(input.id,grant,epoch));
        }else{
          const delta=(v,d)=>Number.isFinite(v)?Math.max(-4000,Math.min(4000,Math.round(v))):d;
          const expression=input.to==='top'?'window.scrollTo({top:0,behavior:"instant"})':input.to==='bottom'?'window.scrollTo({top:document.scrollingElement.scrollHeight,behavior:"instant"})':
            'window.scrollBy({left:'+delta(input.deltaX,0)+',top:'+delta(input.deltaY,480)+',behavior:"instant"})';
          this._stillGranted(input.id,grant,epoch);await dbg.sendCommand('Runtime.evaluate',{expression});
        }
      }else if(input.ref){
        const entry=this._resolveRef(input.id,grant,input.ref,input.snapshotId);
        try{await dbg.sendCommand('DOM.scrollIntoViewIfNeeded',{backendNodeId:entry.backendDOMNodeId});}catch{fail('browserStaleRef');}
      }else if(input.to==='top'||input.to==='bottom'){
        const isTop=input.to==='top';
        const key=isTop?'Home':'End';
        const vk=isTop?36:35;
        await dbg.sendCommand('Input.dispatchKeyEvent',{type:'rawKeyDown',key,code:key,windowsVirtualKeyCode:vk});
        await dbg.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:vk});
      }else{
        const dx=typeof input.deltaX==='number'?Math.max(-4000,Math.min(4000,Math.round(input.deltaX))):0;
        const dy=typeof input.deltaY==='number'?Math.max(-4000,Math.min(4000,Math.round(input.deltaY))):480;
        const x=Math.max(10,Math.round(bounds.width/2));
        const y=Math.max(10,Math.round(bounds.height/2));
        await dbg.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:dx,deltaY:dy});
      }
      await wait(60);
      return await this._layout(dbg,v);
    },input.id);
    return {id:input.id,scrolled:true,scroll:metrics};
  }

  async screenshot(browsers,input){
    const {grant,v,wc,url}=this._requireReady(browsers,input.id),epoch=grant.pageEpoch;
    const png=await withTabSurface(browsers,input.id,v,async()=>(await captureFrame(wc)).toPNG());
    this._stillGranted(input.id,grant,epoch);
    if(png.length<64||png.readUInt32BE(0)!==0x89504e47)fail('browserFrameUnavailable');
    const size={width:png.readUInt32BE(16),height:png.readUInt32BE(20)};
    fs.mkdirSync(this.captureDir,{recursive:true,mode:0o700});
    const filename='tab-'+Date.now()+'-'+randomUUID().slice(0,8)+'.png';
    const filePath=path.join(this.captureDir,filename);
    fs.writeFileSync(filePath,png);
    pruneCaptures(this.captureDir,30);
    return {
      id:input.id,
      path:filePath,
      width:size.width,
      height:size.height,
      bytes:png.length,
      mimeType:'image/png',
      title:wc.getTitle().slice(0,120),
      url
    };
  }

  async eval(browsers,input){
    const expr=input.expression;
    if(typeof expr!=='string'||!expr.trim()||expr.length>32000)fail('invalid');
    const awaitPromise=input.awaitPromise===undefined?true:Boolean(input.awaitPromise);
    const timeoutMs=input.timeoutMs===undefined?15000:input.timeoutMs;
    if(!integer(timeoutMs,200,30000))fail('invalid');
    const {wc,origin}=this._requireReady(browsers,input.id);
    const res=await this._withDebugger(wc,async dbg=>dbg.sendCommand('Runtime.evaluate',{
      expression:expr,
      returnByValue:true,
      awaitPromise,
      timeout:timeoutMs,
      userGesture:true
    }),input.id);
    const alive=!wc.isDestroyed();
    const curUrl=alive?wc.getURL():'';
    const curOrigin=this._originOf(curUrl);
    if(!this.grants.has(input.id))fail('browserNotGranted');
    if(curOrigin)this.grants.get(input.id).origin=curOrigin;
    if(res?.exceptionDetails){
      const ex=res.exceptionDetails;
      const msg=String(ex.exception?.description||ex.text||'页面脚本执行出错').slice(0,1000);
      return {id:input.id,ok:false,error:msg,url:curUrl,origin:curOrigin||origin};
    }
    const r=res?.result||{};
    let value=r.value;
    if(value===undefined&&r.type&&r.type!=='undefined'){
      value=r.description!==undefined?String(r.description):null;
    }
    const encoded=JSON.stringify(value===undefined?null:value);
    if(encoded&&Buffer.byteLength(encoded,'utf8')>4*1024*1024)fail('limit');
    return {
      id:input.id,
      ok:true,
      type:r.type||typeof value,
      value:value===undefined?null:value,
      url:curUrl,
      origin:curOrigin||origin
    };
  }

  async storage(browsers,input){
    const area=input.area===undefined?'both':input.area;
    if(!['local','session','both'].includes(area))fail('invalid');
    const filterKeys=input.keys;
    if(filterKeys!==undefined&&(!Array.isArray(filterKeys)||filterKeys.length>50||!filterKeys.every(k=>typeof k==='string'&&k.length>0&&k.length<=256)))fail('invalid');
    const {wc,origin}=this._requireReady(browsers,input.id);
    const expr=`(()=>{
      const area=${JSON.stringify(area)};
      const keys=${JSON.stringify(filterKeys||null)};
      const read=(store)=>{
        const out={};
        try{
          if(!store)return out;
          if(keys){
            for(const k of keys){const v=store.getItem(k);if(v!==null)out[k]=v;}
          }else{
            for(let i=0;i<store.length;i++){const k=store.key(i);if(k!==null)out[k]=store.getItem(k);}
          }
        }catch{}
        return out;
      };
      const res={};
      if(area==='local'||area==='both')res.localStorage=read(window.localStorage);
      if(area==='session'||area==='both')res.sessionStorage=read(window.sessionStorage);
      return res;
    })()`;
    const res=await this._withDebugger(wc,async dbg=>dbg.sendCommand('Runtime.evaluate',{
      expression:expr,
      returnByValue:true,
      awaitPromise:false,
      timeout:5000
    }),input.id);
    const alive=!wc.isDestroyed();
    const curUrl=alive?wc.getURL():'';
    const curOrigin=this._originOf(curUrl);
    if(!this.grants.has(input.id))fail('browserNotGranted');
    if(curOrigin)this.grants.get(input.id).origin=curOrigin;
    const data=res?.result?.value||{};
    const encoded=JSON.stringify(data);
    if(Buffer.byteLength(encoded,'utf8')>4*1024*1024)fail('limit');
    return {
      id:input.id,
      origin:curOrigin||origin,
      url:curUrl,
      ...(data.localStorage!==undefined?{localStorage:data.localStorage}:{}),
      ...(data.sessionStorage!==undefined?{sessionStorage:data.sessionStorage}:{})
    };
  }

  handoff(browsers,input){
    const {wc}=this._requireReady(browsers,input.id);
    const reason=cleanInline(input.reason||'员工请求你接管当前网页',120)||'员工请求你接管当前网页';
    this.revoke(input.id,wc,reason,{pauseSelfClaim:true});
    browsers.send(input.id);
    return {id:input.id,handedOff:true,reason};
  }

  async cdpSend(browsers,input){
    const method=input.method;
    if(typeof method!=='string'||!CDP_METHOD_RE.test(method))fail('invalid');
    if(!isAllowedGuestCdpMethod(method))fail('browserCdpDenied');
    const params=input.params===undefined?{}:input.params;
    if(!params||typeof params!=='object'||Array.isArray(params))fail('invalid');
    const timeoutMs=input.timeoutMs===undefined?15000:input.timeoutMs;
    if(!integer(timeoutMs,200,30000))fail('invalid');
    const {wc,origin,grant}=this._requireReady(browsers,input.id);
    const ownerKey='agent:'+input.id;
    const t0=Date.now();
    try{
      const result=await this.mux.send(wc,method,params,{ownerKey,timeoutMs});
      const durationMs=Date.now()-t0;
      const alive=!wc.isDestroyed();
      const curUrl=alive?wc.getURL():'';
      const curOrigin=this._originOf(curUrl);
      if(!this.grants.has(input.id))fail('browserNotGranted');
      if(curOrigin)this.grants.get(input.id).origin=curOrigin;
      const out=result===undefined?{}:result;
      const encoded=JSON.stringify(out);
      const bytes=encoded?Buffer.byteLength(encoded,'utf8'):0;
      if(bytes>4*1024*1024)fail('limit');
      return {
        id:input.id,
        method,
        ok:true,
        result:out,
        pageEpoch:grant.pageEpoch,
        durationMs,
        bytes
      };
    }catch(e){
      if(e?.code&&Object.hasOwn(require('../core/errors.cjs').messages,e.code))throw e;
      return {
        id:input.id,
        method,
        ok:false,
        error:String(e?.message||e||'CDP command failed').slice(0,1000),
        pageEpoch:grant.pageEpoch,
        durationMs:Date.now()-t0
      };
    }
  }

  async cdpSubscribe(browsers,input){
    const {wc,grant}=this._requireReady(browsers,input.id);
    const activeForTab=[...this.cdpSubs.values()].filter(s=>s.tabId===input.id);
    if(activeForTab.length>=8)fail('limit');
    const domains=input.domains===undefined?[]:input.domains;
    if(!Array.isArray(domains)||domains.length>16||!domains.every(d=>typeof d==='string'&&CDP_DOMAIN_RE.test(d)&&d!=='Browser'))fail('invalid');
    const events=input.events===undefined?['*']:input.events;
    if(!Array.isArray(events)||events.length===0||events.length>32||!events.every(e=>typeof e==='string'&&e.length>0&&e.length<=100))fail('invalid');
    const includeMirrorTelemetry=input.includeMirrorTelemetry===undefined?true:Boolean(input.includeMirrorTelemetry);

    const subscriptionId=randomUUID();
    const ownerKey='cdp:'+subscriptionId;
    const sub={
      subscriptionId,
      tabId:input.id,
      wc,
      ownerKey,
      events,
      includeMirrorTelemetry,
      seq:0,
      dropped:0,
      bufferedBytes:0,
      buffer:[],
      waiters:[],
      active:true,
      unsubCdp:null,
      unsubTel:null
    };

    const pushEvent=(method,params)=>{
      if(!sub.active)return;
      if(!matchCdpFilter(method,sub.events))return;
      let safeParams=params||{};
      let encoded='';
      try{encoded=JSON.stringify(safeParams);}catch{safeParams={};encoded='{}';}
      let bytes=Buffer.byteLength(encoded,'utf8');
      if(bytes>256*1024){
        safeParams={_truncated:true,originalBytes:bytes,keys:Object.keys(params||{})};
        bytes=Buffer.byteLength(JSON.stringify(safeParams),'utf8');
      }
      const ev={seq:++sub.seq,at:Date.now(),method,params:safeParams,bytes};
      sub.buffer.push(ev);
      sub.bufferedBytes+=bytes;
      while(sub.buffer.length>500||sub.bufferedBytes>4*1024*1024){
        const old=sub.buffer.shift();
        if(old){sub.bufferedBytes=Math.max(0,sub.bufferedBytes-old.bytes);sub.dropped++;}
      }
      if(sub.waiters.length){
        const ws=sub.waiters.splice(0,sub.waiters.length);
        for(const w of ws){clearTimeout(w.timer);w.resolve();}
      }
      try{this.onCdpEvent({id:input.id,subscriptionId,event:ev});}catch{}
    };

    this.mux.acquire(wc,ownerKey);
    const enabledDomains=[];
    const failedDomains=[];
    for(const domain of domains){
      try{
        await this.mux.enableDomain(wc,ownerKey,domain);
        enabledDomains.push(domain);
      }catch(e){
        failedDomains.push({domain,error:String(e?.message||e).slice(0,200)});
      }
    }
    sub.unsubCdp=this.mux.onMessage(wc,ownerKey,(method,params)=>pushEvent(method,params),()=>{
      sub.active=false;
      for(const w of sub.waiters){clearTimeout(w.timer);w.resolve();}
      sub.waiters.length=0;
    });
    if(includeMirrorTelemetry){
      sub.unsubTel=this.mux.onTelemetry(input.id,ownerKey,(method,params)=>pushEvent(method,params));
    }
    this.cdpSubs.set(subscriptionId,sub);
    return {
      id:input.id,
      subscriptionId,
      enabledDomains,
      ...(failedDomains.length?{failedDomains}:{}),
      events,
      includeMirrorTelemetry,
      latestSeq:sub.seq,
      pageEpoch:grant.pageEpoch
    };
  }

  async cdpPoll(browsers,input){
    this._requireReady(browsers,input.id);
    const sub=this.cdpSubs.get(input.subscriptionId);
    if(!sub||sub.tabId!==input.id)fail('browserCdpNotFound');
    const afterSeq=input.afterSeq===undefined?0:input.afterSeq;
    const limit=input.limit===undefined?100:input.limit;
    const waitMs=input.waitMs===undefined?0:input.waitMs;
    if(!integer(afterSeq,0,Number.MAX_SAFE_INTEGER)||!integer(limit,1,500)||!integer(waitMs,0,15000))fail('invalid');

    const collect=()=>sub.buffer.filter(e=>e.seq>afterSeq).slice(0,limit);
    let items=collect();
    if(items.length===0&&waitMs>0&&sub.active){
      await new Promise(resolve=>{
        const w={resolve,timer:null};
        w.timer=setTimeout(()=>{
          const idx=sub.waiters.indexOf(w);
          if(idx>=0)sub.waiters.splice(idx,1);
          resolve();
        },waitMs);
        sub.waiters.push(w);
      });
      items=collect();
    }
    const nextSeq=items.length?items[items.length-1].seq:Math.max(afterSeq,sub.seq);
    return {
      id:input.id,
      subscriptionId:sub.subscriptionId,
      events:items,
      nextSeq,
      dropped:sub.dropped,
      active:sub.active,
      mirrorStats:browsers.mirror?.getLastStats(input.id)||null
    };
  }

  async cdpUnsubscribe(browsers,input){
    const sub=this.cdpSubs.get(input.subscriptionId);
    if(!sub||sub.tabId!==input.id)fail('browserCdpNotFound');
    this.cdpSubs.delete(sub.subscriptionId);
    sub.active=false;
    try{sub.unsubCdp?.();}catch{}
    try{sub.unsubTel?.();}catch{}
    for(const w of sub.waiters){clearTimeout(w.timer);w.resolve();}
    sub.waiters.length=0;
    const wc=browsers.tabs.get(input.id)?.webContents||sub.wc;
    if(wc)await this.mux.release(wc,sub.ownerKey);
    return {id:input.id,subscriptionId:sub.subscriptionId,unsubscribed:true};
  }
}

module.exports={BrowserAgent,extractPageSnapshot,detectHumanChallenge,isAllowedGuestCdpMethod};
