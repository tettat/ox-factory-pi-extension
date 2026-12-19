'use strict';
const { randomUUID } = require('node:crypto');
const { executorKey } = require('./templates.cjs');
const { deterministicUuid } = require('./run-store.cjs');

const TRANSIENT_DISPATCH_ERRORS = new Set(['coreUnavailable', 'timedOut', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE']);
const SEAT_RETRY_DELAYS_MS = [3000, 6000, 12000, 20000];

function effectiveOccupancy(role, doc) {
  const override = doc.occupancyOverrides?.[role.id];
  if (override === 'exclusive' || override === 'shared') return override;
  if (role.occupancy === 'exclusive' || role.occupancy === 'shared') return role.occupancy;
  // When occupancy is 'decide' (按说明判断) without an explicit launch override,
  // allow concurrent participation at the lock level and expose occupancyNote to the coordinator.
  return 'shared';
}

function resolveRole(doc, roleId) {
  return (doc.graph?.roles || []).find(r => r.id === roleId) || null;
}

function holderIdForSeat(visitId, seatId) {
  return `seat:${visitId}:${seatId}`;
}

function holderIdForGroup(groupId) {
  return `group:${groupId}`;
}

function resourceKeyForRole(doc, role) {
  if (!role) return null;
  if (role.kind === 'employee') return executorKey(role, null);
  if (role.kind === 'binding') return executorKey(role, doc.bindings?.[role.id]);
  return null;
}

function planVisit(doc, { nodeId, viaEdgeId = null, inputSnapshot, roleIds = null }) {
  const node = (doc.graph?.nodes || []).find(n => n.id === nodeId);
  if (!node) return null;
  const edge = viaEdgeId ? (doc.graph?.edges || []).find(e => e.id === viaEdgeId) : null;
  const prevCount = (doc.visits || []).filter(v => v.nodeId === nodeId).length;
  const visitId = randomUUID();
  const seatRoleIds = Array.isArray(roleIds) && roleIds.length
    ? roleIds
    : (node.executors && node.executors.length ? node.executors : []);

  const now = Date.now();
  const seats = seatRoleIds.map((rId, idx) => {
    const role = resolveRole(doc, rId);
    const seatId = `s${idx + 1}`;
    return {
      seatId,
      roleId: rId,
      roleName: role?.name || rId,
      kind: role?.kind || 'session',
      occupancy: role ? effectiveOccupancy(role, doc) : 'shared',
      state: 'queued',
      waitReason: null,
      operationId: deterministicUuid([doc.id, visitId, seatId]),
      conversation: null,
      submitted: false,
      startedAt: now,
      finishedAt: null,
      output: null,
      summary: null,
      error: null
    };
  });

  const visit = {
    id: visitId,
    nodeId: node.id,
    nodeTitle: node.title || node.id,
    viaEdgeId: edge ? edge.id : null,
    viaEdgeLabel: edge?.label || null,
    groupId: node.groupId || null,
    round: prevCount + 1,
    inputSnapshot: String(inputSnapshot ?? ''),
    state: seats.length ? 'queued' : 'completed',
    waitReason: null,
    startedAt: now,
    finishedAt: seats.length ? null : now,
    seats
  };

  doc.visits.push(visit);
  return visit;
}

function effectiveGroupParentHolder(doc, groupId) {
  if (!groupId) return 'run-owner';
  const groups = doc.graph?.groups || [];
  let cur = groups.find(g => g.id === groupId);
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.owner) return holderIdForGroup(cur.id);
    cur = cur.parentId ? groups.find(g => g.id === cur.parentId) : null;
  }
  return 'run-owner';
}

function ensureGroupLocks(doc, locks, groupId) {
  if (!groupId) return true;
  const groups = doc.graph?.groups || [];
  const chain = [];
  let cur = groups.find(g => g.id === groupId);
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? groups.find(g => g.id === cur.parentId) : null;
  }

  let parentHolder = 'run-owner';
  for (const g of chain) {
    const hId = holderIdForGroup(g.id);
    if (g.owner) {
      const role = resolveRole(doc, g.owner);
      const resourceKey = resourceKeyForRole(doc, role);
      if (resourceKey) {
        const res = locks.acquire({
          resourceKey,
          runId: doc.id,
          scope: 'group',
          holderId: hId,
          parentHolder,
          mode: effectiveOccupancy(role, doc)
        });
        if (!res.granted) return false;
      }
      parentHolder = hId;
    }
  }
  return true;
}

