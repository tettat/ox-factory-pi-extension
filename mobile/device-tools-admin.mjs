#!/usr/bin/env node
// Owner/admin maintenance only. Employees must not impersonate an administrator
// to self-grant; use only on an explicit user request or an authorized admin job.
import {setPhoneAccess,readPhoneAccess} from './device-tools-access.mjs';
const [mode,workersDir,actor,worker,connectorConfig,actionText,expires,...extra] = process.argv.slice(2);
try {
  if(extra.length)throw Error('DEVICE_TOOL_ARGUMENTS_INVALID');
  let result;
  if (mode==='status' && workersDir && !actor) result={grants:readPhoneAccess(workersDir).grants.map(({worker,actions,expiresAt})=>({worker,actions,expiresAt}))};
  else if (mode==='set' && workersDir && actor && worker) result=setPhoneAccess(workersDir,{actor,worker,connectorConfig,actions:actionText==='off'?[]:(actionText || '').split(','),expiresAt:expires?Number(expires):null});
  else throw Error('DEVICE_TOOL_ARGUMENTS_INVALID');
  console.log(JSON.stringify(result));
} catch(e) {console.error(JSON.stringify({error:e.code || 'DEVICE_TOOL_ADMIN_FAILED'}));process.exitCode=1;}
