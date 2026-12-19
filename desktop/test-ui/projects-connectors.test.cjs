'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fmt = require('../renderer/format.js');
const { createDeskController } = require('../renderer/state.js');

const rendererDir = path.resolve(__dirname, '../renderer');

function makeBridge({
  tools = [
    { name: 'projects.list' },
    { name: 'projects.get' },
    { name: 'projects.photos.edit' },
    { name: 'connectors.list' },
    { name: 'links.open' }
  ],
  toolsListImpl = null,
  toolsCallImpl = null,
  restoredLayout = null,
  libraryItems = [],
  librarySource = { id: 'src-a', connected: true, label: '工厂 A' },
  chooseSourceImpl = null,
  projectHomeAddImpl = null,
  branchImpl = null
} = {}) {
  const calls = [];
  let activeSource = librarySource;
  const bridge = {
    version: 1,
    providers: {
      list: async () => ({ ok: true, value: { items: [{ id: 'codex', name: 'Codex', found: true, kind: 'chat' }] } }),
      check: async () => ({ ok: true, value: {} })
    },
    sessions: {
      list: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      get: async () => ({ ok: true, value: { session: null, items: [], nextBefore: null } }),
      create: async () => ({ ok: true, value: {} }),
      send: async () => ({ ok: true, value: {} }),
      onChange: () => () => {}
    },
    projectHome: projectHomeAddImpl ? { add: projectHomeAddImpl } : undefined,
    library: {
      list: async () => ({
        ok: true,
        value: {
          source: activeSource,
          items: libraryItems,
          nextCursor: null
        }
      }),
      get: async ({ id }) => {
        const found = libraryItems.find(x => x.id === id) || null;
        return {
          ok: true,
          value: {
            session: found || { id, title: id, providerId: 'codex', updatedAt: Date.now() },
            items: [],
            nextBefore: null
          }
        };
      },
      chooseSource: chooseSourceImpl
        ? async () => {
          const res = await chooseSourceImpl();
          if (res && res.ok && res.value && !res.value.cancelled) activeSource = res.value;
          return res;
        }
        : undefined,
      branch: branchImpl || (async ({ id }) => ({
        ok: true,
        value: {
          id: 'sess-branch-' + id,
          title: '独立提问-' + id,
          providerId: 'codex',
          updatedAt: Date.now()
        }
      }))
    },
    workspace: {
      restoreLayout: async () => ({ ok: true, value: restoredLayout }),
      rememberLayout: async () => ({ ok: true, value: {} })
    },
    tools: {
      list: toolsListImpl || (async () => ({ ok: true, value: { tools } })),
      call: async (req) => {
        calls.push(req);
        if (toolsCallImpl) return toolsCallImpl(req);
        return { ok: true, value: {} };
      },
      onEvent: () => () => {}
    }
  };
  return { bridge, calls };
}

test('format helpers: hash routes, layout persistence, and status/setup normalizers', () => {
  assert.ok(fmt.LAYOUT_TAB_KINDS.includes('projects'));
  assert.ok(fmt.LAYOUT_TAB_KINDS.includes('connectors'));

  assert.deepEqual(fmt.parseHashRoute('#projects'), { kind: 'projects', id: '' });
  assert.deepEqual(fmt.parseHashRoute('#connectors'), { kind: 'connectors', id: '' });
  assert.equal(fmt.buildHashRoute({ kind: 'projects' }), '#projects');
  assert.equal(fmt.buildHashRoute({ kind: 'connectors' }), '#connectors');

  const restored = fmt.normalizePersistedLayout({
    v: 1,
    activeTabId: 'projects',
    tabs: [
      { id: 'workbench', kind: 'workbench' },
      { id: 'projects', kind: 'projects', title: '项目工作台' },
      { id: 'connectors', kind: 'connectors', title: '连接器' }
    ]
  });
  assert.equal(restored.tabs.length, 3);
  assert.deepEqual(restored.tabs.map(t => t.kind), ['workbench', 'projects', 'connectors']);
  assert.equal(restored.activeTabId, 'projects');

  assert.equal(fmt.projectStatusMeta('active').label, '进行中');
  assert.equal(fmt.projectStatusMeta('blocked').tone, 'warn');
  assert.equal(fmt.projectPriorityMeta('p0').tone, 'error');
  assert.equal(fmt.projectPriorityMeta(''), null);
  assert.equal(fmt.todoStatusMeta('done').done, true);
  assert.equal(fmt.todoStatusMeta('dropped').done, true);
  assert.equal(fmt.todoStatusMeta('dropped').label, '已放弃');
  assert.equal(fmt.todoStatusMeta('in_progress').tone, 'info');

  // Production 4 connector states: ready, needs-setup, disabled, draft
  assert.deepEqual(fmt.connectorStateMeta('ready'), { label: '可用', tone: 'ok', ready: true });
  assert.deepEqual(fmt.connectorStateMeta('needs-setup'), { label: '待配置', tone: 'warn', ready: false });
  assert.deepEqual(fmt.connectorStateMeta('disabled'), { label: '已停用', tone: 'muted', ready: false });
  assert.deepEqual(fmt.connectorStateMeta('draft'), { label: '草稿', tone: 'info', ready: false });
  assert.equal(fmt.connectorStateMeta('draft').label.includes('draft'), false);

  assert.deepEqual(fmt.normalizeConnectorSetup(null), []);
  assert.deepEqual(fmt.normalizeConnectorSetup('设置环境变量 FOO=1\n重启服务'), [
    { key: '', value: '设置环境变量 FOO=1' },
    { key: '', value: '重启服务' }
  ]);
  assert.deepEqual(fmt.normalizeConnectorSetup({ env: ['API_KEY'], configPath: '~/.ox/conn.json', empty: '' }), [
    { key: '环境变量', value: 'API_KEY' },
    { key: '配置文件', value: '~/.ox/conn.json' }
  ]);
});

