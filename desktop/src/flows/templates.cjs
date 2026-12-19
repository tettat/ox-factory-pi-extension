'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { fail, keys, uuid } = require('../core/errors.cjs');

const ROLE_KINDS = new Set(['employee', 'binding', 'session', 'freshSession']);
const OCCUPANCIES = new Set(['exclusive', 'shared', 'decide']);
const NODE_KINDS = new Set(['start', 'task', 'end']);
const MAX_NODES = 120;
const MAX_EDGES = 300;
const MAX_GROUPS = 60;
const MAX_ROLES = 120;

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function trimStr(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function cleanEmployeeRef(ref) {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return null;
  const id = trimStr(ref.id, 200);
  if (!id) return null;
  const sourceId = trimStr(ref.sourceId, 200) || 'local';
  const name = trimStr(ref.name, 120);
  return name ? { sourceId, id, name } : { sourceId, id };
}

function executorKey(role, binding) {
  if (!role) return null;
  if (role.kind === 'employee') {
    const ref = cleanEmployeeRef(role.employee);
    return ref ? `emp:${ref.sourceId}:${ref.id}` : null;
  }
  if (role.kind === 'binding') {
    const ref = cleanEmployeeRef(binding);
    return ref ? `emp:${ref.sourceId}:${ref.id}` : null;
  }
  return null;
}

function sanitizeGraph(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('flowInvalid');
  const title = trimStr(raw.title, 120);
  const brief = trimStr(raw.brief, 4000);
  const owner = trimStr(raw.owner, 120) || null;

  const rawRoles = Array.isArray(raw.roles) ? raw.roles : [];
  if (rawRoles.length > MAX_ROLES) fail('flowInvalid');
  const roleSeen = new Set();
  const roles = [];
  for (const item of rawRoles) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('flowInvalid');
    const id = trimStr(item.id, 120);
    if (!id || roleSeen.has(id)) fail('flowInvalid');
    roleSeen.add(id);
    const kind = ROLE_KINDS.has(item.kind) ? item.kind : fail('flowInvalid');
    const defaultOcc = (kind === 'employee' || kind === 'binding') ? 'exclusive' : 'shared';
    const occupancy = item.occupancy == null ? defaultOcc : (OCCUPANCIES.has(item.occupancy) ? item.occupancy : fail('flowInvalid'));
    const role = {
      id,
      name: trimStr(item.name, 120),
      kind,
      occupancy
    };
    const occupancyNote = trimStr(item.occupancyNote, 500);
    if (occupancyNote) role.occupancyNote = occupancyNote;
    if (kind === 'employee') {
      const emp = cleanEmployeeRef(item.employee);
      if (emp) role.employee = emp;
    } else if (kind === 'session' || kind === 'freshSession') {
      const providerId = trimStr(item.providerId, 60);
      const model = trimStr(item.model, 120);
      const effort = trimStr(item.effort, 32);
      const modelHint = trimStr(item.modelHint, 240);
      if (providerId) role.providerId = providerId;
      if (model) role.model = model;
      if (effort) role.effort = effort;
      if (modelHint) role.modelHint = modelHint;
    }
    roles.push(role);
  }

  const rawGroups = Array.isArray(raw.groups) ? raw.groups : [];
  if (rawGroups.length > MAX_GROUPS) fail('flowInvalid');
  const groupSeen = new Set();
  const groups = [];
  for (const item of rawGroups) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('flowInvalid');
    const id = trimStr(item.id, 120);
    if (!id || groupSeen.has(id)) fail('flowInvalid');
    groupSeen.add(id);
    const x = Number.isFinite(item.x) ? Math.round(item.x) : 0;
    const y = Number.isFinite(item.y) ? Math.round(item.y) : 0;
    const width = Number.isFinite(item.width) ? Math.max(180, Math.min(4000, Math.round(item.width))) : 420;
    const height = Number.isFinite(item.height) ? Math.max(120, Math.min(4000, Math.round(item.height))) : 240;
    const group = { id, title: trimStr(item.title, 120), x, y, width, height };
    const gBrief = trimStr(item.brief, 1500);
    if (gBrief) group.brief = gBrief;
    const parentId = trimStr(item.parentId, 120);
    if (parentId) group.parentId = parentId;
    const gOwner = trimStr(item.owner, 120);
    if (gOwner) group.owner = gOwner;
    groups.push(group);
  }

  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  if (rawNodes.length > MAX_NODES) fail('flowInvalid');
  const nodeSeen = new Set();
  const nodes = [];
  for (const item of rawNodes) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('flowInvalid');
    const id = trimStr(item.id, 120);
    if (!id || nodeSeen.has(id)) fail('flowInvalid');
    nodeSeen.add(id);
    const kind = item.kind == null ? 'task' : (NODE_KINDS.has(item.kind) ? item.kind : fail('flowInvalid'));
    const x = Number.isFinite(item.x) ? Math.round(item.x) : 0;
    const y = Number.isFinite(item.y) ? Math.round(item.y) : 0;
    const executors = [];
    if (Array.isArray(item.executors)) {
      for (const rId of item.executors) {
        const cleanId = trimStr(rId, 120);
        if (cleanId && !executors.includes(cleanId)) executors.push(cleanId);
      }
    }
    const node = { id, kind, title: trimStr(item.title, 120), x, y, executors };
    const nBrief = trimStr(item.brief, 2000);
    if (nBrief) node.brief = nBrief;
    const groupId = trimStr(item.groupId, 120);
    if (groupId) node.groupId = groupId;
    const nOwner = trimStr(item.owner, 120);
    if (nOwner) node.owner = nOwner;
    nodes.push(node);
  }

  const rawEdges = Array.isArray(raw.edges) ? raw.edges : [];
  if (rawEdges.length > MAX_EDGES) fail('flowInvalid');
  const edgeSeen = new Set();
  const edges = [];
  for (const item of rawEdges) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('flowInvalid');
    const id = trimStr(item.id, 120);
    const from = trimStr(item.from, 120);
    const to = trimStr(item.to, 120);
    if (!id || !from || !to || edgeSeen.has(id)) fail('flowInvalid');
    edgeSeen.add(id);
    const edge = { id, from, to };
    const label = trimStr(item.label, 120);
    if (label) edge.label = label;
    const eBrief = trimStr(item.brief, 1500);
    if (eBrief) edge.brief = eBrief;
    const executor = trimStr(item.executor, 120);
    if (executor) edge.executor = executor;
    edges.push(edge);
  }

  return { title, brief, owner, roles, nodes, edges, groups };
}

