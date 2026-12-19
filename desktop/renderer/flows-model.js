'use strict';
(function initFlowsModel(root) {
  const GRID_SIZE = 20;

  const ROLE_KIND_META = Object.freeze({
    employee: Object.freeze({ label: '固定员工', short: '员工', tag: 'employee' }),
    binding: Object.freeze({ label: '动态员工', short: '动态', tag: 'dynamic' }),
    session: Object.freeze({ label: '持续会话', short: '会话', tag: 'session' }),
    freshSession: Object.freeze({ label: '临时会话', short: '临时会话', tag: 'fresh' })
  });

  const OCCUPANCY_META = Object.freeze({
    exclusive: Object.freeze({ label: '独占' }),
    shared: Object.freeze({ label: '兼职' }),
    decide: Object.freeze({ label: '按说明判断' })
  });

  const NODE_KIND_META = Object.freeze({
    start: Object.freeze({ label: '开始' }),
    task: Object.freeze({ label: '执行节点' }),
    end: Object.freeze({ label: '结束' })
  });

  const RUN_STATE_META = Object.freeze({
    queued: Object.freeze({ label: '排队中', tone: 'warn', active: true }),
    running: Object.freeze({ label: '运行中', tone: 'working', active: true }),
    waiting: Object.freeze({ label: '等待中', tone: 'warn', active: true }),
    completed: Object.freeze({ label: '已完成', tone: 'ok', active: false }),
    failed: Object.freeze({ label: '失败', tone: 'err', active: false }),
    stopped: Object.freeze({ label: '已停止', tone: 'muted', active: false })
  });

  const SEAT_STATE_META = Object.freeze({
    idle: Object.freeze({ label: '', tone: 'muted' }),
    queued: Object.freeze({ label: '排队中', tone: 'warn' }),
    running: Object.freeze({ label: '工作中', tone: 'working' }),
    working: Object.freeze({ label: '工作中', tone: 'working' }),
    completed: Object.freeze({ label: '完成', tone: 'ok' }),
    failed: Object.freeze({ label: '失败', tone: 'err' }),
    stopped: Object.freeze({ label: '已停止', tone: 'muted' })
  });

  function makeLocalId(prefix) {
    return String(prefix || 'id') + '_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
  }

  function createEmptyGraph({ withStart = true } = {}) {
    return {
      title: '',
      brief: '',
      owner: null,
      roles: [],
      groups: [],
      nodes: withStart
        ? [{ id: 'n_start', kind: 'start', title: '开始', brief: '', x: 60, y: 160, executors: [] }]
        : [],
      edges: []
    };
  }

  function cloneGraph(raw) {
    const g = raw && typeof raw === 'object' ? raw : createEmptyGraph({ withStart: false });
    return {
      title: typeof g.title === 'string' ? g.title : '',
      brief: typeof g.brief === 'string' ? g.brief : '',
      owner: typeof g.owner === 'string' && g.owner ? g.owner : null,
      roles: Array.isArray(g.roles) ? g.roles.map(r => ({
        ...r,
        ...(r && r.employee ? { employee: { ...r.employee } } : {})
      })) : [],
      groups: Array.isArray(g.groups) ? g.groups.map(gr => ({ ...gr })) : [],
      nodes: Array.isArray(g.nodes) ? g.nodes.map(n => ({
        ...n,
        executors: Array.isArray(n.executors) ? n.executors.slice() : []
      })) : [],
      edges: Array.isArray(g.edges) ? g.edges.map(e => ({ ...e })) : []
    };
  }

  function sanitizeGraphForWire(raw) {
    const src = raw && typeof raw === 'object' ? raw : createEmptyGraph({ withStart: false });
    const trim = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

    const roles = (Array.isArray(src.roles) ? src.roles : [])
      .filter(r => r && typeof r === 'object' && trim(r.id, 120))
      .map(r => {
        const kind = Object.prototype.hasOwnProperty.call(ROLE_KIND_META, r.kind) ? r.kind : 'session';
        const defOcc = (kind === 'employee' || kind === 'binding') ? 'exclusive' : 'shared';
        const occupancy = Object.prototype.hasOwnProperty.call(OCCUPANCY_META, r.occupancy) ? r.occupancy : defOcc;
        const out = {
          id: trim(r.id, 120),
          name: trim(r.name, 120),
          kind,
          occupancy
        };
        const occNote = trim(r.occupancyNote, 500);
        if (occNote) out.occupancyNote = occNote;
        if (kind === 'employee' && r.employee && typeof r.employee === 'object' && trim(r.employee.id, 200)) {
          out.employee = {
            sourceId: trim(r.employee.sourceId, 200) || 'local',
            id: trim(r.employee.id, 200),
            ...(trim(r.employee.name, 120) ? { name: trim(r.employee.name, 120) } : {})
          };
        } else if (kind === 'session' || kind === 'freshSession') {
          const pid = trim(r.providerId, 60);
          const model = trim(r.model, 120);
          const effort = trim(r.effort, 32);
          const hint = trim(r.modelHint, 240);
          if (pid) out.providerId = pid;
          if (model) out.model = model;
          if (effort) out.effort = effort;
          if (hint) out.modelHint = hint;
        }
        return out;
      });

    const roleIds = new Set(roles.map(r => r.id));

    const groups = (Array.isArray(src.groups) ? src.groups : [])
      .filter(g => g && typeof g === 'object' && trim(g.id, 120))
      .map(g => {
        const out = {
          id: trim(g.id, 120),
          title: trim(g.title, 120),
          x: Number.isFinite(g.x) ? Math.round(g.x) : 0,
          y: Number.isFinite(g.y) ? Math.round(g.y) : 0,
          width: Number.isFinite(g.width) ? Math.max(180, Math.min(4000, Math.round(g.width))) : 420,
          height: Number.isFinite(g.height) ? Math.max(120, Math.min(4000, Math.round(g.height))) : 240
        };
        const brief = trim(g.brief, 1500);
        if (brief) out.brief = brief;
        const pid = trim(g.parentId, 120);
        if (pid) out.parentId = pid;
        const owner = trim(g.owner, 120);
        if (owner && roleIds.has(owner)) out.owner = owner;
        return out;
      });

    const groupIds = new Set(groups.map(g => g.id));
    for (const g of groups) {
      if (g.parentId && !groupIds.has(g.parentId)) delete g.parentId;
    }

    const nodes = (Array.isArray(src.nodes) ? src.nodes : [])
      .filter(n => n && typeof n === 'object' && trim(n.id, 120))
      .map(n => {
        const kind = Object.prototype.hasOwnProperty.call(NODE_KIND_META, n.kind) ? n.kind : 'task';
        const executors = [];
        if (Array.isArray(n.executors)) {
          for (const rid of n.executors) {
            const clean = trim(rid, 120);
            if (clean && roleIds.has(clean) && !executors.includes(clean)) executors.push(clean);
          }
        }
        const out = {
          id: trim(n.id, 120),
          kind,
          title: trim(n.title, 120),
          x: Number.isFinite(n.x) ? Math.round(n.x) : 0,
          y: Number.isFinite(n.y) ? Math.round(n.y) : 0,
          executors
        };
        const brief = trim(n.brief, 2000);
        if (brief) out.brief = brief;
        const gid = trim(n.groupId, 120);
        if (gid && groupIds.has(gid)) out.groupId = gid;
        const owner = trim(n.owner, 120);
        if (owner && roleIds.has(owner)) out.owner = owner;
        return out;
      });

    const nodeIds = new Set(nodes.map(n => n.id));

    const edges = (Array.isArray(src.edges) ? src.edges : [])
      .filter(e => e && typeof e === 'object' && trim(e.id, 120) && nodeIds.has(trim(e.from, 120)) && nodeIds.has(trim(e.to, 120)))
      .map(e => {
        const out = {
          id: trim(e.id, 120),
          from: trim(e.from, 120),
          to: trim(e.to, 120)
        };
        const label = trim(e.label, 120);
        if (label) out.label = label;
        const brief = trim(e.brief, 1500);
        if (brief) out.brief = brief;
        const exec = trim(e.executor, 120);
        if (exec && roleIds.has(exec)) out.executor = exec;
        return out;
      });

    const ownerId = trim(src.owner, 120);
    return {
      title: trim(src.title, 120),
      brief: trim(src.brief, 4000),
      owner: ownerId && roleIds.has(ownerId) ? ownerId : null,
      roles,
      nodes,
      edges,
      groups
    };
  }

  function validateForPublish(rawGraph) {
    const g = sanitizeGraphForWire(rawGraph);
    const issues = [];
    const roleMap = new Map(g.roles.map(r => [r.id, r]));

    if (!g.title) issues.push('请填写流程名称');
    if (!g.owner || !roleMap.has(g.owner)) {
      issues.push('请点击流程大框左上角指定流程负责人');
    } else {
      const ownerRole = roleMap.get(g.owner);
      if (ownerRole.kind === 'freshSession') {
        issues.push('流程负责人不能使用临时会话');
      }
      if (ownerRole.kind === 'employee' && !ownerRole.employee) {
        issues.push('请为流程负责人选择具体员工');
      }
    }

    for (const r of g.roles) {
      if (!r.name) issues.push('存在未命名的执行人角色');
      if (r.kind === 'employee' && !r.employee) {
        issues.push('固定员工「' + (r.name || r.id) + '」尚未绑定具体员工');
      }
    }

    const starts = g.nodes.filter(n => n.kind === 'start');
    if (starts.length === 0) issues.push('流程需要 1 个开始节点');
    else if (starts.length > 1) issues.push('流程只能有 1 个开始节点');

    if (g.nodes.length === 0) issues.push('请至少添加一个节点');

    for (const n of g.nodes) {
      if (!n.title) issues.push('存在未命名的节点');
      if (n.kind === 'task' && n.executors.length === 0) {
        issues.push('节点「' + (n.title || n.id) + '」至少需要配置 1 位执行人');
      }
    }

    return { ok: issues.length === 0, issues, graph: g };
  }

  function extractStartRequirements(rawGraph) {
    const g = sanitizeGraphForWire(rawGraph);
    const used = new Set();
    if (g.owner) used.add(g.owner);
    for (const gr of g.groups) if (gr.owner) used.add(gr.owner);
    for (const n of g.nodes) {
      if (n.owner) used.add(n.owner);
      for (const rid of n.executors) used.add(rid);
    }
    for (const e of g.edges) if (e.executor) used.add(e.executor);

    const activeRoles = g.roles.filter(r => used.has(r.id));
    return {
      bindings: activeRoles
        .filter(r => r.kind === 'binding')
        .map(r => ({
          roleId: r.id,
          name: r.name || '动态员工',
          occupancy: r.occupancy,
          occupancyNote: r.occupancyNote || ''
        })),
      occupancyChoices: activeRoles
        .filter(r => r.occupancy === 'decide')
        .map(r => ({
          roleId: r.id,
          name: r.name || r.id,
          kind: r.kind,
          occupancyNote: r.occupancyNote || ''
        }))
    };
  }

  function pruneUnusedRoles(graph) {
    const used = new Set();
    if (graph.owner) used.add(graph.owner);
    for (const gr of graph.groups || []) if (gr.owner) used.add(gr.owner);
    for (const n of graph.nodes || []) {
      if (n.owner) used.add(n.owner);
      for (const rid of n.executors || []) used.add(rid);
    }
    for (const e of graph.edges || []) if (e.executor) used.add(e.executor);
    // Reusable pool roles (binding = 动态员工, session = 持续会话) live at flow level and are explicitly removed from the left pool.
    graph.roles = (graph.roles || []).filter(r => r && (r.kind === 'binding' || r.kind === 'session' || used.has(r.id)));
    return graph;
  }

  function estimateNodeSize(node, measuredSizes) {
    if (measuredSizes && measuredSizes[node.id]) {
      const m = measuredSizes[node.id];
      if (m.w > 0 && m.h > 0) return { w: m.w, h: m.h };
    }
    if (node.kind === 'start' || node.kind === 'end') return { w: 168, h: 46 };
    const execCount = Array.isArray(node.executors) ? node.executors.length : 0;
    const h = 72 + (node.brief ? 34 : 0) + Math.max(1, execCount) * 34;
    return { w: 256, h: Math.max(92, h) };
  }

  function computeFrameRect(graph, measuredSizes) {
    const nodes = (graph && Array.isArray(graph.nodes)) ? graph.nodes : [];
    const groups = (graph && Array.isArray(graph.groups)) ? graph.groups : [];
    if (nodes.length === 0 && groups.length === 0) {
      return { x: 20, y: 40, w: 920, h: 360 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const n of nodes) {
      const sz = estimateNodeSize(n, measuredSizes);
      minX = Math.min(minX, n.x - 36);
      minY = Math.min(minY, n.y - 72);
      maxX = Math.max(maxX, n.x + sz.w + 42);
      maxY = Math.max(maxY, n.y + sz.h + 92);
    }
    for (const g of groups) {
      minX = Math.min(minX, g.x - 32);
      minY = Math.min(minY, g.y - 56);
      maxX = Math.max(maxX, g.x + (g.width || 420) + 38);
      maxY = Math.max(maxY, g.y + (g.height || 240) + 74);
    }
    const w = Math.max(640, maxX - minX);
    const h = Math.max(320, maxY - minY);
    return { x: Math.round(minX), y: Math.round(minY), w: Math.round(w), h: Math.round(h) };
  }

  function computeEdgeGeometry(fromNode, toNode, measuredSizes) {
    const fs = estimateNodeSize(fromNode, measuredSizes);
    const ts = estimateNodeSize(toNode, measuredSizes);

    // Self-loop: graceful arc above the node
    if (fromNode.id === toNode.id) {
      const sx = fromNode.x + fs.w * 0.65;
      const sy = fromNode.y;
      const ex = fromNode.x + fs.w * 0.35;
      const ey = fromNode.y;
      const topY = fromNode.y - 68;
      const d = `M ${sx} ${sy} C ${sx + 38} ${topY}, ${ex - 38} ${topY}, ${ex} ${ey}`;
      return { d, lx: Math.round(fromNode.x + fs.w * 0.5), ly: Math.round(topY + 12), isBack: true };
    }

    const fcx = fromNode.x + fs.w / 2;
    const fcy = fromNode.y + fs.h / 2;
    const tcx = toNode.x + ts.w / 2;
    const tcy = toNode.y + ts.h / 2;
    const dx = tcx - fcx;
    const isBack = dx < -24;

    if (isBack) {
      const sx = Math.round(fromNode.x + fs.w * 0.42);
      const sy = Math.round(fromNode.y + fs.h);
      const ex = Math.round(toNode.x + ts.w * 0.58);
      const ey = Math.round(toNode.y + ts.h);
      const midY = Math.max(sy, ey) + 64;
      const d = `M ${sx} ${sy} C ${sx} ${midY}, ${ex} ${midY}, ${ex} ${ey}`;
      return {
        d,
        lx: Math.round((sx + ex) / 2),
        ly: Math.round(0.125 * sy + 0.75 * midY + 0.125 * ey),
        isBack: true
      };
    }

    const sx = Math.round(fromNode.x + fs.w);
    const sy = Math.round(fcy);
    const ex = Math.round(toNode.x);
    const ey = Math.round(tcy);
    const pull = Math.max(48, Math.min(130, Math.abs(ex - sx) * 0.45));
    const d = `M ${sx} ${sy} C ${Math.round(sx + pull)} ${sy}, ${Math.round(ex - pull)} ${ey}, ${ex} ${ey}`;
    return {
      d,
      lx: Math.round((sx + ex) / 2),
      ly: Math.round((sy + ey) / 2 - 2),
      isBack: false
    };
  }

  function computeSnapMove({ movingId, rawX, rawY, w, h, graph, snap = true, measuredSizes = null }) {
    if (!snap) {
      return { x: Math.round(rawX), y: Math.round(rawY), guides: [] };
    }
    let x = Math.round(rawX / GRID_SIZE) * GRID_SIZE;
    let y = Math.round(rawY / GRID_SIZE) * GRID_SIZE;
    const guides = [];
    let bestDx = 9;
    let bestDy = 9;
    let gx = null;
    let gy = null;

    for (const p of (graph?.nodes || [])) {
      if (p.id === movingId) continue;
      const ps = estimateNodeSize(p, measuredSizes);
      const xPairs = [
        [rawX, p.x, 0],
        [rawX + w / 2, p.x + ps.w / 2, w / 2]
      ];
      for (const [m, t, off] of xPairs) {
        const dist = Math.abs(m - t);
        if (dist < bestDx) {
          bestDx = dist;
          x = Math.round(t - off);
          gx = {
            axis: 'x',
            pos: Math.round(t),
            a: Math.round(Math.min(rawY, p.y) - 20),
            b: Math.round(Math.max(rawY + h, p.y + ps.h) + 20)
          };
        }
      }
      const yPairs = [
        [rawY, p.y, 0],
        [rawY + h / 2, p.y + ps.h / 2, h / 2]
      ];
      for (const [m, t, off] of yPairs) {
        const dist = Math.abs(m - t);
        if (dist < bestDy) {
          bestDy = dist;
          y = Math.round(t - off);
          gy = {
            axis: 'y',
            pos: Math.round(t),
            a: Math.round(Math.min(rawX, p.x) - 20),
            b: Math.round(Math.max(rawX + w, p.x + ps.w) + 20)
          };
        }
      }
    }

    if (gx) guides.push(gx);
    if (gy) guides.push(gy);
    return { x, y, guides };
  }

  function tidyFlowLayout(rawGraph, measuredSizes) {
    const graph = cloneGraph(rawGraph);
    const nodes = graph.nodes;
    if (!nodes.length) return graph;

    const edges = graph.edges;
    const inDeg = new Map(nodes.map(n => [n.id, 0]));
    const adj = new Map(nodes.map(n => [n.id, []]));
    for (const e of edges) {
      if (e.from === e.to) continue;
      if (adj.has(e.from) && inDeg.has(e.to)) {
        adj.get(e.from).push(e.to);
        inDeg.set(e.to, inDeg.get(e.to) + 1);
      }
    }

    const colOf = new Map();
    const starts = nodes.filter(n => n.kind === 'start');
    const queue = starts.length
      ? starts.map(n => n.id)
      : nodes.filter(n => inDeg.get(n.id) === 0).map(n => n.id);
    if (!queue.length) queue.push(nodes[0].id);

    for (const id of queue) colOf.set(id, 0);
    const visited = new Set(queue);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      const curCol = colOf.get(cur) || 0;
      for (const nxt of (adj.get(cur) || [])) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          colOf.set(nxt, curCol + 1);
          queue.push(nxt);
        }
      }
    }
    for (const n of nodes) {
      if (!colOf.has(n.id)) colOf.set(n.id, n.kind === 'end' ? 3 : 1);
    }
    const maxCol = Math.max(...colOf.values(), 0);
    for (const n of nodes) {
      if (n.kind === 'end' && maxCol > 0) colOf.set(n.id, Math.max(colOf.get(n.id), maxCol));
    }

    const byCol = new Map();
    for (const n of nodes) {
      const c = colOf.get(n.id) || 0;
      if (!byCol.has(c)) byCol.set(c, []);
      byCol.get(c).push(n);
    }

    let cursorX = 60;
    const sortedCols = [...byCol.keys()].sort((a, b) => a - b);
    for (const c of sortedCols) {
      const colNodes = byCol.get(c);
      let maxW = 168;
      let cursorY = 140;
      for (const n of colNodes) {
        const sz = estimateNodeSize(n, measuredSizes);
        maxW = Math.max(maxW, sz.w);
        n.x = Math.round(cursorX / GRID_SIZE) * GRID_SIZE;
        n.y = Math.round((colNodes.length === 1 && (n.kind === 'start' || n.kind === 'end') ? 160 : cursorY) / GRID_SIZE) * GRID_SIZE;
        cursorY += sz.h + 56;
      }
      cursorX += maxW + 96;
    }

    // Refit group boxes cleanly around their member nodes
    for (const g of graph.groups) {
      const members = nodes.filter(n => n.groupId === g.id);
      if (!members.length) continue;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const n of members) {
        const sz = estimateNodeSize(n, measuredSizes);
        minX = Math.min(minX, n.x - 28);
        minY = Math.min(minY, n.y - 44);
        maxX = Math.max(maxX, n.x + sz.w + 28);
        maxY = Math.max(maxY, n.y + sz.h + 52);
      }
      g.x = Math.round(minX / GRID_SIZE) * GRID_SIZE;
      g.y = Math.round(minY / GRID_SIZE) * GRID_SIZE;
      g.width = Math.max(240, Math.round((maxX - minX) / GRID_SIZE) * GRID_SIZE);
      g.height = Math.max(160, Math.round((maxY - minY) / GRID_SIZE) * GRID_SIZE);
    }

    return graph;
  }

  function formatElapsedShort(startMs, endMs) {
    if (!Number.isFinite(startMs) || startMs <= 0) return '00:00';
    const ref = Number.isFinite(endMs) && endMs >= startMs ? endMs : startMs;
    const totalSec = Math.max(0, Math.floor((ref - startMs) / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins >= 60) {
      const hrs = Math.floor(mins / 60);
      return String(hrs) + ':' + String(mins % 60).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
    }
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function formatSeatDuration(seat, nowMs) {
    if (!seat || !Number.isFinite(seat.startedAt)) return '';
    const end = Number.isFinite(seat.finishedAt) ? seat.finishedAt : nowMs;
    const sec = Math.max(0, Math.round((end - seat.startedAt) / 1000));
    if (sec < 60) return sec + 's';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + 'm' + (s > 0 ? s + 's' : '');
  }

  function projectRunCanvasState(run, nowMs = Date.now()) {
    const empty = {
      nodeStates: {},
      activeEdgeIds: new Set(),
      seatStatesByNode: {},
      groupLoopCounts: {},
      elapsedText: '00:00',
      timeline: []
    };
    if (!run || typeof run !== 'object') return empty;

    const graph = run.graph || { nodes: [], edges: [], groups: [] };
    const nodeStates = {};
    const seatStatesByNode = {};
    const groupLoopCounts = {};
    const activeEdgeIds = new Set();

    for (const n of graph.nodes || []) {
      if (n.kind === 'start') {
        nodeStates[n.id] = run.state === 'queued' ? 'queued' : 'completed';
      } else {
        nodeStates[n.id] = 'idle';
      }
      seatStatesByNode[n.id] = {};
    }

    const visits = Array.isArray(run.visits) ? run.visits : [];
    const nodeById = new Map((graph.nodes || []).map(n => [n.id, n]));

    for (const v of visits) {
      const mapped = v.state === 'running' ? 'working' : (v.state || 'idle');
      nodeStates[v.nodeId] = mapped;

      const node = nodeById.get(v.nodeId);
      if (node && node.groupId) {
        groupLoopCounts[node.groupId] = Math.max(groupLoopCounts[node.groupId] || 0, v.round || 1);
      }

      const seatMap = {};
      for (const s of v.seats || []) {
        const sState = s.state === 'running' ? 'working' : (s.state || 'idle');
        seatMap[s.roleId] = {
          seatId: s.seatId,
          roleId: s.roleId,
          roleName: s.roleName,
          state: sState,
          waitReason: s.waitReason || null,
          durationText: (sState === 'working' || sState === 'completed' || sState === 'failed')
            ? formatSeatDuration(s, nowMs)
            : '',
          conversation: s.conversation || null,
          error: s.error || null
        };
      }
      seatStatesByNode[v.nodeId] = seatMap;

      if (v.state === 'running' || v.state === 'queued') {
        if (v.viaEdgeId) {
          activeEdgeIds.add(v.viaEdgeId);
        } else {
          const fallbackEdge = (graph.edges || []).find(e => e.to === v.nodeId);
          if (fallbackEdge) activeEdgeIds.add(fallbackEdge.id);
        }
      }
    }

    if (run.state === 'completed') {
      for (const n of graph.nodes || []) {
        if (n.kind === 'end') nodeStates[n.id] = 'completed';
      }
    }

    // Lock terminal elapsed time at finishedAt
    const isTerminal = run.state === 'completed' || run.state === 'failed' || run.state === 'stopped';
    const endRef = isTerminal && Number.isFinite(run.finishedAt) ? run.finishedAt : nowMs;
    const elapsedText = formatElapsedShort(run.createdAt, endRef);

    // Interleave coordinator-only reports and user interventions chronologically
    const timeline = [];
    for (const r of run.reports || []) {
      timeline.push({ kind: 'report', id: r.id, text: r.text, nodeId: r.nodeId || null, createdAt: r.createdAt || 0 });
    }
    for (const m of run.interventions || []) {
      timeline.push({ kind: 'intervene', id: m.id, text: m.text, delivered: Boolean(m.delivered), createdAt: m.createdAt || 0 });
    }
    timeline.sort((a, b) => (a.createdAt - b.createdAt) || (a.kind === 'report' ? -1 : 1));

    return {
      nodeStates,
      activeEdgeIds,
      seatStatesByNode,
      groupLoopCounts,
      elapsedText,
      timeline
    };
  }

  const api = Object.freeze({
    GRID_SIZE,
    ROLE_KIND_META,
    OCCUPANCY_META,
    NODE_KIND_META,
    RUN_STATE_META,
    SEAT_STATE_META,
    makeLocalId,
    createEmptyGraph,
    cloneGraph,
    sanitizeGraphForWire,
    validateForPublish,
    extractStartRequirements,
    pruneUnusedRoles,
    estimateNodeSize,
    computeFrameRect,
    computeEdgeGeometry,
    computeSnapMove,
    tidyFlowLayout,
    formatElapsedShort,
    formatSeatDuration,
    projectRunCanvasState
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.OxFlowsModel = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