test('projects workbench: loads list/detail, supports retry, no polling, and blocks cross-project race', async () => {
  let listAttempts = 0;
  let resolveA;
  let resolveB;
  const projectAList = {
    id: 'proj-a',
    name: '量化策略平台',
    summary: '回测与实盘监控',
    status: 'active',
    priority: 'p0',
    updatedAt: 1700000000000,
    memberCount: 2,
    openTodoCount: 1,
    documentCount: 2
  };
  const projectBList = {
    id: 'proj-b',
    name: '桌面客户端升级',
    summary: '原生项目工作台与连接器页',
    status: 'planning',
    priority: 'p1',
    updatedAt: 1700001000000,
    memberCount: 1,
    openTodoCount: 2,
    documentCount: 1
  };
  const detailA = {
    ...projectAList,
    links: [
      { label: '主文档', type: 'doc', primary: true, ref: 'docs/quant.md', target: 'F:/docs/quant.md' },
      { label: '线下评审纪要', type: 'note', primary: false, ref: '2026-12-01', target: null }
    ],
    members: [{ worker: '巴菲特', relation: '负责', note: '核心策略研发' }],
    responsibilities: [{ worker: '巴菲特', relation: '策略', scope: '因子回测与风控' }],
    todos: [{ id: 't1', title: '完成 #B016 验证', status: 'in_progress', owner: '巴菲特' }],
    progress: [{ id: 'p1', summary: '已完成首轮回归。', worker: '巴菲特', updatedAt: 1700000000000 }]
  };
  const detailB = {
    ...projectBList,
    links: [{ label: '桌面发布规范', type: 'web', primary: false, ref: 'https://example.com/spec', target: 'https://example.com/spec' }],
    members: [],
    responsibilities: [],
    todos: [],
    progress: []
  };

  const { bridge, calls } = makeBridge({
    libraryItems: [{ id: 'emp-buffett', title: '巴菲特', providerId: 'codex', updatedAt: 1700000000000 }],
    toolsCallImpl: async ({ name, input }) => {
      if (name === 'projects.list') {
        listAttempts++;
        if (listAttempts === 1) {
          return { ok: false, error: { code: 'coreUnavailable', message: '服务暂不可用' } };
        }
        return { ok: true, value: { projects: [projectAList, projectBList] } };
      }
      if (name === 'projects.get') {
        if (input.id === 'proj-a') {
          return new Promise(r => { resolveA = () => r({ ok: true, value: { project: detailA } }); });
        }
        if (input.id === 'proj-b') {
          return new Promise(r => { resolveB = () => r({ ok: true, value: { project: detailB } }); });
        }
      }
      if (name === 'links.open') {
        return { ok: true, value: {} };
      }
      return { ok: true, value: {} };
    }
  });

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    assert.equal(ctrl.getSnapshot().hasProjectsFeature, true);
    assert.equal(ctrl.getSnapshot().hasConnectorsFeature, true);

    // Opening Projects tab triggers first projects.list (which fails -> error state)
    ctrl.openProjectsTab();
    await new Promise(r => setTimeout(r, 10));
    let snap = ctrl.getSnapshot();
    assert.equal(snap.view, 'projects');
    assert.equal(snap.projectsError.message, '服务暂不可用');
    assert.equal(snap.projects.length, 0);

    // Retry projects.list -> succeeds and auto-selects proj-a (in-flight)
    await ctrl.loadProjects({ silent: false });
    snap = ctrl.getSnapshot();
    assert.equal(snap.projectsError, null);
    assert.equal(snap.projects.length, 2);
    assert.equal(snap.projectsActiveId, 'proj-a');
    assert.equal(snap.projectsDetailLoading, true);

    // Rapidly switch to proj-b BEFORE proj-a finishes
    const bPromise = ctrl.selectProject('proj-b');
    assert.equal(ctrl.getSnapshot().projectsActiveId, 'proj-b');

    // proj-b resolves first
    resolveB();
    await bPromise;
    assert.equal(ctrl.getSnapshot().projectsDetail.id, 'proj-b');
    assert.equal(ctrl.getSnapshot().projectsDetail.links[0].primary, false, 'non-primary first link must preserve primary: false');
    assert.equal(ctrl.getSnapshot().projectsDetailLoading, false);

    // Late response for proj-a arrives -> MUST be ignored and NEVER overwrite proj-b!
    resolveA();
    await new Promise(r => setTimeout(r, 10));
    snap = ctrl.getSnapshot();
    assert.equal(snap.projectsActiveId, 'proj-b');
    assert.equal(snap.projectsDetail.id, 'proj-b');
    assert.equal(snap.projectsDetail.name, '桌面客户端升级');

    // Verify no polling occurs when idle
    const callsBeforeIdle = calls.length;
    await new Promise(r => setTimeout(r, 120));
    assert.equal(calls.length, callsBeforeIdle, 'projects view must not poll in background');

    // Verify links.open works for openable link
    const openRes = await ctrl.openLink({ target: 'F:/docs/quant.md', kind: 'file' });
    assert.equal(openRes.ok, true);
    assert.ok(calls.some(c => c.name === 'links.open' && c.input && c.input.target === 'F:/docs/quant.md'));

    // Verify clicking member name opens employee in library directory
    const memberRes = await ctrl.openProjectMember('巴菲特');
    assert.equal(memberRes.ok, true);
    assert.equal(ctrl.getSnapshot().view, 'library');
    assert.equal(ctrl.getSnapshot().activeLibraryId, 'emp-buffett');

    // Non-existent member degrades cleanly without throwing
    const missingRes = await ctrl.openProjectMember('不存在的员工');
    assert.equal(missingRes.ok, false);
    assert.match(ctrl.getSnapshot().notice.text, /未找到/);
  } finally {
    ctrl.destroy();
  }
});