function validateGraph(raw, publish = false) {
  const graph = sanitizeGraph(raw);
  const roleMap = new Map(graph.roles.map(r => [r.id, r]));
  const groupMap = new Map(graph.groups.map(g => [g.id, g]));
  const nodeMap = new Map(graph.nodes.map(n => [n.id, n]));

  // Verify group parent references and prevent cycles
  for (const g of graph.groups) {
    if (g.parentId && !groupMap.has(g.parentId)) fail('flowInvalid');
    if (g.owner && !roleMap.has(g.owner)) fail('flowInvalid');
    const seen = new Set([g.id]);
    let cur = g.parentId;
    while (cur) {
      if (seen.has(cur)) fail('flowInvalid');
      seen.add(cur);
      cur = groupMap.get(cur)?.parentId;
    }
  }

  if (graph.owner && !roleMap.has(graph.owner)) fail('flowInvalid');

  for (const n of graph.nodes) {
    if (n.groupId && !groupMap.has(n.groupId)) fail('flowInvalid');
    if (n.owner && !roleMap.has(n.owner)) fail('flowInvalid');
    for (const rId of n.executors) {
      if (!roleMap.has(rId)) fail('flowInvalid');
    }
  }

  for (const e of graph.edges) {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) fail('flowInvalid');
    if (e.executor && !roleMap.has(e.executor)) fail('flowInvalid');
  }

  if (!publish) return graph;

  // Strict publish requirements
  if (!graph.title) fail('flowInvalid');
  if (!graph.owner || !roleMap.has(graph.owner)) fail('flowInvalid');
  const ownerRole = roleMap.get(graph.owner);
  if (ownerRole.kind === 'freshSession') fail('flowInvalid');
  if (ownerRole.kind === 'employee' && !ownerRole.employee) fail('flowInvalid');

  for (const r of graph.roles) {
    if (!r.name) fail('flowInvalid');
    if (r.kind === 'employee' && !r.employee) fail('flowInvalid');
  }

  if (graph.nodes.length === 0) fail('flowInvalid');
  const starts = graph.nodes.filter(n => n.kind === 'start');
  if (starts.length !== 1) fail('flowInvalid');

  for (const n of graph.nodes) {
    if (!n.title) fail('flowInvalid');
    if (n.kind === 'task' && n.executors.length === 0) fail('flowInvalid');
  }

  return graph;
}

