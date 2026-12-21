import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isUnifiedCatalogRead } from '../unified-read-routes.mjs';
import { Fault } from './protocol.mjs';

const unavailable = () => new Fault('FACTORY_UNAVAILABLE', 503);
const netReason=e=>e?.name==='TimeoutError' || e?.name==='AbortError' ? 'TIMEOUT'
  : ['ECONNREFUSED','ECONNRESET','ETIMEDOUT','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT'].includes(e?.cause?.code || e?.code) ? (e.cause?.code || e.code) : 'READ_FAILED';
const failure=(reason,proof,source,retryable=false)=>{
  const err=unavailable();err.localRead={reason,proof,source,retryable};return err;
};

// Local discovery only. Never accept an origin, route or credential from a phone.
// A recycled port or stale marker must not receive any business request.
export function createFactoryReader({ workersDir, factoryUrl = 'http://127.0.0.1:8787', factoryFetch = fetch,
  probe = pid => process.kill(pid, 0) }) {
  const base = new URL(factoryUrl);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)
      || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw Error('Factory URL must be a loopback HTTP origin');
  }
  let checking, rosterFlight;
  async function verifiedKernel(timeoutMs, roster) {
    let marker;
    try {
      marker = JSON.parse(readFileSync(join(workersDir, 'unified-kernel-endpoint.json'), 'utf8'));
      if (marker?.version !== 2 || !Number.isInteger(marker.port) || marker.port < 1024 || marker.port > 65535
          || !Number.isInteger(marker.pid) || marker.pid < 1 || marker.pid > 0x7fffffff
          || !/^uk_\d+_[a-f0-9]{8}$/.test(marker.ownerInstanceId) || marker.ownerInstanceId.split('_')[1] !== String(marker.pid)) return {proof:'INVALID_MARKER'};
      probe(marker.pid);
    } catch { return {proof:'NO_LIVE_MARKER'}; }
    const origin = 'http://127.0.0.1:' + marker.port, key = origin + '/' + marker.ownerInstanceId + '/' + Boolean(roster);
    if (checking?.key === key) return checking.promise;
    const promise = (async () => {
      try {
        // A busy kernel can spend >3s indexing jobs. Give it time to prove
        // ownership inside the existing 15s roster budget, not extra retries
        // against a retired legacy Web service. Keep short probes for doctor.
        const r = await factoryFetch(new URL('/api/health', origin), { redirect: 'error', signal: AbortSignal.timeout(Math.min(roster ? 9000 : 3000, timeoutMs)) });
        if (!r.ok) return {proof:'HEALTH_HTTP_ERROR'};
        const health = await r.json();
        return health?.service === 'ox-factory-unified-kernel' && health.ownerInstanceId === marker.ownerInstanceId
          ? { origin, health, proof:'VERIFIED' } : {proof:'OWNER_MISMATCH'};
      } catch(e) { return {proof:'HEALTH_'+netReason(e)}; }
    })();
    checking = { key, promise };
    try { return await promise; } finally { if (checking?.promise === promise) checking = null; }
  }

  async function read(path, timeoutMs = 15000) {
    const requested = new URL(path, base);
    if (requested.origin !== base.origin || !path.startsWith('/') || path.startsWith('//') || requested.username || requested.password
        || !['/api/health', '/api/workers'].includes(requested.pathname) && !isUnifiedCatalogRead(requested.pathname)) throw unavailable();
    const roster=path==='/api/workers' && timeoutMs===15000;
    if(roster && rosterFlight)return rosterFlight;
    const run=async()=>{
      const deadline=Date.now()+timeoutMs;
      let pinned=null;
      for(let attempt=1;;attempt++){
        const remaining=()=>Math.max(1,deadline-Date.now());
        const endpoint=await verifiedKernel(roster?remaining():timeoutMs,roster);
        const source=endpoint.origin ? 'unified-kernel' : 'legacy-web';
        if(pinned && (endpoint.origin!==pinned.origin || endpoint.health?.ownerInstanceId!==pinned.owner))
          throw failure('OWNER_CHANGED',endpoint.proof,source);
        if(endpoint.origin && path==='/api/health')return {source,value:endpoint.health};
        try {
          const r=await factoryFetch(new URL(requested.pathname+requested.search,endpoint.origin || base),
            {redirect:'error',...(roster && endpoint.origin ? {headers:{'x-ox-roster':'live-only'}} : {}),signal:AbortSignal.timeout(roster?remaining():timeoutMs)});
          if(!r.ok)throw failure(Number.isInteger(r.status)?'HTTP_'+r.status:'HTTP_ERROR',endpoint.proof,source,[502,503,504].includes(r.status));
          return {source,value:await r.json()};
        } catch(e) {
          const reason=netReason(e);
          const err=e instanceof Fault?e:failure(reason,endpoint.proof,source,reason!=='READ_FAILED');
          err.localRead && (err.localRead.attempt=attempt);
          if(!roster || !err.localRead?.retryable || attempt!==1 || remaining()<=500)throw err;
          if(endpoint.origin)pinned={origin:endpoint.origin,owner:endpoint.health.ownerInstanceId};
          await new Promise(r=>setTimeout(r,200)); // retry this GET only, no mutation
        }
      }
    };
    if(!roster)return run();
    const flight=rosterFlight=run();
    try{return await flight;}finally{if(rosterFlight===flight)rosterFlight=null;}
  }
  return { base, read };
}