test('connectors view: read-only load, error retry, empty handling, and zero polling', async () => {
  let attempts = 0;
  const { bridge, calls } = makeBridge({
    toolsCallImpl: async ({ name }) => {
      if (name === 'connectors.list') {
        attempts++;
        if (attempts === 1) {
          return { ok: false, error: { code: 'internal', message: '连接器服务读取失败' } };
        }
        return {
          ok: true,
          value: {
            deviceId: 'win-dev-01',
            connectors: [
              {
                id: 'feishu',
                name: '飞书连接器',
                description: '同步通知与文档索引',
                state: 'ready',
                setup: '配置文件 ~/.ox/feishu.json',
                actions: [
                  { id: 'feishu-read-doc', label: '读取文档', description: '按只读权限拉取文档内容' }
                ]
              },
              {
                id: 'github',
                name: 'GitHub',
                description: '代码仓状态查询',
                state: 'needs-setup',
                setup: '请配置 GITHUB_TOKEN',
                actions: []
              },
              {
                id: 'local-draft-1',
                name: '工单草稿连接器',
                description: '待审核本机连接器草稿',
                state: 'draft',
                setup: '',
                actions: []
              },
              {
                id: 'legacy-sync',
                name: '旧同步器',
                description: '已停用',
                state: 'disabled',
                setup: '',
                actions: []
              }
            ]
          }
        };
      }
      return { ok: true, value: {} };
    }
  });

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    ctrl.openConnectorsTab();
    await new Promise(r => setTimeout(r, 10));

    let snap = ctrl.getSnapshot();
    assert.equal(snap.view, 'connectors');
    assert.equal(snap.connectorsError.message, '连接器服务读取失败');

    // Retry succeeds
    await ctrl.loadConnectors({ silent: false });
    snap = ctrl.getSnapshot();
    assert.equal(snap.connectorsError, null);
    assert.equal(snap.connectorsDeviceId, 'win-dev-01');
    assert.equal(snap.connectors.length, 4);
    assert.deepEqual(snap.connectors.map(c => c.state), ['ready', 'needs-setup', 'disabled', 'draft'].sort().length ? ['ready', 'needs-setup', 'draft', 'disabled'] : []);
    assert.equal(snap.connectors[0].actions.length, 1);

    // No polling & strictly read-only tool calls
    const countAfter = calls.length;
    await new Promise(r => setTimeout(r, 120));
    assert.equal(calls.length, countAfter, 'connectors view must not poll');
    assert.ok(calls.every(c => c.name === 'connectors.list'), 'connectors view must only read connectors.list');
  } finally {
    ctrl.destroy();
  }
});

