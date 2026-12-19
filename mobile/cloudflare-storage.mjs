// Keep each SQL row below the platform's 2 MiB row limit. A normal directory
// fits one row; do not DELETE+INSERT every chunk on each Connector heartbeat.
export const CF_STATE_CHUNK_BYTES = 1024 * 1024;
export function createCloudflareStateStorage({ sql, transactionSync }, maxBytes = 24 * 1024 * 1024) {
  sql.exec('CREATE TABLE IF NOT EXISTS hub_state_chunks (n INTEGER PRIMARY KEY, data BLOB NOT NULL)');
  return {
    load() {
      const rows = [...sql.exec('SELECT n,data FROM hub_state_chunks ORDER BY n')];
      if (!rows.length) return null;
      const bytes = Buffer.concat(rows.map((r, i) => { if (r.n !== i) throw Error('STATE_CORRUPT'); return Buffer.from(r.data); }));
      if (bytes.length > maxBytes) throw Error('STATE_LIMIT');
      return JSON.parse(bytes.toString('utf8'));
    },
    save(state) {
      const bytes = Buffer.from(JSON.stringify(state)); if (bytes.length > maxBytes) throw Error('STATE_LIMIT');
      transactionSync(() => {
        const previous = new Map([...sql.exec('SELECT n,data FROM hub_state_chunks')].map(r => [r.n, Buffer.from(r.data)]));
        let n = 0;
        for (let at = 0; at < bytes.length; at += CF_STATE_CHUNK_BYTES, n++) {
          const part = bytes.subarray(at, at + CF_STATE_CHUNK_BYTES);
          if (previous.get(n)?.equals(part)) continue;
          sql.exec('INSERT INTO hub_state_chunks(n,data) VALUES (?,?) ON CONFLICT(n) DO UPDATE SET data=excluded.data', n, part);
        }
        // This also atomically converts an earlier 128 KiB-chunk deployment.
        if ([...previous.keys()].some(key => key >= n)) sql.exec('DELETE FROM hub_state_chunks WHERE n >= ?', n);
      });
    },
  };
}
