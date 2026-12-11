import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isUnifiedCatalogRead } from '../factory-extension/unified-read-routes.mjs';
import { Fault } from './protocol.mjs';

const unavailable = () => new Fault('FACTORY_UNAVAILABLE', 503);

// Local discovery only. Never accept an origin, route or credential from a phone.
// A recycled port or stale marker must not receive any business request.
export function createFactoryReader({ workersDir, factoryUrl = 'http://127.0.0.1:8787', factoryFetch = fetch,
  probe = pid => process.kill(pid, 0) }) {
  const base = new URL(factoryUrl);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)
      || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw Error('Factory URL must be a loopback HTTP origin');
  }
  let checking;
  async function verifiedKernel(timeoutMs) {
    let marker;
    try {
      marker = JSON.parse(readFileSync(join(workersDir, 'unified-kernel-endpoint.json'), 'utf8'));
      if (marker?.version !== 2 || !Number.isInteger(marker.port) || marker.port < 1024 || marker.port > 65535
          || !Number.isInteger(marker.pid) || marker.pid < 1 || marker.pid > 0x7fffffff
          || !/^uk_\d+_[a-f0-9]{8}$/.test(marker.ownerInstanceId) || marker.ownerInstanceId.split('_')[1] !== String(marker.pid)) return null;
      probe(marker.pid);
    } catch { return null; }
    const origin = 'http://127.0.0.1:' + marker.port, key = origin + '/' + marker.ownerInstanceId;
    if (checking?.key === key) return checking.promise;
    const promise = (async () => {
      try {
        const r = await factoryFetch(new URL('/api/health', origin), { redirect: 'error', signal: AbortSignal.timeout(Math.min(3000, timeoutMs)) });
        if (!r.ok) return null;
        const health = await r.json();
        return health?.service === 'ox-factory-unified-kernel' && health.ownerInstanceId === marker.ownerInstanceId
          ? { origin, health } : null;
      } catch { return null; }
    })();
    checking = { key, promise };
    try { return await promise; } finally { if (checking?.promise === promise) checking = null; }
  }

  async function read(path, timeoutMs = 15000) {
    const requested = new URL(path, base);
    if (requested.origin !== base.origin || !path.startsWith('/') || path.startsWith('//') || requested.username || requested.password
        || !['/api/health', '/api/workers'].includes(requested.pathname) && !isUnifiedCatalogRead(requested.pathname)) throw unavailable();
    const endpoint = await verifiedKernel(timeoutMs);
    const source = endpoint ? 'unified-kernel' : 'legacy-web';
    if (endpoint && path === '/api/health') return { source, value: endpoint.health };
    // A verified kernel owns this read. A denial, missing record or slow read
    // is not permission to retry it against a second, potentially stale factory.
    try {
      const r = await factoryFetch(new URL(requested.pathname + requested.search, endpoint?.origin || base),
        { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) throw unavailable();
      return { source, value: await r.json() };
    } catch { throw unavailable(); }
  }
  return { base, read };
}