function releaseGroupsNotContaining(doc, locks, nextGroups) {
  const keep = new Set();
  const groups = doc.graph?.groups || [];
  for (const id of Array.isArray(nextGroups) ? nextGroups : [nextGroups]) {
    let cur = groups.find(g => g.id === id);
    while (cur && !keep.has(cur.id)) {
      keep.add(cur.id);
      cur = cur.parentId ? groups.find(g => g.id === cur.parentId) : null;
    }
  }
  const woke = new Set();
  for (const g of groups) {
    if (!keep.has(g.id)) {
      for (const rId of locks.releaseHolder(doc.id, holderIdForGroup(g.id))) {
        woke.add(rId);
      }
    }
  }
  return [...woke];
}

// A batch may span several nodes. Independent branches can start together.
// Don't let sibling groups each take half of the same exclusive resources, or
// send simultaneous turns to one persistent CLI session.
function runnableVisits(doc, active) {
  const used = new Map(), work = [];
  const started = v => v.seats.some(s => s.submitted && s.state === 'running');
  const ordered = [...active].sort((a, b) => Number(started(b)) - Number(started(a)));
  for (const visit of ordered) {
    const needs = new Map();
    const add = id => {
      const role = resolveRole(doc, id);
      const key = resourceKeyForRole(doc, role) || (role?.kind === 'session' ? 'session:' + role.id : null);
      if (key) needs.set(key, Boolean(needs.get(key) || role.kind === 'session' || effectiveOccupancy(role, doc) === 'exclusive'));
    };
    for (const s of visit.seats) add(s.roleId);
    const seen = new Set();
    let group = (doc.graph.groups || []).find(g => g.id === visit.groupId);
    while (group && !seen.has(group.id)) {
      seen.add(group.id);
      if (group.owner) add(group.owner);
      group = (doc.graph.groups || []).find(g => g.id === group.parentId);
    }
    const blocked = [...needs].some(([key, exclusive]) => used.has(key) && (exclusive || used.get(key)));
    if (started(visit) || !blocked) work.push(visit);
    // Reserve even a queued sibling's footprint: a later sibling must not get a
    // lock which the earlier one needs while it is itself waiting on a third.
    for (const [key, exclusive] of needs) used.set(key, exclusive || used.get(key) || false);
  }
  return work;
}

