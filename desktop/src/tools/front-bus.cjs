'use strict';
const {randomUUID}=require('node:crypto'),{fail,keys,DeskError}=require('../core/errors.cjs');
const kinds=['workbench','session','library','flows','providers','browser','files','plugin','plugins','settings','usage','projects','connectors'];
class FrontBus{
  constructor(notify,{onApprovalsChanged=()=>{}}={}){this.notify=notify;this.onApprovalsChanged=typeof onApprovalsChanged==='function'?onApprovalsChanged:()=>{};this.pending=new Map();this.ui=null;}
  publish(i){keys(i,['activeTabId','tabs']);if(!Array.isArray(i.tabs)||i.tabs.length>256||typeof i.activeTabId!=='string'||i.activeTabId.length>300)fail('invalid');
    const tabs=i.tabs.map(t=>{if(typeof t.id!=='string'||t.id.length>300||!kinds.includes(t.kind)||typeof t.title!=='string')fail('invalid');
      return {id:t.id,kind:t.kind,title:t.title.slice(0,140)};});
    this.ui={activeTabId:i.activeTabId,tabs};return {applied:true};
  }
  snapshot(){return this.ui?{connected:true,...this.ui}:{connected:false,activeTabId:null,tabs:[]};}
  listApprovals(now=Date.now()){
    const out=[];
    for(const p of this.pending.values()){
      if(p.type==='approval'&&p.approval&&p.approval.expiresAt>now)out.push({...p.approval});
    }
    return out;
  }
  _emitApprovals(){try{this.onApprovalsChanged(this.listApprovals());}catch{}}
  _clearUi(requestId){
    try { this.notify({type:'approval.closed',requestId}); } catch {}
  }
  ask(type,name,input){
    if(!this.ui)fail('noWindow');
    const isTeardown=name==='mirror.release'||name==='mirror.connectorDisconnect';
    if(!isTeardown&&(this.pending.size>=24||type==='approval'&&[...this.pending.values()].some(p=>p.type==='approval')))fail('busy');
    const requestId=randomUUID();return new Promise((resolve,reject)=>{
      const wait=type==='approval'||name==='files.choose'?90000:(name==='files.reveal'||name.startsWith('mirror.')||name.startsWith('browser.cdp.')||name==='browser.eval'?32000:7000);
      const createdAt=Date.now(),expiresAt=createdAt+wait;
      const approval=type==='approval'?{
        requestId,
        name:String(name||'').slice(0,80),
        label:String(input?.label||'工具授权').slice(0,120),
        detail:String(input?.detail||'').slice(0,2000),
        capabilities:Array.isArray(input?.capabilities)?input.capabilities.slice(0,8).map(c=>String(c||'').slice(0,80)):[],
        createdAt,
        expiresAt
      }:null;
      const timer=setTimeout(()=>{
        const hadApproval=this.pending.get(requestId)?.type==='approval';
        this.pending.delete(requestId);
        if(hadApproval){this._emitApprovals();this._clearUi(requestId);}
        reject(new DeskError('timedOut'));
      },wait);
      this.pending.set(requestId,{resolve,reject,timer,type,approval});
      if(approval)this._emitApprovals();
      this.notify({type,name,input,requestId});
    });
  }
  reply(i,source){keys(i,source==='native'?['requestId','ok','value','errorCode','errorMessage']:['requestId','ok','errorCode','errorMessage']);const p=this.pending.get(i.requestId);
    if(!p||typeof i.ok!=='boolean'||(p.type==='approval'||p.type==='native.command')!==(source==='native'))return false;
    this.pending.delete(i.requestId);clearTimeout(p.timer);
    if(p.type==='approval'){this._emitApprovals();this._clearUi(i.requestId);}
    if(i.ok)p.resolve(p.type==='native.command'?i.value:{applied:true});
    else{
      const {messages}=require('../core/errors.cjs');
      const hasKnownCode=typeof i.errorCode==='string'&&Object.hasOwn(messages,i.errorCode);
      const fallbackCode=p.type==='approval'?'denied':'internal';
      const code=hasKnownCode?i.errorCode:fallbackCode;
      const msg=typeof i.errorMessage==='string'?i.errorMessage.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,240):'';
      p.reject(new DeskError(code,msg||undefined));
    }
    return true;
  }
  gone(){
    const hadApprovals=[...this.pending.values()].some(p=>p.type==='approval');
    this.ui=null;for(const a of this.listApprovals(0))this._clearUi(a.requestId);for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new DeskError('noWindow'));}this.pending.clear();
    if(hadApprovals)this._emitApprovals();
  }
}
module.exports={FrontBus,kinds};
