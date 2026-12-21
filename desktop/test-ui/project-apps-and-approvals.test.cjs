'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeskController } = require('../renderer/state.js');

function makeBridge({ appsStatus = [{ id: 'web', status: 'stopped', managed: false, logs: [], url: 'http://127.0.0.1:4123/' }] } = {}) {
  let toolEventCb = null;
  let approvalCb = null;
  const toolCalls = [];
  const approvalReplies = [];
  const openedUrls = [];
  const revokedKeys = [];
  let savedRules = [{ key: 'links.open', label: '打开本机链接或系统应用', updatedAt: 1000 }];

  const bridge = {
    version: 1,
    providers: {
      list: async () => ({ ok: true, value: { items: [{ id: 'codex', name: 'Codex', installed: true, canChat: true }] } }),
      check: async () => ({ ok: true, value: {} })
    },
    sessions: {
      list: async () => ({ ok: true, value: { items: [] } }),
      get: async () => ({ ok: true, value: { session: null, turns: [] } }),
      create: async () => ({ ok: true, value: { id: 's1', title: '新会话', providerId: 'codex' } }),
      turns: async () => ({ ok: true, value: { items: [] } }),
      send: async () => ({ ok: true, value: {} }),
      onChange: () => () => {}
    },
    workspace: {
      browser: async input => {
        if (input && (input.action === 'open' || input.action === 'navigate') && input.url) {
          openedUrls.push(input.url);
        }
        return { ok: true, value: { id: input?.id || 'br_1', url: input?.url || '', title: '本地体验' } };
      },
      onBrowser: () => () => {}
    },
    tools: {
      list: async () => ({
        ok: true,
        value: {
          tools: [
            { name: 'projects.list' },
            { name: 'projects.get' },
            { name: 'projects.apps.status' },
            { name: 'projects.apps.start' },
            { name: 'projects.apps.stop' }
          ]
        }
      }),
      call: async (req) => {
        const name = typeof req === 'string' ? req : req?.name;
        const input = typeof req === 'string' ? {} : (req?.input || {});
        toolCalls.push({ name, input });
        if (name === 'projects.list') {
          return {
            ok: true,
            value: {
              projects: [{ id: 'demo', name: '本地演示项目', status: 'active', memberCount: 1, openTodoCount: 0, documentCount: 0 }]
            }
          };
        }
        if (name === 'projects.get') {
          return {
            ok: true,
            value: {
              project: {
                id: 'demo',
                name: '本地演示项目',
                status: 'active',
                links: [],
                apps: [
                  {
                    id: 'web',
                    label: '前端体验页',
                    script: 'C:/demo/start.ps1',
                    url: 'http://127.0.0.1:4123/',
                    note: '启动本地开发服务'
                  }
                ],
                members: [],
                responsibilities: [],
                todos: [],
                progress: []
              }
            }
          };
        }
        if (name === 'projects.apps.status') {
          return { ok: true, value: { projectId: input.projectId, apps: appsStatus.map(a => ({ ...a })) } };
        }
        if (name === 'projects.apps.start') {
          appsStatus = [{ id: input.appId, status: 'starting', managed: true, logs: ['booting...'], url: 'http://127.0.0.1:4123/' }];
          return {
            ok: true,
            value: {
              projectId: input.projectId,
              app: { ...appsStatus[0] }
            }
          };
        }
        if (name === 'projects.apps.stop') {
          appsStatus = [{ id: input.appId, status: 'stopped', managed: false, logs: [], url: 'http://127.0.0.1:4123/' }];
          return {
            ok: true,
            value: {
              projectId: input.projectId,
              app: { ...appsStatus[0] }
            }
          };
        }
        return { ok: false, error: { code: 'notFound', message: 'unknown tool' } };
      },
      onEvent: cb => {
        toolEventCb = cb;
        return () => { toolEventCb = null; };
      }
    },
    approvals: {
      onRequest: cb => {
        approvalCb = cb;
        return () => { approvalCb = null; };
      },
      reply: async payload => {
        approvalReplies.push(payload);
        if (payload.ok && payload.remember) {
          savedRules = [{ key: 'plugins.enable', label: '启用插件', updatedAt: 2000 }, ...savedRules];
        }
        return { ok: true, value: { ok: true, rules: savedRules } };
      },
      rules: async () => ({ ok: true, value: { rules: savedRules } }),
      revoke: async ({ key }) => {
        revokedKeys.push(key);
        savedRules = key === '*' ? [] : savedRules.filter(r => r.key !== key);
        return { ok: true, value: { rules: savedRules } };
      }
    }
  };

  return {
    bridge,
    toolCalls,
    approvalReplies,
    openedUrls,
    revokedKeys,
    emitToolEvent: ev => {
      if (ev && ev.type === 'projects.app.changed' && ev.appId) {
        appsStatus = [{ id: ev.appId, status: ev.status, managed: Boolean(ev.managed), logs: [], url: ev.url || 'http://127.0.0.1:4123/' }];
      }
      if (toolEventCb) toolEventCb(ev);
    },
    emitApproval: ev => approvalCb && approvalCb(ev)
  };
}

