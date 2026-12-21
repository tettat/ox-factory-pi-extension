import { readPublicConversation } from '../public-conversation.mjs';
import { actualTalkDelivery } from '../talk-history.mjs';
import { conversationWindow, previewConversation } from './conversation-window.mjs';
import { normalizeSourceDevice, sameSourceDevice } from '../source-device.mjs';
import { readWorkerAttention, workerAttention, setWorkerAttention } from '../worker-attention.mjs';
import { createLocalAccountQuota } from './account-quota-local.mjs';
import { usageDate as localDate } from '../token-usage-journal.mjs';
import { createFactoryReader } from './factory-reader.mjs';
import { acceptDiagnostics } from './mobile-diagnostics-store.mjs';
import { journalProjection } from './journal-projection.mjs';
import { createKernelDirectoryView } from './kernel-directory.mjs';
import { historyCursors } from './history-cursors.mjs';
import { historyPage, historyDeltas } from './history-page.mjs';
import { readWebJobReadState } from '../web-job-read.mjs';
import { createDirectoryJobs, warmCursors } from './directory-jobs.mjs';
import { validateHubUrl } from './connector.mjs';
// Local-only factory boundary. No arbitrary paths, URLs, shell commands or app-server RPC.
import { join } from 'node:path';
import { readFileSync, openSync, readSync, closeSync, statSync } from 'node:fs';
// Read-only collections may omit corrupt historical records; never rewrite them
// or let one damaged outsource job disconnect all employee messaging.
import { listHealthyJobs as listJobs, tailJobEvents, latestReplyFromEvents } from '../jobs.mjs';
import { hasPermission, listMessages } from '../comm.mjs';
import { createWebTalkRequest, listWebTalkRequests, webTalkRequestsFile } from '../web-talk.mjs';
import { createWorkerTaskRequest, listWorkerTaskRequests, workerTaskRequestsFile } from '../task-requests.mjs';
import { createFactoryTask, getFactoryTask, listFactoryTasks, updateFactoryTask, factoryTasksFile } from '../task-board.mjs';
import { listProjects as listStoredProjects, projectsFile } from '../projects.mjs';
import { createTalkAttachment, resolveTalkAttachmentIds, assertTalkImageBackendSupported, bindTalkAttachments, talkAttachmentContentPath } from '../talk-attachments.mjs';
import { replyImageLines } from '../reply-image-reference.mjs';
import { ACTIONS, Fault, at, hash, id, roleAllows, validateAction, commandDigest } from './protocol.mjs';
import { readJson, writeJson } from './store.mjs';
import { createReadState } from './read-state.mjs';
import { attentionFields } from './web/attention.js';
import { IMAGE_MAX_BYTES, IMAGE_CHUNK_BYTES } from './web/image-limits.js';
import { createImageUploads } from './image-uploads.mjs';
import { createImagePreviews } from './image-previews.mjs';
import { createFactoryAvatars } from './factory-avatars.mjs';
import {controlQueuedRequest,queueRuntimeReady,queueProjection,queueControlStatus} from './queue-control.mjs';

const text = (value, max = 16000) => String(value || '').slice(0, max);
// The directory API only supplies a display string. Translate a whole transport
// sentence there, never classify a job or suppress speech based on a substring.
const directoryPreview = value => /^Steer accepted for active (?:turn|AGY session) [a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}[.!]?$/i.test(String(value || '').trim())
  ? '插话已送达' : text(value, 180);
const pick = (value, keys) => Object.fromEntries(keys.map(key => [key, value[key] ?? null]));
function snapshotSummary(job) {
  if (actualTalkDelivery(job) === 'injected') return '已送达';
  const summary = text(job.summary);
  if (!summary.includes('![回复图片](')) return summary;
  const output = job.fullOutput || summary, { ids } = replyImageLines(output);
  return ids.length ? (text(replyImageLines(output, new Set(ids)).text, 1000) || '图片') : summary;
}
const jobView = job => ({ ...pick(job, ['id', 'worker', 'status', 'kind', 'project', 'createdAt', 'updatedAt', 'finishedAt', 'deliveryMode', 'queuedBehind']), task: text(job.task), summary: snapshotSummary(job), error: text(job.error, 500) });
const taskView = task => ({ ...pick(task, ['id', 'title', 'description', 'project', 'status', 'assignee', 'revision', 'createdAt', 'updatedAt']), context: text(task.context), execution: pick(task.execution || {}, ['state', 'jobId', 'requestId']) });
const requestView = req => ({ ...pick(req, ['id', 'worker', 'to', 'from', 'status', 'jobId', 'createdAt', 'mode', 'deliveryMode', 'project']), message: text(req.message || req.task), error: text(req.error, 500), attachments: (req.attachments || []).map(a => pick(a, ['id', 'name', 'mimeType', 'size'])) });
const count = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(Number.MAX_SAFE_INTEGER, value) : 0;
const tokenKeys = ['inputTokens', 'uncachedInputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens', 'totalTokens', 'totalWithCachedTokens'];
const tokenView = value => Object.fromEntries(tokenKeys.map(k => [k, count(value?.[k])]));
const tokenSource = source => ['usage','session+usage'].includes(source) ? 'job' : ['session','job'].includes(source) ? source : 'none';
const rows = value => Array.isArray(value) ? value.filter(v => v && typeof v === 'object' && !Array.isArray(v)) : [];
const projectStrings = (value, limit = 40) => Array.isArray(value) ? value.filter(v => typeof v === 'string').slice(0, limit).map(v => text(v, 160)) : [];
function projectView(p, full = false) {
  const todos = rows(p.todos), members = rows(p.members);
  const link = l => ({ type: text(l.type, 80), label: text(l.label, 160), ref: text(l.ref, 2048), note: text(l.note, 1000) });
  const http = l => { try { const u = new URL(l?.ref); return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; } };
  const value = { id: text(p.id, 160), name: text(p.name, 200), summary: text(p.summary, full ? 4000 : 600), status: text(p.status, 40), priority: text(p.priority, 40),
    aliases: projectStrings(p.aliases), createdAt: text(p.createdAt, 80), updatedAt: text(p.updatedAt, 80),
    members: members.slice(0, full ? 100 : 30).map(m => ({ worker: text(m.worker, 160), relation: text(m.relation, 80), status: text(m.status, 40), ...(full ? { note: text(m.note, 1000) } : {}) })),
    todoCounts: { total: todos.length, done: todos.filter(t => t.status === 'done').length, blocked: todos.filter(t => t.status === 'blocked').length, open: todos.filter(t => !['done', 'dropped'].includes(t.status)).length },
    resourceCount: rows(p.links).length + (p.truth?.ref ? 1 : 0),
    truth: http(p.truth) ? link(p.truth) : null, links: rows(p.links).filter(http).slice(0, 3).map(link) };
  if (!full) return value;
  return { ...value, truth: p.truth && typeof p.truth === 'object' ? link(p.truth) : null, links: rows(p.links).slice(0, 200).map(link),
    todos: todos.slice(0, 100).map(t => ({ id: text(t.id, 160), title: text(t.title, 300), status: text(t.status, 40), owner: text(t.owner, 160), note: text(t.note, 2000), evidence: text(t.evidence, 2048), updatedAt: text(t.updatedAt, 80) })),
    progress: rows(p.progress).slice(0, 30).map(t => ({ id: text(t.id, 160), text: text(t.text, 4000), status: text(t.status, 40), owner: text(t.owner, 160), evidence: text(t.evidence, 2048), updatedAt: text(t.updatedAt, 80) })),
    truncated: todos.length > 100 || members.length > 100 || rows(p.progress).length > 30 || rows(p.links).length > 200 };
}

