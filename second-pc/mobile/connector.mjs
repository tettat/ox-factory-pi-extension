import { join } from 'node:path';
import { Fault, VERSION, safeError, privateLanHttpOrigin } from './protocol.mjs';
import { readJson, writeJson } from './store.mjs';
import { RealtimeClient } from './realtime-client.mjs';

export function validateHubUrl(value, allowInsecureLoopback = false, allowInsecureLanOrigin = '') {
  const u = new URL(value);
  const privateLan = value === allowInsecureLanOrigin && privateLanHttpOrigin(value);
  if (u.origin !== value || u.username || u.password || (u.protocol !== 'https:' && !privateLan && !(allowInsecureLoopback && u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)))) throw new Error('Connector requires HTTPS or an explicitly configured private LAN origin');
  return u;
}
export function createConnector({ hub, credential, stateDir, adapter, allowInsecureLoopback = false, allowInsecureLanOrigin = '', realtime = false, fetchImpl = fetch, maxSyncBodyBytes = 14.5 * 1024 * 1024 }) {
  validateHubUrl(hub, allowInsecureLoopback, allowInsecureLanOrigin);
  if (!Number.isInteger(maxSyncBodyBytes) || maxSyncBodyBytes < 4096 || maxSyncBodyBytes > 14.5 * 1024 * 1024) throw new Error('Invalid connector payload limit');
  const file = join(stateDir, 'outbox.json'), outbox = readJson(file, { results: [] });
  const save = () => writeJson(file, outbox);
  const fast = realtime ? new RealtimeClient({ hub, credential }) : null;
  let snapshotDue = 0, slowReadFailure = null;
  const slowReads = new Map(), activeReadKinds = new Set();
  let snapshotFlight = null, snapshotReady = null;
  let legacyCapabilityLimit = false, legacyCapabilityRetryAt = 0;
  let legacyApprovalStrip = false, legacyApprovalRetryAt = 0;
  let wakeHttpPoll = null;
  if (typeof adapter.onUrgentSnapshot === 'function') {
    adapter.onUrgentSnapshot(() => {
      snapshotDue = 0;
      fast?.wake({ topic: 'snapshot' });
      try { wakeHttpPoll?.(); } catch {}
    });
  }
  async function captureSnapshot() {
    try { const snapshot = await adapter.snapshot(); snapshotDue = Date.now() + 2500; return { snapshot }; }
    catch { snapshotDue = Date.now() + 2000; return { reachable: false }; }
  }
  async function request(path, payload) {
    const frame = await fast?.request(path, payload);
    if (frame) { if (frame.status < 200 || frame.status >= 300) throw new Fault(frame.body?.error || 'HUB_UNAVAILABLE', frame.status); return frame.body; }
    const response = await fetchImpl(hub + path, { method: 'POST', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(25000) });
    if (!response.ok) {
      if (path === '/connector/sync' && response.status === 400) {
        const errCode = (await response.json().catch(() => null))?.error;
        if (errCode === 'INVALID_SNAPSHOT' || errCode === 'UNKNOWN_FIELD') throw new Fault('INVALID_SNAPSHOT', 400);
      }
      throw new Fault(response.status === 401 ? 'DEVICE_AUTH_FAILED' : response.status === 403 ? 'COMMAND_NOT_AUTHORIZED' : 'HUB_UNAVAILABLE', response.status);
    }
    return response.json();
  }
  async function cycle({ forceSnapshot = false, backgroundSnapshot = false } = {}) {
    if (slowReadFailure) { const error = slowReadFailure; slowReadFailure = null; throw error; }
    let snapshot, reachable;
    if (backgroundSnapshot) {
      // A slow PC directory scan must not hold up completed receipts or Hub
      // heartbeats. Keep the last real timestamp; never fabricate a fresh snapshot.
      if (snapshotReady) { ({ snapshot, reachable } = snapshotReady); snapshotReady = null; }
      if (!snapshotFlight && (Date.now() >= snapshotDue || forceSnapshot)) {
        snapshotFlight = captureSnapshot().then(result => { snapshotReady = result; fast?.wake({topic:'snapshot'}); }).finally(() => { snapshotFlight = null; });
      }
    } else if (Date.now() >= snapshotDue || forceSnapshot) {
      ({ snapshot, reachable } = await captureSnapshot());
    }
    // A Hub may upgrade while this Connector stays alive. Re-probe lazily,
    // at most once per five minutes, instead of hiding previews forever.
    if (legacyCapabilityLimit && Date.now() >= legacyCapabilityRetryAt) legacyCapabilityLimit = false;
    if (legacyApprovalStrip && Date.now() >= legacyApprovalRetryAt) legacyApprovalStrip = false;
    const legacyCaps=caps=>{
      if(!Array.isArray(caps))return caps;
      // Reply images reuse the original read/chunk wire format; old Hubs don't need the feature label.
      const base=caps.filter(v=>v!=='account-quota-v1' && v!=='talk-queue-control-v1' && v!=='reply-images-v1' && v!=='desktop-approvals-v1');
      return base.length>10?base.filter(v=>v!=='image-previews-v1'):base;
    };
    if (snapshot && (legacyCapabilityLimit || legacyApprovalStrip)) {
      snapshot = { ...snapshot };
      if (legacyCapabilityLimit) snapshot.capabilities = legacyCaps(snapshot.capabilities);
      if (legacyApprovalStrip) {
        delete snapshot.desktopApprovals;
        if (Array.isArray(snapshot.capabilities)) snapshot.capabilities = snapshot.capabilities.filter(v => v !== 'desktop-approvals-v1');
      }
    }
    const payload = { version: VERSION, ...(snapshot ? { snapshot } : {}), ...(reachable === false ? { reachable: false } : {}), results: [] };
    for (const result of outbox.results.slice(0, 20)) {
      if (Buffer.byteLength(JSON.stringify({ ...payload, results: [...payload.results, result] })) > maxSyncBodyBytes) {
        if (!payload.results.length && payload.snapshot) { delete payload.snapshot; snapshotDue = 0; }
        else break;
      }
      if (Buffer.byteLength(JSON.stringify({ ...payload, results: [...payload.results, result] })) > maxSyncBodyBytes) throw new Fault('RESULT_TOO_LARGE');
      payload.results.push(result);
    }
    if (Buffer.byteLength(JSON.stringify(payload)) > maxSyncBodyBytes) throw new Fault('SNAPSHOT_TOO_LARGE');
    let response;
    try { response = await request('/connector/sync', payload); }
    catch (error) {
      // An old independently deployed Hub may reject unknown snapshot fields (e.g. desktopApprovals)
      // or cap capabilities at 10. Downgrade only additive fields, never auth or queued results.
      const caps = payload.snapshot?.capabilities;
      const canStripApprovals = !legacyApprovalStrip && payload.snapshot?.desktopApprovals !== undefined;
      const canStripCaps = !legacyCapabilityLimit && caps?.length > 10 && legacyCaps(caps).length <= 10;
      if (error.code !== 'INVALID_SNAPSHOT' || (!canStripApprovals && !canStripCaps)) throw error;
      if (canStripApprovals) {
        const nextSnap = { ...payload.snapshot };
        delete nextSnap.desktopApprovals;
        if (Array.isArray(nextSnap.capabilities)) nextSnap.capabilities = nextSnap.capabilities.filter(v => v !== 'desktop-approvals-v1');
        payload.snapshot = nextSnap;
        legacyApprovalStrip = true; legacyApprovalRetryAt = Date.now() + 300000;
      }
      if (canStripCaps) {
        payload.snapshot = { ...payload.snapshot, capabilities: legacyCaps(payload.snapshot.capabilities) };
        legacyCapabilityLimit = true; legacyCapabilityRetryAt = Date.now() + 300000;
      }
      response = await request('/connector/sync', payload);
    }
    if (response.version !== VERSION || !Array.isArray(response.commands) || !Array.isArray(response.acknowledgements)) throw new Fault('PROTOCOL_MISMATCH');
    // Optional additive field: old Hub deployments continue working unchanged.
    if (response.directory?.version === 1 && Array.isArray(response.directory.devices)) {
      // Directory persistence must never block receipts or employee commands.
      try { writeJson(join(stateDir, 'hub-directory.json'), { ...response.directory, receivedAt: Date.now(), hub }); } catch {}
    }
    outbox.results = outbox.results.filter(r => !response.acknowledgements.includes(r.id)); save();
    for (const command of response.commands) {
      if (outbox.results.some(r => r.id === command.id) || slowReads.has(command.id)) continue;
      // One slow read per section. A Token scan and a provider quota query
      // must not block each other, directory sync or employee sends. Extra
      // leases wait for redelivery and are reauthorized, not executed twice.
      const kind = command.action === 'usage.read' ? (command.body?.section==='accountQuota'?'quota':'tokens') : null;
      if (kind && activeReadKinds.has(kind)) continue;
      try { await request('/connector/authorize', { id: command.id, deliveryToken: command.deliveryToken }); }
      catch (error) {
        if (error.code !== 'COMMAND_NOT_AUTHORIZED') throw error;
        outbox.results.push({ id: command.id, digest: command.digest, deliveryToken: command.deliveryToken, ok: false, error: 'COMMAND_NOT_AUTHORIZED' }); save(); continue;
      }
      if (kind) {
        activeReadKinds.add(kind);
        const flight = executeAndSave(command).catch(error => { slowReadFailure = error; }).finally(() => {slowReads.delete(command.id);activeReadKinds.delete(kind);});
        slowReads.set(command.id, flight);
      } else await executeAndSave(command);
    }
    return response;
  }
  async function executeAndSave(command) {
      let result;
      try { result = { ok: true, data: await adapter.execute(command) }; }
      catch (error) { result = { ok: false, error: safeError(error) }; }
      // Refresh policy before publishing the edit receipt, so Hub Push and other
      // phones see the new attention state too (including a lost PATCH response).
      if (command.action === 'worker.attention.update' || command.action === 'desktop.approval.reply') snapshotDue = 0;
      // A large read result must not poison the durable outbox and disconnect
      // every subsequent command. Report the failed transfer, never re-execute.
      if (Buffer.byteLength(JSON.stringify(result)) > maxSyncBodyBytes - 2048) result = { ok: false, error: 'RESULT_TOO_LARGE' };
      outbox.results.push({ id: command.id, digest: command.digest, deliveryToken: command.deliveryToken, ...result }); save();
      fast?.wake({topic:'outbox'});
  }
  async function run(signal, onStatus = () => {}) {
    let delay = 1000;
    while (!signal?.aborted) {
      const revision = fast?.revision;
      let success = false;
      try {
        const response = await cycle({ backgroundSnapshot: true });
        delay = Number.isInteger(response.nextPollMs) ? Math.max(1000, Math.min(10000, response.nextPollMs)) : 1000;
        onStatus('connected');
        success = true;
      }
      catch (error) { onStatus(error instanceof Fault ? error.code : 'NETWORK_UNAVAILABLE'); delay = Math.min(delay * 2, 30000); }
      if (fast) { if (success && outbox.results.length) continue; await fast.wait(revision, fast.ready ? 2500 : delay, signal); continue; }
      await new Promise(resolve => {
        const done = () => { if (wakeHttpPoll === done) wakeHttpPoll = null; clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
        wakeHttpPoll = done;
        const timer = setTimeout(done, delay + Math.floor(Math.random() * 250)); signal?.addEventListener('abort', done, { once: true });
      });
    }
    // Preserve completed receipts before releasing the process lock on graceful exit.
    await Promise.allSettled([...slowReads.values()]);
    if (snapshotFlight) await snapshotFlight;
    fast?.close();
  }
  return { cycle, run, close: () => fast?.close(), realtime: fast };
}
