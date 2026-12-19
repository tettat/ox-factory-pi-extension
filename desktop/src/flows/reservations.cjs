'use strict';
const { randomUUID } = require('node:crypto');

class FlowReservations {
  constructor(db) {
    this.db = db;
    this.db.exec([
      'CREATE TABLE IF NOT EXISTS flow_reservations(',
      '  id TEXT PRIMARY KEY,',
      '  resource_key TEXT NOT NULL,',
      '  run_id TEXT NOT NULL,',
      '  scope TEXT NOT NULL,',
      '  holder_id TEXT NOT NULL,',
      '  parent_holder TEXT,',
      '  mode TEXT NOT NULL CHECK(mode IN (\'exclusive\',\'shared\')),',
      '  state TEXT NOT NULL CHECK(state IN (\'active\',\'waiting\')),',
      '  seq INTEGER NOT NULL,',
      '  created_at INTEGER NOT NULL',
      ');',
      'CREATE INDEX IF NOT EXISTS flow_res_resource ON flow_reservations(resource_key, state, seq ASC);',
      'CREATE INDEX IF NOT EXISTS flow_res_run ON flow_reservations(run_id, holder_id);'
    ].join('\n'));
  }

  _nextSeq() {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS nextSeq FROM flow_reservations').get();
    return row ? row.nextSeq : 1;
  }

