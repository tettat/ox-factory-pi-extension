'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { EmployeeDirectory } = require('../src/core/employee-directory.cjs');
const { Library, sourceInfo } = require('../src/core/library.cjs');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const row = (n, source = 'source-a') => ({
  id: require('node:crypto').createHash('sha256').update(`${source}:${n}`).digest('hex'),
  name: `员工-${n}`,
  title: `员工-${n}`,
  providerId: 'codex',
  updatedAt: n,
  sourceLabel: '合成工厂',
});

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oxdesk-directory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6 }));
  return dir;
}

test('directory is source-bound, disk-backed, public-only, and paginated by revision', async t => {
  const dir = temp(t), file = path.join(dir, 'employee-directory-v1.json');
  const a = new EmployeeDirectory(file);
  a.reset({ sourceId: 'source-a', label: 'A' });
  a.merge('source-a', [row(1), row(2)]);
  await a.writing;
  const disk = fs.readFileSync(file, 'utf8');
  assert(!disk.includes('jobs')); assert(!disk.includes('private')); assert(!disk.includes('source-a\\jobs'));

  const b = new EmployeeDirectory(file);
  b.reset({ sourceId: 'source-a', label: 'A' });
  await b.ready();
  assert.deepEqual(b.search('员工-1').map(x => x.name), ['员工-1']);
  b.reset({ sourceId: 'source-b', label: 'B' });
  await b.ready();
  assert.deepEqual(b.search(), []);
  assert.equal(b.merge('source-a', [row(9)]), false);
  assert.equal(b.merge('source-b', [row(9, 'source-b')]), true);
});

test('synthetic 10k hot search does not touch jobs or a slow roster', async t => {
  const dir = temp(t), cache = path.join(dir, 'employee-directory-v1.json');
  const source = path.join(dir, 'factory', '.pi', 'workers');
  fs.mkdirSync(path.join(source, 'jobs'), { recursive: true });
  fs.mkdirSync(path.join(source, 'sessions'), { recursive: true });

  // Seed only the public directory cache; there are deliberately no job files.
  const seed = new EmployeeDirectory(cache);
  seed.reset({ sourceId: sourceInfo(source).sourceId, label: sourceInfo(source).label });
  seed.merge(sourceInfo(source).sourceId, Array.from({ length: 10000 }, (_, n) => row(n, sourceInfo(source).sourceId)));
  await seed.writing;

  let rosterStarted = 0;
  const lib = new Library(dir, {
    roots: [],
    roster: async () => { rosterStarted++; await wait(220); return [{ name: '在册快名单', backend: 'codex' }]; },
  });
  await lib.choose(source);
  const started = performance.now();
  const first = await lib.list({ query: '员工-9999', limit: 1 });
  const coldMs = performance.now() - started;
  const hotStarted = performance.now();
  const hot = await lib.list({ query: '员工-9998', limit: 1 });
  const hotMs = performance.now() - hotStarted;
  assert.equal(first.items[0].title, '员工-9999');
  assert.equal(hot.items[0].title, '员工-9998');
  assert(rosterStarted >= 1);
  // Generous CI allowance; the important property is that neither call waits
  // for the 220ms roster nor scans job history for a match.
  assert(coldMs < 180, `cold directory lookup took ${coldMs.toFixed(1)}ms`);
  assert(hotMs < 80, `hot directory lookup took ${hotMs.toFixed(1)}ms`);
  t.diagnostic(JSON.stringify({ rows: 10000, slowRosterMs: 220, coldMs: Number(coldMs.toFixed(1)), hotMs: Number(hotMs.toFixed(1)) }));
});