test('layout restore preserves projects & connectors on startup tools failure, drops them on legacy empty tools', async () => {
  // 1) Transient failure on startup keeps restored tabs
  const { bridge: b1 } = makeBridge({
    restoredLayout: {
      v: 1,
      activeTabId: 'connectors',
      tabs: [
        { id: 'workbench', kind: 'workbench' },
        { id: 'projects', kind: 'projects' },
        { id: 'connectors', kind: 'connectors' }
      ]
    },
    toolsListImpl: async () => ({ ok: false, error: { code: 'coreUnavailable', message: 'starting' } })
  });
  const c1 = createDeskController({ bridge: b1, toolsRetryDelaysMs: [] });
  try {
    await c1.init();
    const kinds = c1.getSnapshot().tabs.map(t => t.kind);
    assert.deepEqual(kinds, ['workbench', 'projects', 'connectors']);
  } finally {
    c1.destroy();
  }

  // 2) Legacy host returning empty tools: [] drops projects & connectors cleanly
  const { bridge: b2 } = makeBridge({
    restoredLayout: {
      v: 1,
      activeTabId: 'projects',
      tabs: [
        { id: 'workbench', kind: 'workbench' },
        { id: 'projects', kind: 'projects' },
        { id: 'connectors', kind: 'connectors' }
      ]
    },
    tools: []
  });
  const c2 = createDeskController({ bridge: b2 });
  try {
    await c2.init();
    const kinds = c2.getSnapshot().tabs.map(t => t.kind);
    assert.deepEqual(kinds, ['workbench']);
    assert.equal(c2.getSnapshot().hasProjectsFeature, false);
    assert.equal(c2.getSnapshot().hasConnectorsFeature, false);
  } finally {
    c2.destroy();
  }
});

test('copy rename: all user-visible branch strings use 独立提问 without changing branch behavior', async () => {
  const filesToAudit = ['index.html', 'shell.js', 'state.js', 'format.js', 'workspace-views.js'];
  for (const fname of filesToAudit) {
    const content = fs.readFileSync(path.join(rendererDir, fname), 'utf8');
    assert.equal(content.includes('另开普通会话'), false, fname + ' must not contain 另开普通会话');
    assert.equal(content.includes('普通桌面副本'), false, fname + ' must not contain 普通桌面副本');
    assert.equal(content.includes('普通会话副本'), false, fname + ' must not contain 普通会话副本');
  }

  const indexHtml = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('>独立提问</button>'));

  // Behavior test: branchLibrarySession calls bridge.library.branch({ id }) directly with no confirmation
  const branchCalls = [];
  const { bridge } = makeBridge({
    libraryItems: [{ id: 'emp-1', title: '豹拉', providerId: 'codex', updatedAt: Date.now() }],
    branchImpl: async (input) => {
      branchCalls.push(input);
      return { ok: true, value: { id: 'sess-new', title: '豹拉的上下文', providerId: 'codex', updatedAt: Date.now() } };
    }
  });

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    await ctrl.selectLibrarySession('emp-1');
    const res = await ctrl.branchLibrarySession('emp-1');
    assert.equal(res.ok, true);
    assert.deepEqual(branchCalls, [{ id: 'emp-1' }]);
    assert.equal(ctrl.getSnapshot().activeSessionId, 'sess-new');
    assert.match(ctrl.getSnapshot().notice.text, /已开启独立提问/);
    assert.equal(ctrl.getSnapshot().notice.text.includes('另开'), false);
  } finally {
    ctrl.destroy();
  }
});

