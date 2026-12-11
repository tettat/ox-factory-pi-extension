// Host-local, opt-in employee access. This is NOT a communication/work grant.
// Only an existing factory administrator may change it. Phone/Hub consent is
// still checked separately on every call, including immediately before execute.
import {join, resolve, isAbsolute} from 'node:path';
import {hasPermission} from '../factory-extension/comm.mjs';
import {readJson, writeJson, lockProcess} from './store.mjs';
import {validateHubUrl} from './connector.mjs';
import {DEVICE_TOOL_ACTIONS} from './device-tools.mjs';

const fail = code => { throw Object.assign(Error(code), {code}); };
export const phoneAccessFile = workersDir => join(resolve(workersDir, '..'), 'phone-tools-access.json');
export function readPhoneAccess(workersDir) {
  const value = readJson(phoneAccessFile(workersDir), {version:1, grants:[]});
  if (value.version !== 1 || !Array.isArray(value.grants) || value.grants.length > 200) fail('DEVICE_TOOL_ACCESS_INVALID');
  return value;
}
export function setPhoneAccess(workersDir, {actor, worker, connectorConfig, sourceConnectorConfigs=[], actions=[], expiresAt=null}) {
  if (!hasPermission(workersDir, {subject:actor, action:'permission:manage', target:worker})) fail('DEVICE_TOOL_ADMIN_REQUIRED');
  if (typeof worker !== 'string' || !worker.trim() || worker === '*' || worker.length > 100 || /[\x00-\x1f]/.test(worker)) fail('DEVICE_TOOL_ACCESS_INVALID');
  if (!Array.isArray(actions) || actions.some(a => !DEVICE_TOOL_ACTIONS.includes(a))) fail('DEVICE_TOOL_ACCESS_INVALID');
  if (!Array.isArray(sourceConnectorConfigs) || sourceConnectorConfigs.length>8) fail('DEVICE_TOOL_ACCESS_INVALID');
  if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())) fail('DEVICE_TOOL_ACCESS_INVALID');
  if (actions.length && (!isAbsolute(connectorConfig || '') || !readConnection(workersDir, connectorConfig))) fail('DEVICE_TOOL_ACCESS_INVALID');
  if (actions.length) for(const file of sourceConnectorConfigs) if(!isAbsolute(file || '') || !readConnection(workersDir,file)) fail('DEVICE_TOOL_ACCESS_INVALID');
  const file=phoneAccessFile(workersDir), unlock=lockProcess(file+'.lock');
  try {
    const state=readPhoneAccess(workersDir);
    state.grants=state.grants.filter(g => g.worker !== worker);
    if (actions.length) state.grants.push({worker,connectorConfig:resolve(connectorConfig),sourceConnectorConfigs:[...new Set(sourceConnectorConfigs.map(f=>resolve(f)))].sort(),actions:[...new Set(actions)].sort(),expiresAt,actor,updatedAt:Date.now()});
    writeJson(file,state);
    return {worker,enabled:!!actions.length,actions:[...new Set(actions)].sort(),expiresAt};
  } finally { unlock(); }
}
export function phoneAccessForWorker(workersDir,worker,now=Date.now()) {
  const grants=readPhoneAccess(workersDir).grants.filter(g => g.worker===worker);
  if (grants.length !== 1) fail('DEVICE_TOOL_LOCAL_DENIED');
  const g=grants[0];
  if (!Array.isArray(g.actions) || !g.actions.length || g.actions.some(a=>!DEVICE_TOOL_ACTIONS.includes(a)) || !isAbsolute(g.connectorConfig || '') || g.expiresAt !== null && (!Number.isSafeInteger(g.expiresAt) || g.expiresAt <= now)) fail('DEVICE_TOOL_LOCAL_DENIED');
  if (g.sourceConnectorConfigs !== undefined && (!Array.isArray(g.sourceConnectorConfigs) || g.sourceConnectorConfigs.length>8 || g.sourceConnectorConfigs.some(f=>!isAbsolute(f || '')))) fail('DEVICE_TOOL_LOCAL_DENIED');
  return g;
}
export function readConnection(workersDir,file) {
  const c=readJson(file,null);
  if (!c || !isAbsolute(c.workersDir || '') || resolve(c.workersDir)!==resolve(workersDir)) fail('PC_CONNECTOR_WORKERS_MISMATCH');
  try { validateHubUrl(c.hub,c.allowInsecureLoopback===true,c.allowInsecureLanOrigin || ''); } catch { fail('PC_CONNECTOR_HUB_INVALID'); }
  if (!/^[A-Za-z0-9_-]{43}$/.test(c.credential || '')) fail('PC_CONNECTOR_CREDENTIAL_INVALID');
  return c;
}
