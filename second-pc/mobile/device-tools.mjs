// Reverse device tools. All entry points are behind the Hub's existing session/
// CSRF or Connector bearer authentication. Never infer consent from a name.
import { Fault, fields, id, token, hash, string } from './protocol.mjs';
import {CONTROL_ACTIONS,validateControl} from './phone-control.mjs';

export const DEVICE_TOOL_VERSION = 1;
export const DEVICE_TOOL_ACTIONS = ['calendar.list', 'calendar.events', 'calendar.create', ...CONTROL_ACTIONS];
const ONLINE_MS = 65000, DEADLINE_MS = 120000, RESULT_MS = 120000, TOMBSTONE_MS = 7 * 86400000;
const DAY = 86400000;
// Reserve the worst-case reply before accepting work. A per-reply limit alone
// could still fill the Durable Object when many phones finish together.
const RESULT_CHARS = 240000, RESULT_BUDGET = 2000000;
export const toolCanonical = value => Array.isArray(value) ? '[' + value.map(toolCanonical).join(',') + ']' : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + toolCanonical(value[k])).join(',') + '}' : JSON.stringify(value);
const fail = (code, status = 400) => { throw new Fault(code, status); };
const millis = x => Number.isSafeInteger(x) && x >= 946684800000 && x <= 4133980800000;
const bool = x => typeof x === 'boolean';
const calId = x => typeof x === 'string' && /^[1-9]\d{0,17}$/.test(x);
const optionalText = (x, max) => x == null ? '' : string(x, max, true);
export function nextDeviceToolSweep(state) {
  const times = Object.values(state.phoneTools?.commands || {}).map(c => ['queued', 'delivering'].includes(c.state) ? c.expiresAt : c.result && c.finishedAt ? c.finishedAt + RESULT_MS : null).filter(x => Number.isFinite(x));
  return times.length ? Math.min(...times) : null;
}
export function expireDeviceToolPayloads(state, now = Date.now()) {
  let changed = false;
  for (const c of Object.values(state.phoneTools?.commands || {})) {
    if (['queued', 'delivering'].includes(c.state) && c.expiresAt <= now) {
      c.result = { ok: false, error: 'DEVICE_TOOL_EXPIRED', mayHaveExecuted: c.state === 'delivering' };
      c.state = 'failed'; c.finishedAt = now; c.body = null; changed = true;
    }
    if (c.result && c.finishedAt && c.finishedAt + RESULT_MS <= now) { c.result = null; c.resultExpired = true; c.body = null; changed = true; }
  }
  return changed;
}
export function validateDeviceTool(action, body) {
  if (!DEVICE_TOOL_ACTIONS.includes(action)) fail('DEVICE_TOOL_UNSUPPORTED');
  if(CONTROL_ACTIONS.includes(action))return validateControl(action,body);
  if (action === 'calendar.list') { fields(body, []); return {}; }
  if (action === 'calendar.events') {
    fields(body, ['start', 'end', 'calendarIds', 'limit']);
    if (!millis(body.start) || !millis(body.end) || body.end <= body.start || body.end - body.start > 31 * DAY) fail('CALENDAR_RANGE_INVALID');
    const limit = body.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail('CALENDAR_LIMIT_INVALID');
    if (body.calendarIds !== undefined && (!Array.isArray(body.calendarIds) || !body.calendarIds.length || body.calendarIds.length > 20 || body.calendarIds.some(x => !calId(x)))) fail('CALENDAR_SCOPE_INVALID');
    return { start: body.start, end: body.end, limit, ...(body.calendarIds ? { calendarIds: [...new Set(body.calendarIds)].sort() } : {}) };
  }
  fields(body, ['calendarId', 'title', 'start', 'end', 'timeZone', 'allDay', 'description', 'location', 'reminderMinutes']);
  if (!calId(body.calendarId)) fail('CALENDAR_SCOPE_INVALID');
  if (!millis(body.start) || !millis(body.end) || body.end <= body.start || body.end - body.start > 31 * DAY) fail('CALENDAR_RANGE_INVALID');
  const timeZone = string(body.timeZone, 80);
  try { new Intl.DateTimeFormat('en', { timeZone }); } catch { fail('CALENDAR_TIMEZONE_INVALID'); }
  const allDay = body.allDay ?? false;
  if (!bool(allDay) || allDay && (timeZone !== 'UTC' || body.start % DAY || body.end % DAY)) fail('CALENDAR_ALL_DAY_INVALID');
  if (body.reminderMinutes !== undefined && (!Number.isInteger(body.reminderMinutes) || body.reminderMinutes < 0 || body.reminderMinutes > 10080)) fail('CALENDAR_REMINDER_INVALID');
  return { calendarId: body.calendarId, title: string(body.title, 200), start: body.start, end: body.end, timeZone, allDay,
    description: optionalText(body.description, 4000), location: optionalText(body.location, 500),
    ...(body.reminderMinutes !== undefined ? { reminderMinutes: body.reminderMinutes } : {}) };
}

