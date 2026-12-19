'use strict';
const {keys}=require('../core/errors.cjs');
// Old cores share the same local operator catalog. They wrote selected.json
// successfully, then failed building the returned list on an unrelated raw
// CODEX_HOME. Recover just that response; never retry or perform a write.
function profileCatalogRoutes({call,legacyConnected,accounts}){
  async function query(name,input){
    try{return await call(name,input);}
    catch(error){
      if(error?.code!=='internal'||!legacyConnected())throw error;
      const {value,skipped}=accounts.scanCatalog();
      if(!skipped||name==='accounts.setDefault'&&
        (value.defaultId!==input.id||!value.items.some(p=>p.id===input.id)))throw error;
      return value;
    }
  }
  return {
    'accounts.profiles':i=>{keys(i??{},[]);return query('accounts.profiles',{});},
    'accounts.setDefault':i=>{keys(i,['id']);return query('accounts.setDefault',i);}
  };
}
module.exports={profileCatalogRoutes};
