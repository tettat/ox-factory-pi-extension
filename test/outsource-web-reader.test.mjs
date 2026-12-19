import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { OutsourceWebIndex } from '../outsource-web-index.mjs';
import { createOutsourceWebReader } from '../outsource-web-reader.mjs';
import { getOutsourceRun } from '../outsource-agents.mjs';
import { buildRouter } from '../web-server.mjs';
import { createServer } from 'node:http';

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'outsource-web-reader-'));
  t.after(() => {
    assert.ok(resolve(dir).startsWith(resolve(tmpdir()) + sep));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, file: join(dir, 'outsource-runs.jsonl') };
}
const append = (file, event) => fs.appendFileSync(file, JSON.stringify(event) + '\n');
const created = id => ({ type: 'run_created', id, profileName: 'coder', task: '欧卡 😀',
  requestedBy: 'owner', groupId: 'group', createdAt: '2026-10-10T01:00:00Z', status: 'queued' });

test('incremental list matches canonical lifecycle and does no replay for unchanged files', t => {
  const { dir, file } = fixture(t);
  append(file, created('a'));
  append(file, created('b'));
  append(file, { type: 'running', runId: 'a', jobId: 'job', createdAt: '2026-10-10T01:01:00Z' });
  append(file, { type: 'stream', runId: 'a', text: 'body'.repeat(200_000), createdAt: '2026-10-10T01:02:00Z' });
  const index = new OutsourceWebIndex(dir);
  assert.equal(index.list({ status: 'running' })[0].id, 'a');
  const bytes = index.bytesRead;
  assert.equal(index.list({ profile: 'coder' }).length, 2);
  assert.equal(index.bytesRead, bytes, 'warm read never rereads the history');
  const completion = { type: 'completed', runId: 'a', status: 'done', summary: 'finished',
    fullOutput: 'original full reply', result: { file: 'report.md' }, usage: { inputTokens: 10, outputTokens: 20 },
    createdAt: '2026-10-10T01:03:00Z' };
  append(file, completion);
  const list = index.list({ runId: 'a' });
  assert.equal(index.bytesRead - bytes, Buffer.byteLength(JSON.stringify(completion) + '\n'));
  assert.equal(list[0].fullOutput, undefined);
  assert.equal(list[0].events, undefined);
  const canonical = getOutsourceRun(dir, 'a');
  const detail = index.detail('a');
  for (const key of ['status', 'task', 'summary', 'fullOutput', 'updatedAt', 'totalTokens']) {
    assert.equal(detail[key], canonical[key], key);
  }
  assert.deepEqual(detail.result, canonical.result);
  append(file, { type: 'usage_corrected', runId: 'a', usage: { totalTokens: 99 } });
  assert.equal(index.list({ status: 'done' })[0].totalTokens, 99);
});

test('partial UTF8 records, valid tails, malformed lines, rotation and linked job changes remain fresh', t => {
  const { dir, file } = fixture(t);
  const row = Buffer.from(JSON.stringify(created('a')));
  const split = row.indexOf(Buffer.from('欧')) + 1;
  fs.writeFileSync(file, row.subarray(0, split));
  const index = new OutsourceWebIndex(dir);
  assert.equal(index.list().length, 0);
  fs.appendFileSync(file, row.subarray(split));
  assert.equal(index.list()[0].task, '欧卡 😀');
  assert.equal(index.list().length, 1);
  fs.appendFileSync(file, '\nmalformed\n');
  append(file, { type: 'running', runId: 'a', jobId: 'j' });
  fs.mkdirSync(join(dir, 'jobs'));
  fs.writeFileSync(join(dir, 'jobs/j.json'), JSON.stringify({ status: 'stale', error: 'restart' }));
  assert.equal(index.list()[0].status, 'stale');
  fs.writeFileSync(join(dir, 'jobs/j.json'), JSON.stringify({ status: 'done', summary: 'recovered' }));
  assert.equal(index.list()[0].status, 'done');
  assert.equal(index.detail('a').totalEvents, 2, 'tail committed exactly once');
  fs.renameSync(file, file + '.original');
  append(file, created('b'));
  assert.deepEqual(index.list().map(r => r.id), ['b']);
  fs.writeFileSync(file, '');
  assert.deepEqual(index.list(), []);
});

test('detail pages are bounded, older events remain accessible and original bytes stay intact', t => {
  const { dir, file } = fixture(t);
  append(file, created('a'));
  for (let i = 0; i < 450; i++) append(file, { type: 'stream', runId: 'a', streamType: 'text', text: `delta-${i}` });
  append(file, { type: 'completed', runId: 'a', fullOutput: 'reply', status: 'done' });
  const original = fs.readFileSync(file);
  const index = new OutsourceWebIndex(dir);
  let detail = index.detail('a');
  assert.equal(detail.events.length, 200);
  assert.equal(detail.totalEvents, 452);
  assert.equal(detail.eventsHasMore, true);
  assert.equal(detail.fullOutput, 'reply');
  let count = detail.events.length;
  while (detail.eventsHasMore) {
    detail = index.detail('a', { before: detail.eventsBefore });
    count += detail.events.length;
  }
  assert.equal(count, 452);
  assert.equal(detail.events[0].type, 'run_created');
  assert.deepEqual(fs.readFileSync(file), original);
  append(file, { type: 'stream', runId: 'a', text: 'large'.repeat(8000) });
  detail = index.detail('a');
  assert.equal(detail.events.at(-1).text.length, 20_000);
  assert.equal(detail.events.at(-1).previewTruncated, true);
});

test('cold HTTP list/detail reads do not block health checks; concurrent reads share one index', async t => {
  const { dir, file } = fixture(t);
  append(file, created('a'));
  const fd = fs.openSync(file, 'a');
  for (let i = 0; i < 5000; i++) fs.writeSync(fd, JSON.stringify({ type: 'stream', runId: 'a', text: 'x'.repeat(4000) }) + '\n');
  fs.closeSync(fd);
  const reader = createOutsourceWebReader(dir);
  t.after(() => reader.close());
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  try {
    const values = await Promise.all([reader.list(), reader.list({ limit: 1 }), reader.detail('a')]);
    assert.equal(values[0][0].id, 'a');
    assert.equal(values[2].events.length, 200);
    assert.ok(ticks > 0, 'main loop remains available during cold disk replay');
  } finally { clearInterval(timer); }
  const handler = buildRouter({ workersDir: dir });
  const server = createServer((req, res) => { handler(req, res).catch(error => { res.statusCode = 500; res.end(error.message); }); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const pending = fetch(base + '/api/outsource/runs?limit=1');
  const health = await fetch(base + '/api/health');
  assert.equal(health.status, 200);
  const list = await (await pending).json();
  assert.equal(list.runs[0].runId, 'a');
  assert.equal(list.runs[0].fullOutput, undefined);
  const detail = await (await fetch(base + '/api/outsource/runs/a?eventLimit=10')).json();
  assert.equal(detail.events.length, 10);
  assert.equal(detail.eventsHasMore, true);
});
