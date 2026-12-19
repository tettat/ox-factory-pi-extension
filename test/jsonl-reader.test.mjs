import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonl } from '../jsonl-reader.mjs';
import { listOutsourceRuns, getOutsourceRun, markOutsourceRunsStaleForJob } from '../outsource-agents.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'jsonl-reader-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('chunk boundaries preserve UTF8, long lines, CRLF, malformed records and final tail', t => {
  const file = join(fixture(t), 'fixture.jsonl');
  const rows = [{ text: '欧卡 😀'.repeat(200) }, { end: true }];
  fs.writeFileSync(file, ` \r\ninvalid\nnull\nfalse\n0\n${JSON.stringify(rows[0])}\r\n${JSON.stringify(rows[1])}`);
  for (const chunkSize of [1, 2, 3, 7, 64, 65536]) {
    assert.deepEqual([...readJsonl(file, { chunkSize })], rows);
  }
  assert.deepEqual([...readJsonl(file + '.missing')], []);
});
test('reader snapshots EOF and releases descriptor on early return', t => {
  const file = join(fixture(t), 'fixture.jsonl');
  fs.writeFileSync(file, '{"a":1}\n{"b":2}\n');
  const iterator = readJsonl(file, { chunkSize: 1 });
  assert.deepEqual(iterator.next().value, { a: 1 });
  fs.appendFileSync(file, '{"c":3}\n');
  assert.deepEqual([...iterator], [{ b: 2 }]);
  const short = readJsonl(file);
  short.next(); short.return();
  fs.renameSync(file, file + '.closed');
});
test('target run filtering, event order, linked job status and stale two-pass replay', t => {
  const dir = fixture(t);
  const file = join(dir, 'outsource-runs.jsonl');
  const events = [
    { type: 'run_created', id: 'a', createdAt: '2026-01-01', status: 'queued' },
    { type: 'run_created', id: 'b', createdAt: '2026-01-02', status: 'queued' },
    { type: 'running', runId: 'a', jobId: 'job' },
    { type: 'running', runId: 'b', jobId: 'job' },
    { type: 'completed', runId: 'b', status: 'done', summary: 'complete' },
  ];
  fs.writeFileSync(file, events.map(e => JSON.stringify(e)).join('\n') + '\n');
  assert.deepEqual(getOutsourceRun(dir, 'a').events, [events[0], events[2]]);
  assert.equal(listOutsourceRuns(dir, { limit: 1 })[0].id, 'b');
  assert.equal(markOutsourceRunsStaleForJob(dir, { id: 'job' }).length, 1);
  assert.equal(getOutsourceRun(dir, 'a').status, 'stale');
  assert.equal(getOutsourceRun(dir, 'b').status, 'done');
  assert.equal(markOutsourceRunsStaleForJob(dir, { id: 'job' }).length, 0);
});
