import { openSync, readSync, closeSync, fstatSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

// Bound memory by the longest record, not the entire append-only ledger.
// Capture EOF once so concurrent writers cannot keep a reader running forever.
export function* readJsonl(file, { chunkSize = 64 * 1024 } = {}) {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) throw new RangeError('invalid chunkSize');
  let fd;
  try { fd = openSync(file, 'r'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  try {
    const size = fstatSync(fd).size;
    const buffer = Buffer.allocUnsafe(chunkSize);
    const decoder = new StringDecoder('utf8');
    let position = 0;
    let pending = '';
    function parse(line) {
      try { return JSON.parse(line.trim()); } catch { return null; }
    }
    while (position < size) {
      const count = readSync(fd, buffer, 0, Math.min(chunkSize, size - position), position);
      if (!count) break;
      position += count;
      pending += decoder.write(buffer.subarray(0, count));
      let start = 0;
      let end;
      while ((end = pending.indexOf('\n', start)) !== -1) {
        const entry = parse(pending.slice(start, end));
        if (entry) yield entry;
        start = end + 1;
      }
      pending = pending.slice(start);
    }
    pending += decoder.end();
    const entry = parse(pending);
    if (entry) yield entry;
  } finally { closeSync(fd); }
}
