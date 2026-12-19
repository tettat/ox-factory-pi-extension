// Read-only organization projection. Never infer a manager from project ownership.
export function buildPeopleTree(workers) {
  const nodes = new Map();
  for (const worker of workers) {
    const id = worker.name || worker.id;
    if (id && worker.status !== 'fired' && !nodes.has(id)) nodes.set(id, { id, worker, children: [], issue: null });
  }
  const parents = new Map();
  for (const node of nodes.values()) {
    const manager = node.worker.manager;
    if (!manager) continue;
    // A remote device's names are not identities on this device.
    if (node.worker.remote) { node.issue = '远端设备的组织关系待确认'; continue; }
    if (!nodes.has(manager) || nodes.get(manager).worker.remote) { node.issue = '负责人不在当前人员列表：' + manager; continue; }
    parents.set(node.id, manager);
  }
  for (const id of nodes.keys()) {
    const seen = new Set(); let cursor = id;
    while (parents.has(cursor)) {
      if (seen.has(cursor)) { nodes.get(id).issue = '组织关系存在循环'; parents.delete(id); break; }
      seen.add(cursor); cursor = parents.get(cursor);
    }
  }
  const roots = [];
  for (const node of nodes.values()) {
    if (parents.has(node.id)) nodes.get(parents.get(node.id)).children.push(node);
    else roots.push(node);
  }
  const sort = rows => { rows.sort((a,b) => Number(Boolean(b.children.length)) - Number(Boolean(a.children.length)) || (a.worker.displayName || a.id).localeCompare(b.worker.displayName || b.id, 'zh-CN')); for (const n of rows) sort(n.children); };
  sort(roots);
  return { roots, total: nodes.size, teams: [...nodes.values()].filter(n => n.children.length).length, remote: [...nodes.values()].filter(n => n.worker.remote).length };
}
export function filterPeopleTree(roots, query = '') {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return roots;
  return roots.flatMap(node => {
    const w = node.worker;
    if ([node.id, w.displayName, w.model, w.thinking, w.responsibility].filter(Boolean).join(' ').toLocaleLowerCase().includes(q)) return [node];
    const children = filterPeopleTree(node.children, q);
    return children.length ? [{ ...node, children }] : [];
  });
}
