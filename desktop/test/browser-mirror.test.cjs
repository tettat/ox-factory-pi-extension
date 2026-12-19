'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { DebuggerMux } = require('../src/workspace/debugger-mux.cjs');
const { BrowserMirror, MAX_WIRE_BYTES, isSensitiveFieldDescriptor, computeMirrorDiff, shouldUseNarrowFullPage } = require('../src/workspace/browser-mirror.cjs');
const { BrowserAgent, isAllowedGuestCdpMethod } = require('../src/workspace/browser-agent.cjs');
const { interactiveUrl } = require('../src/workspace/browser.cjs');
const { openBusiness } = require('../src/service/business.cjs');
const { fail } = require('../src/core/errors.cjs');
const channel = require('../src/service/channel.cjs');
const { createConnectorMirrorBridge, toProtocolError } = require('../scripts/connector-mirror-bridge.cjs');

function makeFakeWc(url = 'http://127.0.0.1:8080/', handlers = {}) {
  const dbg = new EventEmitter();
  dbg.attached = false;
  dbg.detachCount = 0;
  dbg.commands = [];
  dbg.isAttached = () => dbg.attached;
  dbg.attach = () => { dbg.attached = true; };
  dbg.detach = () => {
    if (dbg.attached) {
      dbg.attached = false;
      dbg.detachCount++;
      dbg.emit('detach', {}, 'detached');
    }
  };
  dbg.sendCommand = async (method, params) => {
    dbg.commands.push({ method, params });
    if (typeof handlers[method] === 'function') return await handlers[method](params);
    return {};
  };
  return {
    _url: url,
    _title: '测试页',
    _destroyed: false,
    focused: 0,
    isDestroyed() { return this._destroyed; },
    getURL() { return this._url; },
    getTitle() { return this._title; },
    focus() { this.focused++; },
    debugger: dbg
  };
}

test('isSensitiveFieldDescriptor catches password, OTP, and Chinese verification codes', () => {
  assert.equal(isSensitiveFieldDescriptor({ type: 'password' }), true);
  assert.equal(isSensitiveFieldDescriptor({ autocomplete: 'one-time-code' }), true);
  assert.equal(isSensitiveFieldDescriptor({ label: '短信验证码' }), true);
  assert.equal(isSensitiveFieldDescriptor({ placeholder: '请输入密码' }), true);
  assert.equal(isSensitiveFieldDescriptor({ name: 'captcha_input' }), true);
  assert.equal(isSensitiveFieldDescriptor({ name: 'search_query', label: '搜索词' }), false);
});

