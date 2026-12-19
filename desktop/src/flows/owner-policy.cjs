'use strict';

const MAX_SLEEP = 24 * 60 * 60;
const LEGACY_FORMAT_WAIT = '等待负责人或用户进一步指示';

function clearWait(doc) {
  doc.waitMode = null;
  doc.wakeAt = null;
  doc.waitReason = null;
}

function scheduleWait(doc, reason, seconds, now, mode = 'timer') {
  doc.idleChecks = (doc.idleChecks || 0) + 1;
  const fallback = Math.min(3600, 60 * (2 ** Math.min(6, doc.idleChecks - 1)));
  const delay = Number.isFinite(seconds) ? Math.round(seconds) : fallback;
  doc.state = 'waiting';
  doc.waitMode = mode;
  doc.waitReason = reason;
  doc.wakeAt = now + Math.max(15, Math.min(MAX_SLEEP, delay)) * 1000;
}

// Compile before any dispatch: an invalid role/node must not silently drop another
// branch, or partially apply/replay a batch when the owner corrects the mistake.
function decide(doc, actions) {
  const reports = [], dispatches = [], seen = new Set();
  let control = null;
  const bad = error => ({ error });
  for (const a of actions) {
    if (a.action === 'flows.report') {
      if (typeof a.text === 'string' && a.text.trim()) reports.push(a);
      continue;
    }
    if (a.action === 'flows.dispatch') {
      if (control) return bad('派发与暂停或结束请分两个回合提交。');
      const node = doc.graph.nodes.find(n => n.id === a.nodeId);
      if (!node) return bad('没有这个节点：' + String(a.nodeId).slice(0, 100));
      if (seen.has(node.id)) return bad('同一批次请用一次派发和 roleIds 指定同一节点的多个席位。');
      seen.add(node.id);
      let roleIds = null;
      if (a.roleIds !== undefined) {
        if (!Array.isArray(a.roleIds) || !a.roleIds.length) return bad('roleIds 应为非空流程角色 ID 数组。');
        roleIds = [...new Set(a.roleIds)];
        for (const id of roleIds) {
          const r = doc.graph.roles.find(r => r.id === id);
          if (!r || (r.kind === 'binding' && !Object.hasOwn(doc.bindings || {}, id))) return bad('只能改派给本次流程已配置且已绑定的角色。');
        }
      }
      dispatches.push({ nodeId: node.id, viaEdgeId: typeof a.viaEdgeId === 'string' ? a.viaEdgeId : null, roleIds,
        inputSnapshot: typeof a.input === 'string' ? a.input : doc.input });
      continue;
    }
    if (control || dispatches.length) return bad('同一批可以派发多个节点；暂停或结束请单独选择一个。');
    if (a.action === 'flows.ask' && !(typeof a.question === 'string' && a.question.trim())) return bad('需要用户决定时，用 question 写明具体问题。');
    control = a;
  }
  return { reports, dispatches, control };
}

module.exports = { LEGACY_FORMAT_WAIT, clearWait, scheduleWait, decide };
