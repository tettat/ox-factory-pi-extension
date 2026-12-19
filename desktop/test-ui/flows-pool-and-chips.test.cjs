'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fmt = require('../renderer/format.js');
const flowsModel = require('../renderer/flows-model.js');
const { ApprovalPrefs } = require('../src/core/approval-prefs.cjs');
const { sanitizeGraph } = require('../src/flows/templates.cjs');

test('ApprovalPrefs and formatApprovalRuleLabel turn ugly generic labels into concise Chinese names', () => {
  assert.equal(fmt.formatApprovalRuleLabel('employees.history', '本机工具请求'), '读取员工历史');
  assert.equal(fmt.formatApprovalRuleLabel('sessions.create', '本机工具请求'), '新建普通会话');
  assert.equal(fmt.formatApprovalRuleLabel('projects.get', '本机工具请求'), '查看项目详情');
  assert.equal(fmt.formatApprovalRuleLabel('links.open', '打开本机链接或系统应用'), '打开本机链接');
  assert.equal(fmt.formatApprovalRuleLabel('custom.tool', '自定义操作'), '自定义操作');
  assert.equal(fmt.formatApprovalRuleLabel('custom.tool', '本机工具请求'), 'custom.tool');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-ap-labels-'));
  try {
    fs.writeFileSync(path.join(dir, 'approval-prefs-v1.json'), JSON.stringify({
      v: 1,
      rules: {
        'employees.history': { autoApprove: true, label: '本机工具请求', updatedAt: 100 },
        'projects.get': { autoApprove: true, label: '本机工具请求', updatedAt: 200 }
      }
    }), 'utf8');
    const prefs = new ApprovalPrefs(dir);
    const list = prefs.list();
    assert.equal(list.find(r => r.key === 'employees.history').label, '读取员工历史');
    assert.equal(list.find(r => r.key === 'projects.get').label, '查看项目详情');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('flows-model and backend templates preserve reusable pool roles, optional effort, and separate modelHint', () => {
  const graph = {
    title: '复核流程',
    brief: '跨节点复用同一动态员工与持续会话',
    owner: 'r_dyn_a',
    roles: [
      { id: 'r_dyn_a', name: '动态员工 A', kind: 'binding', occupancy: 'exclusive' },
      { id: 'r_dyn_unused', name: '动态员工 B', kind: 'binding', occupancy: 'shared' },
      {
        id: 'r_sess_a',
        name: '会话 A',
        kind: 'session',
        occupancy: 'shared',
        providerId: 'codex',
        model: 'gpt-5.4',
        effort: 'xhigh',
        modelHint: '偏工程稳健'
      },
      { id: 'r_sess_unused', name: '会话 B', kind: 'session', occupancy: 'shared' },
      { id: 'r_tmp_used', name: '独立评审', kind: 'freshSession', occupancy: 'shared', providerId: 'codex', effort: 'high', modelHint: '严格评审' },
      { id: 'r_tmp_unused', name: '废弃临时会话', kind: 'freshSession', occupancy: 'shared' }
    ],
    groups: [],
    nodes: [
      { id: 'n_start', kind: 'start', title: '开始', x: 40, y: 120, executors: [] },
      { id: 'n_1', kind: 'task', title: '一轮开发', x: 260, y: 120, executors: ['r_dyn_a', 'r_sess_a'] },
      { id: 'n_2', kind: 'task', title: '二轮修改', x: 520, y: 120, executors: ['r_dyn_a', 'r_sess_a', 'r_tmp_used'] }
    ],
    edges: [
      { id: 'e1', from: 'n_start', to: 'n_1' },
      { id: 'e2', from: 'n_1', to: 'n_2' }
    ]
  };

  // pruneUnusedRoles keeps unused binding/session pool roles, prunes unused freshSession
  const pruned = flowsModel.pruneUnusedRoles(flowsModel.cloneGraph(graph));
  const ids = pruned.roles.map(r => r.id);
  assert.ok(ids.includes('r_dyn_unused'), 'unused dynamic employee pool role must survive prune');
  assert.ok(ids.includes('r_sess_unused'), 'unused persistent session pool role must survive prune');
  assert.equal(ids.includes('r_tmp_unused'), false, 'unused one-off temp session should be pruned');

  // Wire sanitization & backend sanitizeGraph both preserve effort + modelHint together
  const wired = flowsModel.sanitizeGraphForWire(pruned);
  const back = sanitizeGraph(wired);
  const sessA = back.roles.find(r => r.id === 'r_sess_a');
  assert.equal(sessA.providerId, 'codex');
  assert.equal(sessA.model, 'gpt-5.4');
  assert.equal(sessA.effort, 'xhigh');
  assert.equal(sessA.modelHint, '偏工程稳健');

  const tmpUsed = back.roles.find(r => r.id === 'r_tmp_used');
  assert.equal(tmpUsed.effort, 'high');
  assert.equal(tmpUsed.modelHint, '严格评审');
});
