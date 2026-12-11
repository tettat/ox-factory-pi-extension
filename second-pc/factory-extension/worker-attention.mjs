import { existsSync, readFileSync, appendFileSync, mkdirSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export function readWorkerAttention(dir) {
  const file = join(dir, 'worker-attention.jsonl'), state = new Map();
  if (!existsSync(file)) return state;
  for (const line of readFileSync(file, 'utf8').split('\n').filter(x => x.trim())) {
    const e = JSON.parse(line);
    if (e.type === 'worker-attention:set') state.set(e.worker, { ...state.get(e.worker), ...e.patch });
  }
  return state;
}
export function workerAttention(state, worker) {
  const value = state.get(worker) || {}, manager = value.manager || null, attention = value.attention || 'auto';
  return { worker, manager, attention, effectiveAttention: attention === 'auto' ? (manager ? 'mute' : 'follow') : attention };
}
export function decorateWorkerAttention(state, worker) {
  const value = workerAttention(state, worker.name || worker.worker || worker.id);
  return { ...worker, ...value, humanUnreadCount: value.effectiveAttention === 'follow' ? Number(worker.unreadCount || 0) : 0 };
}
export function setWorkerAttention(dir, input, workers, actor = 'Codex') {
  const worker = String(input.worker || '').trim();
  const valid = name => workers.has(name) && workers.get(name)?.status !== 'fired' && !name.startsWith('remote:');
  if (!valid(worker)) throw Error('请选择有效本机员工；远端员工应在所属设备设置');
  const patch = {};
  if (Object.hasOwn(input, 'manager')) {
    if (input.manager !== null && typeof input.manager !== 'string') throw Error('manager 应为员工名或 null');
    patch.manager = input.manager === null ? null : input.manager.trim();
    if (patch.manager !== null && !valid(patch.manager)) throw Error('直属负责人不存在');
    if (patch.manager === worker) throw Error('员工不能管理自己');
  }
  if (Object.hasOwn(input, 'attention')) {
    if (!['auto', 'follow', 'mute', 'collapse'].includes(input.attention)) throw Error('关注模式无效');
    patch.attention = input.attention;
  }
  if (!Object.keys(patch).length) throw Error('没有需要更新的字段');
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, '.worker-attention.lock');
  let fd; try { fd = openSync(lock, 'wx'); } catch { throw Error('设置正在更新，请稍后重试'); }
  try {
    const state = readWorkerAttention(dir);
    state.set(worker, { ...state.get(worker), ...patch });
    let current = worker, seen = new Set();
    while (current) {
      if (seen.has(current)) throw Error('上下级关系不能形成循环');
      seen.add(current); current = state.get(current)?.manager;
    }
    appendFileSync(join(dir, 'worker-attention.jsonl'), JSON.stringify({ type: 'worker-attention:set', worker, patch, actor, at: new Date().toISOString() }) + '\n');
    return workerAttention(state, worker);
  } finally { closeSync(fd); unlinkSync(lock); }
}
