// Public assistant speech and steer only. Incrementally read append-only events;
// tool/thinking traffic cannot evict earlier speech or leak into this view.
import { existsSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { BudgetCache } from './budget-cache.mjs';
const cache = new BudgetCache({ maxEntries: 64, maxBytes: 24 * 1024 * 1024,
  weight: (_key, state) => state.characters * 2 + state.blocks.length * 256 });
export function readPublicConversation(job, { offset = 0, limit = Infinity, page = false, tail = false } = {}) {
  const file = job.eventFile;
  if (!file || !existsSync(file)) return page ? { blocks: [], total: 0, startOffset: 0, nextOffset: 0, hasMore: false } : [];
  const stat = statSync(file);
  let state = cache.get(file);
  if (!state || stat.size < state.offset || state.ino !== stat.ino || (stat.size === state.offset && stat.mtimeMs !== state.mtimeMs)) {
    state = { offset: 0, ino: stat.ino, blocks: [], adjacent: false, characters: 0 };
  }
  if (stat.size > state.offset) {
    const fd = openSync(file, 'r');
    try {
      const bytes = Buffer.allocUnsafe(256 * 1024), decoder = new StringDecoder('utf8');
      let position = state.offset, pending = '';
      while (position < stat.size) {
        const count = readSync(fd, bytes, 0, Math.min(bytes.length, stat.size - position), position);
        if (!count) break;
        position += count; pending += decoder.write(bytes.subarray(0, count));
        let end, start = 0;
        while ((end = pending.indexOf('\n', start)) >= 0) {
          const line = pending.slice(start, end); start = end + 1;
          state.offset += Buffer.byteLength(line, 'utf8') + 1;
          if (!/"type"\s*:\s*"(?:text|steer)"/.test(line)) { state.adjacent = false; continue; }
          let ev; try { ev = JSON.parse(line); } catch { continue; }
          if (!['text', 'steer'].includes(ev.type)) { state.adjacent = false; continue; }
          let text = String(ev.text || ev.message || '');
          if (!text) continue;
          while (text) {
            let last = state.blocks.at(-1);
            if (!state.adjacent || ev.type !== 'text' || last?.type !== 'text' || last.text.length >= 12000) {
              last = { id: `${job.id}:${state.blocks.length}`, type: ev.type, time: ev.time, text: '', queuedJobId: ev.queuedJobId || null };
              state.blocks.push(last);
            }
            const take = ev.type === 'text' ? Math.min(text.length, 12000 - last.text.length) : text.length;
            last.text += text.slice(0, take); text = text.slice(take); state.characters += take;
            state.adjacent = ev.type === 'text';
          }
        }
        pending = pending.slice(start);
      }
    } finally { closeSync(fd); }
  }
  state.mtimeMs = stat.mtimeMs;
  cache.set(file, state); // Eviction affects only read cache, never persisted speech.
  const start = tail ? Math.max(0, state.blocks.length - limit) : Math.max(0, Math.min(state.blocks.length, offset));
  const blocks = state.blocks.slice(start, start + limit).map(block => ({ ...block }));
  return page ? { blocks, total: state.blocks.length, startOffset: start, nextOffset: start + blocks.length, hasMore: start + blocks.length < state.blocks.length } : blocks;
}
