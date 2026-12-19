'use strict';
const {fail,uuid}=require('./errors.cjs');
const CATALOG=Object.freeze([['codex','Codex'],['claude','Claude Code'],['pi','Pi'],['agy','Antigravity (agy)'],['kimi','Kimi Code'],['zcode','ZCode']]);
const hasProvider=id=>CATALOG.some(([k])=>k===id);
const modelKey=id=>typeof id==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,127}$/.test(id) && !id.includes('..');
function selectedModel(value) { if(value===undefined || value===null || value==='')return null; if(!modelKey(value))fail('invalid');return value; }
const codexEfforts=Object.freeze(['none','minimal','low','medium','high','xhigh','max','ultra']);
function selectedEffort(provider,value){
  if(value===undefined||value===null||value==='')return null;
  if(provider!=='codex'||!codexEfforts.includes(value))fail('invalid');return value;
}
function bindingOK(provider,id){
  return uuid(id) || (provider==='zcode' && typeof id==='string' && /^sess_[A-Za-z0-9_-]{1,100}$/.test(id))
    || (provider==='kimi' && typeof id==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{3,120}$/.test(id));
}
module.exports={CATALOG,hasProvider,modelKey,selectedModel,bindingOK,codexEfforts,selectedEffort};