  _isAncestor(runId, holderId, candidateAncestorId) {
    if (!holderId || !candidateAncestorId) return false;
    if (holderId === candidateAncestorId) return true;
    const rows = this.db.prepare('SELECT holder_id, parent_holder FROM flow_reservations WHERE run_id=?').all(runId);
    const parentMap = new Map();
    for (const r of rows) {
      if (r.parent_holder && !parentMap.has(r.holder_id)) parentMap.set(r.holder_id, r.parent_holder);
    }
    let cur = holderId;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (cur === candidateAncestorId) return true;
      cur = parentMap.get(cur) || null;
    }
    return false;
  }

  _hasActiveAncestor(actives, runId, holderId, parentHolder) {
    for (const act of actives) {
      if (act.run_id === runId && (
        act.holder_id === 'run-owner' ||
        act.holder_id === holderId ||
        act.holder_id === parentHolder ||
        this._isAncestor(runId, parentHolder, act.holder_id)
      )) {
        return true;
      }
    }
    return false;
  }

  _canGrantNow(resourceKey, runId, holderId, parentHolder, mode, mySeq) {
    const actives = this.db.prepare(
      "SELECT run_id, holder_id, mode FROM flow_reservations WHERE resource_key=? AND state='active'"
    ).all(resourceKey);

    let hasActiveAncestor = false;
    for (const act of actives) {
      // Re-entrant inside the same run hierarchy: 'run-owner' is always the root ancestor
      // of every group and seat within the same run, even when intermediate groups have no owner.
      if (act.run_id === runId && (
        act.holder_id === 'run-owner' ||
        act.holder_id === holderId ||
        act.holder_id === parentHolder ||
        this._isAncestor(runId, parentHolder, act.holder_id)
      )) {
        hasActiveAncestor = true;
        continue;
      }
      if (mode === 'exclusive' || act.mode === 'exclusive') {
        return false;
      }
    }

    // Strict FIFO fairness: if an earlier waiting request exists for a non-ancestor,
    // wait behind it when either request is exclusive.
    // CRITICAL: if this run ALREADY holds an active ancestor lock on this resource,
    // external runs waiting on this resource are waiting for THIS run to finish —
    // blocking our own child seat behind them causes an unrecoverable ABBA deadlock!
    const earlierWaiters = this.db.prepare(
      "SELECT run_id, holder_id, mode FROM flow_reservations WHERE resource_key=? AND state='waiting' AND seq<? ORDER BY seq ASC"
    ).all(resourceKey, mySeq);

    for (const w of earlierWaiters) {
      if (hasActiveAncestor && w.run_id !== runId) continue;
      if (w.run_id === runId && (
        w.holder_id === 'run-owner' ||
        w.holder_id === holderId ||
        w.holder_id === parentHolder ||
        this._isAncestor(runId, parentHolder, w.holder_id)
      )) continue;
      if (mode === 'exclusive' || w.mode === 'exclusive') {
        return false;
      }
    }
    return true;
  }

  acquire({ resourceKey, runId, scope, holderId, parentHolder = null, mode = 'exclusive' }) {
    if (!resourceKey) return { granted: true, reservationId: null };
    const cleanMode = mode === 'shared' ? 'shared' : 'exclusive';

    const existing = this.db.prepare(
      'SELECT id, state, seq FROM flow_reservations WHERE resource_key=? AND run_id=? AND holder_id=?'
    ).get(resourceKey, runId, holderId);
    if (existing) {
      if (existing.state === 'waiting' && this._canGrantNow(resourceKey, runId, holderId, parentHolder, cleanMode, existing.seq)) {
        this.db.prepare("UPDATE flow_reservations SET state='active', parent_holder=? WHERE id=?").run(parentHolder, existing.id);
        return { granted: true, reservationId: existing.id };
      }
      return { granted: existing.state === 'active', reservationId: existing.id };
    }

    const id = randomUUID();
    const seq = this._nextSeq();
    const granted = this._canGrantNow(resourceKey, runId, holderId, parentHolder, cleanMode, seq);
    const state = granted ? 'active' : 'waiting';
    this.db.prepare(
      'INSERT INTO flow_reservations(id, resource_key, run_id, scope, holder_id, parent_holder, mode, state, seq, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)'
    ).run(id, resourceKey, runId, scope, holderId, parentHolder, cleanMode, state, seq, Date.now());
    return { granted, reservationId: id };
  }

  promoteWaiting(resourceKeys) {
    const wokeRunIds = new Set();
    const keysToCheck = Array.isArray(resourceKeys) && resourceKeys.length
      ? [...new Set(resourceKeys)]
      : this.db.prepare("SELECT DISTINCT resource_key FROM flow_reservations WHERE state='waiting'").all().map(r => r.resource_key);

    for (const resourceKey of keysToCheck) {
      let progress = true;
      while (progress) {
        progress = false;
        const actives = this.db.prepare(
          "SELECT run_id, holder_id, mode FROM flow_reservations WHERE resource_key=? AND state='active'"
        ).all(resourceKey);
        const waiters = this.db.prepare(
          "SELECT * FROM flow_reservations WHERE resource_key=? AND state='waiting' ORDER BY seq ASC"
        ).all(resourceKey);
        let blockedByExclusive = false;
        for (const w of waiters) {
          const isReentrantChild = this._hasActiveAncestor(actives, w.run_id, w.holder_id, w.parent_holder);
          if (blockedByExclusive && !isReentrantChild) continue;
          if (this._canGrantNow(resourceKey, w.run_id, w.holder_id, w.parent_holder, w.mode, w.seq)) {
            this.db.prepare("UPDATE flow_reservations SET state='active' WHERE id=?").run(w.id);
            wokeRunIds.add(w.run_id);
            progress = true;
            break;
          } else if (w.mode === 'exclusive') {
            // Do not let unrelated later requests jump ahead of a blocked exclusive FIFO waiter,
            // but still allow re-entrant child seats of the currently active run to avoid deadlock.
            blockedByExclusive = true;
          }
        }
      }
    }
    return [...wokeRunIds];
  }

  releaseHolder(runId, holderId) {
    const rows = this.db.prepare(
      'SELECT resource_key FROM flow_reservations WHERE run_id=? AND holder_id=?'
    ).all(runId, holderId);
    if (!rows.length) return [];
    this.db.prepare('DELETE FROM flow_reservations WHERE run_id=? AND holder_id=?').run(runId, holderId);
    return this.promoteWaiting(rows.map(r => r.resource_key));
  }

  releaseRun(runId) {
    const rows = this.db.prepare(
      'SELECT resource_key FROM flow_reservations WHERE run_id=?'
    ).all(runId);
    if (!rows.length) return [];
    this.db.prepare('DELETE FROM flow_reservations WHERE run_id=?').run(runId);
    return this.promoteWaiting(rows.map(r => r.resource_key));
  }

  holderState(runId, holderId) {
    const rows = this.db.prepare(
      'SELECT state FROM flow_reservations WHERE run_id=? AND holder_id=?'
    ).all(runId, holderId);
    if (!rows.length) return 'none';
    return rows.every(r => r.state === 'active') ? 'active' : 'waiting';
  }

  activeForResource(resourceKey) {
    return this.db.prepare(
      "SELECT run_id AS runId, scope, holder_id AS holderId, mode FROM flow_reservations WHERE resource_key=? AND state='active' ORDER BY seq ASC"
    ).all(resourceKey);
  }
}

module.exports = { FlowReservations };
