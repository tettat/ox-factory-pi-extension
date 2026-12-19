'use strict';
const {keys,fail}=require('./errors.cjs');
const states = new Set(['ready','needs-setup','disabled','draft']);
const idOK = id => typeof id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(id);
const text = (v,n) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/gu,' ')
  .replace(/(https?:\/\/)[^\s/@]+@/gi,'$1')
  .replace(/\b(Bearer)\s+[\w.+/=~-]+/gi,'$1 …')
  .replace(/(\b(?:[\w.-]*(?:_token|_secret|_password)|password|passwd|secret|token|api[-_]?key)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;]+)/gi,'$1…')
  .trim().slice(0,n) : '';

// Consume the existing public view, not an on-disk manifest or connector CLI.
// No launcher, arguments, env, credentials, free-form URL or execution API here.
async function connectorDirectory(lib,bridge,input={}) {
  keys(input,[]); await lib.init();
  const root=lib.root, generation=lib.generation;
  if(!root) fail('factorySourceMissing');
  const current=()=>{if(lib.root!==root||lib.generation!==generation) fail('factorySourceChanged');};
  let route;
  try{route=await bridge.direct?.route(root);}catch{fail('connectorCatalogUnavailable');}
  current();
  let r;
  if(route?.version===2){
    // This root is owned by the unified kernel; never redirect its reads to another backend.
    try{r=await bridge.direct.request(route,'/api/connectors');}catch{fail('connectorCatalogUnavailable');}
  }else{
    if(!await bridge.verified(root))fail('connectorCatalogUnavailable');
    current();
    try{r=await bridge.request('/api/connectors');}catch{fail('connectorCatalogUnavailable');}
  }
  current();
  if(r?.code!==200 || !Array.isArray(r.value?.connectors)) fail('connectorCatalogUnavailable');
  return {deviceId:text(r.value.deviceId,120),connectors:r.value.connectors.filter(c=>idOK(c?.id)).map(c=>({
    id:c.id,name:text(c.name,120)||c.id,description:text(c.description,420),state:states.has(c.state)?c.state:'disabled',
    setup:text(c.setup,1000),actions:(Array.isArray(c.actions)?c.actions:[]).filter(a=>idOK(a?.id)).map(a=>({
      id:a.id,label:text(a.label,120)||a.id,description:text(a.description,420)}))
  }))};
}
module.exports={connectorDirectory};
