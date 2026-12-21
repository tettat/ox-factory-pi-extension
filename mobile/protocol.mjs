import { createHash, randomBytes } from 'node:crypto';
import { diagnosticEvents } from './mobile-diagnostics-wire.mjs';
import { ATTENTION_MODES } from './web/attention.js';
import { IMAGE_MAX_BYTES, IMAGE_CHUNK_BYTES, IMAGE_MIME_TYPES } from './web/image-limits.js';

export const VERSION = 1;
// A literal RFC1918 origin, never DNS, a wildcard listener, URL credentials or a public address.
// Callers must additionally opt in to the exact configured origin; this is not a global HTTP flag.
export function privateLanHttpOrigin(value) {
  try {
    const u = new URL(value);
    if (u.origin !== value || u.protocol !== 'http:' || u.username || u.password || !/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) return false;
    const octets = u.hostname.split('.').map(Number), [a, b] = octets;
    return octets.every(n => Number.isInteger(n) && n >= 0 && n <= 255) && (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168));
  } catch { return false; }
}
export const ROLES = ['viewer', 'operator', 'owner'];
const sessionFields = {
  list:['limit','before'],providers:[],get:['id','limit','beforeSeq'],text:['id','seq','field','offset'],
  create:['operationId','title','providerId'],branch:['operationId','id','worker'],send:['operationId','id','text'],
};
const sessionUuid=v=>{if(typeof v!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v))throw new Fault('INVALID_SESSION_ID');return v;};
const sessionInt=(v,min,max=Number.MAX_SAFE_INTEGER)=>{if(!Number.isSafeInteger(v)||v<min||v>max)throw new Fault('INVALID_SESSION_RANGE');return v;};
function sessionBody(method,b){
  const v={};
  if(['send','create','branch'].includes(method))v.operationId=sessionUuid(b.operationId);
  if(['get','send','text'].includes(method)||Object.hasOwn(b,'id'))v.id=sessionUuid(b.id);
  if(Object.hasOwn(b,'limit'))v.limit=sessionInt(b.limit,1,method==='list'?50:20);
  if(Object.hasOwn(b,'before')){fields(b.before,['id','updatedAt']);v.before={id:sessionUuid(b.before.id),updatedAt:sessionInt(b.before.updatedAt,0)};}
  if(Object.hasOwn(b,'beforeSeq'))v.beforeSeq=sessionInt(b.beforeSeq,1);
  if(method==='text'){if(!['prompt','answer'].includes(b.field))throw new Fault('INVALID_SESSION_REQUEST');Object.assign(v,{seq:sessionInt(b.seq,1),field:b.field,offset:sessionInt(b.offset,0)});}
  if(method==='send'){if(typeof b.text!=='string'||!b.text.trim()||b.text.includes('\0')||Buffer.byteLength(b.text)>1024*1024)throw new Fault('INVALID_SESSION_TEXT');v.text=b.text;}
  if(method==='branch'){
    if(Object.hasOwn(b,'worker')===Object.hasOwn(b,'id'))throw new Fault('INVALID_SESSION_SOURCE');
    if(Object.hasOwn(b,'worker')){v.worker=string(b.worker,128);if(/[/\\:*\u0000-\u001f]/.test(v.worker)||['.','..'].includes(v.worker))throw new Fault('INVALID_WORKER');}
  }
  if(method==='create'){
    if(Object.hasOwn(b,'title'))v.title=string(b.title,80,true);
    if(Object.hasOwn(b,'providerId')){if(!/^[a-z][a-z0-9-]{0,31}$/.test(string(b.providerId,32)))throw new Fault('INVALID_SESSION_PROVIDER');v.providerId=b.providerId;}
  }
  return v;
}
export const ACTIONS = {
  ...Object.fromEntries(Object.entries(sessionFields).map(([name,fields])=>['session.'+name,{fields,role:'owner',transient:true}])),
  'diagnostics.report': { fields: ['events'], role: 'viewer', transient: true },
  'worker.detail': { fields: ['worker', 'readHistory', 'preview', 'page', 'base'], role: 'viewer' },
  'avatars.read': { fields: ['workers'], role: 'viewer', transient: true },
  'worker.attention.read': { fields: [], role: 'viewer' },
  'worker.attention.update': { fields: ['worker', 'manager', 'attention'], role: 'owner' },
  'job.detail': { fields: ['jobId', 'readHistory'], role: 'viewer' },
  'image.read': { fields: ['worker', 'attachmentId'], role: 'viewer' },
  'image.preview': { fields: ['worker', 'attachmentId'], role: 'viewer', transient: true },
  'image.read.part': { fields: ['worker', 'attachmentId', 'readId', 'offset'], role: 'viewer', transient: true },
  'image.upload.start': { fields: ['worker', 'uploadId', 'name', 'mimeType', 'size'], role: 'operator', transient: true },
  'image.upload.part': { fields: ['worker', 'uploadId', 'offset', 'data'], role: 'operator', transient: true },
  'image.upload.finish': { fields: ['worker', 'uploadId'], role: 'operator', transient: true },
  'tasks.list': { fields: [], role: 'viewer' },
  'usage.read': { fields: ['date', 'days', 'section', 'refresh'], role: 'viewer' },
  'project.detail': { fields: ['projectId'], role: 'viewer' },
  'project.doc': { fields: ['projectId', 'ref'], role: 'viewer' },
  'read.mark': { fields: ['worker', 'tokens', 'compact'], role: 'operator', transient: true },
  'talk.send': { fields: ['worker', 'message', 'mode', 'attachmentIds'], role: 'operator' },
  'talk.queue.control': { fields: ['worker','originalId','requestId','intent'], role: 'operator' },
  'talk.queue.status': { fields: ['worker','originalId','requestId','controlId'], role: 'operator' },
  'task.assign': { fields: ['worker', 'message', 'project', 'mode'], role: 'operator' },
  'task.create': { fields: ['title', 'description', 'project', 'worker'], role: 'operator' },
  'task.update': { fields: ['taskId', 'status', 'context', 'revision'], role: 'operator' },
  'image.upload': { fields: ['worker', 'name', 'mimeType', 'data'], role: 'operator' },
  'desktop.approval.reply': { fields: ['requestId', 'allow'], role: 'owner', transient: true },
};
export class Fault extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
export const token = () => randomBytes(32).toString('base64url');
export const hash = value => createHash('sha256').update(String(value)).digest('hex');
export const at = () => new Date().toISOString();
export const roleAllows = (role, required) => ROLES.includes(role) && ROLES.indexOf(role) >= ROLES.indexOf(required);
export function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Fault('OBJECT_REQUIRED');
  return value;
}
export function fields(value, allowed) {
  object(value);
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Fault('UNKNOWN_FIELD');
}
export function string(value, max = 120, optional = false) {
  if (optional && value == null) return '';
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim()) || /\u0000/.test(value)) throw new Fault('INVALID_STRING');
  return value.trim();
}
export function id(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(value) || ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'].includes(value)) throw new Fault('INVALID_ID');
  return value;
}
export function validateAction(action, body) {
  if (!Object.hasOwn(ACTIONS, action)) throw new Fault('UNKNOWN_ACTION');
  fields(body, ACTIONS[action].fields);
  if (action.startsWith('session.')) return sessionBody(action.slice(8), body);
  if (action === 'diagnostics.report') {
    const events=diagnosticEvents(body.events);
    if(!events)throw new Fault('INVALID_DIAGNOSTIC_EVENTS');
    return {events};
  }
  const out = {};
  if(action==='talk.queue.control'||action==='talk.queue.status'){
    if(action==='talk.queue.control'){
      if(body.intent!=='cancel'&&body.intent!=='steer')throw new Fault('INVALID_QUEUE_INTENT');
      out.intent=body.intent;
    }else out.controlId=id(body.controlId);
    if(!body.worker)throw new Fault('WORKER_REQUIRED');
    out.originalId=id(body.originalId);out.requestId=id(body.requestId);
  }
  if (action === 'avatars.read') {
    if (!Array.isArray(body.workers) || body.workers.length < 1 || body.workers.length > 8) throw new Fault('INVALID_AVATAR_BATCH');
    out.workers = body.workers.map(value => string(value, 160));
    if (new Set(out.workers).size !== out.workers.length || out.workers.some(value => value === '*' || value.startsWith('remote:') || /[/\\]/.test(value))) throw new Fault('INVALID_AVATAR_BATCH');
  }
  if (Object.hasOwn(body,'page')) {
    if(typeof body.page!=='string'||!/^[A-Za-z0-9_-]{1,1024}$/.test(body.page)||body.preview||(body.page!=='head' && body.readHistory))throw new Fault('INVALID_HISTORY_PAGE');
    out.page=body.page;
  }
  if (Object.hasOwn(body,'base')) {
    if(body.page!=='head'||typeof body.base!=='string'||!/^[0-9a-f]{64}$/.test(body.base))throw new Fault('INVALID_HISTORY_BASE');
    out.base=body.base;
  }
  if (Object.hasOwn(body, 'preview')) {
    if (typeof body.preview !== 'boolean' || body.preview && body.readHistory) throw new Fault('INVALID_PREVIEW');
    out.preview = body.preview;
  }
  if (Object.hasOwn(body, 'readHistory')) {
    if (typeof body.readHistory !== 'boolean') throw new Fault('INVALID_READ_HISTORY');
    out.readHistory = body.readHistory;
  }
  for (const key of ['worker', 'jobId', 'taskId', 'attachmentId']) if (Object.hasOwn(body, key)) out[key] = string(body[key], 160);
  for (const key of ['message', 'description', 'context']) if (Object.hasOwn(body, key)) out[key] = string(body[key], 16000, true);
  for (const key of ['project', 'title', 'status', 'name']) if (Object.hasOwn(body, key)) out[key] = string(body[key], key === 'title' ? 300 : 160, true);
  if (out.worker?.startsWith('remote:') || out.worker === '*' || /[/\\]/.test(out.worker || '')) throw new Fault('INVALID_WORKER');
  if (['worker.detail', 'worker.attention.update', 'talk.send', 'task.assign', 'read.mark'].includes(action) || action.startsWith('image.')) { if (!out.worker) throw new Fault('WORKER_REQUIRED'); }
  if (action.startsWith('image.upload.')) out.uploadId = id(body.uploadId);
  if (action === 'image.read.part') out.readId = id(body.readId);
  if (['image.upload.part', 'image.read.part'].includes(action)) {
    if (!Number.isInteger(body.offset) || body.offset < 0 || body.offset >= IMAGE_MAX_BYTES || body.offset % IMAGE_CHUNK_BYTES !== 0) throw new Fault('INVALID_IMAGE_OFFSET');
    out.offset = body.offset;
  }
  if (action === 'image.upload.start') {
    if (!IMAGE_MIME_TYPES.includes(body.mimeType)) throw new Fault('INVALID_IMAGE_TYPE');
    if (!Number.isInteger(body.size) || body.size <= 0 || body.size > IMAGE_MAX_BYTES) throw new Fault('IMAGE_TOO_LARGE_OR_INVALID');
    out.size = body.size; out.mimeType = body.mimeType;
  }
  if (action === 'image.upload.part') {
    if (typeof body.data !== 'string' || body.data.length > Math.ceil(IMAGE_CHUNK_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.data)) throw new Fault('INVALID_IMAGE_CHUNK');
    const bytes = Buffer.from(body.data, 'base64');
    if (!bytes.length || bytes.length > IMAGE_CHUNK_BYTES || bytes.toString('base64') !== body.data || out.offset + bytes.length > IMAGE_MAX_BYTES) throw new Fault('INVALID_IMAGE_CHUNK');
    out.data = body.data;
  }
  if (action === 'worker.attention.update') {
    if (!Object.hasOwn(body, 'manager') && !Object.hasOwn(body, 'attention')) throw new Fault('INVALID_ATTENTION_UPDATE');
    if (Object.hasOwn(body, 'manager')) {
      out.manager = body.manager === null ? null : string(body.manager, 160);
      if (out.manager && (out.manager === out.worker || out.manager === '*' || out.manager.startsWith('remote:') || /[/\\]/.test(out.manager))) throw new Fault('INVALID_MANAGER');
    }
    if (Object.hasOwn(body, 'attention')) {
      if (!ATTENTION_MODES.includes(body.attention)) throw new Fault('INVALID_ATTENTION');
      out.attention = body.attention;
    }
  }
  if (action === 'read.mark') {
    if (!Array.isArray(body.tokens) || !body.tokens.length || body.tokens.length > 40 || new Set(body.tokens).size !== body.tokens.length) throw new Fault('INVALID_READ_RECEIPTS');
    if(Object.hasOwn(body,'compact')){
      if(body.compact!==true)throw new Fault('INVALID_READ_RECEIPTS');
      out.compact=true;
    }
    out.tokens = body.tokens.map(value => string(value, 2048));
  }
  if (['image.read', 'image.read.part', 'image.preview'].includes(action) && !out.attachmentId) throw new Fault('ATTACHMENT_REQUIRED');
  if (action === 'job.detail' && !out.jobId) throw new Fault('JOB_REQUIRED');
  if (['project.detail', 'project.doc'].includes(action)) {
    out.projectId = string(body.projectId, 160);
    if (!/^[\p{L}\p{N}_-]+$/u.test(out.projectId) || ['__proto__', 'constructor', 'prototype'].includes(out.projectId)) throw new Fault('INVALID_PROJECT');
  }
  if (action === 'project.doc') out.ref = string(body.ref, 2048);
  if (action === 'usage.read') {
    if (Object.hasOwn(body,'section')) {
      fields(body,['section','refresh']);
      if (body.section!=='accountQuota' || Object.hasOwn(body,'refresh') && typeof body.refresh!=='boolean') throw new Fault('INVALID_USAGE_SECTION');
      return {section:'accountQuota',refresh:body.refresh===true};
    }
    if (Object.hasOwn(body,'refresh')) throw new Fault('INVALID_USAGE_SECTION');
    out.days = body.days ?? 7;
    if (![7, 30].includes(out.days)) throw new Fault('INVALID_USAGE_RANGE');
    if (body.date != null && body.date !== '') {
      if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date) || !Number.isFinite(Date.parse(body.date)) || new Date(body.date).toISOString().slice(0, 10) !== body.date) throw new Fault('INVALID_USAGE_DATE');
      out.date = body.date;
    }
  }
  if (action === 'task.update') {
    if (!out.taskId || !Number.isInteger(body.revision) || body.revision < 1 || (!out.status && !Object.hasOwn(out, 'context'))) throw new Fault('INVALID_TASK_UPDATE');
    out.revision = body.revision;
  }
  if (['talk.send', 'task.assign'].includes(action)) {
    out.mode = body.mode || 'auto';
    if (!['auto', 'queue', 'steer'].includes(out.mode)) throw new Fault('INVALID_MODE');
    if (action === 'talk.send') {
      out.attachmentIds = body.attachmentIds || [];
      if (!Array.isArray(out.attachmentIds) || out.attachmentIds.length > 6 || new Set(out.attachmentIds).size !== out.attachmentIds.length) throw new Fault('INVALID_ATTACHMENTS');
      out.attachmentIds.forEach(x => string(x, 160));
    }
    if (!out.message && !out.attachmentIds?.length) throw new Fault('MESSAGE_REQUIRED');
  }
  if (action === 'task.create' && !out.title) throw new Fault('TITLE_REQUIRED');
  if (action === 'image.upload') {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(body.mimeType)) throw new Fault('INVALID_IMAGE_TYPE');
    if (typeof body.data !== 'string' || body.data.length > 14_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.data)) throw new Fault('INVALID_IMAGE');
    const bytes = Buffer.from(body.data, 'base64');
    if (!bytes.length || bytes.length > 10 * 1024 * 1024 || bytes.toString('base64') !== body.data) throw new Fault('IMAGE_TOO_LARGE_OR_INVALID');
    out.data = body.data; out.mimeType = body.mimeType;
  }
  if (action === 'desktop.approval.reply') {
    out.requestId = id(body.requestId);
    if (typeof body.allow !== 'boolean') throw new Fault('INVALID_APPROVAL_DECISION');
    out.allow = body.allow;
  }
  return out;
}
export const commandPriority = c => c.background || c.action==='diagnostics.report' ? 2 : c.action === 'desktop.approval.reply' ? 0 : ACTIONS[c.action]?.role === 'viewer' || ACTIONS[c.action]?.transient ? 1 : 0;
export function commandDigest(action, body) { return hash(JSON.stringify([action, body])); }
export function safeError(error) {
  if (error?.code === 'FACTORY_TASK_REVISION_CONFLICT') return 'TASK_REVISION_CONFLICT';
  return error instanceof Fault ? error.code : 'FACTORY_OPERATION_FAILED';
}