test('chooseLibrarySource clears & refreshes projects and connectors with zero stale async bleed from previous factory', async () => {
  let activeFactory = 'A';
  let chooseMode = 'cancel';
  let resolveStaleProjList = null;
  let resolveStaleProjGet = null;
  let resolveStaleConnList = null;

  const { bridge } = makeBridge({
    librarySource: { id: 'factory-a', connected: true, label: '工厂 A' },
    chooseSourceImpl: async () => {
      if (chooseMode === 'fail') return { ok: false, error: { code: 'denied', message: '无法访问目录' } };
      if (chooseMode === 'cancel') return { ok: true, value: { cancelled: true } };
      activeFactory = 'B';
      return { ok: true, value: { id: 'factory-b', connected: true, label: '工厂 B', changed: true } };
    },
    toolsCallImpl: async ({ name, input }) => {
      const factoryAtCall = activeFactory;
      if (name === 'projects.list') {
        if (factoryAtCall === 'A' && resolveStaleProjList === 'defer') {
          return new Promise(r => {
            resolveStaleProjList = () => r({
              ok: true,
              value: { projects: [{ id: 'a-stale', name: '工厂A迟到项目', status: 'active', priority: 'P0' }] }
            });
          });
        }
        return factoryAtCall === 'A'
          ? { ok: true, value: { projects: [{ id: 'a-1', name: '工厂A项目', status: 'active', priority: 'P1' }] } }
          : { ok: true, value: { projects: [{ id: 'b-1', name: '工厂B项目', status: 'active', priority: 'P0' }] } };
      }
      if (name === 'projects.get') {
        if (factoryAtCall === 'A' && resolveStaleProjGet === 'defer') {
          return new Promise(r => {
            resolveStaleProjGet = () => r({
              ok: true,
              value: { project: { id: input.id, name: '工厂A迟到详情', links: [], members: [], responsibilities: [], todos: [], progress: [] } }
            });
          });
        }
        return factoryAtCall === 'A'
          ? { ok: true, value: { project: { id: input.id, name: '工厂A详情', links: [], members: [], responsibilities: [], todos: [], progress: [] } } }
          : { ok: true, value: { project: { id: input.id, name: '工厂B详情', links: [{ label: '主文档', type: 'doc', primary: true, ref: 'b.md', target: 'F:/b.md' }], members: [], responsibilities: [], todos: [], progress: [] } } };
      }
      if (name === 'connectors.list') {
        if (factoryAtCall === 'A' && resolveStaleConnList === 'defer') {
          return new Promise(r => {
            resolveStaleConnList = () => r({
              ok: true,
              value: { deviceId: 'dev-A-stale', connectors: [{ id: 'c-a-stale', name: '工厂A迟到连接器', state: 'draft', setup: '', actions: [] }] }
            });
          });
        }
        return factoryAtCall === 'A'
          ? { ok: true, value: { deviceId: 'dev-A', connectors: [{ id: 'c-a', name: '工厂A连接器', state: 'draft', setup: '', actions: [] }] } }
          : { ok: true, value: { deviceId: 'dev-B', connectors: [{ id: 'c-b', name: '工厂B连接器', state: 'ready', setup: '', actions: [] }] } };
      }
      return { ok: true, value: {} };
    }
  });

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    ctrl.openProjectsTab();
    await new Promise(r => setTimeout(r, 20));
    ctrl.openConnectorsTab();
    await new Promise(r => setTimeout(r, 20));

    assert.equal(ctrl.getSnapshot().projects[0].id, 'a-1');
    assert.equal(ctrl.getSnapshot().projectsDetail.name, '工厂A详情');
    assert.equal(ctrl.getSnapshot().connectorsDeviceId, 'dev-A');
    assert.equal(ctrl.getSnapshot().connectors[0].id, 'c-a');

    // Cancel & failure must preserve Factory A catalogs
    chooseMode = 'cancel';
    await ctrl.chooseLibrarySource();
    assert.equal(ctrl.getSnapshot().projects[0].id, 'a-1');
    assert.equal(ctrl.getSnapshot().connectors[0].id, 'c-a');

    chooseMode = 'fail';
    await ctrl.chooseLibrarySource();
    assert.equal(ctrl.getSnapshot().projects[0].id, 'a-1');
    assert.equal(ctrl.getSnapshot().connectors[0].id, 'c-a');

    // Start in-flight Factory A refreshes on both catalogs, then switch to Factory B
    resolveStaleProjList = 'defer';
    resolveStaleProjGet = 'defer';
    resolveStaleConnList = 'defer';
    const staleListP = ctrl.loadProjects({ silent: false });
    const staleGetP = ctrl.selectProject('a-1', { force: true });
    const staleConnP = ctrl.loadConnectors({ silent: false });

    chooseMode = 'switch-B';
    await ctrl.chooseLibrarySource();
    await new Promise(r => setTimeout(r, 30));

    // Factory B data must already be loaded in both catalogs
    let snap = ctrl.getSnapshot();
    assert.equal(snap.projects.length, 1);
    assert.equal(snap.projects[0].id, 'b-1');
    assert.equal(snap.projectsDetail.id, 'b-1');
    assert.equal(snap.projectsDetail.links[0].primary, true);
    assert.equal(snap.connectorsDeviceId, 'dev-B');
    assert.equal(snap.connectors.length, 1);
    assert.equal(snap.connectors[0].id, 'c-b');

    // Now resolve ALL stale Factory A promises late -> ZERO residue allowed!
    if (typeof resolveStaleProjList === 'function') resolveStaleProjList();
    if (typeof resolveStaleProjGet === 'function') resolveStaleProjGet();
    if (typeof resolveStaleConnList === 'function') resolveStaleConnList();
    await Promise.all([staleListP, staleGetP, staleConnP]);
    await new Promise(r => setTimeout(r, 20));

    snap = ctrl.getSnapshot();
    assert.equal(snap.projects[0].id, 'b-1', 'stale Factory A projects.list must not overwrite Factory B');
    assert.equal(snap.projectsDetail.id, 'b-1', 'stale Factory A projects.get must not overwrite Factory B');
    assert.equal(snap.connectorsDeviceId, 'dev-B', 'stale Factory A connectors.list must not overwrite Factory B');
    assert.equal(snap.connectors[0].id, 'c-b', 'stale Factory A connectors must not leak into Factory B');
  } finally {
    ctrl.destroy();
  }
});

