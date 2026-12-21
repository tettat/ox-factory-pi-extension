'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const fmt = require('../renderer/format.js');
const { createDeskController } = require('../renderer/state.js');

const ok = value => ({ ok: true, value });

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    dump: () => Object.fromEntries(map.entries())
  };
}

function makeEmployeeUnreadBridge({
  sources = {
    'src-a': {
      label: '主工厂 A',
      employees: [
        { id: 'emp-a', title: '豹拉', providerId: 'codex', updatedAt: 1700000010000, humanUnreadCount: 0, lastUnreadAt: null },
        { id: 'emp-b', title: '豹冲', providerId: 'agy', updatedAt: 1700000008000, humanUnreadCount: 0, lastUnreadAt: null },
        { id: 'emp-c', title: '阿牛', providerId: 'claude', updatedAt: 1700000005000, humanUnreadCount: 0, lastUnreadAt: null }
      ]
    },
    'src-b': {
      label: '分工厂 B',
      employees: [
        { id: 'emp-a', title: '分厂豹拉', providerId: 'codex', updatedAt: 1700000010000, humanUnreadCount: 0, lastUnreadAt: null }
      ]
    }
  },
  initialSourceId = 'src-a',
  restoredLayout = null
} = {}) {
  let activeSourceId = initialSourceId;
  const sourceOrder = Object.keys(sources);
  const calls = {
    markRead: [],
    refreshUnread: 0,
    talk: 0,
    get: []
  };
  let toolEventCb = null;

  const cloneItems = sid => sources[sid].employees.map(e => ({ ...e, sourceId: sid, sourceLabel: sources[sid].label }));

  const bridge = {
    version: 1,
    providers: {
      list: async () => ok([{ id: 'codex', name: 'Codex', found: true, adapter: 'chat', ok: true }]),
      check: async () => ok({ ok: true })
    },
    sessions: {
      list: async () => ok({ items: [] }),
      get: async () => ok({ session: null, turns: [] }),
      create: async () => ok({ id: 's-1', providerId: 'codex', title: '会话', updatedAt: Date.now() }),
      send: async () => ok({}),
      onChange: () => () => {}
    },
    tools: {
      list: async () => ok({ tools: [] }),
      call: async () => ok({}),
      onEvent: cb => {
        toolEventCb = cb;
        return () => { toolEventCb = null; };
      }
    },
    workspace: {
      restoreLayout: async () => ok(restoredLayout),
      rememberLayout: () => {},
      flushLayout: () => {}
    },
    library: {
      list: async () => ok({
        items: cloneItems(activeSourceId),
        source: { connected: true, id: activeSourceId, label: sources[activeSourceId].label }
      }),
      get: async ({ id }) => {
        calls.get.push({ sourceId: activeSourceId, id });
        const found = sources[activeSourceId].employees.find(e => e.id === id) || sources[activeSourceId].employees[0];
        return ok({
          session: { ...found, sourceId: activeSourceId, sourceLabel: sources[activeSourceId].label },
          messages: [{ id: 'm1', role: 'assistant', text: '收到', createdAt: 1700000001000 }]
        });
      },
      status: async () => ok({ online: true, canSend: true, backend: 'codex' }),
      talk: async () => {
        calls.talk++;
        return ok({});
      },
      refreshUnread: async () => {
        calls.refreshUnread++;
        return ok({ items: cloneItems(activeSourceId) });
      },
      markRead: async payload => {
        calls.markRead.push(payload);
        const emp = sources[payload.sourceId]?.employees.find(e => e.id === payload.id);
        if (emp) {
          emp.humanUnreadCount = 0;
          emp.lastUnreadAt = null;
        }
        return ok({ marked: true });
      },
      chooseSource: async () => {
        const nextIdx = (sourceOrder.indexOf(activeSourceId) + 1) % sourceOrder.length;
        activeSourceId = sourceOrder[nextIdx];
        return ok({ changed: true, source: { connected: true, id: activeSourceId, label: sources[activeSourceId].label } });
      }
    }
  };

  return {
    bridge,
    calls,
    sources,
    getActiveSourceId: () => activeSourceId,
    emitDirectoryChanged: (sid, items) => toolEventCb && toolEventCb({ type: 'library.directoryChanged', sourceId: sid, items })
  };
}

