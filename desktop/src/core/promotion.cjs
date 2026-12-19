'use strict';
const {keys,uuid,fail}=require('./errors.cjs'),{digest}=require('./library.cjs');
const roles=new Set(['programmer','tester','designer','reviewer']);
function project(r){return r?{state:r.state,sessionId:r.session_id,operationId:r.op,name:r.name,role:r.role,requestId:r.request_id||null}:{state:'none'};}
class Promotions{
  constructor(rt,lib,bridge){this.rt=rt;this.db=rt.store.db;this.lib=lib;this.bridge=bridge;
    this.db.exec('CREATE TABLE IF NOT EXISTS desktop_promotions(session_id TEXT PRIMARY KEY,op TEXT UNIQUE NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL,source TEXT NOT NULL,state TEXT NOT NULL,request_id TEXT);CREATE TABLE IF NOT EXISTS desktop_new_employees(op TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL,provider TEXT,source TEXT NOT NULL,state TEXT NOT NULL,request_id TEXT)');}
  async recruit(i,approve){
    keys(i,['name','role','providerId','operationId']);const {name,role,providerId=null,operationId}=i;
    if(!uuid(operationId)||typeof name!=='string'||!/^[\p{L}\p{N}_-]{1,32}$/u.test(name)||!roles.has(role)||
      providerId!==null&&!require('./catalog.cjs').hasProvider(providerId))fail('invalid');
    await this.lib.init();const root=this.lib.root;if(!root)fail('coreUnavailable');const source=digest(root);
    const prior=()=>{const r=this.db.prepare('SELECT * FROM desktop_new_employees WHERE op=?').get(operationId);
      if(!r)return null;if(r.name!==name||r.role!==role||r.provider!==providerId||r.source!==source)fail('conflict');
      return {name,role,providerId,operationId,state:r.state,requestId:r.request_id||null};};
    let last=prior();if(last)return last;
    if(!await this.bridge.verified(root))fail('coreUnavailable');
    await approve({label:'申请新员工',detail:name+' · '+role+'；向本机工厂管理员申请入职。',capabilities:[]});
    if(root!==this.lib.root||!await this.bridge.verified(root,true))fail('coreUnavailable');
    const roster=await this.bridge.request('/api/workers');if(roster.code!==200||!Array.isArray(roster.value?.workers))fail('coreUnavailable');
    if(root!==this.lib.root)fail('conflict');if(roster.value.workers.some(w=>!w?.remote&&!w?.deviceId&&(w?.name===name||w?.displayName===name)))fail('duplicateEmployee');
    last=prior();if(last)return last;
    const message=['桌面用户申请在本机新建正式员工。','候选名：'+name,'岗位：'+role,...(providerId?['期望后端：'+providerId]:[]),'请走本机正式入职与授权流程。'].join('\n');
    // The admin endpoint has no idempotency key. Persist first, never auto-resend an ambiguous POST.
    this.db.prepare("INSERT INTO desktop_new_employees VALUES(?,?,?,?,?,'unknown',NULL)").run(operationId,name,role,providerId,source);
    try{const v=await this.bridge.request('/api/main-agent/talk',{from:'desktop:recruit:'+operationId,message}),req=v.value?.request;
      if(v.code===202&&v.value?.ok&&req?.target==='main-agent'&&req.message===message&&/^mtalk_[a-z0-9]+_[a-z0-9]+$/.test(req.id))
        this.db.prepare("UPDATE desktop_new_employees SET state='requested',request_id=? WHERE op=?").run(req.id,operationId);
    }catch{}return prior();
  }
  row(id){return this.db.prepare('SELECT * FROM desktop_promotions WHERE session_id=?').get(id);}
  get(i){keys(i,['sessionId']);this.rt.store.raw(i.sessionId);return project(this.row(i.sessionId));}
  usable(s){if(this.db.prepare('SELECT 1 FROM title_jobs WHERE helper=?').get(s.id))fail('denied');
    if(this.db.prepare("SELECT 1 FROM turns WHERE session_id=? AND state='running'").get(s.id))fail('busy');}
  async reviewRoute(root){
    const direct=this.bridge.direct,scope=await direct?.route(root);
    if(scope?.version!==2)return null;
    const reviewer=await direct.onboardingReviewer(root);
    if(!reviewer)fail('onboardingReviewerMissing');
    const route=await direct.route(root,reviewer);
    if(route?.version!==2)fail('onboardingUnavailable');
    return {direct,route,reviewer};
  }
  async requestDirect({root,g,link,session,operationId,sessionId,name,role,prior,approve}){
    const current=()=>{if(root!==this.lib.root||g!==this.lib.generation)fail('factorySourceChanged');};
    current();
    await approve({label:'申请转为员工',detail:name+' · '+role+'；向审核员提交，不发送聊天内容。',capabilities:[]});
    current();this.usable(session);let seen=prior();if(seen)return seen;
    const fresh=await this.reviewRoute(root);
    if(!fresh||fresh.reviewer!==link.reviewer||fresh.route.port!==link.route.port)fail('onboardingUnavailable');
    let r;try{r=await fresh.direct.request(fresh.route,'/status');}catch{fail('onboardingUnavailable');}
    if(r.code!==200||r.value?.canSend!==true||!Array.isArray(r.value?.workers))fail('onboardingUnavailable');
    if(!r.value.workers.some(w=>!w?.remote&&w?.name===fresh.reviewer))fail('onboardingUnavailable');
    if(r.value.workers.some(w=>!w?.remote&&!w?.deviceId&&(w?.name===name||w?.displayName===name)))fail('duplicateEmployee');
    current();this.usable(session);seen=prior();if(seen)return seen;
    if(this.db.prepare('SELECT op FROM desktop_promotions WHERE op=?').get(operationId))fail('conflict');
    const text=['桌面用户申请将普通会话转为正式员工。','候选名：'+name,'岗位：'+role,'本机后端：'+session.providerId,'桌面会话引用：'+sessionId,
      '这只是申请。请走正式入职流程，先确认原生会话可独占移交；不能保留原会话则先告知用户，不另开线程冒充迁移。'].join('\n');
    this.db.prepare("INSERT INTO desktop_promotions VALUES(?,?,?,?,?,'unknown',NULL)").run(sessionId,operationId,name,role,digest(root));
    try{
      r=await fresh.direct.request(fresh.route,'/talk',{worker:fresh.reviewer,operationId,project:'employee-onboarding',mode:'queue',text});
      const out=r.value;
      if(r.code===202&&out?.worker===fresh.reviewer&&typeof out.jobId==='string'&&/^[\p{L}\p{N}_-]{1,160}$/u.test(out.jobId)
        &&['accepted','processing','complete','delivered'].includes(out.status))
        this.db.prepare("UPDATE desktop_promotions SET state='requested',request_id=? WHERE op=?").run(out.jobId,operationId);
    }catch{/* Keep unknown rather than sending again. */}
    return project(this.row(sessionId));
  }
  async request(i,approve){
    keys(i,['sessionId','name','role','operationId']);const {sessionId,name,role,operationId}=i;
    if(!uuid(sessionId)||!uuid(operationId)||typeof name!=='string'||!/^[\p{L}\p{N}_-]{1,32}$/u.test(name)||!roles.has(role))fail('invalid');
    const session=this.rt.store.raw(sessionId);
    const prior=()=>{const r=this.row(sessionId);if(!r)return null;if(r.op!==operationId||r.name!==name||r.role!==role)fail('conflict');return project(r);};
    let seen=prior();if(seen)return seen;this.usable(session);
    await this.lib.init();const root=this.lib.root,g=this.lib.generation;
    if(!root)fail('factorySourceMissing');
    const link=await this.reviewRoute(root);
    if(link)return this.requestDirect({root,g,link,session,operationId,sessionId,name,role,prior,approve});
    if(!await this.bridge.verified(root))fail('coreUnavailable');
    await approve({label:'申请转为员工',detail:name+' · '+role+'；向本机工厂管理员提交，不发送聊天内容。',capabilities:[]});
    seen=prior();if(seen)return seen;this.usable(session);
    if(root!==this.lib.root||!await this.bridge.verified(root,true))fail('coreUnavailable');
    const roster=await this.bridge.request('/api/workers');if(roster.code!==200||!Array.isArray(roster.value?.workers))fail('coreUnavailable');
    if(root!==this.lib.root)fail('conflict');if(roster.value.workers.some(w=>!w?.remote&&!w?.deviceId&&(w?.name===name||w?.displayName===name)))fail('duplicateEmployee');
    this.usable(session);seen=prior();if(seen)return seen;
    if(this.db.prepare('SELECT op FROM desktop_promotions WHERE op=?').get(operationId))fail('conflict');
    const from='desktop:promotion:'+operationId;
    const message=['桌面用户申请将普通会话转为正式员工。','候选名：'+name,'岗位：'+role,'本机后端：'+session.providerId,'桌面会话引用：'+sessionId,
      '请通过正式入职入口审核，并先确认原生会话可独占移交；不能保留原会话时先告知用户，不另开线程冒充迁移。'].join('\n');
    // The receiving endpoint has no idempotency key. Persist first; an ambiguous response is not permission to post again.
    this.db.prepare("INSERT INTO desktop_promotions VALUES(?,?,?,?,?,'unknown',NULL)").run(sessionId,operationId,name,role,digest(root));
    try{const r=await this.bridge.request('/api/main-agent/talk',{from,message}),k=r.value?.request;
      if(r.code===202&&r.value?.ok&&k?.target==='main-agent'&&k.message===message&&/^mtalk_[a-z0-9]+_[a-z0-9]+$/.test(k.id)){
        this.db.prepare("UPDATE desktop_promotions SET state='requested',request_id=? WHERE op=?").run(k.id,operationId);
      }}catch{/* keep unknown rather than duplicating the request */}
    return project(this.row(sessionId));
  }
}
module.exports={Promotions};
