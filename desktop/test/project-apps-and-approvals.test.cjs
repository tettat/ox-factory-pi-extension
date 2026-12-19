'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { ApprovalPrefs, ruleForApproval } = require('../src/core/approval-prefs.cjs');
const { ProjectApps, buildLaunchSpec } = require('../src/core/project-apps.cjs');
const { ProjectDirectory } = require('../src/core/project-directory.cjs');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('ApprovalPrefs persists auto-approve rules and supports per-rule and wildcard revoke', () => {
  const dir = tmpDir('ox-approval-prefs-');
  try {
    const prefs = new ApprovalPrefs(dir);
    assert.equal(prefs.isAutoApproved('links.open'), false);
    assert.deepEqual(prefs.list(), []);

    const rule = ruleForApproval('links.open');
    assert.equal(rule.key, 'links.open');
    assert.ok(rule.label.includes('链接'));

    prefs.setAutoApprove('links.open', true, rule.label);
    prefs.setAutoApprove('plugins.enable', true);
    assert.equal(prefs.isAutoApproved('links.open'), true);
    assert.equal(prefs.isAutoApproved('plugins.enable'), true);

    // Reload from disk in a fresh instance
    const reloaded = new ApprovalPrefs(dir);
    assert.equal(reloaded.isAutoApproved('links.open'), true);
    assert.equal(reloaded.isAutoApproved('plugins.enable'), true);
    assert.equal(reloaded.list().length, 2);

    reloaded.revoke('links.open');
    assert.equal(reloaded.isAutoApproved('links.open'), false);
    assert.equal(reloaded.isAutoApproved('plugins.enable'), true);

    reloaded.revoke('*');
    assert.deepEqual(reloaded.list(), []);
    assert.equal(new ApprovalPrefs(dir).list().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildLaunchSpec resolves launcher by script extension', () => {
  const ps = buildLaunchSpec('C:\\demo\\start.ps1', 'win32');
  assert.equal(ps.command, 'powershell.exe');
  assert.ok(ps.args.includes('-File') && ps.args.includes('C:\\demo\\start.ps1'));

  const bat = buildLaunchSpec('C:\\demo\\start.bat', 'win32');
  assert.equal(bat.command, 'cmd.exe');
  assert.deepEqual(bat.args, ['/c', 'C:\\demo\\start.bat']);

  const js = buildLaunchSpec('C:\\demo\\server.mjs', 'win32');
  assert.equal(js.command, 'node');
  assert.deepEqual(js.args, ['C:\\demo\\server.mjs']);

  const py = buildLaunchSpec('C:\\demo\\app.py', 'win32');
  assert.equal(py.command, 'python');
  assert.deepEqual(py.args, ['C:\\demo\\app.py']);

  const exe = buildLaunchSpec('C:\\demo\\app.exe', 'win32');
  assert.equal(exe.command, 'C:\\demo\\app.exe');
  assert.deepEqual(exe.args, []);
});

test('ProjectDirectory replays project:app:set and ProjectApps starts/readies/stops a real local server with zero timeout and zero approval', async () => {
  const root = tmpDir('ox-proj-apps-');
  const factoryDir = path.join(root, 'workers');
  const scriptDir = path.join(root, 'demo-web');
  fs.mkdirSync(factoryDir, { recursive: true });
  fs.mkdirSync(scriptDir, { recursive: true });

  // Reserve a free ephemeral port cleanly
  const freePort = await new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });

  const scriptFile = path.join(scriptDir, 'start-demo.cjs');
  fs.writeFileSync(scriptFile, [
    "const http = require('node:http');",
    `const server = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });`,
    `server.listen(${freePort}, '127.0.0.1', () => console.log('DEMO_READY:${freePort}'));`,
    "process.on('SIGTERM', () => process.exit(0));"
  ].join('\n'), 'utf8');

  const url = `http://127.0.0.1:${freePort}/`;
  fs.writeFileSync(
    path.join(factoryDir, 'projects.jsonl'),
    [
      JSON.stringify({
        type: 'project:create',
        at: '2026-12-07T00:00:00.000Z',
        project: { id: 'demo-proj', name: '演示项目', status: 'active' }
      }),
      JSON.stringify({
        type: 'project:app:set',
        at: '2026-12-07T00:01:00.000Z',
        projectId: 'demo-proj',
        app: {
          id: 'main',
          label: '演示网页',
          script: scriptFile,
          url,
          note: '一键启动本地演示'
        }
      })
    ].join('\n') + '\n',
    'utf8'
  );

  const events = [];
  const dir = new ProjectDirectory({ root: fs.realpathSync(factoryDir), generation: 1, init: async () => {} });
  const appsMgr = new ProjectApps(dir, { changed: ev => events.push(ev) });

  try {
    const detail = await dir.get({ id: 'demo-proj' });
    assert.equal(detail.project.apps.length, 1);
    assert.equal(detail.project.apps[0].label, '演示网页');
    assert.equal(detail.project.apps[0].url, url);
    assert.equal(detail.project.apps[0].resolvedScript, scriptFile);

    const before = await appsMgr.status({ projectId: 'demo-proj' });
    assert.equal(before.apps[0].status, 'stopped');

    const started = await appsMgr.start({ projectId: 'demo-proj', appId: 'main' });
    assert.ok(started.app.status === 'starting' || started.app.status === 'running');
    assert.equal(started.app.managed, true);

    // Wait for readiness probe to flip status -> running and emit autoOpen
    const deadline = Date.now() + 8000;
    let readyEv = null;
    while (Date.now() < deadline) {
      readyEv = events.find(e => e.type === 'projects.app.changed' && e.status === 'running');
      if (readyEv) break;
      await new Promise(r => setTimeout(r, 120));
    }
    assert.ok(readyEv, 'should detect running local URL and emit projects.app.changed');
    assert.equal(readyEv.autoOpen, true);
    assert.equal(readyEv.url, url);

    const runningStatus = await appsMgr.status({ projectId: 'demo-proj' });
    assert.equal(runningStatus.apps[0].status, 'running');
    assert.equal(runningStatus.apps[0].managed, true);

    // Stop cleanly
    const stopped = await appsMgr.stop({ projectId: 'demo-proj', appId: 'main' });
    assert.equal(stopped.app.status, 'stopped');

    // Wait briefly for OS process termination to release port
    await new Promise(r => setTimeout(r, 400));
    const after = await appsMgr.status({ projectId: 'demo-proj' });
    assert.equal(after.apps[0].status, 'stopped');
  } finally {
    appsMgr.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 80 });
  }
});

