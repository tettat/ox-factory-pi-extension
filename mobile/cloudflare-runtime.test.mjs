import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudflareHubHandler, CF_MAX_BODY } from './cloudflare-runtime.mjs';
import { initialState } from './hub.mjs';
import { createPasswordRecord } from './password.mjs';
import { token } from './protocol.mjs';
const origin = 'https://cf.example.com', password = 'synthetic-password-not-production';
function fixture() {
  const deviceSecret = token(), principalId = 'owner_cf_fixture', deviceId = 'factory_cf_fixture';
  const initial = { ...initialState({ principalId, deviceId, deviceName: 'fixture', deviceSecret, pairingCode: token() }), sharedLogin: createPasswordRecord(password) };
  let state, failSave = false, tail = Promise.resolve(), initializations = 0;
  const handler = createCloudflareHubHandler({ origin, storage: { load: () => structuredClone(state), save: value => { if (failSave) throw Error('private provider details'); state = structuredClone(value); } },
    initialize: () => { initializations++; return structuredClone(initial); }, exclusive: fn => { const next = tail.then(fn); tail = next.catch(() => {}); return next; } });
  const request = (path, body, headers = {}) => handler(new Request(origin + path, { method: body ? 'POST' : 'GET', headers: { origin, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }), '203.0.113.9');
  return { handler, request, deviceSecret, principalId, deviceId, get state() { return state; }, set failSave(value) { failSave = value; }, get initializations() { return initializations; } };
}
test('CF initializes once, persists password login, secure cookie and authenticated API', async () => {
  const f = fixture(); assert.equal((await f.request('/api/me')).status, 401);
  const login = await f.request('/api/login', { code: password, name: 'fixture' }); assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie'); assert.match(cookie, /__Host-oxmobile=.*HttpOnly.*SameSite=Strict.*Secure/);
  assert.equal((await f.request('/api/me', null, { cookie })).status, 200); assert.equal(f.initializations, 1);
  assert.equal(JSON.stringify(f.state).includes(password), false);
});
test('CF persistence failure returns no cookie and does not expose provider error', async () => {
  const f = fixture(); await f.request('/health'); f.failSave = true;
  const r = await f.request('/api/login', { code: password }); assert.equal(r.status, 503); assert.equal(r.headers.get('set-cookie'), null);
  assert.deepEqual(await r.json(), { error: 'HUB_STORAGE_UNAVAILABLE' }); assert.equal(Object.keys(f.state.sessions).length, 0);
});
test('CF preserves existing authorization, CSRF and fixed route boundary', async () => {
  const f = fixture(); const login = await f.request('/api/login', { code: password }); const cookie = login.headers.get('set-cookie');
  assert.equal((await f.request('/api/logout', {}, { cookie })).status, 403);
  assert.equal((await f.request('/management/pairing', {})).status, 404);
  assert.equal((await f.request('/connector/sync', { version: 1, results: [] })).status, 401);
  assert.equal((await f.handler(new Request('https://preview.example.com/api/me'), 'x')).status, 403);
  assert.equal((await f.handler(new Request(origin + '/api/me', { method: 'DELETE' }), 'x')).status, 405);
  assert.equal((await f.handler(new Request(origin + '/api/me'), '')).status, 503);
});
test('CF persists password rate limiting across requests', async () => {
  const f = fixture(); for (let i = 0; i < 8; i++) assert.equal((await f.request('/api/login', { code: 'incorrect-password-fixture' })).status, 401);
  assert.equal((await f.request('/api/login', { code: password })).status, 429);
});
test('CF serialized concurrent logins do not lose sessions', async () => {
  const f = fixture(); const responses = await Promise.all(Array.from({ length: 4 }, () => f.request('/api/login', { code: password })));
  assert.ok(responses.every(r => r.status === 200)); assert.equal(Object.keys(f.state.sessions).length, 4); assert.equal(f.initializations, 1);
});
test('CF rejects excessive request length and missing bootstrap', async () => {
  const f = fixture(); const r = await f.handler(new Request(origin + '/api/login', { method: 'POST', headers: { 'content-length': String(CF_MAX_BODY + 1) } }), 'x'); assert.equal(r.status, 413);
  const empty = createCloudflareHubHandler({ origin, storage: { load: () => null }, initialize: () => null, exclusive: fn => fn() });
  assert.equal((await empty(new Request(origin + '/health'), 'x')).status, 503);
});
test('CF connector uses explicit local grants and returns live device directory', async () => {
  const f = fixture(), authorization = 'Bearer ' + f.deviceSecret;
  const r = await f.request('/connector/sync', { version: 1, results: [], snapshot: { protocolVersion: 1, observedAt: new Date().toISOString(), reachable: true, workers: [], jobs: [], tasks: [], requests: [], capabilities: [], grants: { [f.principalId]: 'owner' } } }, { authorization });
  assert.equal(r.status, 200);
  const login = await f.request('/api/login', { code: password }), cookie = login.headers.get('set-cookie');
  const devices = await (await f.request('/api/state', null, { cookie })).json(); assert.equal(devices.devices[0].id, f.deviceId);
});
