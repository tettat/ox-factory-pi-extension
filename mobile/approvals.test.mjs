import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMobileHub, initialState } from './hub.mjs';
import { createConnector } from './connector.mjs';
import { createFactoryAdapter } from './factory-adapter.mjs';
import { writeJson } from './store.mjs';
import { token } from './protocol.mjs';

test('desktop approval syncs through Hub snapshot and owner reply resolves on desktop bridge', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ox-mobile-approvals-'));
  const workersDir = join(dir, 'workers');
  mkdirSync(workersDir, { recursive: true });
  const stateFile = join(dir, 'hub.json');
  const connectorState = join(dir, 'connector');
  mkdirSync(connectorState, { recursive: true });

  const principalId = 'owner_00000001';
  const deviceId = 'device_0000001';
  const deviceSecret = token();
  const pairingCode = token();

  let server;
  try {
    writeJson(stateFile, initialState({ principalId, deviceId, deviceName: 'TestPC', deviceSecret, pairingCode }));
    const hub = createMobileHub({ stateFile, origin: 'http://127.0.0.1:0', allowInsecureLoopback: true });
    await new Promise(resolve => { server = hub.server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address();
    const origin = `http://127.0.0.1:${port}`;
    // Recreate hub bound to exact port origin
    await new Promise(resolve => server.close(resolve));
    const hub2 = createMobileHub({ stateFile, origin, allowInsecureLoopback: true });
    await new Promise(resolve => { server = hub2.server.listen(port, '127.0.0.1', resolve); });

    const reqId = '11111111-2222-4333-8444-555555555555';
    let pending = [{
      requestId: reqId,
      name: 'links.open',
      label: '允许打开本机或局域网页面？',
      detail: 'http://127.0.0.1:4180/',
      capabilities: ['仅此次打开'],
      createdAt: Date.now(),
      expiresAt: Date.now() + 90000
    }];
    const replies = [];
    const subs = new Set();
    const desktopBridge = {
      listApprovals: async () => pending,
      replyApproval: async (requestId, ok) => {
        replies.push({ requestId, ok });
        const had = pending.some(a => a.requestId === requestId);
        pending = pending.filter(a => a.requestId !== requestId);
        for (const fn of subs) fn(pending);
        return { resolved: had, requestId, ok };
      },
      subscribeApprovals: fn => { subs.add(fn); return () => subs.delete(fn); }
    };

    const adapter = createFactoryAdapter({
      workersDir,
      stateDir: connectorState,
      hub: origin,
      allowInsecureLoopback: true,
      grants: { [principalId]: { role: 'owner', actor: '用户' } },
      registry: async () => [{ id: 'w1', name: '金策', role: 'programmer', status: 'idle', backend: 'codex' }],
      desktopBridge
    });
    const connector = createConnector({ hub: origin, credential: deviceSecret, stateDir: connectorState, adapter, allowInsecureLoopback: true });

    // 1. Connector sync publishes desktopApprovals
    await connector.cycle({ forceSnapshot: true });

    // 2. Phone logs in and reads /api/state -> sees pending approval
    const loginRes = await fetch(origin + '/api/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ code: pairingCode, name: 'TestPhone' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];
    const me = await (await fetch(origin + '/api/me', { headers: { cookie } })).json();
    const state1 = await (await fetch(origin + '/api/state', { headers: { cookie } })).json();
    const dev1 = state1.devices.find(d => d.id === deviceId);
    assert.equal(dev1.snapshot.desktopApprovals.length, 1);
    assert.equal(dev1.snapshot.desktopApprovals[0].requestId, reqId);
    assert.equal(dev1.snapshot.desktopApprovals[0].detail, 'http://127.0.0.1:4180/');
    assert.ok(dev1.snapshot.capabilities.includes('desktop-approvals-v1'));

    // 3. Phone sends desktop.approval.reply (allow: true)
    const cmdId = 'cmd_approval_0001';
    const cmdRes = await fetch(origin + '/api/commands', {
      method: 'POST',
      headers: { origin, cookie, 'x-ox-csrf': me.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({
        id: cmdId,
        deviceId,
        action: 'desktop.approval.reply',
        body: { requestId: reqId, allow: true },
        createdAt: Date.now()
      })
    });
    assert.equal(cmdRes.status, 202);

    // 4. Connector runs cycle -> executes reply -> publishes updated empty approvals
    await connector.cycle();
    await connector.cycle({ forceSnapshot: true });
    assert.deepEqual(replies, [{ requestId: reqId, ok: true }]);

    const receipt = await (await fetch(origin + '/api/commands/' + cmdId, { headers: { cookie } })).json();
    assert.equal(receipt.command.state, 'done');
    assert.deepEqual(receipt.command.result, { ok: true, data: { resolved: true, requestId: reqId, allow: true } });

    const state2 = await (await fetch(origin + '/api/state', { headers: { cookie } })).json();
    assert.deepEqual(state2.devices.find(d => d.id === deviceId).snapshot.desktopApprovals, []);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('connector degrades gracefully when syncing desktopApprovals against an older Hub', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ox-mobile-legacy-hub-'));
  const seenSnapshots = [];
  try {
    const adapter = {
      snapshot: async () => ({
        protocolVersion: 1,
        observedAt: new Date().toISOString(),
        reachable: true,
        workers: [],
        jobs: [],
        tasks: [],
        requests: [],
        grants: {},
        capabilities: ['usage.read', 'desktop-approvals-v1'],
        desktopApprovals: []
      }),
      execute: async () => ({})
    };
    const connector = createConnector({
      hub: 'http://127.0.0.1:19999',
      credential: 'a'.repeat(43),
      stateDir: dir,
      adapter,
      allowInsecureLoopback: true,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        seenSnapshots.push(body.snapshot);
        if (body.snapshot && 'desktopApprovals' in body.snapshot) {
          return new Response(JSON.stringify({ error: 'UNKNOWN_FIELD' }), { status: 400, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({ version: 1, acknowledgements: [], commands: [], nextPollMs: 1000 }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
    });
    const resp = await connector.cycle({ forceSnapshot: true });
    assert.equal(resp.version, 1);
    assert.equal(seenSnapshots.length, 2);
    assert.equal('desktopApprovals' in seenSnapshots[0], true);
    assert.equal('desktopApprovals' in seenSnapshots[1], false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
