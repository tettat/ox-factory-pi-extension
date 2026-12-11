// Shared, pure display policy. This is NOT a communication/assignment grant.
export const ATTENTION_MODES = ['auto', 'follow', 'mute', 'collapse'];
export function attentionFields(worker = {}) {
  const manager = typeof worker.manager === 'string' && worker.manager.trim() ? worker.manager.trim() : null;
  const attention = ATTENTION_MODES.includes(worker.attention) ? worker.attention : 'auto';
  return { manager, attention, effectiveAttention: attention === 'auto' ? (manager ? 'mute' : 'follow') : attention };
}
export const effectiveAttention = worker => attentionFields(worker).effectiveAttention;
export const unreadNumber = value => Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(Number(value) || 0)));
export function humanUnreadCount(worker = {}) {
  return effectiveAttention(worker) === 'follow' ? unreadNumber(worker.humanUnreadCount ?? worker.finishedUnreadJobs ?? worker.unreadCount) : 0;
}
export function shouldNotify(snapshot, workerId) {
  const worker = snapshot?.workers?.find(w => (w.id || w.worker || w.name) === workerId);
  // Compatibility for old snapshots; new snapshots must identify the employee.
  return worker ? effectiveAttention(worker) === 'follow' : !snapshot?.capabilities?.includes('worker-attention-v1');
}
export function managerCandidates(workerId, workers = []) {
  const byId = new Map(workers.map(w => [w.id, w]));
  return workers.filter(w => {
    if (w.id === workerId || w.status === 'fired') return false;
    const seen = new Set(); let next = w.id;
    while (next) {
      if (next === workerId || seen.has(next)) return false;
      seen.add(next); next = attentionFields(byId.get(next)).manager;
    }
    return true;
  });
}
export function managerTrail(worker, workers = []) {
  const byId = new Map(workers.map(w => [w.id, w])), trail = [], seen = new Set([worker.id]);
  let next = attentionFields(worker).manager;
  while (next && trail.length < 12) {
    if (seen.has(next)) { trail.unshift('关系异常'); return trail.join(' › '); }
    seen.add(next); const manager = byId.get(next);
    trail.unshift(manager?.name || next); next = attentionFields(manager).manager;
  }
  trail.unshift(next ? '…' : '用户'); return trail.join(' › ');
}