export function createDeviceTools({ state, now = Date.now, canSee, origin }) {
  const db = state.phoneTools ||= { version: DEVICE_TOOL_VERSION, devices: {}, commands: {} };
  const sessionFor = p => Object.values(state.sessions).find(s => s.id === p.sessionId && s.principalId === p.principalId && s.role === 'owner' && !s.revokedAt && s.expiresAt > now());
  const owned = s => Object.values(db.devices).find(p => p.sessionId === s.id && p.principalId === s.principalId);
  const trustedPc = (p,d) => d && !d.revokedAt && d.ownerPrincipalId===p.principalId && !!sessionFor(p) && canSee(sessionFor(p),d);
  const activePc = (p, d) => trustedPc(p,d) && (p.allowedDeviceIds.includes(d.id) || p.control?.allowedDeviceIds?.includes(d.id));
  const allowed = (p, d, action) => trustedPc(p,d) && p.availableActions.includes(action) && (CONTROL_ACTIONS.includes(action)
    ? p.control?.enabled===true && p.control.allowedDeviceIds.includes(d.id)
    : p.enabled && p.allowedDeviceIds.includes(d.id) && (action==='calendar.create' ? p.allowWrite&&p.allowRead : p.allowRead));
  const online = p => (p.enabled||p.control?.enabled) && p.accepting && p.lastSeenAt > 0 && now() - p.lastSeenAt <= ONLINE_MS;
  const receipt = c => ({ operationId: c.operationId, deviceId: c.deviceId, action: c.action, state: c.state,
    createdAt: c.createdAt, expiresAt: c.expiresAt, finishedAt: c.finishedAt ?? null, result: c.result ?? null, resultExpired: !!c.resultExpired });
  const phone = p => ({ id: p.id, name: p.name, kind: 'android', enabled: p.enabled, allowRead: p.allowRead, allowWrite: p.allowWrite,
    allowedDeviceIds: p.allowedDeviceIds, control:p.control||{enabled:false,allowedDeviceIds:[]}, availableActions: p.availableActions, online: online(p), lastSeenAt: p.lastSeenAt });
  function prune() {
    expireDeviceToolPayloads(state, now());
    for (const [key, c] of Object.entries(db.commands)) {
      const p = db.devices[c.deviceId], d = state.devices[c.sourceDeviceId];
      if (['queued', 'delivering'].includes(c.state) && (!p || !allowed(p, d, c.action) || c.expiresAt <= now())) {
        c.result = { ok: false, error: c.expiresAt <= now() ? 'DEVICE_TOOL_EXPIRED' : 'DEVICE_TOOL_REVOKED', mayHaveExecuted: c.state === 'delivering' };
        c.state = 'failed'; c.finishedAt = now(); c.body = null;
      }
      if (c.finishedAt && now() - c.finishedAt >= RESULT_MS) { c.result = null; c.resultExpired = true; c.body = null; }
      if (now() - c.createdAt > TOMBSTONE_MS) delete db.commands[key];
    }
  }
  function needPhone(s) { const p = owned(s); if (!p) fail('DEVICE_TOOL_NOT_REGISTERED', 409); return p; }
  function needCommand(d, b) {
    fields(b, ['operationId']); id(b.operationId); const c = db.commands[b.operationId];
    if (!c || c.sourceDeviceId !== d.id) fail('NOT_FOUND', 404);
    const p = db.devices[c.deviceId];
    if (!p || !activePc(p, d)) fail('DEVICE_TOOL_DENIED', 403);
    if(CONTROL_ACTIONS.includes(c.action)&&(!p.control?.enabled||!p.control.allowedDeviceIds.includes(d.id)))fail('DEVICE_TOOL_DENIED',403);
    return c;
  }
  return {
    prune,
    source(s) { const p = owned(s); return p ? { kind: 'android', deviceId: p.id, name: p.name, hubOrigin: origin } : null; },
    session(s, route, b = {}) {
      if (s.role !== 'owner') fail('OWNER_REQUIRED', 403);
      prune();
      if (route === 'register') {
        fields(b, ['name']); const name = string(b.name, 80);
        let p = owned(s);
        if (!p) {
          if (Object.keys(db.devices).length >= 100) fail('DEVICE_TOOL_REGISTRATION_LIMIT', 429);
          p = { id: 'phone_' + token().slice(0, 24), principalId: s.principalId, sessionId: s.id, name,
            enabled: false, allowRead: false, allowWrite: false, allowedDeviceIds: [], availableActions: [], accepting: false, lastSeenAt: 0 };
          db.devices[p.id] = p;
        }
        p.name = name; return { device: phone(p), version: DEVICE_TOOL_VERSION };
      }
      if (route === 'status') {
        fields(b, []); return { version: DEVICE_TOOL_VERSION, phoneControlVersion:1, device: owned(s) ? phone(owned(s)) : null,
          computers: Object.values(state.devices).filter(d => d.ownerPrincipalId === s.principalId && canSee(s, d)).map(d => ({ id: d.id, name: d.name })) };
      }
      const p = needPhone(s);
      if(route==='control-config') {
        fields(b,['enabled','allowedDeviceIds']);if(!bool(b.enabled)||!Array.isArray(b.allowedDeviceIds)||b.allowedDeviceIds.length>10)fail('CONTROL_CONFIG_INVALID');
        for(const pc of b.allowedDeviceIds){id(pc);if(!trustedPc(p,state.devices[pc]))fail('DEVICE_TOOL_SCOPE_DENIED',403);}
        if(b.enabled&&!b.allowedDeviceIds.length)fail('DEVICE_TOOL_SCOPE_REQUIRED');
        p.control={enabled:b.enabled,allowedDeviceIds:[...new Set(b.allowedDeviceIds)]};
        if(!p.enabled&&!p.control.enabled){p.accepting=false;p.lastSeenAt=0;}
        prune();return {device:phone(p)};
      }
      if (route === 'config') {
        fields(b, ['enabled', 'allowRead', 'allowWrite', 'allowedDeviceIds']);
        if (![b.enabled, b.allowRead, b.allowWrite].every(bool) || b.allowWrite && !b.allowRead) fail('DEVICE_TOOL_CONFIG_INVALID');
        if (!Array.isArray(b.allowedDeviceIds) || b.allowedDeviceIds.length > 10) fail('DEVICE_TOOL_SCOPE_INVALID');
        for (const value of b.allowedDeviceIds) { id(value); const d = state.devices[value]; if (!d || d.ownerPrincipalId !== s.principalId || !canSee(s, d)) fail('DEVICE_TOOL_SCOPE_DENIED', 403); }
        if (b.enabled && (!b.allowRead || !b.allowedDeviceIds.length)) fail('DEVICE_TOOL_SCOPE_REQUIRED');
        Object.assign(p, { enabled: b.enabled, allowRead: b.allowRead, allowWrite: b.allowWrite, allowedDeviceIds: [...new Set(b.allowedDeviceIds)] });
        if (!p.enabled&&!p.control?.enabled) { p.accepting = false; p.lastSeenAt = 0; }
        prune(); return { device: phone(p) };
      }
      if (route === 'authorize') {
        fields(b, ['operationId', 'deliveryToken', 'digest']); const c = db.commands[b.operationId];
        if (!c || c.deviceId !== p.id || c.deliveryToken !== b.deliveryToken || c.digest !== b.digest || c.state !== 'delivering' || c.expiresAt <= now() || !allowed(p, state.devices[c.sourceDeviceId], c.action)) fail('DEVICE_TOOL_DENIED', 403);
        return { ok: true, expiresAt: c.expiresAt };
      }
      if (route !== 'sync') fail('NOT_FOUND', 404);
      fields(b, ['results', 'availableActions', 'accepting']);
      if (!bool(b.accepting) || !Array.isArray(b.availableActions) || b.availableActions.length > DEVICE_TOOL_ACTIONS.length || b.availableActions.some(a => !DEVICE_TOOL_ACTIONS.includes(a)) || !Array.isArray(b.results) || b.results.length > 10) fail('DEVICE_TOOL_SYNC_INVALID');
      p.availableActions = [...new Set(b.availableActions)]; p.lastSeenAt = now(); p.accepting = b.accepting && !!(p.enabled||p.control?.enabled); prune();
      const acknowledgements = [];
      for (const r of b.results) {
        fields(r, ['operationId', 'deliveryToken', 'digest', 'ok', 'data', 'error', 'mayHaveExecuted']); id(r.operationId);
        const c = db.commands[r.operationId];
        if (!c) { acknowledgements.push(r.operationId); continue; }
        if (c.deviceId !== p.id || c.deliveryToken !== r.deliveryToken || c.digest !== r.digest || !bool(r.ok)) fail('DEVICE_TOOL_RECEIPT_INVALID');
        if (JSON.stringify(r).length > RESULT_CHARS) fail('DEVICE_TOOL_RESULT_TOO_LARGE', 413);
        if (c.state === 'delivering' && allowed(p, state.devices[c.sourceDeviceId], c.action)) {
          c.state = r.ok ? 'done' : 'failed'; c.finishedAt = now(); c.body = null;
          c.result = r.ok ? { ok: true, data: r.data } : { ok: false, error: string(r.error, 100), mayHaveExecuted: !!r.mayHaveExecuted };
        }
        acknowledgements.push(c.operationId);
      }
      const commands = [];
      if (online(p)) for (const c of Object.values(db.commands)) {
        if (commands.length >= 2) break;
        if (c.deviceId === p.id && c.expiresAt > now() && allowed(p, state.devices[c.sourceDeviceId], c.action) && (c.state === 'queued' || c.state === 'delivering' && now() - c.leasedAt >= 30000)) {
          c.state = 'delivering'; c.leasedAt = now();
          commands.push({ operationId: c.operationId, deviceId: p.id, sourceDeviceId: c.sourceDeviceId, action: c.action, body: c.body, createdAt: c.createdAt,
            digest: c.digest, expiresAt: c.expiresAt, deliveryToken: c.deliveryToken });
        }
      }
      // A bounded active burst avoids a 20s wait between every observe/act step.
      // It is not a permanent high-frequency poll and does not affect calendar-only phones.
      const activeControl = p.control?.enabled && Object.values(db.commands).some(c =>
        c.deviceId === p.id && CONTROL_ACTIONS.includes(c.action) && now() - c.createdAt < 60000);
      return { version: DEVICE_TOOL_VERSION, deviceId: p.id, acknowledgements, commands, nextPollMs: commands.length || activeControl ? 2000 : 20000 };
    },
    connector(d, route, b) {
      prune();
      if (route === 'list') {
        fields(b, []); return { version: DEVICE_TOOL_VERSION, devices: Object.values(db.devices).filter(p => activePc(p, d)).map(p => ({
          id: p.id, name: p.name, kind: 'android', online: online(p), lastSeenAt: p.lastSeenAt,
          tools: DEVICE_TOOL_ACTIONS.filter(a => allowed(p, d, a)) })) };
      }
      if (route === 'result') return { command: receipt(needCommand(d, b)) };
      if (route === 'ack') {
        const c = needCommand(d, b); if (!['done', 'failed'].includes(c.state)) fail('DEVICE_TOOL_NOT_FINISHED', 409);
        c.result = null; c.resultExpired = true; c.body = null; return { ok: true };
      }
      if (route !== 'call') fail('NOT_FOUND', 404);
      fields(b, ['operationId', 'deviceId', 'action', 'body', 'createdAt']); id(b.operationId); id(b.deviceId);
      const payload = validateDeviceTool(b.action, b.body), digest = hash(toolCanonical([d.id, b.deviceId, b.action, payload, b.createdAt]));
      const p = db.devices[b.deviceId]; if (!p || !allowed(p, d, b.action)) fail('DEVICE_TOOL_DENIED', 403);
      const existing = db.commands[b.operationId];
      if (existing) {
        if (existing.digest !== digest || existing.sourceDeviceId !== d.id) fail('IDEMPOTENCY_CONFLICT', 409);
        return { command: receipt(existing) };
      }
      if (!online(p)) fail('DEVICE_TOOL_OFFLINE', 503);
      if (!Number.isSafeInteger(b.createdAt) || b.createdAt > now() + 30000 || now() - b.createdAt > DEADLINE_MS) fail('REQUEST_CLOCK_OR_EXPIRY', 409);
      if (Object.keys(db.commands).length >= 2000 || Object.values(db.commands).filter(c => c.deviceId === p.id && ['queued', 'delivering'].includes(c.state)).length >= 10) fail('DEVICE_TOOL_QUEUE_FULL', 429);
      const reserved = Object.values(db.commands).reduce((n, c) => n + (['queued', 'delivering'].includes(c.state) ? RESULT_CHARS : c.result ? JSON.stringify(c.result).length : 0), 0);
      if (reserved + RESULT_CHARS > RESULT_BUDGET) fail('DEVICE_TOOL_QUEUE_FULL', 429);
      const c = { operationId: b.operationId, deviceId: p.id, sourceDeviceId: d.id, action: b.action, body: payload, digest,
        createdAt: b.createdAt, expiresAt: Math.min(now() + DEADLINE_MS, b.createdAt + DEADLINE_MS), state: 'queued', deliveryToken: token() };
      db.commands[c.operationId] = c; return { command: receipt(c) };
    },
  };
}
