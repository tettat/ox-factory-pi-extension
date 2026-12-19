import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { request as httpsRequest } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { randomUUID, X509Certificate } from 'node:crypto';
import { privateIPv4, lanNetwork, validateLanConfig } from './lan-config.mjs';
import { initializeLan } from './lan-init.mjs';
import { createLanServers } from './lan-server.mjs';
import { readJson } from './store.mjs';
import { createConnector, validateHubUrl } from './connector.mjs';
import { entryPage, certificateProfile } from './lan-pages.mjs';

const basic = { version: 1, address: '192.168.31.25', prefixLength: 24, port: 8443, setupPort: 8795, origin: 'https://192.168.31.25:8443', entries: [{ name: 'Cloudflare', url: 'https://hub.example.com' }, { name: 'Netlify', url: 'https://pwa.example.com' }] };
let openssl = process.env.OPENSSL_BIN || 'openssl';
let available = true; try { execFileSync(openssl, ['version'], { stdio: 'pipe', windowsHide: true }); } catch { available = false; }

test('LAN scope rejects public/link-local/TUN/loopback/wildcard addresses and foreign subnets', () => {
  for (const value of ['0.0.0.0', '127.0.0.1', '198.18.0.0', '169.254.1.2', '8.8.8.8', '::1', 'localhost', '192.168.1.1.evil.test']) assert.equal(privateIPv4(value), false);
  for (const value of ['10.1.2.3', '172.16.1.2', '172.31.2.3', '192.168.31.25']) assert.equal(privateIPv4(value), true);
  const n = lanNetwork(basic.address, 24); assert.equal(n.cidr, '192.168.31.0/24');
  assert.equal(n.contains('192.168.31.26'), true); assert.equal(n.contains('::ffff:192.168.31.26'), true);
  for (const ip of ['192.168.32.26', '127.0.0.1', '198.18.0.1', '8.8.8.8']) assert.equal(n.contains(ip), false);
  for (const prefix of [0, 8, 15, 31, 32, NaN, 23.5]) assert.throws(() => lanNetwork(basic.address, prefix));
});
test('LAN entry configuration never weakens Connector HTTPS or allows URL credentials', () => {
  assert.deepEqual(validateLanConfig(basic), basic);
  for (const patch of [{ origin: 'http://192.168.31.25:8443' }, { address: '0.0.0.0' }, { setupPort: 8443 }, { port: 80 }, { entries: [{ name: 'bad', url: 'https://user:password@example.com' }] }, { entries: [{ name: 'bad', url: 'https://hub.example.com/?token=secret' }] }]) assert.throws(() => validateLanConfig({ ...basic, ...patch }));
  assert.throws(() => validateHubUrl('http://192.168.31.25:8795', true));
  const html = entryPage({ ...basic, entries: [{ name: '<img onerror=bad>', url: 'https://hub.example.com' }] });
  assert.match(html, /&lt;img/); assert.doesNotMatch(html, /<script|<img onerror|<form|<input/);
  assert.match(html, /不同入口的登录态/); assert.match(html, /避免重复派活/);
});