export function createFactoryAdapter({ workersDir, stateDir, hub, allowInsecureLoopback=false, allowInsecureLanOrigin='', factoryUrl = 'http://127.0.0.1:8787', grants, registry, now = Date.now, factoryFetch = fetch, avatarConvert, desktopBridge = null, accountQuota = null, factoryQuotaUrl, localUsage = null, persistHistory = false } = {}) {
  const reader = createFactoryReader({ workersDir, factoryUrl, factoryFetch }), { base } = reader;
  const readAccountQuota=accountQuota ?? createLocalAccountQuota({workersDir,now,factoryQuotaUrl});
  const directoryJobs=createDirectoryJobs(workersDir,{watchChanges:persistHistory,clock:now});
  const cursorFor=historyCursors(persistHistory?stateDir:null);
  const delta=historyDeltas();
  const kernelDirectory = createKernelDirectoryView(workersDir, now, directoryJobs, cursorFor);
  // Only the mobile display fields; never replay a cached request for a write.
  const requestPages=new Map();
  function requestsFor(worker){
    let pages=requestPages.get(worker);
    if(!pages){
      if(requestPages.size>=4)requestPages.delete(requestPages.keys().next().value);
      pages={
        talk:journalProjection(webTalkRequestsFile(workersDir),()=>{
          const rows=listWebTalkRequests(workersDir,{worker,limit:Number.MAX_SAFE_INTEGER});
          let latest='';
          for(const r of rows){
            const time=r.acceptedAt||r.createdAt||r.editedAt;
            if(time>latest)latest=time;
          }
          return {talkRequests:rows.map(requestView),latest};
        }),
        tasks:journalProjection(workerTaskRequestsFile(workersDir),()=>listWorkerTaskRequests(workersDir,{to:worker,limit:Number.MAX_SAFE_INTEGER}).map(requestView))
      };
      requestPages.set(worker,pages);
    }
    return {...pages.talk(),requests:pages.tasks()};
  }
  const file = join(stateDir, 'factory-ledger.json');
  const ledger = readJson(file, { version: 1, receipts: {}, uploads: {} });
  const save = () => writeJson(file, ledger);
  const currentGrants = () => typeof grants === 'function' ? grants() : grants;
  const snapshotTasks=journalProjection(factoryTasksFile(workersDir),()=>listFactoryTasks(workersDir,{limit:200}).map(taskView));
  const snapshotRequests=journalProjection(workerTaskRequestsFile(workersDir),()=>listWorkerTaskRequests(workersDir,{limit:100}).map(requestView));
  const snapshotProjects=journalProjection(projectsFile(workersDir),()=>{const all=listStoredProjects(workersDir);
    return {projects:all.slice(0,200).map(p=>projectView(p)),projectsTruncated:all.length>200};});
  const usageCache = new Map(), usageFlights = new Map();
  let usageRetryAt = 0;
  const readState = createReadState({ workersDir, now, cursorFor });
  const imageUploads = createImageUploads({ stateDir, now, createAttachment: input => createTalkAttachment(workersDir, input) });
  const imagePreview = createImagePreviews();
  const avatars = createFactoryAvatars({ workersDir, now, convert: avatarConvert });
  let avatarRefs = new Map(), avatarSources = new Map(), avatarWork;
  let directorySource = null, todayUsage;
  let cachedApprovals = [];
  const urgentListeners = new Set();
  let sessionReady = false, nextSessionProbe = 0, probing = false;
  function sessionCapability() {
    if (typeof desktopBridge?.phoneSession !== 'function') return [];
    // Do not wait for the desktop while taking a directory snapshot.
    if (!probing && now() >= nextSessionProbe) {
      probing = true;
      Promise.resolve().then(() => desktopBridge.phoneSession('info', {}, workersDir, 'capability'))
        .then(v => v?.version === 1, () => false)
        .then(ready => {
          if (ready === sessionReady) return;
          sessionReady = ready;
          for (const notify of urgentListeners) { try { notify(); } catch {} }
        }).finally(() => { nextSessionProbe = now() + 30000; probing = false; });
    }
    return sessionReady ? ['desktop-sessions-v1'] : [];
  }
  const sanitizeApprovals = list => {
    const t = now();
    return (Array.isArray(list) ? list : []).slice(0, 16).filter(a => a && typeof a === 'object' && typeof a.requestId === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(a.requestId) && Number.isSafeInteger(a.expiresAt) && a.expiresAt > t).map(a => ({
      requestId: a.requestId,
      name: text(a.name, 80),
      label: text(a.label || '工具授权', 160),
      detail: text(a.detail, 4000),
      capabilities: Array.isArray(a.capabilities) ? a.capabilities.slice(0, 8).map(v => text(v, 80)) : [],
      createdAt: Number.isSafeInteger(a.createdAt) ? a.createdAt : t,
      expiresAt: a.expiresAt
    }));
  };
  if (desktopBridge && typeof desktopBridge.subscribeApprovals === 'function') {
    desktopBridge.subscribeApprovals(list => {
      cachedApprovals = sanitizeApprovals(list);
      for (const fn of urgentListeners) { try { fn(); } catch {} }
    });
  }
  async function readApprovals() {
    if (!desktopBridge || typeof desktopBridge.listApprovals !== 'function') return [];
    try {
      const list = await Promise.race([
        desktopBridge.listApprovals(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('APPROVALS_TIMEOUT')), 1200))
      ]);
      cachedApprovals = sanitizeApprovals(list);
      return cachedApprovals;
    } catch {
      return sanitizeApprovals(cachedApprovals);
    }
  }
  const factoryRead = async (path, timeoutMs) => (await reader.read(path, timeoutMs)).value;
  async function usage(body) {
    const end = localDate(now()), date = body.date || end, key = `${date}:${body.days}:${end}`;
    const cached = usageCache.get(key); if (cached && now() - cached.at < 60000) return cached.value;
    if (usageFlights.has(key)) return usageFlights.get(key);
    // Never fan out expensive PC log scans for repeated taps or multiple phones.
    // Authorization has already been rechecked by execute(), including cache hits.
    if (usageFlights.size || now() < usageRetryAt) throw new Fault('USAGE_BUSY', 429);
    const flight = readUsage(date, body.days, end).then(value => {
      if (usageCache.size >= 8) usageCache.delete(usageCache.keys().next().value);
      usageCache.set(key, { at: now(), value }); return value;
    }).catch(error => { usageRetryAt = now() + 10000; throw error; })
      .finally(() => usageFlights.delete(key));
    usageFlights.set(key, flight); return flight;
  }
  async function readRemoteUsage(date, days) {
    // Compatibility for adapters without the local ledger reader.
    const reads = await Promise.allSettled([factoryRead(`/api/tokens?date=${encodeURIComponent(date)}`, 45000), factoryRead(`/api/tokens/trend?days=${days}`, 45000)]);
    const failed = reads.find(r => r.status === 'rejected'); if (failed) throw failed.reason;
    const [report, trend] = reads.map(r => r.value);
    return {report,trend};
  }
  async function readUsage(date, days, end) {
    const {report, trend} = localUsage
      ? await localUsage({workersDir, date, days, end})
      : await readRemoteUsage(date, days);
    if (!Array.isArray(report?.workers) || !report.totals || !Array.isArray(trend?.days)) throw new Fault('FACTORY_UNAVAILABLE', 503);
    // Forward aggregates only. No arbitrary URLs, billing configuration, log paths or raw warnings.
    const value = { report: { date, generatedAt: text(report.generatedAt, 80), totals: tokenView(report.totals), warningCount: Array.isArray(report.warnings) ? report.warnings.length : count(report.warningCount),
      workers: report.workers.slice(0, 1000).map(w => ({ worker: text(w.worker, 160), source: tokenSource(w.source), reported: tokenView(w.reported) })) },
      trend: { generatedAt: text(trend.generatedAt, 80), days: trend.days.slice(-days).map(d => ({ date: text(d.date, 10), ...tokenView(d) })) } };
    if (date === localDate(now())) todayUsage = { date, tokens: new Map(value.report.workers.map(w => [w.worker, { ...w.reported, source: w.source }])) };
    return value;
  }
  async function workers(display = false) {
    const { source, value } = registry ? { source: 'registry', value: { workers: await registry() } } : await reader.read('/api/workers');
    const entries = value?.workers;
    if (!Array.isArray(entries)) throw new Fault('FACTORY_UNAVAILABLE', 503);
    let local = entries.filter(w => !w.remote && !(w.name || w.id || '').startsWith('remote:') && w.status !== 'fired');
    let recent;
    if (source === 'unified-kernel' && display) {
      ({workers: local, recent} = await kernelDirectory(local, todayUsage?.date === localDate(now()) ? todayUsage.tokens : null));
    }
    const supported = w => Object.hasOwn(w, 'manager') && ['auto', 'follow', 'mute', 'collapse'].includes(w.attention);
    // Decoding must never hold up worker lists, talk delivery or a Connector cycle.
    // Publish content hashes in the next snapshot once the bounded warm-up is ready.
    if (!avatarWork) {
      const sources = new Map(local.map(w => [String(w.name || w.id), w.avatar]));
      avatarWork = avatars.describe(local).then(refs => { avatarRefs = refs; avatarSources = sources; })
        .catch(() => {}).finally(() => { avatarWork = null; });
    }
    directorySource = source;
    return { source, recent, entries: local.map(w => ({
      id: String(w.name || w.id), name: text(w.displayName || w.name || w.id, 160), role: text(w.role, 80), backend: text(w.backend, 40), status: text(w.status, 40),
      avatar: avatarSources.get(String(w.name || w.id)) === w.avatar ? avatarRefs.get(String(w.name || w.id)) || null : null,
      lastInteractionAt: text(w.lastInteractionAt || w.lastJob?.updatedAt, 80),
      lastTalkReply: w.lastTalkReply ? { contentPreview: directoryPreview(w.lastTalkReply.contentPreview), updatedAt: text(w.lastTalkReply.updatedAt, 80) } : null,
      unreadCount: count(w.unreadCount), model: text(w.model, 120), thinking: text(w.thinking, 40),
      ...(supported(w) ? { ...attentionFields(w), humanUnreadCount: attentionFields(w).effectiveAttention === 'follow' ? count(w.humanUnreadCount ?? w.unreadCount) : 0 } : {}),
      ...(Number.isFinite(w.finishedUnreadJobs) ? { finishedUnreadJobs: count(w.finishedUnreadJobs) } : {}),
      tokenToday: w.tokenToday ? { input: count(w.tokenToday.input), cachedInput: count(w.tokenToday.cachedInput), uncachedInput: count(w.tokenToday.uncachedInput), output: count(w.tokenToday.output), total: count(w.tokenToday.total), source: tokenSource(w.tokenToday.source) } : null,
    })) };
  }
  function authorize(command) {
    const grant = currentGrants()?.[command.principalId];
    if (!grant || grant.revoked || !roleAllows(grant.role, ACTIONS[command.action].role) || !roleAllows(command.role, ACTIONS[command.action].role)) throw new Fault('LOCAL_GRANT_DENIED', 403);
    return grant;
  }
  function permission(grant, action, worker) {
    if (!hasPermission(workersDir, { subject: grant.actor, action, target: worker })) throw new Fault('FACTORY_PERMISSION_DENIED', 403);
  }
  async function snapshot() {
    const observedAt = at();
    const { entries: ws, recent } = await workers(true);
    const attentionSupported = ws.length > 0 && ws.every(w => Object.hasOwn(w, 'attention'));
    const allowed = new Set(ws.map(w => w.id));
    let projects = [], projectsAvailable = true, projectsTruncated = false;
    try { ({projects, projectsTruncated}=snapshotProjects()); }
    catch { projectsAvailable = false; } // A broken project index must not take employee messaging offline.
    const desktopApprovals = desktopBridge ? await readApprovals() : undefined;
    return { protocolVersion: 1, observedAt, reachable: true, workers: ws, usageDate: localDate(now()), capabilities: ['usage.read', 'mobile-diagnostics-v1', 'account-quota-v1', 'worker-activity-v1', 'project.detail', 'project.doc', 'read-sync-v1', 'read-history-v1', 'history-pages-v1', 'conversation-preview-v1', 'image-chunks-v1', 'image-previews-v1', 'avatar-thumbnails-v1', ...(queueRuntimeReady(workersDir)?['talk-queue-control-v1']:[]), ...(attentionSupported ? ['worker-attention-v1'] : []), 'reply-images-v1', ...(desktopBridge ? ['desktop-approvals-v1'] : []), ...sessionCapability()], projects, projectsAvailable, projectsTruncated,
      ...(desktopApprovals !== undefined ? { desktopApprovals } : {}),
      jobs: (recent ?? listJobs(workersDir, { limit: 100 })).filter(j => allowed.has(j.worker)).map(jobView),
      tasks: snapshotTasks(),
      requests: snapshotRequests(),
      grants: Object.fromEntries(Object.entries(currentGrants() || {}).filter(([, g]) => !g.revoked).map(([p, g]) => [p, g.role])),
    };
  }
  async function execute(command) {
    id(command.id);
    const body = validateAction(command.action, command.body);
    const digest = commandDigest(command.action, body);
    if (digest !== command.digest) throw new Fault('COMMAND_DIGEST_MISMATCH', 409);
    let grant = authorize(command); // Re-evaluate local authorization even for replay.
    if(command.action==='talk.queue.control'||command.action==='talk.queue.status')permission(grant,'message:send',body.worker);
    const sourceDevice = normalizeSourceDevice(command.sourceDevice);
    if (sourceDevice) {
      if (!['talk.send','task.assign'].includes(command.action) || sourceDevice.hubOrigin !== hub) throw new Fault('DEVICE_TOOL_SOURCE_MISMATCH',403);
      validateHubUrl(hub,allowInsecureLoopback,allowInsecureLanOrigin);
    }
    const key = `${command.principalId}:${command.id}`;
    const previous = ledger.receipts[key];
    if (previous && previous.digest !== digest) throw new Fault('IDEMPOTENCY_CONFLICT', 409);
    if (previous && !sameSourceDevice(previous.sourceDevice,sourceDevice)) throw new Fault('IDEMPOTENCY_CONFLICT',409);
    if (previous?.complete) return previous.result;
    if (!Number.isFinite(command.expiresAt) || command.expiresAt <= now()) throw new Fault('COMMAND_EXPIRED', 409);
    if (command.action.startsWith('session.')) {
      if (typeof desktopBridge?.phoneSession !== 'function') throw new Fault('SESSION_UNSUPPORTED', 409);
      if (body.worker && !(await workers(false)).entries.some(w => w.id === body.worker)) throw new Fault('WORKER_NOT_FOUND', 404);
      // An employee lookup can wait on a slow directory; check the local grant again.
      authorize(command);
      if (command.expiresAt <= now()) throw new Fault('COMMAND_EXPIRED', 409);
      try {
        const principal = hash(JSON.stringify([hub, command.principalId]));
        return await desktopBridge.phoneSession(command.action.slice(8), body, workersDir, principal);
      } catch (error) {
        const valid = ['DESKTOP_UNAVAILABLE', 'SESSION_BUSY', 'SESSION_NOT_FOUND', 'SESSION_CONFLICT',
          'SESSION_EMPTY_SOURCE', 'SESSION_UNSUPPORTED', 'INVALID_SESSION_REQUEST', 'SESSION_SCOPE_DENIED',
          'SESSION_BINDING', 'SESSION_TIMEOUT'];
        throw new Fault(valid.includes(error?.message) ? error.message : 'DESKTOP_UNAVAILABLE', 409);
      }
    }
    // Support evidence must not depend on the same expensive roster query
    // whose failures it is diagnosing. Still uses the paired local grant.
    if (command.action==='diagnostics.report') return acceptDiagnostics(stateDir,command.principalId,body.events,now());
    if (command.action === 'desktop.approval.reply') {
      if (!desktopBridge || typeof desktopBridge.replyApproval !== 'function') throw new Fault('DESKTOP_UNAVAILABLE', 503);
      let res;
      try { res = await desktopBridge.replyApproval(body.requestId, body.allow); }
      catch (err) { throw new Fault(err?.message === 'EMBEDDED_BROWSER_OFFLINE' ? 'DESKTOP_UNAVAILABLE' : 'APPROVAL_REPLY_FAILED', 503); }
      if (res?.requestId !== body.requestId || res?.ok !== body.allow || typeof res.resolved !== 'boolean') {
        throw new Fault('APPROVAL_REPLY_UNCONFIRMED', 503);
      }
      cachedApprovals = cachedApprovals.filter(a => a.requestId !== body.requestId);
      return { resolved: Boolean(res?.resolved), requestId: body.requestId, allow: body.allow };
    }
    if (command.action === 'usage.read') return body.section==='accountQuota'?readAccountQuota(body.refresh):usage(body);
    if (command.action === 'project.doc') {
      const p = listStoredProjects(workersDir).find(p => p.id === body.projectId);
      if (!p) throw new Fault('PROJECT_NOT_FOUND', 404);
      if (![p.truth, ...rows(p.links)].some(l => l?.ref === body.ref) || /^https?:/i.test(body.ref) || !/\.md$/i.test(body.ref)) throw new Fault('PROJECT_DOCUMENT_NOT_REGISTERED', 403);
      // Reuse the desktop's registered-document/root allowlist; never open a
      // phone-supplied path here or proxy an external document URL.
      const result = await factoryRead(`/api/project-doc?project=${encodeURIComponent(p.id)}&ref=${encodeURIComponent(body.ref)}`);
      if (result.project?.id !== p.id || result.ref !== body.ref || typeof result.content !== 'string') throw new Fault('FACTORY_UNAVAILABLE', 503);
      return { projectId: p.id, ref: body.ref, content: result.content.slice(0, 200000), truncated: Boolean(result.truncated || result.content.length > 200000) };
    }
    if (command.action === 'project.detail') {
      // Resolve only registered, visible IDs; never accept a path, URL or document ref.
      const p = listStoredProjects(workersDir).find(p => p.id === body.projectId);
      if (!p) throw new Fault('PROJECT_NOT_FOUND', 404);
      const result = await factoryRead(`/api/projects/${encodeURIComponent(p.id)}`);
      if (result.project?.id !== p.id) throw new Fault('FACTORY_UNAVAILABLE', 503);
      return { generatedAt: text(result.generatedAt, 80), project: projectView(result.project, true),
        relatedJobs: { total: count(result.relatedJobs?.total), recent: rows(result.relatedJobs?.recent).slice(0, 20).map(j => ({ ...jobView(j), project: p.id })) },
        responsibilities: rows(result.relatedResponsibilities).slice(0, 100).map(r => ({ worker: text(r.worker, 160), scope: text(r.scope, 200), relation: text(r.relation, 80), note: text(r.note, 1000) })) };
    }
    const { entries: ws, source } = await workers(command.action === 'worker.detail' && !body.page);
    if(command.action==='talk.send'){
      grant=authorize(command);
      if(command.expiresAt<=now())throw new Fault('COMMAND_EXPIRED',409);
    }
    if (command.action === 'avatars.read') {
      const byWorker = new Map(ws.map(w => [w.id, w]));
      if (body.workers.some(name => !byWorker.has(name))) throw new Fault('WORKER_NOT_FOUND', 404);
      const byHash = new Map(avatars.assets().map(asset => [asset.hash, asset]));
      return { avatars: body.workers.flatMap(name => {
        const asset = byHash.get(byWorker.get(name).avatar);
        return asset ? [{ worker: name, ...asset }] : [];
      }) };
    }
    const worker = body.worker ? ws.find(w => w.id === body.worker) : null;
    if (body.worker && !worker) throw new Fault('WORKER_NOT_FOUND', 404);
    if(command.action==='talk.queue.status')return queueControlStatus(workersDir,body,command.principalId,grant.actor);
    if (command.action.startsWith('image.upload.')) {
      permission(grant, 'message:send', worker.id);
      assertTalkImageBackendSupported(worker.backend || 'pi', [{}]);
      const result = imageUploads[command.action.split('.').at(-1)](command.principalId, body);
      if (result.attachment) {
        ledger.uploads[result.attachment.id] ||= { principalId: command.principalId, worker: worker.id, createdAt: at() }; save();
        return { attachment: pick(result.attachment, ['id', 'name', 'mimeType', 'size', 'sha256']) };
      }
      return result;
    }
    if (command.action === 'worker.attention.read') {
      if (source === 'unified-kernel') {
        const state = readWorkerAttention(workersDir);
        return { observedAt: at(), workers: ws.map(w => workerAttention(state, w.id)) };
      }
      const data = await factoryRead('/api/worker-attention');
      if (!Array.isArray(data?.workers)) throw new Fault('FACTORY_UNAVAILABLE', 503);
      const allowed = new Set(ws.map(w => w.id));
      return { observedAt: at(), workers: data.workers.filter(w => allowed.has(w?.worker)).map(w => ({ worker: w.worker, ...attentionFields(w) })) };
    }
    if (command.action === 'worker.attention.update' && body.manager && !ws.some(w => w.id === body.manager)) throw new Fault('INVALID_MANAGER');
    const reply = job => {
      if (job.fullOutput) return text(job.fullOutput, 64000);
      if (job.status === 'running') return text(readPublicConversation(job).filter(b => b.type === 'text').map(b => b.text).join('\n\n'), 64000);
      const events = tailJobEvents(job, 1000);
      return text(latestReplyFromEvents(events) || job.summary || events.filter(e => e.type === 'text').map(e => e.text || '').join(''), 64000);
    };
    // The Android job DTO already renders attachments natively. Its attachments
    // means OUTPUT here; stored job.attachments is INPUT and must never be echoed.
    const outputView = (job, short = false) => {
      if (actualTalkDelivery(job) === 'injected') return { actualDelivery: 'injected', reply: '已送达' };
      const fallback = () => ({ reply: short ? text(job.summary) : reply(job) });
      if (job.kind !== 'talk' || job.status !== 'done') return fallback();
      const { ids } = replyImageLines(job.fullOutput);
      if (!ids.length) return fallback();
      const attachments = [];
      for (const id of ids) {
        try {
          const [a] = resolveTalkAttachmentIds(workersDir, [id]);
          if (a.replyTo?.jobId === job.id && a.replyTo.worker === job.worker && a.requestId === 'reply:' + job.id) {
            attachments.push(pick(a, ['id', 'name', 'mimeType', 'size', 'sha256']));
          }
        } catch { /* A missing individual picture must not take down conversation sync. */ }
      }
      const clean = replyImageLines(job.fullOutput, new Set(ids)).text;
      return { attachments, reply: text(clean, short ? 1000 : 64000), summary: text(clean, 1000) };
    };
    const capture = (js, ms, workerId) => readState.capture(js, ms, { worker: workerId, principalId: command.principalId, canMark: roleAllows(grant.role, 'operator') && roleAllows(command.role, 'operator') });
    const history = (js, ms, workerId) => body.readHistory ? readState.captureHistory(js, ms, { worker: workerId, principalId: command.principalId, canMark: roleAllows(grant.role, 'operator') && roleAllows(command.role, 'operator') }) : null;
    if (command.action === 'read.mark') {
      const jobs=await directoryJobs.forWorker(worker.id);
      authorize(command);
      if(command.expiresAt<=now())throw new Fault('COMMAND_EXPIRED',409);
      const acknowledged = readState.mark(body.tokens, { worker: worker.id, principalId: command.principalId, jobs, belongs: directoryJobs.belongs });
      if(body.compact)return {acknowledged,observedAt:at()};
      const observedAt = at();
      return { acknowledged, observedAt, worker: (await workers(true)).entries.find(w => w.id === worker.id) };
    }
    if (command.action === 'worker.detail') {
      const allJobs=await directoryJobs.forWorker(worker.id);
      const scope=JSON.stringify([command.principalId,worker.id]);
      const {talkRequests,requests,latest}=requestsFor(worker.id);
      const window=body.page ? historyPage(scope,body.page,allJobs,talkRequests,requests)
        : {...conversationWindow(allJobs),talkRequests:talkRequests.slice(-100),requests:requests.slice(-100)};
      const {pinned}=window;
      const selected=window.jobs;
      const older=body.page && body.page!=='head';
      const allMessages=older?[]:listMessages(workersDir,{worker:worker.id,includeSent:true,limit:body.readHistory?100000:100});
      const ms=allMessages.slice(-100);
      if(body.readHistory || !body.page && !body.preview)await warmCursors(body.readHistory?allJobs:selected,readWebJobReadState(workersDir),cursorFor);
      grant = authorize(command);
      if (command.expiresAt <= now()) throw new Fault('COMMAND_EXPIRED', 409);
      const historyRead = history(allJobs, allMessages, worker.id);
      // Capture first, materialize second: a late append may be shown early
      // but must never be included in an acknowledgement for an older body.
      const js=selected.map(directoryJobs.materialize).filter(Boolean);
      const reads = body.preview || body.page ? { jobStates: new Map(), messageStates: new Map() } : capture(js, ms, worker.id);
      const jobById=new Map(allJobs.map(j=>[j.id,j]));
      // Do not run the full directory view for one chat. Supply the same
      // freshness watermark from this worker's indexed rows instead.
      if(body.page){
        for(const j of allJobs){
          const time=j.updatedAt||j.finishedAt||j.createdAt;
          if(time>worker.lastInteractionAt)worker.lastInteractionAt=time;
        }
        if(latest>worker.lastInteractionAt)worker.lastInteractionAt=latest;
      }
      const view={
        worker, historyRead, jobs: js.map((j, i, all) => {
          const row = { ...jobView(j), readState: reads.jobStates.get(j.id) };
          if (j.status === 'running' || j.status === 'queued') {
            const blocks = readPublicConversation(j);
            row.publicConversation = body.preview ? previewConversation(blocks) : blocks;
            // Legacy clients use reply; don't read and concatenate the entire
            // parent stream a second time on every background preview.
            row.reply = text(j.fullOutput || row.publicConversation.filter(b => b.type === 'text').map(b => b.text).join('\n\n') || j.summary, 64000);
            return row;
          }
          const short=i<all.length-10 && !pinned.has(j.id) && (!body.page || Boolean(j.summary && (!j.fullOutput || j.fullOutput.length>8000)));
          return { ...row, ...outputView(j,short), ...(body.page ? {full:!short} : {}) };
        }),
        talkRequests: window.talkRequests.map(r=>({...r,queueState:queueProjection(r,jobById.get(r.jobId))})),
        requests: window.requests,
        messages: ms.map(m => ({ ...pick(m, ['id', 'from', 'to', 'createdAt', 'read']), readState: reads.messageStates.get(m.id), content: text(m.content) })),
      };
      if(!body.page)return view;
      view.next=window.next;
      if(older)return view;
      view.headKeys=window.headKeys;
      return delta(scope,body.base,view);
    }
    if (command.action === 'job.detail') {
      const job = await directoryJobs.find(body.jobId);
      if (!job || !ws.some(w => w.id === job.worker)) throw new Fault('JOB_NOT_FOUND', 404);
      const workerJobs = body.readHistory ? await directoryJobs.forWorker(job.worker) : [];
      if (body.readHistory) await warmCursors(workerJobs,readWebJobReadState(workersDir),cursorFor);
      grant = authorize(command);
      if (command.expiresAt <= now()) throw new Fault('COMMAND_EXPIRED', 409);
      const reads = capture([job], [], job.worker);
      const historyRead = history(workerJobs, body.readHistory ? listMessages(workersDir, { worker: job.worker, limit: 100000 }) : [], job.worker);
      const {reply: answer, ...output} = outputView(job);
      return { job: { ...jobView(job), ...output, readState: reads.jobStates.get(job.id) }, historyRead, reply: answer, publicConversation: readPublicConversation(job) };
    }
    if (command.action === 'tasks.list') return { tasks: listFactoryTasks(workersDir, { limit: 500 }).map(taskView) };
    if (['image.read', 'image.read.part', 'image.preview'].includes(command.action)) {
      let attachment, path;
      try { [attachment] = resolveTalkAttachmentIds(workersDir, [body.attachmentId]); }
      catch { throw new Fault('ATTACHMENT_NOT_FOUND', 404); }
      if (attachment.replyTo) {
        if (attachment.replyTo.worker !== worker.id) throw new Fault('ATTACHMENT_NOT_FOUND', 404);
        // Content resolution separately verifies original job, terminal status and final receipt.
      } else {
        const owned = ledger.uploads[body.attachmentId];
        const inTalk = listWebTalkRequests(workersDir, { worker: worker.id, limit: 1000 }).some(r => r.attachments?.some(a => a.id === body.attachmentId));
        const inJob = listJobs(workersDir, { worker: worker.id, limit: 1000 }).some(j => j.attachments?.some(a => a.id === body.attachmentId));
        if (!(owned?.worker === worker.id && owned?.principalId === command.principalId) && !inTalk && !inJob) throw new Fault('ATTACHMENT_NOT_FOUND', 404);
      }
      try { path = talkAttachmentContentPath(workersDir, attachment.id); }
      catch { throw new Fault('ATTACHMENT_NOT_FOUND', 404); }
      if (command.action === 'image.preview') return { attachment: pick(attachment, ['id', 'name', 'mimeType', 'size', 'sha256']), preview: await imagePreview(path, attachment) };
      if (command.action === 'image.read.part') {
        if (attachment.size > IMAGE_MAX_BYTES || statSync(path).size !== attachment.size || body.offset >= attachment.size) throw new Fault('IMAGE_TOO_LARGE_OR_INVALID');
        const bytes = Buffer.alloc(Math.min(IMAGE_CHUNK_BYTES, attachment.size - body.offset)), fd = openSync(path, 'r');
        try { if (readSync(fd, bytes, 0, bytes.length, body.offset) !== bytes.length) throw new Fault('INVALID_UPLOAD_STATE'); } finally { closeSync(fd); }
        return { attachment: pick(attachment, ['id', 'name', 'mimeType', 'size', 'sha256']), offset: body.offset, data: bytes.toString('base64') };
      }
      if (statSync(path).size > 10 * 1024 * 1024) throw new Fault('IMAGE_TOO_LARGE');
      const bytes = readFileSync(path);
      if (bytes.length > 10 * 1024 * 1024) throw new Fault('IMAGE_TOO_LARGE');
      return { attachment: pick(attachment, ['id', 'name', 'mimeType', 'size']), data: bytes.toString('base64') };
    }

    if (['talk.send', 'image.upload'].includes(command.action)) permission(grant, 'message:send', worker.id);
    if (command.action === 'task.assign') permission(grant, 'work:assign', worker.id);
    if (command.action === 'task.create') {
      if (body.worker) permission(grant, 'work:assign', body.worker);
      else if (!roleAllows(grant.role, 'owner') || !roleAllows(command.role, 'owner')) throw new Fault('OWNER_REQUIRED', 403);
    }
    if (command.action === 'task.update') {
      const task = getFactoryTask(workersDir, body.taskId);
      if (!task) throw new Fault('TASK_NOT_FOUND', 404);
      if (task.assignee) permission(grant, 'work:assign', task.assignee);
      else if (!roleAllows(grant.role, 'owner') || !roleAllows(command.role, 'owner')) throw new Fault('OWNER_REQUIRED', 403);
    }
    // Non-idempotent library operations never silently replay after an uncertain crash.
    if (previous && ['task.update', 'image.upload', 'worker.attention.update','talk.queue.control'].includes(command.action)) throw new Fault('DELIVERY_UNCERTAIN_REVIEW_REQUIRED', 409);
    ledger.receipts[key] = { digest, ...(sourceDevice ? {sourceDevice} : {}), startedAt: at(), complete: false }; save();
    let result;
    if(command.action==='talk.queue.control')result=controlQueuedRequest(workersDir,body,command.principalId,grant.actor);
    const executionKey = `mobile:${hash(key)}`;
    if (command.action === 'worker.attention.update' && source === 'unified-kernel') {
      // Same mutation/lock as the desktop. Both local and Hub grants have been
      // checked above. Never replay a mutation on the other endpoint.
      let updated;
      try { updated = setWorkerAttention(workersDir, body, new Map(ws.map(w => [w.id, w])), grant.actor); }
      catch { throw new Fault('ATTENTION_UPDATE_REJECTED', 400); }
      result = { worker: { worker: worker.id, ...attentionFields(updated) }, observedAt: at() };
    } else if (command.action === 'worker.attention.update') {
      // Fixed loopback endpoint only, after BOTH Hub and local owner checks.
      // Generate the local Origin here; never forward the phone's public Origin.
      const response = await factoryFetch(new URL('/api/worker-attention', base), { method: 'PATCH', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { origin: base.origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new Fault(response.status === 400 ? 'ATTENTION_UPDATE_REJECTED' : response.status === 403 ? 'FACTORY_PERMISSION_DENIED' : 'FACTORY_UNAVAILABLE', response.status >= 500 ? 503 : response.status);
      const data = await response.json();
      if (data?.ok !== true || data.worker?.worker !== worker.id || !['auto', 'follow', 'mute', 'collapse'].includes(data.worker.attention)) throw new Fault('FACTORY_UNAVAILABLE', 503);
      result = { worker: { worker: worker.id, ...attentionFields(data.worker) }, observedAt: at() };
    }
    if (command.action === 'image.upload') {
      assertTalkImageBackendSupported(worker.backend || 'pi', [{}]);
      const attachment = createTalkAttachment(workersDir, { data: Buffer.from(body.data, 'base64'), declaredMimeType: body.mimeType, originalName: body.name });
      ledger.uploads[attachment.id] = { principalId: command.principalId, worker: worker.id, createdAt: at() };
      result = { attachment: pick(attachment, ['id', 'name', 'mimeType', 'size']) };
    }
    if (command.action === 'talk.send') {
      for (const attachmentId of body.attachmentIds) {
        const owned = ledger.uploads[attachmentId];
        if (!owned || owned.principalId !== command.principalId || owned.worker !== worker.id || (owned.commandId && owned.commandId !== command.id)) throw new Fault('ATTACHMENT_NOT_OWNED', 403);
      }
      const attachments = resolveTalkAttachmentIds(workersDir, body.attachmentIds);
      assertTalkImageBackendSupported(worker.backend || 'pi', attachments);
      const existing = attachments.length ? listWebTalkRequests(workersDir, { worker: worker.id, limit: 100000 }).find(r => r.idempotencyKey === executionKey) : null;
      if (attachments.some(a => a.requestId && a.requestId !== existing?.id)) throw new Fault('ATTACHMENT_ALREADY_BOUND', 409);
      const request = createWebTalkRequest(workersDir, { worker: worker.id, from: grant.actor, message: body.message, mode: body.mode, attachments, idempotencyKey: executionKey }, { trustedSourceDevice:sourceDevice });
      bindTalkAttachments(workersDir, attachments, { requestId: request.id });
      for (const attachmentId of body.attachmentIds) ledger.uploads[attachmentId].commandId = command.id;
      result = { request: requestView(request) };
    }
    if (command.action === 'task.assign') result = { request: requestView(createWorkerTaskRequest(workersDir, {
      from: grant.actor, to: worker.id, task: body.message, project: body.project || 'mobile', source: 'mobile', mode: body.mode, executionKey,
    }, { trustedSourceDevice:sourceDevice })) };
    if (command.action === 'task.create') {
      const taskId = `ftask_mobile_${hash(key).slice(0, 32)}`;
      const task = getFactoryTask(workersDir, taskId) || createFactoryTask(workersDir, { id: taskId, title: body.title, description: body.description || '', project: body.project || 'mobile', assignee: body.worker || '', creator: grant.actor, status: 'TODO' });
      result = { task: taskView(task) };
    }
    if (command.action === 'task.update') result = { task: taskView(updateFactoryTask(workersDir, body.taskId, {
      ...(body.status ? { status: body.status } : {}), ...(Object.hasOwn(body, 'context') ? { context: body.context } : {}), expectedRevision: body.revision, updatedBy: grant.actor,
    })) };
    if (!result) throw new Fault('UNKNOWN_ACTION');
    ledger.receipts[key] = { digest, ...(sourceDevice ? {sourceDevice} : {}), complete: true, finishedAt: at(), result }; save();
    return result;
  }
  return {
    snapshot,
    execute,
    close(){directoryJobs.close();cursorFor.flush?.();},
    getDirectorySource: () => directorySource,
    onUrgentSnapshot(fn) {
      if (typeof fn !== 'function') return () => {};
      urgentListeners.add(fn);
      return () => urgentListeners.delete(fn);
    }
  };
}