test('source switch rejects old pagination and cannot expose the prior source', async t => {
  const dir = temp(t), a = path.join(dir, 'a', '.pi', 'workers'), b = path.join(dir, 'b', '.pi', 'workers');
  for (const [root, names] of [[a, ['甲', '甲二']], [b, ['乙']]]) {
    fs.mkdirSync(path.join(root, 'jobs'), { recursive: true });
    fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
    for (const name of names) fs.writeFileSync(path.join(root, 'sessions', `${name}.jsonl`), 'synthetic');
  }
  const lib = new Library(dir, { roots: [] });
  await lib.choose(a);
  const first = await lib.list({ limit: 1 });
  await lib.choose(b);
  const next = await lib.list({ limit: 10 });
  assert(!next.items.some(x => x.title === '甲'));
  await assert.rejects(lib.list({ cursor: first.next }), { code: 'invalid' });
});

test('a cache-less first read waits for the current fast roster, then history continues in the background', async t => {
  const dir = temp(t), source = path.join(dir, 'factory', '.pi', 'workers');
  fs.mkdirSync(path.join(source, 'jobs'), { recursive: true });
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const lib = new Library(dir, {
    roots: [],
    roster: async root => { assert.equal(root, source); return pending; },
  });
  await lib.choose(source);
  const firstRead = lib.list();
  await wait(10);
  release([{ name: '当前员工', displayName: '当前员工', backend: 'codex' }]);
  const first = await firstRead;
  assert.deepEqual(first.items.map(item => item.title), ['当前员工']);
  await lib.load();
  assert.deepEqual((await lib.list()).items.map(item => item.title), ['当前员工']);
});

test('a complete refresh drops renamed and deleted session names', async t => {
  const dir = temp(t), source = path.join(dir, 'factory', '.pi', 'workers'), sessions = path.join(source, 'sessions');
  fs.mkdirSync(path.join(source, 'jobs'), { recursive: true });
  fs.mkdirSync(sessions);
  fs.writeFileSync(path.join(sessions, '旧名.jsonl'), 'synthetic');
  const lib = new Library(dir, { roots: [] });
  await lib.choose(source);
  assert.deepEqual((await lib.list()).items.map(item => item.title), ['旧名']);

  fs.renameSync(path.join(sessions, '旧名.jsonl'), path.join(sessions, '新名.jsonl'));
  lib.usage = 0;
  await lib.load();
  assert.deepEqual((await lib.list()).items.map(item => item.title), ['新名']);

  fs.unlinkSync(path.join(sessions, '新名.jsonl'));
  lib.usage = 0;
  await lib.load();
  assert.deepEqual((await lib.list()).items, []);
});

test('an identical refresh does not rewrite the directory or invalidate its cursor', async t => {
  const dir = temp(t), file = path.join(dir, 'employee-directory-v1.json');
  const directory = new EmployeeDirectory(file), source = { sourceId: 'source-a', label: 'A' };
  directory.reset(source);
  let writes = 0;
  const persist = directory._persist.bind(directory);
  directory._persist = () => { writes++; return persist(); };
  const rows = [row(1), row(2)];
  assert.equal(directory.replace(source, rows), true);
  await directory.writing;
  const revision = directory.revision;
  assert.equal(directory.replace(source, rows), false);
  assert.equal(directory.revision, revision);
  assert.equal(writes, 1);
  assert.deepEqual(directory.search().map(item => item.name), ['员工-2', '员工-1']);

  const cursorSource = path.join(dir, 'factory', '.pi', 'workers'), sessions = path.join(cursorSource, 'sessions');
  fs.mkdirSync(path.join(cursorSource, 'jobs'), { recursive: true });
  fs.mkdirSync(sessions);
  fs.writeFileSync(path.join(sessions, '甲.jsonl'), 'synthetic');
  fs.writeFileSync(path.join(sessions, '乙.jsonl'), 'synthetic');
  const lib = new Library(dir, { roots: [] });
  await lib.choose(cursorSource);
  const first = await lib.list({ limit: 1 });
  assert(first.next);
  lib.usage = 0;
  await lib.load();
  const next = await lib.list({ cursor: first.next, limit: 1 });
  assert.equal(next.items.length, 1);
});