test('state controller manages project local apps start/autoOpen/stop without approval', async () => {
  const env = makeBridge();
  const ctrl = createDeskController({ bridge: env.bridge });
  await ctrl.init();

  assert.equal(ctrl.getSnapshot().hasProjectAppsFeature, true);

  await ctrl.openProjectsTab();
  await ctrl.loadProjects();
  await ctrl.selectProject('demo');
  const snap1 = ctrl.getSnapshot();
  assert.equal(snap1.projectsDetail.apps.length, 1);
  assert.equal(snap1.activeProjectAppsStatus.web.status, 'stopped');

  const startRes = await ctrl.startProjectApp('demo', 'web');
  assert.equal(startRes.ok, true);
  assert.equal(ctrl.getSnapshot().activeProjectAppsStatus.web.status, 'starting');
  assert.equal(env.openedUrls.length, 0);

  // Backend emits running + autoOpen -> opens built-in browser tab automatically
  env.emitToolEvent({
    type: 'projects.app.changed',
    projectId: 'demo',
    appId: 'web',
    status: 'running',
    managed: true,
    url: 'http://127.0.0.1:4123/',
    autoOpen: true
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ctrl.getSnapshot().activeProjectAppsStatus.web.status, 'running');
  assert.deepEqual(env.openedUrls, ['http://127.0.0.1:4123/']);

  const stopRes = await ctrl.stopProjectApp('demo', 'web');
  assert.equal(stopRes.ok, true);
  assert.equal(ctrl.getSnapshot().activeProjectAppsStatus.web.status, 'stopped');
  ctrl.destroy();
});

test('state controller queues custom in-app approval requests, supports remember and revoke', async () => {
  const env = makeBridge();
  const ctrl = createDeskController({ bridge: env.bridge });
  await ctrl.init();

  assert.equal(ctrl.getSnapshot().capabilities.approvals, true);
  assert.equal(ctrl.getSnapshot().approvalRules.length, 1);
  assert.equal(ctrl.getSnapshot().activeApproval, null);

  // Queue two approval requests
  env.emitApproval({
    type: 'request',
    requestId: 'req_1',
    name: 'plugins.enable',
    ruleKey: 'plugins.enable',
    ruleLabel: '启用插件',
    label: '启用插件：每日关注报',
    detail: '允许访问 http://127.0.0.1:18790/',
    capabilities: ['web:127.0.0.1']
  });
  env.emitApproval({
    type: 'request',
    requestId: 'req_2',
    name: 'links.open',
    ruleKey: 'links.open',
    ruleLabel: '打开本机链接或系统应用',
    label: '打开文件',
    detail: 'C:/demo/readme.md',
    capabilities: []
  });

  assert.equal(ctrl.getSnapshot().activeApproval.requestId, 'req_1');

  await ctrl.replyApproval({ requestId: 'req_1', ok: true, remember: true });
  assert.deepEqual(env.approvalReplies[0], { requestId: 'req_1', ok: true, remember: true });
  assert.equal(ctrl.getSnapshot().activeApproval.requestId, 'req_2');
  assert.equal(ctrl.getSnapshot().approvalRules.length, 2);

  await ctrl.replyApproval({ requestId: 'req_2', ok: false, remember: false });
  assert.equal(ctrl.getSnapshot().activeApproval, null);

  await ctrl.revokeApprovalRule('plugins.enable');
  assert.deepEqual(env.revokedKeys, ['plugins.enable']);
  assert.equal(ctrl.getSnapshot().approvalRules.length, 1);

  await ctrl.revokeApprovalRule('*');
  assert.equal(ctrl.getSnapshot().approvalRules.length, 0);

  // Auto-approved notification displays concise toast
  env.emitApproval({ type: 'auto', name: 'links.open', label: '打开链接', ruleLabel: '打开本机链接或系统应用' });
  assert.ok(ctrl.getSnapshot().notice && ctrl.getSnapshot().notice.text.includes('已自动通过'));
  ctrl.destroy();
});

test('mobile resolution only closes the matching dialog and never replays approval', async () => {
  const env=makeBridge();
  const ctrl=createDeskController({bridge:env.bridge});
  await ctrl.init();
  for (const requestId of ['a','b']) env.emitApproval({type:'request',name:'browser.claimOnce',requestId});
  env.emitApproval({type:'closed',requestId:'stale'});
  assert.equal(ctrl.getSnapshot().activeApproval.requestId,'a');
  env.emitApproval({type:'closed',requestId:'a'});
  env.emitApproval({type:'closed',requestId:'a'});
  assert.equal(ctrl.getSnapshot().activeApproval.requestId,'b');
  env.emitApproval({type:'closed',requestId:'b'});
  assert.equal(ctrl.getSnapshot().activeApproval,null);
  assert.equal(env.approvalReplies.length,0);
  ctrl.destroy();
});