test('BrowserMirror handles mirrorList, mirrorOpen, delta/unchanged sync, BUSY second peer, STALE_PAGE_EPOCH, narrow emulation restore, and 580KB cap', async () => {
  const mux = new DebuggerMux();
  const dirtyEvents = [];
  const mirror = new BrowserMirror({ mux, interactiveUrl, onDirty: e => dirtyEvents.push(e) });
  const targetUuid = randomUUID();
  const tabId = 'browser:' + targetUuid;

  let pageState = {
    title: '语义表单',
    url: 'http://127.0.0.1:8080/',
    viewport: { width: 1024, height: 768, scrollX: 0, scrollY: 0 },
    stats: { viewportArea: 1024 * 768, rasterArea: 0, textChars: 120, controlCount: 3 },
    items: [
      { ref: 'h1', kind: 'heading', text: '测试标题', rect: { x: 10, y: 10, width: 200, height: 30 } },
      { ref: 'c1', kind: 'input', text: '搜索: 蓝莓', sensitive: false, rect: { x: 10, y: 60, width: 200, height: 30 } },
      { ref: 'c2', kind: 'input', text: '密码 (已隐藏)', sensitive: true, rect: { x: 10, y: 100, width: 200, height: 30 } },
      { ref: 'b1', kind: 'button', text: '提交', rect: { x: 10, y: 140, width: 80, height: 32 } }
    ]
  };
  let emulationCalls = [];
  const wc = makeFakeWc('http://127.0.0.1:8080/', {
    'Runtime.evaluate': (params) => {
      const expr = String(params?.expression || '');
      if (expr.includes('ox.mirror.observer')) return { result: { value: { installed: true } } };
      if (expr.includes('scrollIntoView')) return { result: { value: { ok: true, x: 50, y: 156, isSelect: false } } };
      return { result: { value: pageState } };
    },
    'Emulation.setDeviceMetricsOverride': (p) => { emulationCalls.push(['set', p]); return {}; },
    'Emulation.clearDeviceMetricsOverride': () => { emulationCalls.push(['clear']); return {}; },
    'Page.captureScreenshot': () => ({ data: Buffer.alloc(1200, 0x41).toString('base64') })
  });
  const browsers = {
    win: { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false },
    visible: tabId,
    tabs: new Map([[tabId, { webContents: wc, getBounds: () => ({ x: 0, y: 40, width: 1024, height: 768 }) }]]),
    send: () => {}
  };
  const trustedA = { peer: 'peer_A', principal: 'owner_1', role: 'owner' };
  const trustedB = { peer: 'peer_B', principal: 'owner_2', role: 'owner' };

  // 1. mirrorList returns UUID without browser: prefix
  const list = await mirror.call(browsers, { trusted: trustedA, request: { type: 'request', id: 'r1', action: 'mirrorList' } });
  assert.equal(list.tabs.length, 1);
  assert.equal(list.tabs[0].target, targetUuid);
  assert.equal(list.tabs[0].origin, 'http://127.0.0.1:8080');

  // 2. mirrorOpen returns full state
  const openRes = await mirror.call(browsers, {
    trusted: trustedA,
    request: { type: 'request', id: 'r2', action: 'mirrorOpen', target: targetUuid, view: 'v1', width: 390, height: 844 },
    connectorId: 'conn1'
  });
  assert.equal(openRes.kind, 'full');
  assert.equal(openRes.rev, 1);
  assert.equal(openRes.nodes.length, 4);
  assert.equal(emulationCalls.length, 0, 'semantic page must not emulate narrow viewport');

  // 3. Second live peer gets mirrorBusy (BROWSER_BUSY), does not steal peerA's session
  await assert.rejects(
    () => mirror.call(browsers, {
      trusted: trustedB,
      request: { type: 'request', id: 'r3', action: 'mirrorOpen', target: targetUuid, view: 'v2', width: 390, height: 844 },
      connectorId: 'conn2'
    }),
    e => e.code === 'mirrorBusy'
  );
  assert.equal(mirror.active.peer, 'peer_A');

  // 4. Static page mirrorSync returns unchanged
  const sync1 = await mirror.call(browsers, {
    trusted: trustedA,
    request: { type: 'request', id: 'r4', action: 'mirrorSync', target: targetUuid, view: 'v1', epoch: openRes.epoch, rev: openRes.rev }
  });
  assert.equal(sync1.kind, 'unchanged');
  assert.equal(sync1.rev, 1);

  // 5. Mutated page returns delta
  pageState = {
    ...pageState,
    items: [
      pageState.items[0],
      { ref: 'c1', kind: 'input', text: '搜索: 草莓', sensitive: false, rect: { x: 10, y: 60, width: 200, height: 30 } },
      pageState.items[2],
      pageState.items[3]
    ]
  };
  const sync2 = await mirror.call(browsers, {
    trusted: trustedA,
    request: { type: 'request', id: 'r5', action: 'mirrorSync', target: targetUuid, view: 'v1', epoch: openRes.epoch, rev: 1 }
  });
  assert.equal(sync2.kind, 'delta');
  assert.equal(sync2.base, 1);
  assert.equal(sync2.rev, 2);
  assert.equal(sync2.nodes.length, 1);
  assert.equal(sync2.nodes[0].ref, 'c1');

  // 6. Stale rev or epoch on mirrorAct fails with mirrorStaleEpoch (STALE_PAGE_EPOCH)
  await assert.rejects(
    () => mirror.call(browsers, {
      trusted: trustedA,
      request: { type: 'request', id: 'r6', action: 'mirrorAct', target: targetUuid, view: 'v1', epoch: openRes.epoch, rev: 1, ref: 'b1', op: 'click' }
    }),
    e => e.code === 'mirrorStaleEpoch'
  );

  // 7. Valid click succeeds
  const actRes = await mirror.call(browsers, {
    trusted: trustedA,
    request: { type: 'request', id: 'r7', action: 'mirrorAct', target: targetUuid, view: 'v1', epoch: openRes.epoch, rev: 2, ref: 'b1', op: 'click' }
  });
  assert.equal(actRes.accepted, true);

  // 8. Switch to full-page canvas triggers narrow emulation with DPR=1 and single raster node
  pageState = {
    title: '全画布页',
    url: 'http://127.0.0.1:8080/',
    viewport: { width: 1024, height: 768, scrollX: 0, scrollY: 0 },
    stats: { viewportArea: 1024 * 768, rasterArea: 900 * 700, textChars: 0, controlCount: 0 },
    items: [{ ref: 'r1', kind: 'raster', rect: { x: 0, y: 0, width: 900, height: 700 }, sig: 'abc' }]
  };
  const sync3 = await mirror.call(browsers, {
    trusted: trustedA,
    request: { type: 'request', id: 'r8', action: 'mirrorSync', target: targetUuid, view: 'v1', epoch: openRes.epoch, rev: 2 }
  });
  assert.equal(emulationCalls.length, 1);
  assert.deepEqual(emulationCalls[0], ['set', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }]);
  assert.equal(sync3.nodes.length, 1);
  assert.equal(sync3.nodes[0].kind, 'raster');
  assert.equal(sync3.nodes[0].ref, 'full');
  assert.ok(Buffer.byteLength(JSON.stringify(sync3), 'utf8') <= MAX_WIRE_BYTES);

  // 9. mirrorClose restores emulation cleanly
  const closeRes = await mirror.call(browsers, {
    trusted: trustedA,
    request: { type: 'request', id: 'r9', action: 'mirrorClose', target: targetUuid, view: 'v1' }
  });
  assert.equal(closeRes.closed, true);
  assert.deepEqual(emulationCalls[1], ['clear']);
  assert.equal(mirror.active, null);
});