function bindingsFor(graph) {
  const used = new Set();
  if (graph.owner) used.add(graph.owner);
  for (const g of graph.groups || []) if (g.owner) used.add(g.owner);
  for (const n of graph.nodes || []) {
    if (n.owner) used.add(n.owner);
    for (const rId of n.executors || []) used.add(rId);
  }
  for (const e of graph.edges || []) if (e.executor) used.add(e.executor);

  const roles = (graph.roles || []).filter(r => used.has(r.id));
  return {
    bindings: roles.filter(r => r.kind === 'binding').map(r => ({
      roleId: r.id,
      name: r.name,
      occupancy: r.occupancy,
      occupancyNote: r.occupancyNote || ''
    })),
    occupancyChoices: roles.filter(r => r.occupancy === 'decide').map(r => ({
      roleId: r.id,
      name: r.name,
      kind: r.kind,
      occupancyNote: r.occupancyNote || ''
    }))
  };
}

class FlowTemplates {
  constructor(db, changed = () => {}) {
    this.db = db;
    this.changed = changed;
    this.db.exec([
      'CREATE TABLE IF NOT EXISTS flow_templates(',
      '  id TEXT PRIMARY KEY,',
      '  title TEXT NOT NULL,',
      '  brief TEXT NOT NULL,',
      '  graph_json TEXT NOT NULL,',
      '  revision INTEGER NOT NULL,',
      '  published_id TEXT,',
      '  published_revision INTEGER,',
      '  created_by TEXT NOT NULL DEFAULT \'ui\',',
      '  created_at INTEGER NOT NULL,',
      '  updated_at INTEGER NOT NULL',
      ');',
      'CREATE INDEX IF NOT EXISTS flow_templates_recent ON flow_templates(updated_at DESC, id DESC);',
      'CREATE TABLE IF NOT EXISTS flow_publications(',
      '  id TEXT PRIMARY KEY,',
      '  template_id TEXT NOT NULL REFERENCES flow_templates(id),',
      '  revision INTEGER NOT NULL,',
      '  title TEXT NOT NULL,',
      '  graph_json TEXT NOT NULL,',
      '  published_at INTEGER NOT NULL',
      ');',
      'CREATE TABLE IF NOT EXISTS flow_template_ops(',
      '  op TEXT PRIMARY KEY,',
      '  template_id TEXT NOT NULL,',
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

  _summary(row) {
    const graph = JSON.parse(row.graph_json);
    const req = bindingsFor(graph);
    return {
      id: row.id,
      title: row.title || '未命名协作流程',
      brief: row.brief || '',
      revision: row.revision,
      publishedId: row.published_id || null,
      publishedRevision: row.published_revision ?? null,
      hasUnpublishedChanges: Boolean(!row.published_id || row.published_revision !== row.revision),
      nodeCount: graph.nodes.length,
      roleCount: graph.roles.length,
      bindingCount: req.bindings.length,
      createdBy: row.created_by || 'ui',
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  _detail(row) {
    const graph = JSON.parse(row.graph_json);
    const pub = row.published_id
      ? this.db.prepare('SELECT id, revision, title, graph_json, published_at FROM flow_publications WHERE id=?').get(row.published_id)
      : null;
    return {
      ...this._summary(row),
      graph,
      published: pub ? {
        id: pub.id,
        revision: pub.revision,
        title: pub.title,
        graph: JSON.parse(pub.graph_json),
        publishedAt: pub.published_at,
        requirements: bindingsFor(JSON.parse(pub.graph_json))
      } : null,
      requirements: bindingsFor(graph)
    };
  }

  list(input = {}) {
    keys(input, []);
    const rows = this.db.prepare('SELECT * FROM flow_templates ORDER BY updated_at DESC, id DESC LIMIT 200').all();
    return { items: rows.map(r => this._summary(r)) };
  }

  get(input) {
    keys(input, ['id']);
    if (!uuid(input.id)) fail('flowInvalid');
    const row = this.db.prepare('SELECT * FROM flow_templates WHERE id=?').get(input.id);
    if (!row) fail('flowNotFound');
    return this._detail(row);
  }

  getPublication(pubId) {
    if (!uuid(pubId)) fail('flowInvalid');
    const row = this.db.prepare('SELECT * FROM flow_publications WHERE id=?').get(pubId);
    if (!row) fail('flowNotFound');
    return {
      id: row.id,
      templateId: row.template_id,
      revision: row.revision,
      title: row.title,
      graph: JSON.parse(row.graph_json),
      publishedAt: row.published_at
    };
  }

  save(input, actor = 'ui') {
    keys(input, ['id', 'expectedRevision', 'operationId', 'graph']);
    const op = input.operationId || null;
    if (op !== null && !uuid(op)) fail('flowInvalid');
    if (input.id !== undefined && input.id !== null && !uuid(input.id)) fail('flowInvalid');
    if (input.expectedRevision !== undefined && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)) {
      fail('flowInvalid');
    }
    const graph = validateGraph(input.graph, false);
    const fp = digest(['save', input.id || null, input.expectedRevision ?? null, graph]);

    const result = this.tx(() => {
      if (op) {
        const old = this.db.prepare('SELECT kind, fp, result_json FROM flow_template_ops WHERE op=?').get(op);
        if (old) {
          if (old.kind !== 'save' || old.fp !== fp) fail('conflict');
          return { detail: JSON.parse(old.result_json), duplicate: true };
        }
      }

      const now = Date.now();
      let id = input.id || null;
      let revision = 1;
      if (id) {
        const existing = this.db.prepare('SELECT * FROM flow_templates WHERE id=?').get(id);
        if (!existing) fail('flowNotFound');
        if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
          fail('flowConflict');
        }
        revision = existing.revision + 1;
        this.db.prepare('UPDATE flow_templates SET title=?, brief=?, graph_json=?, revision=?, updated_at=? WHERE id=?')
          .run(graph.title, graph.brief, JSON.stringify(graph), revision, now, id);
      } else {
        if (input.expectedRevision !== undefined && input.expectedRevision !== 0) fail('flowConflict');
        id = randomUUID();
        this.db.prepare(
          'INSERT INTO flow_templates(id, title, brief, graph_json, revision, published_id, published_revision, created_by, created_at, updated_at) VALUES(?,?,?,?,?,NULL,NULL,?,?,?)'
        ).run(id, graph.title, graph.brief, JSON.stringify(graph), 1, actor === 'agent' ? 'agent' : 'ui', now, now);
      }

      const row = this.db.prepare('SELECT * FROM flow_templates WHERE id=?').get(id);
      const detail = this._detail(row);
      if (op) {
        this.db.prepare('INSERT INTO flow_template_ops(op, template_id, kind, fp, result_json, created_at) VALUES(?,?,?,?,?,?)')
          .run(op, id, 'save', fp, JSON.stringify(detail), now);
      }
      return { detail, duplicate: false };
    });

    if (!result.duplicate) this.changed({ type: 'flows.changed', templateId: result.detail.id });
    return result.detail;
  }

  publish(input) {
    keys(input, ['id', 'expectedRevision', 'operationId']);
    if (!uuid(input.id)) fail('flowInvalid');
    const op = input.operationId || null;
    if (op !== null && !uuid(op)) fail('flowInvalid');
    if (input.expectedRevision !== undefined && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)) {
      fail('flowInvalid');
    }
    const fp = digest(['publish', input.id, input.expectedRevision ?? null]);

    const result = this.tx(() => {
      if (op) {
        const old = this.db.prepare('SELECT kind, fp, result_json FROM flow_template_ops WHERE op=?').get(op);
        if (old) {
          if (old.kind !== 'publish' || old.fp !== fp) fail('conflict');
          return { detail: JSON.parse(old.result_json), duplicate: true };
        }
      }

      const existing = this.db.prepare('SELECT * FROM flow_templates WHERE id=?').get(input.id);
      if (!existing) fail('flowNotFound');
      if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
        fail('flowConflict');
      }

      const graph = validateGraph(JSON.parse(existing.graph_json), true);
      const now = Date.now();
      const pubId = randomUUID();
      this.db.prepare(
        'INSERT INTO flow_publications(id, template_id, revision, title, graph_json, published_at) VALUES(?,?,?,?,?,?)'
      ).run(pubId, existing.id, existing.revision, graph.title, JSON.stringify(graph), now);
      this.db.prepare(
        'UPDATE flow_templates SET published_id=?, published_revision=?, updated_at=? WHERE id=?'
      ).run(pubId, existing.revision, now, existing.id);

      const row = this.db.prepare('SELECT * FROM flow_templates WHERE id=?').get(existing.id);
      const detail = this._detail(row);
      if (op) {
        this.db.prepare('INSERT INTO flow_template_ops(op, template_id, kind, fp, result_json, created_at) VALUES(?,?,?,?,?,?)')
          .run(op, existing.id, 'publish', fp, JSON.stringify(detail), now);
      }
      return { detail, duplicate: false };
    });

    if (!result.duplicate) this.changed({ type: 'flows.changed', templateId: result.detail.id });
    return result.detail;
  }
}

module.exports = {
  FlowTemplates,
  ROLE_KINDS,
  OCCUPANCIES,
  NODE_KINDS,
  cleanEmployeeRef,
  executorKey,
  sanitizeGraph,
  validateGraph,
  bindingsFor
};