test('format helpers compute max(real, manual ? 1 : 0) and sanitize persisted manual unread map', () => {
  assert.equal(fmt.computeEffectiveUnreadCount(0, false), 0);
  assert.equal(fmt.computeEffectiveUnreadCount(0, true), 1);
  assert.equal(fmt.computeEffectiveUnreadCount(1, true), 1);
  assert.equal(fmt.computeEffectiveUnreadCount(4, true), 4);
  assert.equal(fmt.computeEffectiveUnreadCount(-5, true), 1);
  assert.equal(fmt.computeEffectiveUnreadCount(null, true), 1);

  assert.deepEqual(
    fmt.normalizeManualUnreadMap({
      v: 1,
      bySource: {
        ' src-a ': ['emp-1', 'emp-1', ' emp-2 ', ''],
        '': ['emp-3'],
        'src-empty': []
      }
    }),
    { 'src-a': ['emp-1', 'emp-2'] }
  );
  assert.deepEqual(fmt.normalizeManualUnreadMap('corrupt'), {});
});

test('markLibraryUnread shows 1, never accumulates, never mutates server state, and computes max(real, 1) with consistent summary and filter', async () => {
  const storage = makeMemoryStorage();
  const { bridge, calls, sources, emitDirectoryChanged } = makeEmployeeUnreadBridge();
  const ctrl = createDeskController({ bridge, storage, isVisible: () => true });
  try {
    await ctrl.init();
    // Let init's background refreshLibraryUnread settle before mutating mock data
    await ctrl.refreshLibraryUnread();

    // Mark emp-b unread twice -> stays 1, zero backend calls
    assert.equal(ctrl.markLibraryUnread('emp-b').ok, true);
    assert.equal(ctrl.markLibraryUnread('emp-b').ok, true);
    assert.equal(calls.markRead.length, 0);
    assert.equal(calls.talk, 0);

    let snap = ctrl.getSnapshot();
    const empB = snap.libraryItems.find(e => e.id === 'emp-b');
    assert.equal(empB.humanUnreadCount, 0, 'real unread count must remain untouched');
    assert.equal(empB.manualUnread, true);
    assert.equal(empB.effectiveUnreadCount, 1);
    assert.equal(snap.libraryTotalUnreadCount, 1);
    assert.equal(snap.libraryUnreadEmployeeCount, 1);

    // Filter unread-only shows only emp-b
    ctrl.setLibraryUnreadOnly(true);
    snap = ctrl.getSnapshot();
    assert.deepEqual(snap.libraryVisibleItems.map(x => x.id), ['emp-b']);

    // New real message arrives (humanUnreadCount = 1) -> effectiveUnreadCount stays 1 (NOT 2!)
    sources['src-a'].employees[1].humanUnreadCount = 1;
    sources['src-a'].employees[1].lastUnreadAt = 1700000020000;
    await ctrl.refreshLibraryUnread();
    snap = ctrl.getSnapshot();
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-b').humanUnreadCount, 1);
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-b').effectiveUnreadCount, 1);
    assert.equal(snap.libraryTotalUnreadCount, 1);

    // More real messages arrive (humanUnreadCount = 3) -> effectiveUnreadCount = max(3, 1) = 3 (NOT 4!)
    sources['src-a'].employees[1].humanUnreadCount = 3;
    sources['src-a'].employees[1].lastUnreadAt = 1700000030000;
    emitDirectoryChanged('src-a', [{ ...sources['src-a'].employees[1], sourceId: 'src-a' }]);
    await new Promise(resolve => setTimeout(resolve, 20));
    snap = ctrl.getSnapshot();
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-b').effectiveUnreadCount, 3);
    assert.equal(snap.libraryTotalUnreadCount, 3);
    assert.equal(snap.libraryUnreadEmployeeCount, 1);
  } finally {
    ctrl.destroy();
  }
});

