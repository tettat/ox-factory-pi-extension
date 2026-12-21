// Local maintenance only. No new HTTP endpoint or configuration supplied by
// a caller to the service. A request is for ONE exact live generation only.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { protocol } from './control-contract.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/,''));
export const controlPaths = dir => ({
  state: join(dir,'unified-control.json'),
  request: join(dir,'unified-control.request'),
});
export function atomicJson(file, data) {
  const tmp = file+'.'+randomUUID()+'.tmp';
  writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flag:'wx'});
  try { renameSync(tmp,file); }
  finally { try { unlinkSync(tmp); } catch {} }
}
function ticket(secret,{owner,generation,nonce,at}) {
  return createHmac('sha256',secret)
    .update(JSON.stringify(['control-reload',protocol,owner,generation,nonce,at]))
    .digest('hex');
}
export function validateReload(secret,m,owner,generation,now=Date.now()) {
  return Boolean(m && typeof generation==='string' && m.generation===generation && m.owner===owner &&
    Number.isSafeInteger(m.at) && now>=m.at-1000 && now-m.at<15000 &&
    typeof m.nonce==='string' && /^[a-f0-9-]{36}$/.test(m.nonce) &&
    typeof m.tag==='string' && /^[a-f0-9]{64}$/.test(m.tag) &&
    timingSafeEqual(Buffer.from(ticket(secret,m)),Buffer.from(m.tag)));
}
export function controlState(dir) {
  const endpoint = read(join(dir,'unified-kernel-endpoint.json'));
  const lock = read(join(dir,'unified-kernel.lock'));
  const state = read(controlPaths(dir).state);
  if (endpoint.version!==2 || endpoint.pid!==lock.pid || state.pid!==lock.pid ||
      state.owner!==endpoint.ownerInstanceId || state.protocol!==protocol ||
      !Number.isSafeInteger(state.pid) || state.pid<=0 ||
      !Number.isSafeInteger(state.controlPid) || state.controlPid<=0 || !state.generation)
    throw Error('No matching live host');
  process.kill(state.pid,0);
  process.kill(state.controlPid,0);
  return state;
}
export async function reloadControl(cfg,{timeout=24000}={}) {
  const dir=resolve(cfg.workersDir), old=controlState(dir);
  if (cfg.version!==2 || !/^[a-f0-9]{64}$/i.test(cfg.secret||'') || old.warming)
    throw Error('Cannot request a reload');
  const {state,request}=controlPaths(dir);
  const m={owner:old.owner,generation:old.generation,nonce:randomUUID(),at:Date.now()};
  // Exclusive create; a concurrent operator cannot replace an outstanding request.
  writeFileSync(request,JSON.stringify({...m,tag:ticket(cfg.secret,m)}),{mode:0o600,flag:'wx'});
  const until=Date.now()+timeout;
  while(Date.now()<until) {
    await delay(80);
    const s=read(state);
    if(s.owner!==old.owner) throw Error('Execution owner changed');
    if(s.last?.nonce!==m.nonce) continue;
    if(!s.last.ok || s.generation===old.generation) throw Error('Candidate refused');
    const current=controlState(dir);
    if (current.generation!==s.generation || current.owner!==old.owner) throw Error('Generation changed');
    return current;
  }
  throw Error('No confirmation; verify current status');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [op,file]=process.argv.slice(2);
    if(!['status','reload'].includes(op) || !file) throw Error('usage');
    const cfg=read(file);
    if(op==='status' && !existsSync(controlPaths(resolve(cfg.workersDir)).state)) {
      const endpoint=read(join(cfg.workersDir,'unified-kernel-endpoint.json'));
      const lock=read(join(cfg.workersDir,'unified-kernel.lock'));
      if(endpoint.version!==2 || endpoint.pid!==lock.pid ||
        !Number.isSafeInteger(lock.pid) || lock.pid<=0) throw Error('Unknown owner');
      process.kill(lock.pid,0);
      console.log(JSON.stringify({ok:true,mode:'unsplit-or-starting',hotReload:false,requiresIdleMigration:true}));
    } else {
      const s=op==='reload'?await reloadControl(cfg):controlState(resolve(cfg.workersDir));
      const {releaseStamp,sameRelease}=await import('./dispatch-release.mjs');
      const disk=releaseStamp();
      console.log(JSON.stringify({ok:true,mode:'split',executionPid:s.pid,controlPid:s.controlPid,
        filesMatch:sameRelease(disk,s.release),bootstrapChange:disk.fixed!==s.release.fixed,
        installedAt:s.installedAt,protocol:s.protocol,warming:s.warming,retiring:s.retiring}));
    }
  } catch {
    console.error('控制进程未就绪、版本不兼容或切换未确认。请检查状态；不要重启执行进程。用法: node kernel-control.mjs status|reload <本机启动配置.json>');
    process.exitCode=1;
  }
}
