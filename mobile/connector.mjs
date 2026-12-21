import { join } from 'node:path';
import { thinSnapshot } from './snapshot-wire.mjs';
import { smartLink } from './smart-link.mjs';
import { hash, Fault, VERSION, safeError, privateLanHttpOrigin } from './protocol.mjs';
import { readJson, writeJson } from './store.mjs';
import { RealtimeClient } from './realtime-client.mjs';
import { connectorIncidentWriter } from './mobile-diagnostics-store.mjs';
import { observeLongWait } from './connector-wait.mjs';

export function validateHubUrl(value, allowInsecureLoopback = false, allowInsecureLanOrigin = '') {
  const u = new URL(value);
  const privateLan = value === allowInsecureLanOrigin && privateLanHttpOrigin(value);
  if (u.origin !== value || u.username || u.password || (u.protocol !== 'https:' && !privateLan && !(allowInsecureLoopback && u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)))) throw new Error('Connector requires HTTPS or an explicitly configured private LAN origin');
  return u;
}
export function createConnector({ hub, credential, stateDir, adapter, allowInsecureLoopback = false, allowInsecureLanOrigin = '', realtime = false, smart = false, fetchImpl = fetch, maxSyncBodyBytes = 14.5 * 1024 * 1024 }) {
  validateHubUrl(hub, allowInsecureLoopback, allowInsecureLanOrigin);
  if (!Number.isInteger(maxSyncBodyBytes) || maxSyncBodyBytes < 4096 || maxSyncBodyBytes > 14.5 * 1024 * 1024) throw new Error('Invalid connector payload limit');
  const file = join(stateDir, 'outbox.json'), outbox = readJson(file, { results: [] });
  const save = () => writeJson(file, outbox);
  const incident=connectorIncidentWriter(stateDir);
  const watch=observeLongWait(incident);
  const link = smart ? smartLink(stateDir) : null;
  const adaptive = !!link?.enabled;
  let confirmedKey='',confirmedAt=0,confirmedSnapshot=null,lastSuccess=0,servicedRevision=-1;
  const snapshotKey = snapshot => hash(JSON.stringify({...snapshot,observedAt:undefined}));
  const unchanged = snapshot => adaptive && fast?.ready && snapshot && Date.now()-confirmedAt < 60000 && confirmedKey===snapshotKey(snapshot);
  const fast = realtime || adaptive ? new RealtimeClient({ hub, credential, onEvent:e=>{
    if (!adaptive) return;
    link.event(e);
    if (e.topic==='connected'||e.topic==='disconnected') {confirmedKey='';snapshotDue=0;}
    if (e.topic==='interest'||e.topic==='commands')snapshotDue=0;
  } }) : null;
  let snapshotDue = 0, slowReadFailure = null;
  const slowReads = new Map(), activeReadKinds = new Set();
  let snapshotFlight = null, snapshotReady = null, policyRevision = 0;
  let legacyCapabilityLimit = false, legacyCapabilityRetryAt = 0;
  let legacyApprovalStrip = false, legacyApprovalRetryAt = 0;
  let wakeHttpPoll = null, wakeHttpReceipt = null, resultGeneration = 0;
  function queueReceipt(receipt) {
    outbox.results.push(receipt); save(); resultGeneration++;
    fast?.wake({topic:'outbox'}); wakeHttpReceipt?.();
  }
  if (typeof adapter.onUrgentSnapshot === 'function') {
    adapter.onUrgentSnapshot(() => {
      policyRevision++; snapshotReady=null; confirmedKey='';
      snapshotDue = 0;
      fast?.wake({ topic: 'snapshot' });
      try { wakeHttpPoll?.(); } catch {}
    });
  }
  async function captureSnapshot() {
    const began=performance.now();
    try { const snapshot = await watch('snapshot',undefined,()=>adapter.snapshot()); snapshotDue = Date.now() + (adaptive && fast.ready ? link.interval() : 2500); return { snapshot }; }
    catch(e) { incident('snapshot',safeError(e),e,performance.now()-began);snapshotDue = Date.now() + 2000; return { reachable: false }; }
  }
  const request=(path,payload)=>watch(path==='/connector/authorize'?'hub.authorize':'hub.sync',path==='/connector/authorize'?payload.id:undefined,()=>exchange(path,payload));
  async function exchange(path, payload) {
    let frame;
    if (adaptive && fast.ready && fast.smart && path==='/connector/sync' && payload.snapshot && confirmedKey && confirmedSnapshot) {
      const {snapshot,reuse}=thinSnapshot(payload.snapshot,confirmedSnapshot);
      if(reuse.length) {
        frame=await fast.request(path,{...payload,snapshot},{key:confirmedKey,reuse});
        // The sole retry is an explicit pre-dispatch base refusal, never a
        // timeout or a lost response. No business command is resubmitted.
        if(frame?.status===409 && frame.body?.error==='SYNC_REBASE') { confirmedKey='';frame=null; }
      }
    }
    if(!frame) frame = await fast?.request(path, payload);
    if (frame) { if (frame.status < 200 || frame.status >= 300) throw new Fault(frame.body?.error || 'HUB_UNAVAILABLE', frame.status); return frame.body; }
    // Aborting a socket alone does not guarantee that fetch or the response
    // body settles. Bound the transport, never command execution. Only the
    // winning response may change the outbox, accept a lease or run a command.
    const controller = new AbortController();
    const body = JSON.stringify(payload);
    const timeout = Buffer.byteLength(body) > 2 * 1024 * 1024 ? 25000 : 12000;
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Fault(path === '/connector/sync' ? 'HUB_SYNC_TIMEOUT' : 'HUB_AUTHORIZE_TIMEOUT', 504));
        controller.abort();
      }, timeout);
    });
    try {
      return await Promise.race([deadline, post(path, body, controller.signal)]);
    } finally { clearTimeout(timer); }
  }
  async function post(path, body, signal) {
    const response = await fetchImpl(hub + path, { method: 'POST', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, body, redirect: 'error', signal });
    if (!response.ok) {
      if (path === '/connector/sync' && response.status === 400) {
        const errCode = (await response.json().catch(() => null))?.error;
        if (errCode === 'INVALID_SNAPSHOT' || errCode === 'UNKNOWN_FIELD') throw new Fault('INVALID_SNAPSHOT', 400);
      } else response.body?.cancel?.().catch(() => {});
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
      if (snapshotReady) {
        // Capture can complete while the previous snapshot is awaiting ACK.
        if (!unchanged(snapshotReady.snapshot)) ({ snapshot, reachable } = snapshotReady);
        snapshotReady = null;
      }
      if (!snapshotFlight && (Date.now() >= snapshotDue || forceSnapshot)) {
        const revision = policyRevision;
        snapshotFlight = captureSnapshot().then(result => {
          if (revision === policyRevision) {
            if (unchanged(result.snapshot)) return;
            snapshotReady = result;
          }
          else snapshotDue = 0; // The read began before a confirmed policy change.
          fast?.wake({topic:'snapshot'});
        }).finally(() => { snapshotFlight = null; });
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
      const base=caps.filter(v=>v!=='desktop-sessions-v1' && v!=='mobile-diagnostics-v1' && v!=='account-quota-v1' && v!=='talk-queue-control-v1' && v!=='reply-images-v1' && v!=='desktop-approvals-v1');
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
    // Snapshot production is local. A tick that gathered no changes must not
    // cause an extra DO request or pretend to be a new successful heartbeat.
    const syncRevision=fast?.revision;
    if (backgroundSnapshot && adaptive && fast.ready && syncRevision===servicedRevision &&
        !forceSnapshot && !snapshot && reachable!==false && !outbox.results.length &&
        Date.now()-lastSuccess>=0 && Date.now()-lastSuccess<10000) return {scanOnly:true};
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
    if (adaptive) {
      if (payload.snapshot && fast.ready) { confirmedSnapshot=payload.snapshot;confirmedKey=snapshotKey(payload.snapshot);confirmedAt=Date.now(); }
      if (payload.reachable===false || !fast.ready) confirmedKey='';
      lastSuccess=Date.now();
      servicedRevision=response.commands.length>=2 ? -1 : syncRevision;
      link.update(response,fast.ready);
    }
    // Optional additive field: old Hub deployments continue working unchanged.
    if (response.directory?.version === 1 && Array.isArray(response.directory.devices)) {
      // Directory persistence must never block receipts or employee commands.
      try { writeJson(join(stateDir, 'hub-directory.json'), { ...response.directory, receivedAt: Date.now(), hub }); } catch {}
    }
    if (response.acknowledgements.length || !adaptive) {
      outbox.results = outbox.results.filter(r => !response.acknowledgements.includes(r.id)); save();
    }
    for (const command of response.commands) {
      if (outbox.results.some(r => r.id === command.id) || slowReads.has(command.id)) continue;
      // One slow read per section. A Token scan and a provider quota query
      // must not block each other, directory sync or employee sends. Extra
      // leases wait for redelivery and are reauthorized, not executed twice.
      let kind = command.action === 'usage.read' ? (command.body?.section==='accountQuota'?'quota':'tokens') : null;
      // The paired desktop may scan public history or wait for a provider. Do
      // not hold the live heartbeat. Serialize desktop writes on a single lane.
      if (typeof command.action === 'string' && command.action.startsWith('session.')) {
        kind = ['session.branch', 'session.create', 'session.send'].includes(command.action) ? 'sessionWrite' : 'sessionRead';
      }
      // A cold conversation may need to read many event logs. Only the live
      // pump decouples these two reads. Keep business writes serialized.
      if (backgroundSnapshot && (command.action === 'worker.detail' || command.action === 'job.detail')) {
        kind = activeReadKinds.has('detail1') ? 'detail2' : 'detail1';
      }
      // Snapshot receipts are idempotent, scoped and monotone. A single
      // separate lane keeps a late read acknowledgement out of the send path.
      if(backgroundSnapshot && command.action==='read.mark' && command.body?.compact) kind='readReceipt';
      if (kind && activeReadKinds.has(kind)) continue;
      try { await request('/connector/authorize', { id: command.id, deliveryToken: command.deliveryToken }); }
      catch (error) {
        if (error.code !== 'COMMAND_NOT_AUTHORIZED') throw error;
        queueReceipt({ id: command.id, digest: command.digest, deliveryToken: command.deliveryToken, ok: false, error: 'COMMAND_NOT_AUTHORIZED' }); continue;
      }
      if (kind) {
        activeReadKinds.add(kind);
        const flight = watch('command.execute',command.id,()=>executeAndSave(command)).catch(error => { slowReadFailure = error; }).finally(() => {slowReads.delete(command.id);activeReadKinds.delete(kind);});
        slowReads.set(command.id, flight);
      } else await watch('command.execute',command.id,()=>executeAndSave(command));
    }
    return response;
  }
  async function executeAndSave(command) {
      const began=performance.now();
      let result;
      try { result = { ok: true, data: await adapter.execute(command) }; }
      catch (error) { result = { ok: false, error: safeError(error) };
        if(command.action==='talk.send' || command.action==='task.assign')incident(command.action,result.error,error,performance.now()-began,command.id); }
      // A background snapshot can finish during the write. Discard it rather
      // than publishing the old policy next to the acknowledgement.
      if ((command.action === 'read.mark' && result.ok) || command.action === 'worker.attention.update' || command.action === 'desktop.approval.reply') {
        policyRevision++;
        snapshotReady = null;
        snapshotDue = 0;
      }
      // A large read result must not poison the durable outbox and disconnect
      // every subsequent command. Report the failed transfer, never re-execute.
      if (Buffer.byteLength(JSON.stringify(result)) > maxSyncBodyBytes - 2048) result = { ok: false, error: 'RESULT_TOO_LARGE' };
      queueReceipt({ id: command.id, digest: command.digest, deliveryToken: command.deliveryToken, ...result });
  }
  async function run(signal, onStatus = () => {}) {
    let delay = 1000;
    while (!signal?.aborted) {
      const revision = fast?.revision, beforeResults=resultGeneration;
      let success = false, acked=false; const began=performance.now();
      try {
        const response = await cycle({ backgroundSnapshot: true });
        if(response.scanOnly) {
          await fast.wait(revision,Math.min(link.interval(),Math.max(50,lastSuccess+10500-Date.now())),signal);
          continue;
        }
        acked = response.acknowledgements.length>0;
        delay = Number.isInteger(response.nextPollMs) ? Math.max(1000, Math.min(10000, response.nextPollMs)) : 1000;
        onStatus('connected');
        success = true;
      }
      catch (error) {
        const code=error instanceof Fault?error.code:'NETWORK_UNAVAILABLE';
        servicedRevision=-1;incident('sync',code,error,performance.now()-began);onStatus(code);
        // Leave room for the next heartbeat before the Hub's 20s cutoff.
        delay = ['HUB_SYNC_TIMEOUT','HUB_AUTHORIZE_TIMEOUT','REALTIME_TIMEOUT','REALTIME_DISCONNECTED'].includes(code) ? 1000 : Math.min(delay * 2, 30000);
      }
      if(signal?.aborted)break;
      if (fast) {
        if (success && outbox.results.length && (!adaptive || acked || resultGeneration!==beforeResults)) continue;
        const pause = adaptive && fast.ready ? Math.min(link.interval(), snapshotDue>Date.now() ? Math.max(180,snapshotDue-Date.now()+10) : 11000) : fast.ready ? 2500 : delay;
        await fast.wait(success ? revision : fast.revision, success ? pause : Math.max(1000,Math.min(delay,fast.ready?8000:30000)), signal);
        continue;
      }
      // A phone on the HTTPS relay should not wait another complete idle poll
      // for a finished receipt. Advance one sync for *newly committed* results
      // only. An old unacknowledged result must never turn into a polling loop.
      if(success && resultGeneration!==beforeResults && outbox.results.length)continue;
      await new Promise(resolve => {
        const done = () => { if (wakeHttpPoll === done) wakeHttpPoll = null; if(wakeHttpReceipt===done)wakeHttpReceipt=null; clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
        wakeHttpPoll = done; wakeHttpReceipt = success ? done : null;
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
