// Metadata supplied by the authenticated transport, not a model/user-body field.
// This identifies a source; it NEVER grants calendar or employee permissions.
export function normalizeSourceDevice(value) {
  if (value == null) return null;
  const fail = () => { throw Object.assign(Error('DEVICE_TOOL_SOURCE_INVALID'), { code:'DEVICE_TOOL_SOURCE_INVALID' }); };
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['kind','deviceId','name','hubOrigin'].includes(k))) fail();
  if (value.kind !== 'android' || typeof value.deviceId !== 'string' || !/^phone_[A-Za-z0-9_-]{8,94}$/.test(value.deviceId)) fail();
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 100 || /[\u0000-\u001f\u007f]/.test(value.name)) fail();
  if (typeof value.hubOrigin !== 'string') fail();
  let url; try { url=new URL(value.hubOrigin); } catch { fail(); }
  if (!['https:','http:'].includes(url.protocol) || url.origin !== value.hubOrigin || url.username || url.password) fail();
  return { kind:'android',deviceId:value.deviceId,name:value.name.trim(),hubOrigin:url.origin };
}

export function sameSourceDevice(a,b) {
  return JSON.stringify(normalizeSourceDevice(a)) === JSON.stringify(normalizeSourceDevice(b));
}

// The host must supply the actual running job and its delivered inline steers,
// never search by worker name or choose the most recently modified job.
export function phoneSourceForJob(job, { worker, deliveredSteers=[] } = {}) {
  if (!worker || job?.worker !== worker || job.status !== 'running' || !job.id) throw Error('DEVICE_TOOL_JOB_NOT_ACTIVE');
  const source=normalizeSourceDevice(job.sourceDevice);
  for (const steer of deliveredSteers) {
    if (steer?.worker !== worker || steer.queuedBehind !== job.id || steer.deliveryMode !== 'steer') throw Error('DEVICE_TOOL_SOURCE_INVALID');
    const incoming=normalizeSourceDevice(steer.sourceDevice);
    // Even a PC-origin steer makes implicit targeting ambiguous. The host must
    // bind a precise invocation before choosing a phone on the caller's behalf.
    if (!sameSourceDevice(source,incoming)) throw Error('DEVICE_TOOL_SOURCE_AMBIGUOUS');
  }
  return source;
}