test('Employee CDP send/subscribe/poll/unsubscribe works on authorized guest, receives mirror telemetry, and blocks cross-target escape', async () => {
  const mux = new DebuggerMux();
  const pushed = [];
  const agent = new BrowserAgent({ interactiveUrl, mux, onCdpEvent: e => pushed.push(e) });
  const tabId = 'browser:' + randomUUID();
  const wc = makeFakeWc('http://127.0.0.1:8080/', {
    'Performance.getMetrics': () => ({ metrics: [{ name: 'Frames', value: 42 }] }),
    'Page.enable': () => ({}),
    'Performance.enable': () => ({})
  });
  const mirror = new BrowserMirror({ mux, interactiveUrl });
  const browsers = {
    win: { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false },
    visible: tabId,
    tabs: new Map([[tabId, { webContents: wc, getBounds: () => ({ x: 0, y: 40, width: 800, height: 600 }) }]]),
    mirror,
    send: () => {}
  };

  // Ungranted tab rejected
  await assert.rejects(() => agent.cdpSend(browsers, { id: tabId, method: 'Performance.getMetrics' }), e => e.code === 'browserNotGranted');

  // Grant tab
  agent.grant(tabId, wc);

  // Cross-target / browser-wide escapes rejected; guest-scoped methods allowed
  assert.equal(isAllowedGuestCdpMethod('Browser.close'), false);
  assert.equal(isAllowedGuestCdpMethod('Target.createTarget'), false);
  assert.equal(isAllowedGuestCdpMethod('Performance.getMetrics'), true);
  assert.equal(isAllowedGuestCdpMethod('LayerTree.enable'), true);
  assert.equal(isAllowedGuestCdpMethod('Network.enable'), true);
  await assert.rejects(() => agent.cdpSend(browsers, { id: tabId, method: 'Browser.getVersion' }), e => e.code === 'browserCdpDenied');

  // Real CDP send returns result + timing + bytes
  const sendRes = await agent.cdpSend(browsers, { id: tabId, method: 'Performance.getMetrics' });
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.result.metrics[0].value, 42);
  assert.ok(Number.isFinite(sendRes.durationMs) && sendRes.bytes > 0);

  // Subscribe to both raw CDP events (testing both DOM.* and Page. filter forms) and ox.browser.* telemetry
  const sub = await agent.cdpSubscribe(browsers, { id: tabId, domains: ['Page', 'Performance'], events: ['Page.', 'DOM.*', 'ox.browser.*'] });
  assert.ok(sub.subscriptionId);
  assert.deepEqual(sub.enabledDomains, ['Page', 'Performance']);

  // Emit raw CDP events + mirror render telemetry
  wc.debugger.emit('message', {}, 'Page.frameNavigated', { frame: { id: 'main', url: 'http://127.0.0.1:8080/' } });
  wc.debugger.emit('message', {}, 'DOM.documentUpdated', {});
  mux.emitTelemetry(tabId, 'ox.browser.mirrorRender', { mode: 'semantic', totalMs: 12, payloadBytes: 1234 });

  const polled = await agent.cdpPoll(browsers, { id: tabId, subscriptionId: sub.subscriptionId, afterSeq: 0 });
  assert.equal(polled.events.length, 3);
  assert.equal(polled.events[0].method, 'Page.frameNavigated');
  assert.equal(polled.events[1].method, 'DOM.documentUpdated');
  assert.equal(polled.events[2].method, 'ox.browser.mirrorRender');
  assert.equal(polled.events[2].params.payloadBytes, 1234);
  assert.equal(pushed.length, 3);

  // Unsubscribe cleans up cleanly
  const unsub = await agent.cdpUnsubscribe(browsers, { id: tabId, subscriptionId: sub.subscriptionId });
  assert.equal(unsub.unsubscribed, true);
  await assert.rejects(() => agent.cdpPoll(browsers, { id: tabId, subscriptionId: sub.subscriptionId }), e => e.code === 'browserCdpNotFound');
});