test('ProjectApps supports launcher scripts that exit 0 while keeping URL reachable', async () => {
  const root = tmpDir('ox-proj-daemon-');
  const factoryDir = path.join(root, 'workers');
  fs.mkdirSync(factoryDir, { recursive: true });
  const scriptFile = path.join(root, 'launch.cjs');
  fs.writeFileSync(scriptFile, "console.log('spawned background server'); process.exit(0);\n", 'utf8');

  const url = 'http://127.0.0.1:49991/';
  fs.writeFileSync(
    path.join(factoryDir, 'projects.jsonl'),
    [
      JSON.stringify({ type: 'project:create', project: { id: 'daemon-proj', name: '后台启动项目' } }),
      JSON.stringify({
        type: 'project:app:set',
        projectId: 'daemon-proj',
        app: { id: 'web', label: '后台服务', script: scriptFile, url }
      })
    ].join('\n') + '\n',
    'utf8'
  );

  let probeReady = false;
  const events = [];
  const dir = new ProjectDirectory({ root: fs.realpathSync(factoryDir), generation: 1, init: async () => {} });
  const appsMgr = new ProjectApps(dir, {
    changed: ev => events.push(ev),
    probe: async () => probeReady
  });

  try {
    await appsMgr.start({ projectId: 'daemon-proj', appId: 'web' });
    probeReady = true;
    const deadline = Date.now() + 4000;
    let readyEv = null;
    while (Date.now() < deadline) {
      readyEv = events.find(e => e.type === 'projects.app.changed' && e.status === 'running');
      if (readyEv) break;
      await new Promise(r => setTimeout(r, 80));
    }
    assert.ok(readyEv, 'daemon launcher exiting 0 with live URL should become running');
    assert.equal(readyEv.autoOpen, true);
  } finally {
    appsMgr.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 80 });
  }
});
