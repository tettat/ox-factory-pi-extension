// This whitelist is shared by the paired Hub and the local Connector. No free
// text, URL, worker name, exception, logcat, image or request body is accepted.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stages = new Set(['auth','state','device','socket','detail','image.upload','send.prepare','send.submit','send.receipt','service','ui']);
const transports = new Set(['lan-ws','lan-fallback','lan-http','cloud-https','https']);
for(const name of ['worker.detail','worker.attention.read','worker.attention.update','usage.read','job.detail','project.detail','project.doc','image.read','image.preview','image.read.part','image.upload.start','image.upload.part','image.upload.finish','talk.queue.control','talk.queue.status','desktop.approval.reply'])stages.add(name);
const keys = new Set(['id','at','stage','code','http','ms','age','build','transport','operation']);
const int = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
export function diagnosticEvents(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 16) return null;
  const result = [], seen = new Set();
  for (const e of value) {
    if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).some(k=>!keys.has(k))
        || typeof e.id !== 'string' || !uuid.test(e.id) || seen.has(e.id)
        || !int(e.at,1,8640000000000000) || !stages.has(e.stage) || !transports.has(e.transport)
        || typeof e.code !== 'string' || !/^[A-Z][A-Z0-9_]{1,55}$/.test(e.code) || !int(e.http,0,599)
        || !int(e.ms,0,604800000) || !int(e.age,-1,604800000) || !int(e.build,1,2147483647)
        || (e.operation !== undefined && (typeof e.operation !== 'string' || !uuid.test(e.operation.replace(/^voice-/,''))))) return null;
    seen.add(e.id);
    result.push({id:e.id,at:e.at,stage:e.stage,code:e.code,http:e.http,ms:e.ms,age:e.age,build:e.build,transport:e.transport,
      ...(e.operation ? {operation:e.operation} : {})});
  }
  return result;
}
