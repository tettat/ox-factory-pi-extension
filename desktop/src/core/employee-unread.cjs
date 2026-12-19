'use strict';
const {time}=require('./employee-preview.cjs');
const SILENT=/^(?:mute|muted|collapse|collapsed|silent|off|none|ignore|ignored|suppress|suppressed)$/i;
const FIELDS=['humanUnreadCount','attention','lastUnreadAt','humanLastUnreadAt','mute','muted','collapse','collapsed','attentionMode','attentionLevel'];
function silentValue(v){return v===false||typeof v==='string'&&SILENT.test(v.trim());}
function suppressed(w){
  if(!w||typeof w!=='object')return false;
  if(w.mute===true||w.muted===true||w.collapse===true||w.collapsed===true)return true;
  for(const k of ['effectiveAttention','attention','attentionMode','attentionLevel','attentionState','notificationMode','unreadPolicy'])if(silentValue(w[k]))return true;
  const a=w.attention;if(!a||typeof a!=='object')return false;
  if(a.mute===true||a.muted===true||a.collapse===true||a.collapsed===true||a.suppressed===true||a.notify===false||a.enabled===false||a.remind===false||a.alert===false)return true;
  return [a.mode,a.level,a.state,a.policy,a.kind,a.type,a.status,a.visibility,a.preference,a.tier,a.action,a.rule].some(silentValue);
}
function hasField(w){return Boolean(w&&typeof w==='object'&&FIELDS.some(k=>Object.hasOwn(w,k)));}
function countOf(w){
  if(!w||typeof w!=='object'||suppressed(w))return 0;
  const a=w.attention&&typeof w.attention==='object'?w.attention:null;
  const n=typeof a?.humanUnreadCount==='number'?a.humanUnreadCount:typeof w.humanUnreadCount==='number'?w.humanUnreadCount:
    typeof a?.unreadCount==='number'?a.unreadCount:typeof a?.count==='number'?a.count:typeof w.attention==='number'?w.attention:0;
  return Number.isFinite(n)&&n>0?Math.min(1000000,Math.floor(n)):0;
}
function fromRoster(w){
  const humanUnreadCount=countOf(w);
  if(!humanUnreadCount)return {humanUnreadCount:0,lastUnreadAt:null};
  const a=w?.attention&&typeof w.attention==='object'?w.attention:null;
  const at=time(w?.lastUnreadAt)||time(w?.humanLastUnreadAt)||time(a?.lastUnreadAt)||time(a?.updatedAt)||time(a?.at);
  return {humanUnreadCount,lastUnreadAt:at>0?at:null};
}
function attach(row,u,enabled=false){
  if(u){row.humanUnreadCount=u.humanUnreadCount;row.lastUnreadAt=u.lastUnreadAt;}
  else if(enabled){row.humanUnreadCount=0;row.lastUnreadAt=null;}
  return row;
}
function watermarkOK(current,requestedAt){
  return Boolean(current&&current.humanUnreadCount>0&&Number.isFinite(requestedAt)&&requestedAt>0&&current.lastUnreadAt===requestedAt);
}
function equal(a,b){
  if(a.size!==b.size)return false;
  for(const [k,v] of a){const o=b.get(k);if(!o||v.humanUnreadCount!==o.humanUnreadCount||v.lastUnreadAt!==o.lastUnreadAt)return false;}
  return true;
}
module.exports={time,suppressed,hasField,countOf,fromRoster,attach,watermarkOK,equal};