async function advanceVisit(doc, visit, { locks, driver, live = () => true, now = Date.now }) {
  const wokeRuns = new Set();
  let changed = false;

  if (!visit || visit.state === 'completed' || visit.state === 'failed' || visit.state === 'stopped') {
    return { changed: false, completed: true, wokeRuns: [] };
  }

  if (visit.groupId) {
    const groupReady = ensureGroupLocks(doc, locks, visit.groupId);
    if (!groupReady) {
      if (visit.state !== 'queued' || visit.waitReason !== '等待分组负责人空闲') {
        visit.state = 'queued';
        visit.waitReason = '等待分组负责人空闲';
        changed = true;
      }
      return { changed, completed: false, wokeRuns: [] };
    }
  }

  const parentHolder = effectiveGroupParentHolder(doc, visit.groupId);
  let anyWaiting = false;
  let anyRunning = false;
  let anyFailed = false;

  for (const seat of visit.seats) {
    if (!live()) return { changed, completed: false, wokeRuns: [...wokeRuns] };
    if (seat.state === 'completed') continue;
    if (seat.state === 'failed') { anyFailed = true; continue; }
    if (seat.state === 'stopped') continue;

    const role = resolveRole(doc, seat.roleId);
    const holderId = holderIdForSeat(visit.id, seat.seatId);

    if (!seat.submitted) {
      if (seat.retrySubmitAt > now()) { anyWaiting = true; continue; }
      const resourceKey = resourceKeyForRole(doc, role);
      if (resourceKey) {
        const res = locks.acquire({
          resourceKey,
          runId: doc.id,
          scope: 'seat',
          holderId,
          parentHolder,
          mode: seat.occupancy
        });
        if (!res.granted) {
          if (seat.state !== 'queued' || seat.waitReason !== '等待执行人空闲') {
            seat.state = 'queued';
            seat.waitReason = '等待执行人空闲';
            changed = true;
          }
          anyWaiting = true;
          continue;
        }
      }

      seat.state = 'running';
      seat.waitReason = null;
      seat.startedAt = Date.now();
      seat.submitted = true;
      changed = true;

      try {
        const sub = await driver.submitSeat({
          run: doc,
          visit,
          seat,
          role,
          inputSnapshot: visit.inputSnapshot, live
        });
        if (sub?.conversation) seat.conversation = sub.conversation;
        if (sub?.handle) seat.handle = sub.handle;
        if (sub?.sessionId) {
          seat.sessionId = sub.sessionId;
          if (role?.kind === 'session') {
            doc.sessions[role.id] = sub.sessionId;
          }
        }
        seat.submitRetries = 0;
        seat.retrySubmitAt = null;
        anyRunning = true;
      } catch (err) {
        if (!live()) return { changed, completed: false, wokeRuns: [...wokeRuns] };
        // Local session admission returns busy before recording/sending the turn.
        // Retain its original session and operation; never blindly resubmit a tool/job.
        if (err?.code === 'busy' && (role?.kind === 'session' || role?.kind === 'freshSession')) {
          seat.state = 'queued'; seat.submitted = false; seat.waitReason = '等待本机会话空闲';
          seat.retrySubmitAt = now() + 5000;
          anyWaiting = true; continue;
        }
        if (TRANSIENT_DISPATCH_ERRORS.has(err?.code) && (seat.submitRetries || 0) < SEAT_RETRY_DELAYS_MS.length) {
          const attempt = (seat.submitRetries || 0) + 1;
          seat.submitRetries = attempt;
          seat.state = 'queued';
          seat.submitted = false;
          seat.waitReason = `本机工厂服务暂时不可达，正在第 ${attempt}/${SEAT_RETRY_DELAYS_MS.length} 次自动重试派发`;
          seat.retrySubmitAt = now() + SEAT_RETRY_DELAYS_MS[attempt - 1];
          anyWaiting = true;
          continue;
        }
        seat.state = 'failed';
        seat.error = err?.message || '派发失败';
        seat.finishedAt = Date.now();
        for (const rId of locks.releaseHolder(doc.id, holderId)) wokeRuns.add(rId);
        anyFailed = true;
      }
      continue;
    }

    // Already submitted: inspect progress
    const prevSeatJobId = seat.handle?.jobId || null;
    const prevEmptySince = seat.handle?.emptySince;
    try {
      const status = await driver.inspectSeat({ run: doc, visit, seat, role });
      if (!live()) return { changed, completed: false, wokeRuns: [...wokeRuns] };
      if ((seat.handle?.jobId || null) !== prevSeatJobId || seat.handle?.emptySince !== prevEmptySince) {
        changed = true;
      }
      if (status?.conversation && !seat.conversation) {
        seat.conversation = status.conversation;
        changed = true;
      }
      if (status?.state === 'completed') {
        seat.state = 'completed';
        seat.output = String(status.output ?? '');
        seat.summary = seat.output.slice(0, 600);
        seat.finishedAt = Date.now();
        for (const rId of locks.releaseHolder(doc.id, holderId)) wokeRuns.add(rId);
        changed = true;
      } else if (status?.state === 'failed') {
        seat.state = 'failed';
        seat.error = status.error || '执行失败';
        seat.finishedAt = Date.now();
        for (const rId of locks.releaseHolder(doc.id, holderId)) wokeRuns.add(rId);
        anyFailed = true;
        changed = true;
      } else {
        anyRunning = true;
      }
    } catch (err) {
      if (!live()) return { changed, completed: false, wokeRuns: [...wokeRuns] };
      if (TRANSIENT_DISPATCH_ERRORS.has(err?.code)) {
        anyRunning = true;
        continue;
      }
      seat.state = 'failed';
      seat.error = err?.message || '检查执行状态失败';
      seat.finishedAt = Date.now();
      for (const rId of locks.releaseHolder(doc.id, holderId)) wokeRuns.add(rId);
      anyFailed = true;
      changed = true;
    }
  }

  const allDone = visit.seats.every(s => s.state === 'completed' || s.state === 'failed' || s.state === 'stopped');
  if (allDone) {
    visit.state = anyFailed ? 'failed' : 'completed';
    visit.waitReason = null;
    visit.finishedAt = Date.now();
    changed = true;
  } else if (anyRunning) {
    if (visit.state !== 'running' || visit.waitReason !== null) {
      visit.state = 'running';
      visit.waitReason = null;
      changed = true;
    }
  } else if (anyWaiting) {
    if (visit.state !== 'queued' || visit.waitReason !== '等待执行人空闲') {
      visit.state = 'queued';
      visit.waitReason = '等待执行人空闲';
      changed = true;
    }
  }

  return { changed, completed: allDone, wokeRuns: [...wokeRuns] };
}

module.exports = {
  effectiveOccupancy,
  resolveRole,
  holderIdForSeat,
  holderIdForGroup,
  resourceKeyForRole,
  planVisit,
  ensureGroupLocks,
  releaseGroupsNotContaining,
  runnableVisits,
  advanceVisit
};
