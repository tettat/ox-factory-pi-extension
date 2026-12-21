import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

// One bounded process-local projection per ledger type. Never cache grants,
// claims or file handles. Only committed lines can become a checkpoint.
// A file may be compacted/replaced (even by a longer file with the same inode):
// on changes verify the prefix byte-for-byte before folding just the new events.
export function journalView(init, fold, maxBytes = 32 * 1024 * 1024) {
  let cached;
  return file => {
    const key = resolve(file);
    const s = statSync(key, { bigint: true, throwIfNoEntry: false });
    if (!s) { cached = undefined; return init(); }
    const stamp = [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
    const old = cached?.key === key ? cached : null;
    if (old?.stamp === stamp) return old.view;
    cached = undefined; // a failed fold must never publish a partial index
    const bytes = readFileSync(key);
    const append = old && bytes.length >= old.bytes.length &&
      bytes.subarray(0, old.bytes.length).equals(old.bytes);
    const view = append ? old.view : init();
    const start = append ? old.bytes.length : 0;
    for (const line of bytes.toString('utf8', start).split('\n')) {
      let entry;
      try { entry = JSON.parse(line.trim()); } catch { continue; }
      if (entry) fold(view, entry);
    }
    // A valid legacy non-newline tail is visible for this read only.
    if (bytes.length <= maxBytes && BigInt(bytes.length) === s.size &&
        (!bytes.length || bytes.at(-1) === 10)) cached = { key, stamp, bytes, view };
    return view;
  };
}

// Reducers retain the exact request history, including edits, releases and
// cancellations. Public readers detach just the selected rows, not the ledger.
export function requestView(types, apply) {
  const load = journalView(
    () => ({ rows: new Map(), history: new Map(), originals: new Map(), ordered: null }),
    (state, event) => {
      const id = event.id || event.requestId;
      if (!id) return;
      state.ordered = null;
      let events = state.history.get(id);
      if (!events) state.history.set(id, events = []);
      events.push(event);
      if (types.has(event.type)) {
        if (event.idempotencyKey && !state.originals.has(event.idempotencyKey))
          state.originals.set(event.idempotencyKey, event);
        state.rows.set(id, { ...event, status: 'pending', events });
      } else {
        const row = state.rows.get(id);
        if (row) apply(row, event);
      }
    });
  return {
    original: (file, key) => load(file).originals.get(key),
    select(file, limit, match) {
      const s = load(file);
      s.ordered ??= [...s.rows.values()].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      const rows = match ? s.ordered.filter(match) : s.ordered;
      return rows.slice(-Math.max(1, Number(limit) || 200));
    }
  };
}
