import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createCloudflareStateStorage, CF_STATE_CHUNK_BYTES as chunk } from './cloudflare-storage.mjs';
function fixture(t, maxBytes) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  let writes = 0, failAt = Infinity;
  const sql = { exec(query, ...args) { if (/^(INSERT|DELETE)/.test(query)) { if (++writes === failAt) throw Error('synthetic disk failure'); } return db.prepare(query).all(...args); } };
  const storage = createCloudflareStateStorage({ sql, transactionSync(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } }, maxBytes);
  return { db, storage, get writes() { return writes; }, set failAt(value) { failAt = value; } };
}
test('CF SQL state uses one upsert, no rewrite for unchanged state and lossless Unicode', t => {
  const f = fixture(t); assert.equal(f.storage.load(), null);
  const state = { text: '会议与消息 🐆', value: 1 };
  f.storage.save(state); assert.deepEqual(f.storage.load(), state); assert.equal(f.writes, 1);
  f.storage.save(state); assert.equal(f.writes, 1);
  f.storage.save({ ...state, value: 2 }); assert.equal(f.writes, 2);
});
test('CF SQL atomically upgrades old chunks and trims trailing rows on shrink', t => {
  const f = fixture(t), state = { text: '中'.repeat(400000), value: 1 }, bytes = Buffer.from(JSON.stringify(state));
  for (let at = 0, n = 0; at < bytes.length; at += 128 * 1024, n++) f.db.prepare('INSERT INTO hub_state_chunks VALUES (?,?)').run(n, bytes.subarray(at, at + 128 * 1024));
  assert.deepEqual(f.storage.load(), state); f.storage.save(state); assert.deepEqual(f.storage.load(), state);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM hub_state_chunks').get().n, Math.ceil(bytes.length / chunk));
  f.storage.save({ compact: true }); assert.deepEqual(f.storage.load(), { compact: true });
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM hub_state_chunks').get().n, 1);
});
test('CF SQL failed multi-row commit preserves previous state', t => {
  const f = fixture(t); f.storage.save({ original: true }); f.failAt = f.writes + 2;
  assert.throws(() => f.storage.save({ data: 'x'.repeat(chunk + 100) })); assert.deepEqual(f.storage.load(), { original: true });
});
test('CF SQL rejects oversized state and corrupt chunk sequences', t => {
  const f = fixture(t, 100); f.storage.save({ ok: true }); assert.throws(() => f.storage.save({ text: 'x'.repeat(100) }), /STATE_LIMIT/); assert.deepEqual(f.storage.load(), { ok: true });
  f.db.prepare('UPDATE hub_state_chunks SET n=4 WHERE n=0').run(); assert.throws(() => f.storage.load(), /STATE_CORRUPT/);
});
