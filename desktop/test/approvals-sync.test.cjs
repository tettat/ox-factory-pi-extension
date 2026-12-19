'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openBusiness } = require('../src/service/business.cjs');

test('links.open local URL exposes pending approval on connector surface and accepts remote allow/deny idempotently', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-approvals-sync-'));
  const pushedApprovals = [];
  const uiCommands = [];
  let host;
  try {
    host = openBusiness(dir, {
      isolated: true,
      changed: (ev) => {
        if (ev.type === 'ui.command') {
          uiCommands.push(ev);
          setImmediate(() => host.dispatch('workspace.reply', { requestId: ev.requestId, ok: true }).catch(() => {}));
        }
      },
      onApprovalsChanged: (list) => pushedApprovals.push(list)
    });
    await host.dispatch('workspace.publish', { activeTabId: 'workbench', tabs: [{ id: 'workbench', kind: 'workbench', title: '工作台' }] });

    // 1. Agent calls links.open for loopback URL -> pending approval published
    const openPromise = host.dispatch('agent.tools.call', {
      name: 'links.open',
      input: { target: 'http://127.0.0.1:4180' }
    });
    await new Promise((r) => setTimeout(r, 20));

    const { approvals } = await host.dispatch('approvals.list', {});
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].name, 'links.open');
    assert.equal(approvals[0].detail, 'http://127.0.0.1:4180/');
    assert.match(approvals[0].label, /本机或局域网/);
    assert.ok(pushedApprovals.some((a) => a.length === 1 && a[0].requestId === approvals[0].requestId));

    // 2. Remote phone approves -> resolves links.open and opens browser tab
    const reply1 = await host.dispatch('approvals.reply', { requestId: approvals[0].requestId, ok: true });
    assert.equal(reply1.resolved, true);
    const openRes = await openPromise;
    assert.deepEqual(openRes, { opened: 'browser' });
    assert.equal(uiCommands.length, 1);
    assert.equal(uiCommands[0].input.url, 'http://127.0.0.1:4180/');

    // 3. Stale second reply (e.g. desktop dialog clicked later) is an idempotent no-op
    const reply2 = await host.dispatch('approvals.reply', { requestId: approvals[0].requestId, ok: false });
    assert.equal(reply2.resolved, false);
    assert.deepEqual((await host.dispatch('approvals.list', {})).approvals, []);

    // 4. Remote phone denies -> rejects links.open cleanly with denied
    const denyPromise = host.dispatch('agent.tools.call', {
      name: 'links.open',
      input: { target: 'http://127.0.0.1:8788' }
    });
    await new Promise((r) => setTimeout(r, 20));
    const list2 = (await host.dispatch('approvals.list', {})).approvals;
    assert.equal(list2.length, 1);
    const denyReply = await host.dispatch('approvals.reply', { requestId: list2[0].requestId, ok: false });
    assert.equal(denyReply.resolved, true);
    await assert.rejects(denyPromise, (err) => err?.code === 'denied');
    assert.deepEqual((await host.dispatch('approvals.list', {})).approvals, []);
  } finally {
    try { host?.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