test('project home helpers: URL safety, dimension fitting, coordinate clamping, and filename sanitization', () => {
  assert.equal(fmt.safeProjectPhotoUrl('oxdesk://app/project-photo/proj-1/abc123.webp'), 'oxdesk://app/project-photo/proj-1/abc123.webp');
  assert.equal(fmt.safeProjectPhotoUrl('file:///C:/Users/test/a.webp'), '');
  assert.equal(fmt.safeProjectPhotoUrl('https://evil.example/a.webp'), '');
  assert.equal(fmt.safeProjectPhotoUrl('data:image/webp;base64,AAAA'), '');
  assert.equal(fmt.safeProjectPhotoUrl('oxdesk://app/project-photo/../secret.webp'), '');
  assert.equal(fmt.safeProjectPhotoUrl('oxdesk://app/project-photo/xss.svg'), '');
  assert.equal(fmt.safeProjectPhotoUrl('oxdesk://app/project-photo/a.webp?x=1'), '');

  assert.deepEqual(fmt.fitProjectPhotoDimensions(3840, 2160, 1920), { width: 1920, height: 1080 });
  assert.deepEqual(fmt.fitProjectPhotoDimensions(1000, 2500, 1920), { width: 768, height: 1920 });
  assert.deepEqual(fmt.fitProjectPhotoDimensions(800, 600, 1920), { width: 800, height: 600 });

  assert.equal(fmt.clampUnitCoord(-0.5), 0);
  assert.equal(fmt.clampUnitCoord(1.8), 1);
  assert.equal(fmt.clampUnitCoord(0.3333333), 0.3333);
  assert.equal(fmt.clampUnitCoord('bad', 0.25), 0.25);

  assert.equal(fmt.sanitizeProjectPhotoName('C:\\Users\\boss\\Desktop\\Lab Photo 01.JPG'), 'Lab Photo 01.webp');
  assert.equal(fmt.sanitizeProjectPhotoName('/tmp/secret/preview.png'), 'preview.webp');
  assert.equal(fmt.sanitizeProjectPhotoName(''), 'photo.webp');
});

