// Isolated contracts: only temporary factories and loopback fixture servers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFactoryAdapter } from './factory-adapter.mjs';
import { initialState, createMobileHub } from './hub.mjs';
import { createConnector } from './connector.mjs';
import { ACTIONS, commandDigest, validateAction, token } from './protocol.mjs';
import { writeJson } from './store.mjs';
import * as UI from './web/ui.js';
import { readWorkerAttention, workerAttention, decorateWorkerAttention, setWorkerAttention } from '../worker-attention.mjs';
import { isLocalPermissionControl } from '../web-permissions.mjs';

const capability = 'worker-attention-v1';
async function listen(server) { await new Promise(r => server.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${server.address().port}`; }
async function close(server) { server.closeAllConnections(); await new Promise(r => server.close(r)); }
async function fixture(t, { legacy = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ox-attention-test-')), workersDir = join(root, 'workers'); mkdirSync(workersDir);
  const registryMap = new Map(['leader', 'worker', 'peer'].map(name => [name, { name, displayName: name, status: 'idle', unreadCount: 7, backend: 'codex' }]));
  registryMap.set('remote:foreign:worker', { name: 'remote:foreign:worker', remote: true, status: 'idle' });
  registryMap.set('fired-worker', { name: 'fired-worker', status: 'fired' });
  const calls = [], grants = { owner_fixture: { actor: '用户', role: 'owner' } };
  let failStatus = 0;
  const factory = createServer(async (req, res) => {
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.url !== '/api/worker-attention') return send(404, {});
    calls.push({ method: req.method, url: req.url, origin: req.headers.origin, host: req.headers.host });
    if (failStatus) return send(failStatus, { error: { status: failStatus, message: 'fixture rejection' } });
    if (req.method === 'GET') return send(200, { workers: [...registryMap.keys()].map(w => ({ ...workerAttention(readWorkerAttention(workersDir), w), secret: 'do-not-forward' })) });
    if (req.method !== 'PATCH' || !isLocalPermissionControl(req, { mutation: true })) return send(403, {});
    let body = ''; for await (const chunk of req) body += chunk;
    calls.at(-1).body = JSON.parse(body);
    try { send(200, { ok: true, worker: setWorkerAttention(workersDir, JSON.parse(body), registryMap, '用户') }); }
    catch (e) { send(400, { error: { status: 400, message: e.message } }); }
  });
  const factoryUrl = await listen(factory);
  const registry = async () => [...registryMap.values()].map(w => legacy ? w : decorateWorkerAttention(readWorkerAttention(workersDir), w));
  const options = { workersDir, stateDir: join(root, 'adapter'), registry, grants, factoryUrl };
  const adapter = createFactoryAdapter(options);
  t.after(async () => { await close(factory); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + (process.platform === 'win32' ? '\\' : '/'))); rmSync(root, { recursive: true, force: true }); });
  const command = (action, body, role = 'owner') => { const clean = validateAction(action, body); return { id: randomUUID(), action, body: clean, digest: commandDigest(action, clean), role, principalId: 'owner_fixture', expiresAt: Date.now() + 60000 }; };
  const update = body => adapter.execute(command('worker.attention.update', { worker: 'worker', ...body }));
  return { root, workersDir, adapter, options, calls, grants, command, update, registryMap, factoryUrl, fail: status => { failStatus = status; } };
}

test('attention protocol is owner-only, partial and cannot inject origins, grants, counts or remote identities', () => {
  assert.equal(ACTIONS['worker.attention.read'].role, 'viewer'); assert.equal(ACTIONS['worker.attention.update'].role, 'owner');
  assert.deepEqual(validateAction('worker.attention.read', {}), {});
  assert.deepEqual(validateAction('worker.attention.update', { worker: 'worker', manager: null }), { worker: 'worker', manager: null });
  assert.deepEqual(validateAction('worker.attention.update', { worker: 'worker', attention: 'auto' }), { worker: 'worker', attention: 'auto' });
  for (const body of [{}, { worker: 'worker' }, { worker: 'worker', manager: '' }, { worker: 'worker', manager: 'worker' }, { worker: 'worker', manager: 'remote:factory:worker' }, { worker: 'worker', manager: '../file' }, { worker: 'worker', manager: {} }, { worker: 'worker', attention: 'urgent' }, { worker: '*', attention: 'follow' }, { worker: 'remote:factory:worker', attention: 'mute' }, ...['origin', 'url', 'actor', 'humanUnreadCount', 'effectiveAttention', 'deviceId'].map(k => ({ worker: 'worker', attention: 'mute', [k]: 'injection' }))]) assert.throws(() => validateAction('worker.attention.update', body));
  assert.throws(() => validateAction('worker.attention.read', { url: 'http://evil.example' }));
});

test('shared defaults and manual modes preserve raw unread, manager choices exclude self and descendants', () => {
  const w = { id: 'worker', manager: 'leader', attention: 'auto', unreadCount: 7 };
  assert.equal(UI.effectiveAttention(w), 'mute'); assert.equal(UI.unreadBadge(w), ''); assert.equal(w.unreadCount, 7);
  assert.equal(UI.humanUnreadCount({ ...w, attention: 'follow' }), 7);
  for (const attention of ['mute', 'collapse']) assert.equal(UI.humanUnreadCount({ ...w, attention, humanUnreadCount: 99 }), 0);
  assert.equal(UI.effectiveAttention({ ...w, manager: null }), 'follow');
  const workers = [{ id: 'leader', name: '本机领导' }, w, { id: 'child', manager: 'worker' }, { id: 'grandchild', manager: 'child' }, { id: 'peer', name: '同事' }];
  assert.deepEqual(UI.managerCandidates('worker', workers).map(w => w.id), ['leader', 'peer']);
  assert.equal(UI.managerTrail(workers[3], workers), '用户 › 本机领导 › worker › child');
  assert.deepEqual(UI.workerList(workers, { manager: 'worker' }).map(w => w.id), ['child']);
  assert.equal(UI.shouldNotify({ workers: [w], capabilities: [capability] }, 'worker'), false);
  assert.equal(UI.shouldNotify({ workers: [], capabilities: [capability] }, 'missing'), false);
  assert.equal(UI.shouldNotify({}, 'legacy-worker'), true);
});

test('adapter relays exact same-origin PATCH and partial fields; GET/detail/snapshot share PC truth without marking read', async t => {
  const f = await fixture(t), before = (await f.adapter.snapshot()).workers.find(w => w.id === 'worker');
  assert.equal(before.humanUnreadCount, 7);
  // These files are sentinels: attention must not write communication grants,
  // unread receipts, messages or task state. No real employee files are used.
  for (const name of ['permissions.jsonl', 'messages.jsonl', 'web-job-read.jsonl', 'factory-tasks.jsonl']) writeFileSync(join(f.workersDir, name), '');
  const result = await f.update({ manager: 'leader' });
  assert.deepEqual(result.worker, { worker: 'worker', manager: 'leader', attention: 'auto', effectiveAttention: 'mute' });
  assert.equal(f.calls.at(-1).method, 'PATCH'); assert.equal(f.calls.at(-1).origin, f.factoryUrl);
  assert.equal(f.calls.at(-1).host, new URL(f.factoryUrl).host); assert.deepEqual(f.calls.at(-1).body, { worker: 'worker', manager: 'leader' });
  const snapshot = await f.adapter.snapshot(), w = snapshot.workers.find(w => w.id === 'worker');
  assert.ok(snapshot.capabilities.includes(capability)); assert.equal(w.unreadCount, 7); assert.equal(w.humanUnreadCount, 0); assert.equal(w.manager, 'leader');
  const detail = await f.adapter.execute(f.command('worker.detail', { worker: 'worker' }, 'viewer'));
  assert.equal(detail.worker.effectiveAttention, 'mute'); assert.equal(detail.worker.unreadCount, 7);
  const read = await f.adapter.execute(f.command('worker.attention.read', {}, 'viewer'));
  assert.deepEqual(read.workers.map(w => w.worker), ['leader', 'worker', 'peer']); assert.doesNotMatch(JSON.stringify(read), /do-not-forward|secret|remote:/);
  await f.update({ attention: 'follow' }); await f.update({ manager: null });
  assert.deepEqual(workerAttention(readWorkerAttention(f.workersDir), 'worker'), { worker: 'worker', manager: null, attention: 'follow', effectiveAttention: 'follow' });
  await f.update({ manager: 'leader' }); await f.update({ attention: 'collapse' }); await f.update({ attention: 'auto' });
  assert.equal(workerAttention(readWorkerAttention(f.workersDir), 'worker').effectiveAttention, 'mute');
  for (const name of ['permissions.jsonl', 'messages.jsonl', 'web-job-read.jsonl', 'factory-tasks.jsonl']) assert.equal(readFileSync(join(f.workersDir, name), 'utf8'), '');
});

test('legacy factories remain usable without falsely advertising attention settings', async t => {
  const f = await fixture(t, { legacy: true }), snapshot = await f.adapter.snapshot();
  assert.equal(snapshot.capabilities.includes(capability), false);
  assert.equal(Object.hasOwn(snapshot.workers[0], 'attention'), false); assert.equal(UI.humanUnreadCount(snapshot.workers[0]), 7);
});

test('current local roles, revocation, missing employees and managers are checked before any mutation', async t => {
  const f = await fixture(t), action = 'worker.attention.update', body = { worker: 'worker', attention: 'mute' };
  for (const role of ['viewer', 'operator']) await assert.rejects(f.adapter.execute(f.command(action, body, role)), /LOCAL_GRANT_DENIED/);
  f.grants.owner_fixture.role = 'operator'; await assert.rejects(f.adapter.execute(f.command(action, body)), /LOCAL_GRANT_DENIED/);
  f.grants.owner_fixture.role = 'owner'; f.grants.owner_fixture.revoked = true; await assert.rejects(f.update({ attention: 'mute' }), /LOCAL_GRANT_DENIED/);
  f.grants.owner_fixture.revoked = false;
  await assert.rejects(f.update({ worker: 'missing', attention: 'mute' }), /WORKER_NOT_FOUND/);
  await assert.rejects(f.update({ manager: 'missing' }), /INVALID_MANAGER/);
  await assert.rejects(f.update({ manager: 'fired-worker' }), /INVALID_MANAGER/);
  assert.equal(f.calls.length, 0);
});

test('backend rejects cycles, local permission errors are surfaced, and replay never re-applies a confirmed edit', async t => {
  const f = await fixture(t), c = f.command('worker.attention.update', { worker: 'worker', manager: 'leader' });
  const first = await f.adapter.execute(c); await f.adapter.execute(c); assert.equal(f.calls.length, 1);
  await assert.rejects(f.adapter.execute(f.command('worker.attention.update', { worker: 'leader', manager: 'worker' })), /ATTENTION_UPDATE_REJECTED/);
  assert.equal(workerAttention(readWorkerAttention(f.workersDir), 'leader').manager, null);
  const restarted = createFactoryAdapter(f.options); assert.deepEqual(await restarted.execute(c), first); assert.equal(f.calls.length, 2);
  f.grants.owner_fixture.revoked = true; await assert.rejects(restarted.execute(c), /LOCAL_GRANT_DENIED/); f.grants.owner_fixture.revoked = false;
  f.fail(403); await assert.rejects(f.update({ attention: 'mute' }), /FACTORY_PERMISSION_DENIED/);
  f.fail(500); await assert.rejects(f.update({ attention: 'mute' }), /FACTORY_UNAVAILABLE/);
});

test('an interrupted update does not replay over a later PC choice', async t => {
  const f = await fixture(t), c = f.command('worker.attention.update', { worker: 'worker', attention: 'mute' });
  const guarded = createFactoryAdapter({ ...f.options, stateDir: join(f.root, 'lost-response'), factoryFetch: async (url, options) => { const r = await fetch(url, options); if (options?.method === 'PATCH') throw Error('lost response'); return r; } });
  await assert.rejects(guarded.execute(c), /lost response/);
  setWorkerAttention(f.workersDir, { worker: 'worker', attention: 'follow' }, f.registryMap);
  await assert.rejects(guarded.execute(c), /DELIVERY_UNCERTAIN_REVIEW_REQUIRED/);
  assert.equal(workerAttention(readWorkerAttention(f.workersDir), 'worker').attention, 'follow');
});

test('paired phone uses Hub + Connector; viewer/operator read but cannot PATCH, CSRF and device scopes remain enforced', async t => {
  const f = await fixture(t), stateFile = join(f.root, 'hub.json'), credential = token(), pairingCode = token(), deviceId = 'device_fixture';
  writeJson(stateFile, initialState({ principalId: 'owner_fixture', deviceId, deviceName: 'fixture', deviceSecret: credential, pairingCode }));
  const reservation = createServer(); const origin = await listen(reservation); await close(reservation);
  const hub = createMobileHub({ stateFile, origin, allowInsecureLoopback: true }); await new Promise(r => hub.server.listen(new URL(origin).port, '127.0.0.1', r));
  t.after(() => close(hub.server));
  const connector = createConnector({ hub: origin, credential, stateDir: join(f.root, 'connector'), adapter: f.adapter, allowInsecureLoopback: true }); await connector.cycle();
  const request = async (path, body, auth, extra = {}) => {
    const r = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { origin, 'content-type': 'application/json', ...(auth ? { cookie: auth.cookie, 'x-ox-csrf': auth.csrf } : {}), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, headers: r.headers, data: await r.json() };
  };
  const login = async code => { const r = await request('/api/login', { code, name: 'fixture' }); assert.equal(r.status, 200); const cookie = r.headers.get('set-cookie').split(';')[0]; return { cookie, ...(await request('/api/me', undefined, { cookie })).data }; };
  const owner = await login(pairingCode), envelope = (action, body) => ({ id: randomUUID(), deviceId, action, body, createdAt: Date.now() });
  const complete = async (action, body, auth) => { const e = envelope(action, body); assert.equal((await request('/api/commands', e, auth)).status, 202); await connector.cycle(); await connector.cycle(); return (await request('/api/commands/' + e.id, undefined, auth)).data.command.result; };
  const body = { worker: 'worker', manager: 'leader' };
  assert.equal((await request('/api/commands', envelope('worker.attention.update', body))).status, 401);
  assert.equal((await request('/api/commands', envelope('worker.attention.update', body), owner, { 'x-ox-csrf': 'wrong' })).status, 403);
  assert.equal((await request('/api/commands', { ...envelope('worker.attention.update', body), deviceId: 'other_factory' }, owner)).status, 403);
  for (const role of ['viewer', 'operator']) {
    const invite = await request('/api/pairings', { role, devices: [deviceId] }, owner), auth = await login(invite.data.code);
    assert.equal((await request('/api/commands', envelope('worker.attention.update', body), auth)).status, 403);
    assert.equal((await complete('worker.attention.read', {}, auth)).ok, true);
  }
  const result = await complete('worker.attention.update', body, owner); assert.equal(result.ok, true); assert.equal(result.data.worker.effectiveAttention, 'mute');
  const snapshot = (await request('/api/state', undefined, owner)).data.devices[0].snapshot;
  assert.equal(snapshot.workers.find(w => w.id === 'worker').manager, 'leader'); assert.ok(snapshot.capabilities.includes(capability));
  assert.equal(snapshot.workers.find(w => w.id === 'worker').unreadCount, 7);
  // The live pump does not wait for a scan before publishing the receipt.
  // Hold the next directory read and poll immediately, as the Android client does.
  const follow = envelope('worker.attention.update', { worker: 'worker', attention: 'follow' });
  assert.equal((await request('/api/commands', follow, owner)).status, 202);
  await connector.cycle();
  let release;
  const scan = new Promise(resolve => { release = resolve; });
  const saved = f.adapter.snapshot;
  f.adapter.snapshot = () => scan;
  try {
    const previous = (await request('/api/state', undefined, owner)).data.devices[0].snapshot;
    await connector.cycle({ backgroundSnapshot: true });
    const ack = (await request('/api/commands/' + follow.id, undefined, owner)).data.command;
    assert.equal(ack.state, 'done');
    const current = (await request('/api/state', undefined, owner)).data.devices[0].snapshot;
    const row = current.workers.find(w => w.id === 'worker');
    assert.equal(current.observedAt, previous.observedAt);
    assert.equal(row.attention, 'follow');
    assert.equal(row.manager, 'leader');
    assert.equal(row.humanUnreadCount, 7);
    assert.equal(row.unreadCount, 7);
  } finally {
    f.adapter.snapshot = saved;
    release(snapshot);
    connector.close();
  }
  assert.equal(readdirSync(f.workersDir).includes('factory-tasks.jsonl'), false);
});