test('marking the currently open employee as unread survives background refreshes and auto-markRead until explicitly reopened or marked read', async () => {
  let visible = true;
  const storage = makeMemoryStorage();
  const { bridge, calls, sources } = makeEmployeeUnreadBridge();
  const ctrl = createDeskController({ bridge, storage, isVisible: () => visible });
  try {
    await ctrl.init();
    // User accidentally clicks into emp-a
    await ctrl.selectLibrarySession('emp-a');
    assert.equal(ctrl.getSnapshot().activeLibraryId, 'emp-a');

    // User marks currently open emp-a as unread from sidebar without closing it
    ctrl.markLibraryUnread('emp-a');
    assert.equal(ctrl.getSnapshot().libraryItems.find(e => e.id === 'emp-a').effectiveUnreadCount, 1);

    // Background unread refresh, new real message, detail reload, and foreground visibility wakeup must NOT clear manual unread!
    sources['src-a'].employees[0].humanUnreadCount = 1;
    sources['src-a'].employees[0].lastUnreadAt = 1700000050000;
    await ctrl.refreshLibraryUnread();
    await ctrl.loadLibraryDetail({ silent: true });
    visible = false;
    ctrl.syncVisibleReceipts();
    visible = true;
    ctrl.syncVisibleReceipts();
    await new Promise(r => setTimeout(r, 20));

    let snap = ctrl.getSnapshot();
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-a').manualUnread, true);
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-a').effectiveUnreadCount, 1);
    assert.equal(calls.markRead.length, 0, 'auto-markRead must NOT fire while employee is manually marked unread');

    // Explicitly opening emp-a again clears manual unread and allows markRead to run
    await ctrl.selectLibrarySession('emp-a');
    snap = ctrl.getSnapshot();
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-a').manualUnread, false);
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-a').effectiveUnreadCount, 0);
    assert.equal(calls.markRead.length, 1);
  } finally {
    ctrl.destroy();
  }
});

test('manual unread persists across restart (even when layout restores active employee tab) and stays isolated per factory source', async () => {
  const storage = makeMemoryStorage();
  const h1 = makeEmployeeUnreadBridge();
  const ctrl1 = createDeskController({ bridge: h1.bridge, storage });
  try {
    await ctrl1.init();
    await ctrl1.selectLibrarySession('emp-a');
    ctrl1.markLibraryUnread('emp-a');
    ctrl1.markLibraryUnread('emp-b');

    // Switch to factory B (same employee id 'emp-a'!) -> must NOT see factory A's manual unread
    await ctrl1.chooseLibrarySource();
    assert.equal(h1.getActiveSourceId(), 'src-b');
    let snap = ctrl1.getSnapshot();
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-a').manualUnread, false);
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-a').effectiveUnreadCount, 0);
    assert.equal(snap.libraryTotalUnreadCount, 0);

    // Switch back to factory A -> factory A's reminders are still intact
    await ctrl1.chooseLibrarySource();
    assert.equal(h1.getActiveSourceId(), 'src-a');
    snap = ctrl1.getSnapshot();
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-a').manualUnread, true);
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-b').manualUnread, true);
    assert.equal(snap.libraryTotalUnreadCount, 2);
  } finally {
    ctrl1.destroy();
  }

  // Simulate app restart with layout restoring emp-a as active tab
  const h2 = makeEmployeeUnreadBridge({
    restoredLayout: {
      v: 1,
      activeTabId: 'library:emp-a',
      sidebarSection: 'library',
      tabs: [
        { id: 'workbench', kind: 'workbench', title: '工作台' },
        { id: 'library:emp-a', kind: 'library', libraryId: 'emp-a', title: '豹拉' }
      ],
      drafts: {}
    }
  });
  const ctrl2 = createDeskController({ bridge: h2.bridge, storage });
  try {
    await ctrl2.init();
    let snap = ctrl2.getSnapshot();
    assert.equal(snap.activeLibraryId, 'emp-a');
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-a').manualUnread, true, 'layout restore must NOT clear persisted manual unread');
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-b').manualUnread, true);
    assert.equal(snap.libraryTotalUnreadCount, 2);

    // Explicit markLibraryRead clears emp-b without touching server (realUnread = 0)
    await ctrl2.markLibraryRead('emp-b');
    assert.equal(h2.calls.markRead.length, 0);
    snap = ctrl2.getSnapshot();
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-b').manualUnread, false);
    assert.equal(snap.libraryItems.find(e => e.id === 'emp-b').effectiveUnreadCount, 0);
    assert.equal(snap.libraryTotalUnreadCount, 1);
  } finally {
    ctrl2.destroy();
  }
});
