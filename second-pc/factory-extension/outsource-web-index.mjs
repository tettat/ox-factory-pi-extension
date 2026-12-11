import { openSync, closeSync, readSync, fstatSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { deriveRun, mirrorLinkedJobTerminalStatus } from './outsource-agents.mjs';

const CHUNK_BYTES = 256 * 1024;
const EVENT_BYTES = 2 * 1024 * 1024;
const TEXT_CHARS = 20_000;
const OUTPUT_CHARS = 200_000;

// Two packed float64 values per event instead of one JS array/object per event.
// Offsets may exceed 4GB, so uint32 would silently corrupt historical reads.
class OffsetTable {
  constructor(source = []) { this.data = new Float64Array(32); this.length = 0; for (const pair of source) this.push(pair); }
  push([offset, size]) {
    if ((this.length + 1) * 2 > this.data.length) { const next = new Float64Array(this.data.length * 2); next.set(this.data); this.data = next; }
    this.data[this.length * 2] = offset; this.data[this.length * 2 + 1] = size; this.length++;
  }
  at(i) { return [this.data[i * 2], this.data[i * 2 + 1]]; }
  slice(start, end = this.length) { return Array.from({ length: Math.max(0, end - start) }, (_v, i) => this.at(start + i)); }
  map(fn) { return Array.from(this, fn); }
  *[Symbol.iterator]() { for (let i = 0; i < this.length; i++) yield this.at(i); }
}

// A web read model, not a second source of task state. Keep byte offsets instead
// of stream bodies; replay only appended complete records. All disk/JSON work
// happens in a worker so a cold, gigabyte ledger cannot block HTTP health checks.
export class OutsourceWebIndex {
  constructor(workersDir) {
    this.workersDir = workersDir;
    this.file = join(workersDir, 'outsource-runs.jsonl');
    this.reset();
  }

  reset() {
    this.runs = new Map();
    this.position = 0;
    this.identity = null;
    this.mtime = null;
    this.lastSize = 0;
    this.tail = null;
    this.bytesRead = 0;
  }

  apply(event, offset, length) {
    const id = event?.id || event?.runId;
    if (!id || typeof event !== 'object') return;
    let record = this.runs.get(id);
    if (!record) {
      record = { run: null, offsets: new OffsetTable(), fullOutput: null, result: null };
      this.runs.set(id, record);
    }
    record.offsets.push([offset, length]);
    if (event.type === 'completed') {
      if (event.fullOutput) record.fullOutput = [offset, length];
      if (event.result) record.result = [offset, length];
    }
    if (record.run && event.type === 'stream') {
      record.run.updatedAt = event.createdAt || record.run.updatedAt;
      return;
    }
    const compact = { ...event };
    delete compact.fullOutput;
    delete compact.result;
    delete compact.text;
    delete compact.profileSnapshot;
    const run = deriveRun(record.run ? [record.run, compact] : [compact]);
    delete run.events;
    record.run = run;
  }

  refresh() {
    let fd;
    try { fd = openSync(this.file, 'r'); }
    catch (error) {
      if (error.code === 'ENOENT') { this.reset(); return; }
      throw error;
    }
    try {
      const stat = fstatSync(fd);
      const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
      if (this.identity !== identity || stat.size < this.lastSize ||
          (stat.size === this.lastSize && this.mtime !== stat.mtimeMs)) this.reset();
      this.identity = identity;
      this.mtime = stat.mtimeMs;
      this.lastSize = stat.size;
      this.tail = null;
      const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
      let position = this.position;
      let lineStart = position;
      let parts = [];
      while (position < stat.size) {
        const count = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - position), position);
        if (!count) break;
        this.bytesRead += count;
        let start = 0;
        for (let end = buffer.indexOf(10, start); end >= 0 && end < count; end = buffer.indexOf(10, start)) {
          const fragment = buffer.subarray(start, end);
          const body = parts.length ? Buffer.concat([...parts, fragment]) : fragment;
          const length = position + end - lineStart;
          try { this.apply(JSON.parse(body.toString('utf8')), lineStart, length); } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
          }
          parts = [];
          start = end + 1;
          lineStart = position + start;
          this.position = lineStart;
        }
        if (start < count) parts.push(Buffer.from(buffer.subarray(start, count)));
        position += count;
      }
      // A valid last line without LF remains an overlay. Never commit a partial
      // append or double-count it when its newline arrives on the next refresh.
      if (parts.length) {
        try {
          const event = JSON.parse(Buffer.concat(parts).toString('utf8'));
          if (event && (event.id || event.runId)) this.tail = { event, offset: lineStart, length: stat.size - lineStart };
        } catch {}
      }
    } finally { closeSync(fd); }
  }

  record(id) {
    const original = this.runs.get(id);
    if ((this.tail?.event.id || this.tail?.event.runId) !== id) return original;
    const prior = original;
    const copy = prior ? { ...prior, run: { ...prior.run }, offsets: new OffsetTable(prior.offsets) }
      : { run: null, offsets: new OffsetTable(), fullOutput: null, result: null };
    this.runs.set(id, copy);
    this.apply(this.tail.event, this.tail.offset, this.tail.length);
    if (prior) this.runs.set(id, prior); else this.runs.delete(id);
    return copy;
  }

  list(filters = {}) {
    this.refresh();
    const ids = new Set(this.runs.keys());
    if (this.tail) ids.add(this.tail.event.id || this.tail.event.runId);
    const profile = filters.profileName || filters.profile;
    const result = [];
    for (const id of ids) {
      if (filters.runId && filters.runId !== id) continue;
      let run = this.record(id)?.run;
      if (!run) continue;
      if (filters.groupId && run.groupId !== filters.groupId) continue;
      if (profile && run.profileName !== profile) continue;
      if (filters.requestedBy && run.requestedBy !== filters.requestedBy) continue;
      run = mirrorLinkedJobTerminalStatus(this.workersDir, run);
      if (filters.status && run.status !== filters.status) continue;
      const { events, fullOutput, result: outputResult, profileSnapshot, ...compact } = run;
      result.push(compact);
    }
    return result.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
      .slice(-Math.max(1, Number(filters.limit) || 100));
  }

  readEvent(fd, descriptor) {
    const [offset, length] = descriptor;
    const buffer = Buffer.allocUnsafe(length);
    let count = 0;
    while (count < length) {
      const n = readSync(fd, buffer, count, length - count, offset + count);
      if (!n) throw new Error('outsource ledger changed during detail read');
      count += n;
    }
    return JSON.parse(buffer.toString('utf8'));
  }

  // Compatibility detail for execution callers. Read only this run's indexed
  // records, never replay the shared ledger. Unlike the web preview, preserve
  // profileSnapshot/full output and every event for existing CLI contracts.
  fullDetail(id) {
    this.refresh();
    const record = this.record(id);
    if (!record) return null;
    const fd = openSync(this.file, 'r');
    try {
      return mirrorLinkedJobTerminalStatus(this.workersDir,
        deriveRun(record.offsets.map(descriptor => this.readEvent(fd, descriptor))));
    } finally { closeSync(fd); }
  }

  detail(id, { before, eventLimit = 200 } = {}) {
    this.refresh();
    const record = this.record(id);
    if (!record) return null;
    const run = { ...mirrorLinkedJobTerminalStatus(this.workersDir, record.run) };
    const fd = openSync(this.file, 'r');
    try {
      if (record.fullOutput) run.fullOutput = this.readEvent(fd, record.fullOutput).fullOutput;
      if (record.result) run.result = this.readEvent(fd, record.result).result;
      let truncated = false;
      for (const key of ['fullOutput', 'task', 'error']) {
        if (typeof run[key] === 'string' && run[key].length > OUTPUT_CHARS) {
          run[key] = run[key].slice(0, OUTPUT_CHARS); truncated = true;
        }
      }
      if (run.result && JSON.stringify(run.result).length > OUTPUT_CHARS) {
        run.result = { previewTruncated: true }; truncated = true;
      }
      const total = record.offsets.length;
      const end = before == null ? total : Math.max(0, Math.min(total, Math.floor(Number(before) || 0)));
      const limit = Math.max(1, Math.min(500, Math.floor(Number(eventLimit) || 200)));
      let start = end;
      let bytes = 0;
      while (start > 0 && end - start < limit) {
        const size = record.offsets.at(start - 1)[1];
        if (start < end && bytes + size > EVENT_BYTES) break;
        bytes += size; start--;
      }
      const events = record.offsets.slice(start, end).map(offset => {
        const event = { ...this.readEvent(fd, offset) };
        // Final output/result already have dedicated fields; never duplicate
        // large completion payloads in the technical event viewer.
        if (event.type === 'completed') { delete event.fullOutput; delete event.result; }
        for (const key of ['text', 'error', 'task']) {
          if (typeof event[key] === 'string' && event[key].length > TEXT_CHARS) {
            event[key] = event[key].slice(0, TEXT_CHARS); event.previewTruncated = true;
            truncated = true;
          }
        }
        return event;
      });
      return { ...run, events, totalEvents: total, eventsBefore: start,
        eventsHasMore: start > 0, previewTruncated: truncated };
    } finally { closeSync(fd); }
  }
}

if (!isMainThread && workerData?.outsourceWebReader) {
  const index = new OutsourceWebIndex(workerData.workersDir);
  parentPort.on('message', ({ id, action, input }) => {
    try {
      const value = action === 'detail' ? index.detail(input.runId, input) : index.list(input);
      parentPort.postMessage({ id, value });
    } catch (error) { parentPort.postMessage({ id, error: error.message }); }
  });
}
