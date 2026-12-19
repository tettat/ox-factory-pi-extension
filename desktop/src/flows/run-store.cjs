'use strict';
const { createHash } = require('node:crypto');
const { fail, uuid } = require('../core/errors.cjs');

const TERMINAL_STATES = new Set(['completed', 'failed', 'stopped']);
function historyCursor(template, row) {
  return Buffer.from(JSON.stringify([1,template||'',row.created_at,row.seq,row.id])).toString('base64url');
}
function historyAnchor(cursor, template) {
  if (cursor===undefined) return null;
  if (typeof cursor!=='string' || cursor.length>240 || !/^[A-Za-z0-9_-]+$/.test(cursor)) fail('flowInvalid');
  let a;
  try {a=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));}catch{fail('flowInvalid');}
  if(!Array.isArray(a) || a.length!==5 || a[0]!==1 || a[1]!==(template||'') ||
      !Number.isSafeInteger(a[2]) || a[2]<0 || !Number.isSafeInteger(a[3]) || a[3]<1 || !uuid(a[4]))fail('flowInvalid');
  return a.slice(2);
}

function deterministicUuid(parts) {
  const h = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

class RunStore {
  constructor(db) {
    this.db = db;
    this.db.exec([
      'CREATE TABLE IF NOT EXISTS flow_runs(',
      '  id TEXT PRIMARY KEY,',
      '  seq INTEGER NOT NULL,',
      '  template_id TEXT NOT NULL,',
      '  publication_id TEXT NOT NULL,',
      '  title TEXT NOT NULL,',
      '  state TEXT NOT NULL CHECK(state IN (\'queued\',\'running\',\'waiting\',\'completed\',\'failed\',\'stopped\')),',
      '  state_json TEXT NOT NULL,',
      '  created_at INTEGER NOT NULL,',
      '  updated_at INTEGER NOT NULL,',
      '  finished_at INTEGER',
      ');',
      'CREATE INDEX IF NOT EXISTS flow_runs_recent ON flow_runs(created_at DESC, seq DESC);',
      'CREATE INDEX IF NOT EXISTS flow_history_all ON flow_runs(created_at DESC, seq DESC, id DESC);',
      'CREATE INDEX IF NOT EXISTS flow_history_template ON flow_runs(template_id, created_at DESC, seq DESC, id DESC);',
      'CREATE INDEX IF NOT EXISTS flow_runs_template ON flow_runs(template_id, created_at DESC);',
      'CREATE INDEX IF NOT EXISTS flow_runs_state ON flow_runs(state);',
      "CREATE INDEX IF NOT EXISTS flow_runs_wake_at ON flow_runs(json_extract(state_json,'$.wakeAt')) WHERE state='waiting';",
      'CREATE TABLE IF NOT EXISTS flow_run_ops(',
      '  op TEXT PRIMARY KEY,',
      '  run_id TEXT NOT NULL,',
      '  kind TEXT NOT NULL,',
      '  fp TEXT NOT NULL,',
      '  result_json TEXT NOT NULL,',
      '  created_at INTEGER NOT NULL',
      ');'
    ].join('\n'));
  }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  nextSeq(templateId) {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS nextSeq FROM flow_runs WHERE template_id=?').get(templateId);
    return row ? row.nextSeq : 1;
  }

  create(doc) {
    this.db.prepare(
      'INSERT INTO flow_runs(id, seq, template_id, publication_id, title, state, state_json, created_at, updated_at, finished_at) VALUES(?,?,?,?,?,?,?,?,?,?)'
    ).run(
      doc.id,
      doc.seq,
      doc.templateId,
      doc.publicationId,
      doc.title,
      doc.state,
      JSON.stringify(doc),
      doc.createdAt,
      doc.updatedAt,
      doc.finishedAt ?? null
    );
    return doc;
  }

  raw(id) {
    if (!uuid(id)) fail('flowInvalid');
    const row = this.db.prepare('SELECT state_json FROM flow_runs WHERE id=?').get(id);
    if (!row) fail('flowNotFound');
    return JSON.parse(row.state_json);
  }

  save(doc) {
    doc.updatedAt = Date.now();
    if (TERMINAL_STATES.has(doc.state) && !doc.finishedAt) {
      doc.finishedAt = doc.updatedAt;
    }
    this.db.prepare(
      'UPDATE flow_runs SET state=?, state_json=?, updated_at=?, finished_at=? WHERE id=?'
    ).run(doc.state, JSON.stringify(doc), doc.updatedAt, doc.finishedAt ?? null, doc.id);
    return doc;
  }

  findOp(op) {
    return this.db.prepare('SELECT run_id AS runId, kind, fp, result_json AS resultJson FROM flow_run_ops WHERE op=?').get(op) || null;
  }

  recordOp(op, runId, kind, fp, result) {
    this.db.prepare(
      'INSERT INTO flow_run_ops(op, run_id, kind, fp, result_json, created_at) VALUES(?,?,?,?,?,?)'
    ).run(op, runId, kind, fp, JSON.stringify(result), Date.now());
  }

  activeRunIds(now = Date.now()) {
    return this.db.prepare(
      "SELECT id FROM flow_runs WHERE state IN ('queued','running') OR (state='waiting' AND json_extract(state_json,'$.wakeAt') <= ?) ORDER BY created_at ASC, seq ASC"
    ).all(now).map(r => r.id);
  }

  live(id) {
    return Boolean(this.db.prepare("SELECT 1 FROM flow_runs WHERE id=? AND state NOT IN ('completed','failed','stopped')").get(id));
  }

  pollDelay(now, pollMs) {
    if (this.db.prepare("SELECT 1 FROM flow_runs WHERE state IN ('queued','running') LIMIT 1").get()) return pollMs;
    const at = this.db.prepare("SELECT MIN(json_extract(state_json,'$.wakeAt')) AS at FROM flow_runs WHERE state='waiting' AND json_extract(state_json,'$.wakeAt') IS NOT NULL").get().at;
    return at == null ? null : Math.max(1, at - now);
  }

  recoverLegacyFormatWaits(now, reason) {
    // Only the old engine-generated formatting dead end is unambiguous. Never
    // reinterpret an existing user's approval/pause as permission to run a job.
    this.db.prepare(`UPDATE flow_runs SET state_json=json_set(state_json,'$.waitMode','protocol','$.wakeAt',?)
      WHERE state='waiting' AND json_extract(state_json,'$.waitMode') IS NULL
      AND json_extract(state_json,'$.parseRetryCount')>=2 AND json_extract(state_json,'$.waitReason')=?`).run(now, reason);
  }

  summary(doc) {
    const visits = doc.visits || [];
    const activeVisit = [...visits].reverse().find(v => v.state === 'running' || v.state === 'queued') || visits.at(-1) || null;
    const latestReport = (doc.reports || []).at(-1) || null;
    return {
      id: doc.id,
      seq: doc.seq,
      templateId: doc.templateId,
      publicationId: doc.publicationId,
      title: doc.title,
      state: doc.state,
      waitReason: doc.waitReason || null,
      waitMode: doc.state === 'waiting' ? (doc.waitMode || 'user') : null,
      wakeAt: doc.state === 'waiting' ? (doc.wakeAt ?? null) : null,
      error: doc.error || null,
      owner: doc.owner,
      currentNodeId: activeVisit ? activeVisit.nodeId : null,
      currentNodeTitle: activeVisit ? activeVisit.nodeTitle : null,
      latestReport: latestReport ? { id: latestReport.id, text: latestReport.text, createdAt: latestReport.createdAt } : null,
      reportCount: (doc.reports || []).length,
      interventionCount: (doc.interventions || []).length,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      finishedAt: doc.finishedAt ?? null
    };
  }

  detail(doc) {
    return {
      ...this.summary(doc),
      input: doc.input,
      graph: doc.graph,
      bindings: doc.bindings,
      occupancyOverrides: doc.occupancyOverrides || {},
      visits: (doc.visits || []).map(v => ({
        id: v.id,
        nodeId: v.nodeId,
        nodeTitle: v.nodeTitle,
        viaEdgeId: v.viaEdgeId || null,
        viaEdgeLabel: v.viaEdgeLabel || null,
        round: v.round || 1,
        state: v.state,
        waitReason: v.waitReason || null,
        startedAt: v.startedAt,
        finishedAt: v.finishedAt ?? null,
        seats: (v.seats || []).map(s => ({
          seatId: s.seatId,
          roleId: s.roleId,
          roleName: s.roleName,
          kind: s.kind,
          occupancy: s.occupancy,
          state: s.state,
          waitReason: s.waitReason || null,
          conversation: s.conversation || null,
          startedAt: s.startedAt,
          finishedAt: s.finishedAt ?? null,
          summary: s.summary || null,
          error: s.error || null
        }))
      })),
      // Strictly coordinator-published progress reports (never seat outputs or raw prompts).
      reports: (doc.reports || []).map(r => ({
        id: r.id,
        text: r.text,
        nodeId: r.nodeId || null,
        createdAt: r.createdAt
      })),
      // Strictly user interventions sent to the flow coordinator.
      interventions: (doc.interventions || []).map(m => ({
        id: m.id,
        text: m.text,
        delivered: Boolean(m.delivered),
        createdAt: m.createdAt
      })),
      result: doc.result || null
    };
  }

  list({ templateId, limit = 50, cursor } = {}) {
    const safeLimit = Math.max(1, Math.min(100, Number.isSafeInteger(limit) ? limit : 50));
    const anchor=historyAnchor(cursor,templateId),where=[],params=[];
    if(templateId){where.push('template_id=?');params.push(templateId);}
    if(anchor){where.push('(created_at,seq,id)<(?,?,?)');params.push(...anchor);}
    const rows=this.db.prepare('SELECT id,created_at,seq,state_json FROM flow_runs '+
      (where.length?'WHERE '+where.join(' AND ')+' ':'')+'ORDER BY created_at DESC,seq DESC,id DESC LIMIT ?').all(...params,safeLimit+1);
    const more=rows.length>safeLimit;
    if(more)rows.pop();
    return { items:rows.map(r=>this.summary(JSON.parse(r.state_json))), nextCursor:more?historyCursor(templateId,rows.at(-1)):null };
  }
}

module.exports = { RunStore, TERMINAL_STATES, deterministicUuid };