test('Dedicated connector IPC pipe authenticates via DPAPI vault, forwards mirrorDirty, and isolates from agent pipe', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-connector-pipe-'));
  // Simple symmetric mock vault for cross-platform unit testing
  const fakeVault = {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from('enc:' + s, 'utf8'),
    decryptString: b => {
      const str = b.toString('utf8');
      if (!str.startsWith('enc:')) throw new Error('bad');
      return str.slice(4);
    }
  };
  let disconnectedClient = null;
  const key = channel.keyFor(tmp, fakeVault, 'connector', true);
  const pipeFile = channel.address(tmp, key);
  const server = await channel.listen({
    file: pipeFile,
    key,
    handle: async (method, input, ctx) => {
      if (method === 'mirror.call') {
        if (input.request.action === 'mirrorList') return { tabs: [{ target: 'abc', title: 'T', origin: 'https://example.com' }] };
        if (input.request.action === 'mirrorOpen') fail('mirrorBusy');
      }
      if (method === 'mirror.release') return { released: true, connectorId: ctx.clientId };
      fail('denied');
    },
    onClientClose: cid => { disconnectedClient = cid; }
  });
  const bridge = createConnectorMirrorBridge({ profileDir: tmp, vault: fakeVault, reconnectMs: 200 });
  const receivedDirty = [];
  const unsub = bridge.subscribe(ev => receivedDirty.push(ev));
  try {
    const res = await bridge.call({ peer: 'p1', principal: 'u1', role: 'owner' }, { type: 'request', id: '1', action: 'mirrorList' });
    assert.equal(res.tabs[0].target, 'abc');

    // Error code maps to exact uppercase protocol code BROWSER_BUSY
    await assert.rejects(
      () => bridge.call({ peer: 'p2', principal: 'u2', role: 'owner' }, { type: 'request', id: '2', action: 'mirrorOpen', target: 'abc', view: 'v1', width: 390, height: 844 }),
      e => e.message === 'BROWSER_BUSY'
    );

    // Server mirrorDirty push reaches subscribe(handler)
    server.notify({ type: 'mirrorDirty', peer: 'p1', view: 'v1' });
    await new Promise(r => setTimeout(r, 60));
    assert.deepEqual(receivedDirty, [{ peer: 'p1', view: 'v1' }]);

    unsub();
    bridge.close();
    await new Promise(r => setTimeout(r, 80));
    assert.ok(disconnectedClient, 'closing connector bridge must trigger server onClientClose');
  } finally {
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Registry exposes browser.cdp.* tools and keeps mirror.* strictly off employee tool surface', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-cdp-reg-'));
  const biz = openBusiness(dir, { isolated: true });
  try {
    const cat = await biz.dispatch('tools.list', {});
    const names = cat.tools.map(t => t.name);
    for (const tool of ['browser.cdp.send', 'browser.cdp.subscribe', 'browser.cdp.poll', 'browser.cdp.unsubscribe']) {
      assert.ok(names.includes(tool), 'missing ' + tool);
    }
    assert.ok(!names.some(n => n.startsWith('mirror.')), 'mirror.* must never appear in employee tools catalog');
    await assert.rejects(() => biz.dispatch('agent.tools.call', { name: 'mirror.call', input: {} }), e => e.code === 'unsupported');
    await assert.rejects(() => biz.dispatch('agent.tools.call', { name: 'browser.cdp.send', input: { id: 'browser:' + randomUUID(), method: 'bad method' } }), e => e.code === 'invalid');
  } finally {
    biz.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Regression: A->B->A revision consistency, offscreen static images zero fake delta, DebuggerMux detach no duplicate listeners, revokeAll restores emulation', async () => {
  const mux = new DebuggerMux();
  const targetUuid = randomUUID();
  const tabId = 'browser:' + targetUuid;
  let stateLabel = 'A';
  let offscreenImages = Array.from({ length: 25 }, (_, i) => ({
    ref: 'i' + (i + 1), kind: 'image', text: 'img' + i, rect: { x: 0, y: 2000 + i * 100, width: 100, height: 80 }, sig: 's' + i
  }));
  let failEnableOnce = true;
  const wc = makeFakeWc('http://127.0.0.1:8080/', {
    'Runtime.evaluate': (p) => {
      if (String(p?.expression || '').includes('ox.mirror.observer')) return { result: { value: { installed: true } } };
      return {
        result: {
          value: {
            title: 'T', url: 'http://127.0.0.1:8080/',
            viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0 },
            stats: { viewportArea: 480000, rasterArea: 0, textChars: 20, controlCount: 1 },
            items: [{ ref: 't1', kind: 'text', text: stateLabel, rect: { x: 10, y: 10, width: 100, height: 20 } }, ...offscreenImages]
          }
        }
      };
    },
    'Fake.enable': () => {
      if (failEnableOnce) { failEnableOnce = false; throw new Error('enable_failed'); }
      return {};
    }
  });

  // P1-4: failed enableDomain rolls back; external detach cleans listener so re-attach fires once
  await assert.rejects(() => mux.enableDomain(wc, 'o1', 'Fake'));
  await mux.enableDomain(wc, 'o2', 'Fake'); // must actually call Fake.enable again and succeed
  let hits = 0;
  mux.onMessage(wc, 'l1', () => hits++);
  wc.debugger.emit('detach', {}, 'target_closed'); // external detach
  mux.onMessage(wc, 'l1', () => hits++);
  wc.debugger.emit('message', {}, 'Page.loadEventFired', {});
  assert.equal(hits, 1, 'external detach must not leave duplicate message listeners');
  await mux.release(wc, 'o1');
  await mux.release(wc, 'o2');
  await mux.release(wc, 'l1');

  // P1-5 & P1-7: offscreen static images emit zero fake delta; A->B->A advances rev to 3
  const mirror = new BrowserMirror({ mux, interactiveUrl });
  const browsers = {
    win: { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false },
    visible: tabId,
    tabs: new Map([[tabId, { webContents: wc, getBounds: () => ({ x: 0, y: 40, width: 800, height: 600 }) }]]),
    send: () => {}
  };
  const trusted = { peer: 'p1', principal: 'u1', role: 'owner' };
  const r1 = await mirror.call(browsers, { trusted, request: { type: 'request', id: '1', action: 'mirrorOpen', target: targetUuid, view: 'v1', width: 390, height: 844 }, connectorId: 'c1' });
  assert.equal(r1.rev, 1);
  // Second sync with 25 static offscreen images MUST be unchanged
  const r1Same = await mirror.call(browsers, { trusted, request: { type: 'request', id: '2', action: 'mirrorSync', target: targetUuid, view: 'v1', epoch: r1.epoch, rev: 1 }, connectorId: 'c1' });
  assert.equal(r1Same.kind, 'unchanged');

  // A -> B (rev 2) -> A (rev 3): syncing from baseRev=1 must NOT lie unchanged@2
  stateLabel = 'B';
  const r2 = await mirror.call(browsers, { trusted, request: { type: 'request', id: '3', action: 'mirrorSync', target: targetUuid, view: 'v1', epoch: r1.epoch, rev: 1 }, connectorId: 'c1' });
  assert.equal(r2.rev, 2);
  stateLabel = 'A';
  const r3 = await mirror.call(browsers, { trusted, request: { type: 'request', id: '4', action: 'mirrorSync', target: targetUuid, view: 'v1', epoch: r1.epoch, rev: 1 }, connectorId: 'c1' });
  assert.equal(r3.rev, 3, 'A->B->A must advance head rev to 3, never return unchanged@2');
  assert.equal(r3.kind, 'delta');

  // P0-5: revokeAll releases cleanly on core disconnect
  const revRes = await mirror.revokeAll(browsers, 'core_disconnected');
  assert.equal(revRes.released, true);
  assert.equal(mirror.active, null);
});