test('LAN isolated TLS/auth/Connector integration', { skip: available ? false : 'OpenSSL required for ephemeral test certificates' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'ox-lan-test-')), workers = join(root, 'workers'); mkdirSync(workers);
  t.after(() => { assert.equal(dirname(resolve(root)), resolve(tmpdir())); assert.match(root, /ox-lan-test-/); rmSync(root, { recursive: true, force: true }); });
  const password = 'fixture-only-password-1234', stateDir = join(root, 'private');
  const report = initializeLan({ ...basic, stateDir, workersDir: workers, actor: 'fixture', password, openssl });
  const config = readJson(join(stateDir, 'lan-config.json')), connectorConfig = readJson(join(stateDir, 'connector-config.json'));
  const ca = readFileSync(join(stateDir, 'tls/root-ca.pem')), cert = readFileSync(join(stateDir, 'tls/server.pem')), key = readFileSync(join(stateDir, 'tls/server-key.pem'));
  const servers = createLanServers({ config, ca, cert, key, stateFile: join(stateDir, 'hub-state.json') });
  t.after(() => servers.close());
  function capture(path, { method = 'GET', data, cookie, csrf, host = new URL(config.origin).host, ip = '192.168.31.26', origin = config.origin, plain = false } = {}) {
    const req = Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))]);
    Object.assign(req, { method, url: path, socket: { remoteAddress: ip }, headers: { host, ...(origin ? { origin } : {}), ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-ox-csrf': csrf } : {}) } });
    return new Promise(resolveResponse => {
      const res = { headersSent: false, writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; }, end(value) { const bytes = Buffer.from(value || ''); resolveResponse({ status: this.status, headers: this.headers, text: bytes.toString(), json() { return JSON.parse(bytes.toString()); } }); } };
      (plain ? servers.setup : servers.server).emit('request', req, res);
    });
  }
  await t.test('initialization creates isolated identities/hashes and refuses replacement', () => {
    const state = readJson(join(stateDir, 'hub-state.json'));
    assert.equal(state.adminHash, null); assert.deepEqual(state.commands, {}); assert.deepEqual(state.sessions, {});
    assert.equal(Object.keys(state.invitations).length, 0); assert.equal(state.sharedLogin.algorithm, 'scrypt-v1');
    assert.doesNotMatch(JSON.stringify(state), new RegExp(password)); assert.doesNotMatch(JSON.stringify(report), new RegExp(password));
    assert.equal(connectorConfig.grants[state.ownerPrincipalId].actor, 'fixture');
    assert.throws(() => initializeLan({ ...basic, stateDir, workersDir: workers, actor: 'fixture', password, openssl }), /already exists/);
    const profile = certificateProfile(ca); assert.match(profile, /com.apple.security.root/); assert.doesNotMatch(profile, /PRIVATE KEY|password|com.apple.vpn/i);
    assert.equal(new X509Certificate(cert).checkIP(config.address), config.address);
    assert.ok(new X509Certificate(cert).verify(new X509Certificate(ca).publicKey));
  });
  await t.test('strict Host/Origin/subnet filters and public-only installer', async () => {
    for (const patch of [{ ip: '8.8.8.8' }, { ip: '192.168.32.26' }, { host: 'evil.example' }, { origin: 'https://evil.example' }]) assert.equal((await capture('/health', patch)).status, 403);
    const plain = { plain: true, host: `${config.address}:${config.setupPort}`, origin: undefined };
    assert.equal((await capture('/', plain)).status, 200);
    for (const path of ['/api/login', '/api/state', '/health', '/connector/sync', '/management/pairing', '/tls/root-ca-key.pem', '/hub-state.json', '/connector-config.json', '/../private']) assert.equal((await capture(path, plain)).status, 404);
    assert.equal((await capture('/', { ...plain, method: 'POST', data: { code: password } })).status, 405);
    const profile = await capture('/factory-lan.mobileconfig', plain); assert.equal(profile.status, 200); assert.doesNotMatch(profile.text, /PRIVATE KEY/);
    for (const path of ['/management/pairing', '/management/../pairing']) assert.equal((await capture(path)).status, 404);
    assert.match((await capture('/')).text, /href="\/entrances"/);
    assert.equal((await capture('/api/me')).status, 401);
  });
  await t.test('Secure cookie, CSRF, role checks, real protocol and idempotence remain enforced', async () => {
    const login = await capture('/api/login', { method: 'POST', data: { code: password, name: 'fixture phone' } });
    assert.equal(login.status, 200); assert.match(login.headers['set-cookie'], /__Host-oxmobile=.*HttpOnly.*SameSite=Strict.*Secure/);
    const cookie = login.headers['set-cookie'].split(';')[0], profile = (await capture('/api/me', { cookie })).json(), csrf = profile.csrf;
    assert.equal(profile.role, 'owner');
    const owner = Object.keys(connectorConfig.grants)[0]; let executed = 0;
    const connector = createConnector({ ...connectorConfig, adapter: { snapshot: async () => ({ protocolVersion: 1, observedAt: Date.now(), reachable: true, workers: [{ name: 'fixture' }], jobs: [], tasks: [], requests: [], grants: { [owner]: 'owner' } }), execute: async () => { executed++; return { fixture: true }; } }, fetchImpl: async (url, init) => {
      const req = Readable.from([Buffer.from(init.body)]); Object.assign(req, { method: 'POST', url: new URL(url).pathname, headers: { ...init.headers, host: new URL(config.origin).host }, socket: { remoteAddress: config.address } });
      return new Promise(r => servers.server.emit('request', req, { headersSent: false, writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; }, end(value) { r(new Response(value, { status: this.status, headers: this.headers })); } }));
    } });
    await connector.cycle();
    const state = (await capture('/api/state', { cookie })).json(); assert.equal(state.devices.length, 1); assert.equal(state.devices[0].online, true);
    const data = { id: randomUUID(), deviceId: connectorConfig.deviceId, action: 'worker.detail', body: { worker: 'fixture' }, createdAt: Date.now() };
    assert.equal((await capture('/api/commands', { method: 'POST', cookie, data })).status, 403);
    assert.equal((await capture('/api/commands', { method: 'POST', cookie, csrf, data: { ...data, action: 'shell.exec', body: {} } })).status, 400);
    assert.equal((await capture('/api/commands', { method: 'POST', cookie, csrf, data })).status, 202);
    await connector.cycle(); await connector.cycle();
    assert.equal((await capture('/api/commands/' + data.id, { cookie })).json().command.state, 'done');
    assert.equal((await capture('/api/commands', { method: 'POST', cookie, csrf, data })).status, 200); await connector.cycle(); assert.equal(executed, 1);
    assert.equal((await capture('/api/logout', { method: 'POST', cookie, csrf, data: {} })).status, 200);
    assert.equal((await capture('/api/me', { cookie })).status, 401);
  });
  await t.test('TLS validates the actual CA and IP; untrusted clients fail, no verification bypass', async () => {
    await new Promise(r => servers.server.listen(0, '127.0.0.1', r));
    function get(trust) {
      return new Promise((resolveResponse, reject) => {
        const req = httpsRequest({ hostname: '127.0.0.1', port: servers.server.address().port, path: '/health', headers: { host: new URL(config.origin).host }, ...(trust ? { ca } : {}), checkServerIdentity: (_, peer) => checkServerIdentity(config.address, peer) }, res => { res.resume(); res.on('end', () => resolveResponse(res.statusCode)); }); req.on('error', reject); req.end();
      });
    }
    assert.equal(await get(true), 403, 'loopback peer is outside the configured LAN; TLS itself was validated');
    await assert.rejects(get(false), /certificate|issuer|self.signed/i);
  });
});
