import { openSync, closeSync, readSync, fstatSync } from 'node:fs';

// Preview-only tail: bounded bytes, with an explicit marker when older data is
// omitted. Original event files remain the complete source of truth.
export function tailEvents(file, limit = 50, maxBytes = 8 * 1024 * 1024) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size, parts = [];
    let position = size, lines = 0, bytes = 0;
    while (position > 0 && lines <= limit && bytes < maxBytes) {
      const n = Math.min(64 * 1024, position, maxBytes - bytes);
      position -= n;
      const b = Buffer.allocUnsafe(n); readSync(fd, b, 0, n, position);
      parts.unshift(b); bytes += n;
      for (const c of b) if (c === 10) lines++;
    }
    let data = Buffer.concat(parts);
    const truncated = position > 0 && lines <= limit;
    if (position > 0) { const nl = data.indexOf(10); data = nl < 0 ? Buffer.alloc(0) : data.subarray(nl + 1); }
    const events = data.toString('utf8').split('\n').filter(Boolean).slice(-limit).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    if (truncated) events.unshift({ type: 'preview_truncated', message: '日志预览达到字节上限，完整记录仍保留在原始事件文件。' });
    return events;
  } finally { closeSync(fd); }
}

const cursors = new Map();
export function eventsSince(file, offset = 0, limit = 200) {
  const start = Math.max(0, Number(offset) || 0), countLimit = Math.max(1, Number(limit) || 200);
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd), previous = cursors.get(file);
    const reusable = previous && previous.ino === stat.ino && previous.byte <= stat.size && previous.line === start &&
      (stat.size !== previous.size || stat.mtimeMs === previous.mtime);
    let position = reusable ? previous.byte : 0, lineNumber = reusable ? previous.line : 0;
    let pending = Buffer.alloc(0), committed = position;
    const events = [], chunk = Buffer.allocUnsafe(64 * 1024);
    while (position < stat.size && events.length < countLimit) {
      const n = readSync(fd, chunk, 0, Math.min(chunk.length, stat.size - position), position);
      if (!n) break;
      position += n; pending = Buffer.concat([pending, chunk.subarray(0, n)]);
      let end;
      while ((end = pending.indexOf(10)) >= 0 && events.length < countLimit) {
        const raw = pending.subarray(0, end).toString('utf8');
        pending = pending.subarray(end + 1); committed += end + 1;
        if (!raw.trim()) continue;
        const current = lineNumber++;
        if (current >= start) { try { events.push(JSON.parse(raw)); } catch {} }
      }
    }
    cursors.delete(file); cursors.set(file, { ino: stat.ino, byte: committed, line: lineNumber, size: stat.size, mtime: stat.mtimeMs });
    if (cursors.size > 64) cursors.delete(cursors.keys().next().value);
    return { events, nextOffset: lineNumber };
  } finally { closeSync(fd); }
}
