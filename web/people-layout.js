// Circle AREA, not radius, grows linearly with log1p(conversation entries).
export function conversationRadius(turns, maxTurns = 1) {
  if (!Number.isFinite(turns) || turns < 0) return 19;
  const t = Math.log1p(turns) / Math.log1p(Math.max(1, maxTurns, turns));
  return Math.sqrt(19 ** 2 + (44 ** 2 - 19 ** 2) * t);
}
export function conversationCount(page) {
  if (!Number.isFinite(page?.total) || page.total < 0 || !Array.isArray(page.active)) return null;
  return { count: page.total + page.active.length, incomplete: Boolean(page.dataWarnings?.length) };
}
export function layoutPeople(roots) {
  const groups = [], nodes = [], edges = [];
  const teams = roots.filter(n => n.children.length), singles = roots.filter(n => !n.children.length);
  const flatten = (node, parent, into) => { into.push({ ...node, parent }); node.children.forEach(n => flatten(n, node.id, into)); };
  const treeSize = n => 1 + n.children.reduce((sum,c) => sum + treeSize(c),0);
  const clusterRadius = size => { let ring=0,remaining=size-1;while(remaining>0)remaining-=8*++ring;return Math.max(180,ring*125+75); };
  const stride = Math.max(700, ...teams.map(n => clusterRadius(treeSize(n))*2+70));
  let y = 70;
  for (let row = 0; row < Math.ceil(teams.length / 2); row++) {
    const pair = teams.slice(row * 2, row * 2 + 2), plans = pair.map(root => {
      const members = []; flatten(root, null, members);
      let remaining = members.length - 1, ring = 0;
      while (remaining > 0) remaining -= 8 * ++ring;
      return { root, members, radius: Math.max(180, ring * 125 + 75) };
    });
    const rowRadius = Math.max(...plans.map(p => p.radius));
    plans.forEach((p, col) => {
      const cx = col * stride + stride/2+20, cy = y + rowRadius;
      groups.push({ id: p.root.id, name: p.root.worker.displayName || p.root.id, x: cx, y: cy, radius: p.radius, size: p.members.length, color: groups.length % 5 });
      let index = 1;
      nodes.push({ ...p.members[0], x: cx, y: cy, group: groups.length - 1 });
      for (let ring = 1; index < p.members.length; ring++) {
        const take = Math.min(8 * ring, p.members.length - index);
        for (let i = 0; i < take; i++) {
          const a = -Math.PI / 2 + i * 2 * Math.PI / take + (ring > 1 ? .15 : 0), n = p.members[index++];
          nodes.push({ ...n, x: cx + Math.cos(a) * ring * 125, y: cy + Math.sin(a) * ring * 125, group: groups.length - 1 });
          edges.push({ from: n.parent, to: n.id });
        }
      }
    });
    y += rowRadius * 2 + 100;
  }
  const teamWidth = teams.length ? Math.min(2,teams.length)*stride+90 : 0;
  const soloX = teams.length ? teamWidth : 80;
  const columns = teams.length ? 4 : 8;
  singles.forEach((n,i) => nodes.push({ ...n, parent: null, x: soloX + 65 + (i % columns) * 120, y: 190 + Math.floor(i / columns) * 135, group: -1 }));
  return { nodes, edges, groups, solo: { x: soloX, y: 70, count: singles.length }, width: Math.max(teamWidth, singles.length ? soloX + columns * 120 + 70 : 0, 500), height: Math.max(teams.length ? y : 0, 290 + Math.ceil(singles.length / columns) * 135, 500) };
}
