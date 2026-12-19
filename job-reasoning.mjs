import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

// Lazy detail-only read. Never mix reasoning into the assistant's public reply.
export async function readJobReasoning(job, { limit = 100000, byteLimit = 16 * 1024 * 1024 } = {}) {
  let text = '', chars = 0, bytes = 0, incomplete = false;
  const input = createReadStream(job.eventFile, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      bytes += Buffer.byteLength(line) + 1;
      if (bytes > byteLimit) { incomplete = true; break; }
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.type !== 'thinking' || typeof e.text !== 'string') continue;
      chars += e.text.length;
      if (text.length < limit) text += e.text.slice(0, limit - text.length);
    }
  } finally { lines.close(); input.destroy(); }
  return { text, chars, limit, truncated: chars > text.length || incomplete, incomplete };
}