test('project home photos: add/move/cover/uncover/remove, conflict reload, old-core degradation, and cross-project/source isolation', async () => {
  const addCalls = [];
  const editCalls = [];
  let getCountA = 0;
  let forceConflictNext = false;
  let deferEditResolve = null;

  const homeByProject = {
    'proj-lab': {
      id: 'proj-lab',
      sourceId: 'src-a',
      revision: 1,
      coverId: null,
      photos: [
        {
          id: 'ph-1',
          name: 'studio.webp',
          url: 'oxdesk://app/project-photo/proj-lab/ph-1.webp',
          width: 1200,
          height: 800,
          x: 0.2,
          y: 0.3
        }
      ]
    },
    'proj-legacy': null
  };

  const { bridge } = makeBridge({
    projectHomeAddImpl: async (req) => {
      addCalls.push(req);
      if (forceConflictNext) {
        forceConflictNext = false;
        return { ok: false, error: { code: 'projectHomeConflict', message: '版本冲突' } };
      }
      const cur = homeByProject[req.id];
      const nextRev = cur.revision + 1;
      const newPhoto = {
        id: 'ph-' + nextRev,
        name: req.name,
        url: 'oxdesk://app/project-photo/' + req.id + '/ph-' + nextRev,
        thumbUrl: req.thumbBytes ? 'oxdesk://app/project-photo/' + req.id + '/ph-' + nextRev + '/thumb' : undefined,
        width: 1600,
        height: 900,
        x: 0.65,
        y: 0.4
      };
      homeByProject[req.id] = { ...cur, revision: nextRev, photos: [...cur.photos, newPhoto] };
      return { ok: true, value: homeByProject[req.id] };
    },
    toolsCallImpl: async ({ name, input }) => {
      if (name === 'projects.list') {
        return {
          ok: true,
          value: {
            projects: [
              { id: 'proj-lab', name: '未来实验室', status: 'active', priority: 'P1' },
              { id: 'proj-legacy', name: '旧核心项目', status: 'active', priority: 'P2' }
            ]
          }
        };
      }
      if (name === 'projects.get') {
        if (input.id === 'proj-lab') {
          getCountA++;
          return {
            ok: true,
            value: {
              project: {
                id: 'proj-lab',
                name: '未来实验室',
                links: [],
                members: [],
                responsibilities: [],
                todos: [],
                progress: [],
                home: homeByProject['proj-lab']
              }
            }
          };
        }
        return {
          ok: true,
          value: {
            project: {
              id: 'proj-legacy',
              name: '旧核心项目',
              links: [],
              members: [],
              responsibilities: [],
              todos: [],
              progress: []
            }
          }
        };
      }
      if (name === 'projects.photos.edit') {
        editCalls.push(input);
        if (forceConflictNext) {
          forceConflictNext = false;
          return { ok: false, error: { code: 'projectHomeConflict', message: '版本冲突' } };
        }
        if (deferEditResolve === 'defer') {
          return new Promise(r => {
            deferEditResolve = () => r({
              ok: true,
              value: { ...homeByProject['proj-lab'], revision: 99 }
            });
          });
        }
        const cur = homeByProject[input.id];
        let nextPhotos = cur.photos.slice();
        let nextCoverId = cur.coverId;
        if (input.action === 'move') {
          nextPhotos = nextPhotos.map(p => p.id === input.photoId ? { ...p, x: input.x, y: input.y } : p);
        } else if (input.action === 'cover') {
          nextCoverId = input.photoId;
        } else if (input.action === 'uncover') {
          nextCoverId = null;
        } else if (input.action === 'remove') {
          nextPhotos = nextPhotos.filter(p => p.id !== input.photoId);
          if (nextCoverId === input.photoId) nextCoverId = null;
        }
        homeByProject[input.id] = { ...cur, revision: cur.revision + 1, coverId: nextCoverId, photos: nextPhotos };
        return { ok: true, value: homeByProject[input.id] };
      }
      return { ok: true, value: {} };
    }
  });

  const ctrl = createDeskController({ bridge });
  try {
    await ctrl.init();
    assert.equal(ctrl.getSnapshot().capabilities.projectHomeAdd, true);
    assert.equal(ctrl.getSnapshot().hasProjectPhotosEditFeature, true);

    ctrl.openProjectsTab();
    await new Promise(r => setTimeout(r, 25));
    assert.equal(ctrl.getSnapshot().projectsDetail.home.revision, 1);
    assert.equal(ctrl.getSnapshot().projectsDetail.home.photos.length, 1);

    // 1. Add photo via Uint8Array with valid thumbBytes (revisions chain cleanly)
    const sampleThumb = new Uint8Array([82, 73, 70, 70, 9, 8, 7, 6]);
    const addRes = await ctrl.addProjectPhoto({
      projectId: 'proj-lab',
      sourceId: 'src-a',
      name: 'C:\\temp\\lab-bench.png',
      bytes: new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]),
      thumbBytes: sampleThumb
    });
    assert.equal(addRes.ok, true);
    assert.equal(addCalls.length, 1);
    assert.equal(addCalls[0].name, 'lab-bench.webp');
    assert.equal(addCalls[0].revision, 1);
    assert.ok(addCalls[0].bytes instanceof Uint8Array);
    assert.ok(addCalls[0].thumbBytes instanceof Uint8Array);
    assert.equal(addCalls[0].thumbBytes.byteLength, sampleThumb.byteLength);
    assert.equal(ctrl.getSnapshot().projectsDetail.home.revision, 2);
    assert.equal(ctrl.getSnapshot().projectsDetail.home.photos.length, 2);
    assert.equal(ctrl.getSnapshot().projectsDetail.home.photos[1].url, 'oxdesk://app/project-photo/proj-lab/ph-2');
    assert.equal(ctrl.getSnapshot().projectsDetail.home.photos[1].thumbUrl, 'oxdesk://app/project-photo/proj-lab/ph-2/thumb');

    // 1b. Oversized or missing thumbBytes degrades cleanly (omits thumbBytes, never blocks main import)
    const oversizedThumb = new Uint8Array(fmt.PROJECT_PHOTO_THUMB_MAX_BYTES + 1);
    const degradeRes = await ctrl.addProjectPhoto({
      projectId: 'proj-lab',
      sourceId: 'src-a',
      name: 'fallback.png',
      bytes: new Uint8Array([82, 73, 70, 70, 5, 6, 7, 8]),
      thumbBytes: oversizedThumb
    });
    assert.equal(degradeRes.ok, true);
    assert.equal('thumbBytes' in addCalls[1], false, 'oversized thumbBytes must be omitted rather than blocking import');
    assert.equal(ctrl.getSnapshot().projectsDetail.home.photos[2].thumbUrl, ctrl.getSnapshot().projectsDetail.home.photos[2].url);

    // 2. Move photo sends x/y clamped to 0..1
    const moveRes = await ctrl.editProjectPhoto({ projectId: 'proj-lab', photoId: 'ph-1', action: 'move', x: 1.5, y: -0.2 });
    assert.equal(moveRes.ok, true);
    assert.deepEqual(editCalls.at(-1), {
      id: 'proj-lab',
      sourceId: 'src-a',
      revision: 3,
      photoId: 'ph-1',
      action: 'move',
      x: 1,
      y: 0
    });

    // 3. Cover & uncover MUST NOT send x/y
    await ctrl.editProjectPhoto({ projectId: 'proj-lab', photoId: 'ph-1', action: 'cover' });
    assert.equal('x' in editCalls.at(-1), false);
    assert.equal('y' in editCalls.at(-1), false);
    assert.equal(ctrl.getSnapshot().projectsDetail.home.coverId, 'ph-1');

    await ctrl.editProjectPhoto({ projectId: 'proj-lab', photoId: 'ph-1', action: 'uncover' });
    assert.equal('x' in editCalls.at(-1), false);
    assert.equal(ctrl.getSnapshot().projectsDetail.home.coverId, null);

    // 4. Conflict triggers reload instead of blind overwrite
    const getBeforeConflict = getCountA;
    forceConflictNext = true;
    const conflictRes = await ctrl.editProjectPhoto({ projectId: 'proj-lab', photoId: 'ph-1', action: 'remove' });
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.error.code, 'projectHomeConflict');
    await new Promise(r => setTimeout(r, 20));
    assert.ok(getCountA > getBeforeConflict, 'projectHomeConflict must trigger reload via projects.get');

    // 5. Cross-project switch while edit in-flight must ignore late response
    deferEditResolve = 'defer';
    const staleEditP = ctrl.editProjectPhoto({ projectId: 'proj-lab', photoId: 'ph-1', action: 'cover' });
    await ctrl.selectProject('proj-legacy');
    assert.equal(ctrl.getSnapshot().projectsActiveId, 'proj-legacy');
    assert.equal(ctrl.getSnapshot().projectsDetail.home, null, 'legacy project without home degrades cleanly');
    deferEditResolve();
    const staleEditRes = await staleEditP;
    assert.equal(staleEditRes.error.code, 'stale');
    assert.equal(ctrl.getSnapshot().projectsActiveId, 'proj-legacy');
    assert.equal(ctrl.getSnapshot().projectsDetail.home, null);
  } finally {
    ctrl.destroy();
  }
});
