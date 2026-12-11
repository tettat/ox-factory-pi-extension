import { validateHubUrl } from './connector.mjs';
import { Fault, id } from './protocol.mjs';
import { validateDeviceTool } from './device-tools.mjs';
import { RealtimeClient } from './realtime-client.mjs';

// For a locally authorized factory tool, using this factory's existing connector
// credential. No password argument, browser cookies, guessed device or redirects.
export function createDeviceToolClient({ hub, credential, allowInsecureLoopback = false, allowInsecureLanOrigin = '', realtime = false, fetchImpl = fetch }) {
  validateHubUrl(hub, allowInsecureLoopback, allowInsecureLanOrigin);
  if (!/^[A-Za-z0-9_-]{32,120}$/.test(credential || '')) throw new Error('DEVICE_CREDENTIAL_REQUIRED');
  const fast = realtime ? new RealtimeClient({ hub, credential }) : null;
  async function request(route, value) {
    const frame = await fast?.request(`/connector/device-tools/${route}`, value);
    if (frame) { if (frame.status < 200 || frame.status >= 300) throw new Fault(frame.body?.error || 'DEVICE_TOOL_HUB_UNAVAILABLE', frame.status); return frame.body; }
    const r = await fetchImpl(`${hub}/connector/device-tools/${route}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(value) });
    if (!r.ok) { const error = await r.json().catch(() => ({})); throw new Fault(error.error || 'DEVICE_TOOL_HUB_UNAVAILABLE', r.status); }
    return r.json();
  }
  return {
    close: () => fast?.close(),
    revision: () => fast?.revision || 0,
    wait: (since, ms) => fast?.ready ? fast.wait(since,ms) : new Promise(r => setTimeout(r, Math.min(ms,1000))),
    list: () => request('list', {}),
    async call({ operationId, deviceId, sourceDevice, action, body, createdAt }) {
      const target = deviceId || (sourceDevice?.kind === 'android' && sourceDevice.hubOrigin === hub ? sourceDevice.deviceId : null);
      if (!target) throw new Fault('DEVICE_TOOL_TARGET_REQUIRED');
      id(target); id(operationId);
      return request('call', { operationId, deviceId: target, action, body: validateDeviceTool(action, body), createdAt });
    },
    result: operationId => request('result', { operationId: id(operationId) }),
    ack: operationId => request('ack', { operationId: id(operationId) }),
  };
}
