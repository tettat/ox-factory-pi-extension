// Input: jobs belonging to ONE worker, oldest creation first. A steered turn
// writes speech on its original job, not on the newer delivery receipts.
export function conversationWindow(all, limit = 30) {
  const recent = all.slice(-limit), byId = new Map(all.map(j => [j.id, j]));
  const pinned = new Set();
  const pin = id => { if (pinned.size < limit && byId.has(id)) pinned.add(id); };
  // Also keep the source when it has just finished: its creation time didn't change.
  for (let i = recent.length - 1; i >= 0; i--) {
    const j = recent[i];
    if (j.deliveryMode === 'steer' && j.queuedBehind && byId.get(j.queuedBehind)?.worker === j.worker) pin(j.queuedBehind);
  }
  for (let i = all.length - 1; i >= 0 && pinned.size < limit; i--) {
    if (all[i].status === 'running') pin(all[i].id);
  }
  const ids = new Set(pinned);
  for (let i = recent.length - 1; i >= 0 && ids.size < limit; i--) ids.add(recent[i].id);
  return { jobs: all.filter(j => ids.has(j.id)), pinned };
}

export function previewConversation(blocks, limit = 12) {
  const tail = blocks.slice(-limit);
  if (blocks.length <= limit || tail.some(b => b.type === 'text')) return tail;
  // A run of user interruptions shouldn't hide the last thing the employee said.
  const speech = blocks.findLast(b => b.type === 'text');
  return speech ? [speech, ...tail.slice(1)] : tail;
}
