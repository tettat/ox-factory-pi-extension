'use strict';
// End-to-end isolated Electron acceptance test for:
// 1. Standalone CJS SDK `createConnectorMirrorBridge()` over real DPAPI `connector` IPC pipe
// 2. Real `mobile/embedded-mirror.mjs` (`mirrorDriver`) compatibility
// 3. Synthetic Page 1 (semantic form + password/OTP redaction + delta + unchanged + mirrorDirty + STALE_PAGE_EPOCH)
// 4. Synthetic Page 2 (hybrid text + interactive <canvas> partial raster + tap/drag coordinate mapping)
// 5. Synthetic Page 3 (full-page canvas narrow fallback width/height DPR=1 + BROWSER_BUSY 2nd peer + exit restore)
// 6. Real employee CDP diagnostics (`browser.cdp.send`, `subscribe`, `poll`, `unsubscribe`) + render timing/byte telemetry
// Runs ONLY in an isolated temp profile (`ox-workbench-test-*`) and never touches user profile or running Desktop.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync, spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

if (!process.versions.electron) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-workbench-test-'));
  const target = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  try {
    const env = { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp, OX_DESK_FIXTURE_NODE: process.execPath };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(require('electron'), [__filename, target, tmp], {
      env, cwd: tmp, stdio: 'inherit', shell: false, windowsHide: true, timeout: 110000
    });
    if (r.error) throw r.error;
    process.exitCode = r.status ?? 1;
  } finally {
    if (path.dirname(tmp) === path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('ox-workbench-test-')) {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  }
} else {
  const assert = require('node:assert/strict');
  const http = require('node:http');
  const { app } = require('electron');
  const [target, tmp] = process.argv.slice(2);
  if (!path.isAbsolute(target) || !path.isAbsolute(tmp)) throw Error('Expected isolated temp profile');

  const nodeBin = process.env.OX_DESK_FIXTURE_NODE || 'node';
  const cliPath = target.toLowerCase().endsWith('.asar')
    ? path.join(path.dirname(target), 'desktop-tools', 'cli.cjs')
    : path.join(__dirname, 'desktop-tools.cjs');
  const bridgePath = target.toLowerCase().endsWith('.asar')
    ? path.join(path.dirname(target), 'desktop-tools', 'connector-mirror-bridge.cjs')
    : path.join(__dirname, 'connector-mirror-bridge.cjs');
  const mobileMirrorPath = 'C:\\Users\\Shift\\code\\ox-factory-device-hub\\mobile\\embedded-mirror.mjs';
  const wait = ms => new Promise(r => setTimeout(r, ms));

  function runCli(cliArgs) {
    return new Promise((resolve, reject) => {
      const cp = spawn(nodeBin, [cliPath, ...cliArgs], {
        env: { ...process.env, APPDATA: tmp },
        windowsHide: true,
        shell: false
      });
      let stdout = '', stderr = '';
      cp.stdout.on('data', d => { stdout += d; });
      cp.stderr.on('data', d => { stderr += d; });
      const t = setTimeout(() => { try { cp.kill(); } catch {} reject(Error('CLI timeout: ' + cliArgs.join(' '))); }, 25000);
      cp.once('error', e => { clearTimeout(t); reject(e); });
      cp.once('close', code => { clearTimeout(t); resolve({ status: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() }); });
    });
  }

  async function okTool(toolName, arg) {
    const args = ['call', toolName];
    if (arg !== undefined) args.push('--json', JSON.stringify(arg));
    const r = await runCli(args);
    if (r.status !== 0) throw Error(`Employee tool ${toolName} failed (${r.status}): ${r.stderr || r.stdout}`);
    return JSON.parse(r.stdout);
  }

  // Page 1: Semantic Form + Password/OTP + Dynamic DOM Mutation
  const semanticHtml = `<!doctype html><meta charset="utf-8"><title>合成语义表单</title>
    <style>body{font-family:sans-serif;margin:16px;} input,button{padding:6px 10px;margin:4px 0;}</style>
    <h1>语义远程表单</h1>
    <p id="intro">用于验证语义同步、增量更新与敏感字段脱敏。</p>
    <form id="f">
      <label>搜索词 <input id="q" type="text" value="初始词"></label><br>
      <label>登录密码 <input id="pw" type="password" value="secret-pw-999"></label><br>
      <label>短信验证码 <input id="otp" type="text" autocomplete="one-time-code" value="884219"></label><br>
      <button id="go" type="submit">执行提交</button>
    </form>
    <p id="out">提交次数: 0</p>
    <script>
      let count = 0;
      document.getElementById('f').addEventListener('submit', e => {
        e.preventDefault();
        count++;
        document.getElementById('out').textContent = '提交次数: ' + count + ' | ' + document.getElementById('q').value;
      });
    </script>`;

  // Page 2: Hybrid Semantic + Interactive Canvas Region
  const hybridHtml = `<!doctype html><meta charset="utf-8"><title>合成混合Canvas页</title>
    <style>body{font-family:sans-serif;margin:16px;} canvas{display:block;border:2px solid #222;}</style>
    <h1>混合渲染页</h1>
    <p id="cstatus">Canvas 交互: taps=0 drags=0</p>
    <p>下面是一块局部 Canvas 区域，上面仍然是语义文本，不应触发整页窄屏截图。</p>
    <canvas id="board" width="320" height="180"></canvas>
    <button id="resetBtn" type="button">重置画布</button>
    <script>
      const cv = document.getElementById('board');
      const ctx = cv.getContext('2d');
      let taps = 0, drags = 0, down = null, lastPt = null;
      function draw(color = '#2563eb') {
        ctx.fillStyle = '#f8fafc'; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.fillStyle = color; ctx.fillRect(20, 20, 120, 60);
        if (lastPt) {
          ctx.fillStyle = '#dc2626';
          ctx.beginPath(); ctx.arc(lastPt.x, lastPt.y, 14, 0, Math.PI * 2); ctx.fill();
        }
      }
      draw();
      cv.addEventListener('mousedown', e => {
        const r = cv.getBoundingClientRect();
        down = { x: e.clientX - r.left, y: e.clientY - r.top };
      });
      cv.addEventListener('mouseup', e => {
        const r = cv.getBoundingClientRect();
        const up = { x: e.clientX - r.left, y: e.clientY - r.top };
        lastPt = up;
        const dist = down ? Math.hypot(up.x - down.x, up.y - down.y) : 0;
        if (dist > 25) { drags++; draw('#16a34a'); }
        else { taps++; draw('#9333ea'); }
        document.getElementById('cstatus').textContent = 'Canvas 交互: taps=' + taps + ' drags=' + drags;
        down = null;
      });
      document.getElementById('resetBtn').addEventListener('click', () => {
        taps = 0; drags = 0; lastPt = null; draw();
        document.getElementById('cstatus').textContent = 'Canvas 交互: taps=0 drags=0';
      });
    </script>`;

  // Page 3: Full-Page Canvas Fallback
  const fullCanvasHtml = `<!doctype html><meta charset="utf-8"><title>合成全图Canvas页</title>
    <style>html,body{margin:0;padding:0;overflow:hidden;width:100vw;height:100vh;} canvas{display:block;width:100vw;height:100vh;}</style>
    <canvas id="full"></canvas>
    <script>
      const cv = document.getElementById('full');
      const ctx = cv.getContext('2d');
      function paint() {
        cv.width = window.innerWidth; cv.height = window.innerHeight;
        ctx.fillStyle = '#0f172a'; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.fillStyle = '#38bdf8'; ctx.fillRect(16, 16, cv.width - 32, 80);
        ctx.fillStyle = '#ffffff'; ctx.font = '20px sans-serif';
        ctx.fillText('W=' + window.innerWidth + ' H=' + window.innerHeight + ' DPR=' + window.devicePixelRatio, 28, 64);
      }
      window.addEventListener('resize', paint);
      paint();
    </script>`;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    if (req.url === '/hybrid') return res.end(hybridHtml);
    if (req.url === '/fullcanvas') return res.end(fullCanvasHtml);
    res.end(semanticHtml);
  });

  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.setPath('appData', tmp);
  let shell = null;
  const hardTimer = setTimeout(() => { console.error('browser-mirror e2e check timed out'); app.exit(1); }, 95000);

  app.on('browser-window-created', (_e, win) => {
    win.show = () => win.showInactive();
    win.webContents.once('did-finish-load', async () => {
      let bridge = null;
      try {
        await new Promise(r => server.listen(0, '127.0.0.1', r));
        const origin = 'http://127.0.0.1:' + server.address().port;

        // Wait for core + CLI ready
        let ready = false;
        for (let i = 0; i < 45 && !ready; i++) {
          const r = await runCli(['list']);
          if (r.status === 0) ready = true;
          else await wait(200);
        }
        assert.ok(ready, 'desktop core did not become ready');

        // Open all 3 synthetic pages as desktop embedded tabs (NO desktop consent click for mirror!)
        const opened = await win.webContents.executeJavaScript(`(async () => {
          const q = id => document.getElementById(id);
          async function until(f, label) {
            const end = Date.now() + 12000;
            while (!f()) { if (Date.now() > end) throw Error('UI timeout: ' + label); await new Promise(r => setTimeout(r, 40)); }
          }
          await until(() => window.oxDesktop?.version === 1 && !!q('tab-add-btn'), 'bridge+tab-add-btn');
          async function openWebTab(url) {
            q('tab-add-btn').click();
            await until(() => !q('tab-launcher-popover').hidden, 'launcher');
            const btn = [...q('tab-launcher-popover').querySelectorAll('button')].find(b => b.textContent.includes('网页') || b.textContent.includes('浏览器'));
            btn.click();
            await until(() => !q('view-browser').hidden, 'view-browser');
            const inp = q('browser-url-input');
            inp.value = url;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            q('browser-go-btn').click();
            await until(() => !q('browser-agent-btn').hidden, 'agent-btn');
            const st = await window.oxDesktop.tools.call({ name: 'ui.state', input: {} });
            return st.value.activeTabId;
          }
          const tabSemantic = await openWebTab(${JSON.stringify(origin + '/')});
          const tabHybrid = await openWebTab(${JSON.stringify(origin + '/hybrid')});
          const tabFull = await openWebTab(${JSON.stringify(origin + '/fullcanvas')});
          return { tabSemantic, tabHybrid, tabFull };
        })()`);
        await wait(600);

        const targetSemantic = opened.tabSemantic.slice(8);
        const targetHybrid = opened.tabHybrid.slice(8);
        const targetFull = opened.tabFull.slice(8);

        // Load our standalone CJS SDK AND 豹拉's real mobile/embedded-mirror.mjs mirrorDriver!
        const { createConnectorMirrorBridge } = require(bridgePath);
        const { mirrorDriver } = await import(pathToFileURL(mobileMirrorPath).href);
        bridge = createConnectorMirrorBridge({ profileDir: path.join(tmp, 'OxFactoryDesktopPreview') });
        const dirtyLog = [];
        const unsubDirty = bridge.subscribe(ev => dirtyLog.push(ev));
        const driver = mirrorDriver({ bridge, grant: p => (p === 'owner_1' || p === 'owner_2') ? 'control' : null });

        // === TEST 1: mirrorList (no PC consent click required!) ===
        const listRes = await driver.execute('peer_1', 'owner_1', 'owner', { type: 'request', id: 'm1', action: 'mirrorList' });
        assert.equal(listRes.tabs.length, 3);
        const targets = listRes.tabs.map(t => t.target);
        assert.ok(targets.includes(targetSemantic) && targets.includes(targetHybrid) && targets.includes(targetFull));

        // === TEST 2: Semantic page (background tab!) — password/OTP redaction, unchanged, fill+click, mirrorDirty, delta, STALE_PAGE_EPOCH ===
        const openSem = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm2', action: 'mirrorOpen', target: targetSemantic, view: 'v_sem', width: 390, height: 844
        });
        assert.equal(openSem.kind, 'full');
        assert.equal(openSem.rev, 1);
        const openSemJson = JSON.stringify(openSem);
        assert.ok(Buffer.byteLength(openSemJson, 'utf8') <= 580000);
        assert.ok(!openSemJson.includes('secret-pw-999'), 'password value leaked!');
        assert.ok(!openSemJson.includes('884219'), 'OTP verification code leaked!');
        assert.ok(openSem.nodes.some(n => n.kind === 'heading' && n.text.includes('语义远程表单')));
        const qInput = openSem.nodes.find(n => n.kind === 'input' && n.text.includes('初始词'));
        const submitBtn = openSem.nodes.find(n => n.kind === 'button' && n.text.includes('执行提交'));
        assert.ok(qInput && submitBtn, 'missing semantic input or button');

        // Static page sends no repeated frames
        const syncUnchanged = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm3', action: 'mirrorSync', target: targetSemantic, view: 'v_sem', epoch: openSem.epoch, rev: openSem.rev
        });
        assert.equal(syncUnchanged.kind, 'unchanged');

        // Stale rev rejected with STALE_PAGE_EPOCH
        await assert.rejects(
          () => driver.execute('peer_1', 'owner_1', 'owner', {
            type: 'request', id: 'm3b', action: 'mirrorAct', target: targetSemantic, view: 'v_sem', epoch: openSem.epoch, rev: 999, ref: submitBtn.ref, op: 'click'
          }),
          e => e.message === 'STALE_PAGE_EPOCH'
        );

        // Fill Chinese text + click submit
        dirtyLog.length = 0;
        const fillRes = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm4', action: 'mirrorAct', target: targetSemantic, view: 'v_sem', epoch: openSem.epoch, rev: openSem.rev, ref: qInput.ref, op: 'fill', text: '蓝莓测试'
        });
        assert.equal(fillRes.accepted, true);
        const syncAfterFill = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm5', action: 'mirrorSync', target: targetSemantic, view: 'v_sem', epoch: openSem.epoch, rev: openSem.rev
        });
        assert.equal(syncAfterFill.kind, 'delta');
        assert.equal(syncAfterFill.base, 1);

        const clickRes = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm6', action: 'mirrorAct', target: targetSemantic, view: 'v_sem', epoch: syncAfterFill.epoch, rev: syncAfterFill.rev, ref: submitBtn.ref, op: 'click'
        });
        assert.equal(clickRes.accepted, true);
        await wait(220);
        assert.ok(dirtyLog.some(d => d.peer === 'peer_1' && d.view === 'v_sem'), 'mirrorDirty notification did not reach connector bridge');

        const syncAfterClick = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm7', action: 'mirrorSync', target: targetSemantic, view: 'v_sem', epoch: syncAfterFill.epoch, rev: syncAfterFill.rev
        });
        assert.equal(syncAfterClick.kind, 'delta');
        assert.ok(syncAfterClick.nodes.some(n => n.text && n.text.includes('提交次数: 1') && n.text.includes('蓝莓测试')));

        // === TEST 3: Hybrid Canvas Page + Employee Live CDP Diagnostics & Telemetry ===
        // Switch UI to tabHybrid and click "交给员工" so employee can attach full CDP diagnostics
        await win.webContents.executeJavaScript(`(async () => {
          await window.oxDesktop.tools.call({ name: 'ui.tab.activate', input: { id: ${JSON.stringify(opened.tabHybrid)} } });
          await new Promise(r => setTimeout(r, 150));
          document.getElementById('browser-agent-btn').click();
          await new Promise(r => setTimeout(r, 150));
        })()`);

        // Employee subscribes to real CDP events + ox.browser.* mirror render telemetry via desktop-tools CLI
        const subRes = await okTool('browser.cdp.subscribe', {
          id: opened.tabHybrid,
          domains: ['Page', 'Performance'],
          events: ['Page.', 'ox.browser.'],
          includeMirrorTelemetry: true
        });
        assert.ok(subRes.subscriptionId);

        // Employee sends arbitrary guest CDP commands directly (Performance.getMetrics + DOM.getDocument)
        const perfRes = await okTool('browser.cdp.send', { id: opened.tabHybrid, method: 'Performance.getMetrics' });
        assert.equal(perfRes.ok, true);
        assert.ok(Array.isArray(perfRes.result.metrics) && perfRes.result.metrics.length > 0);
        const docRes = await okTool('browser.cdp.send', { id: opened.tabHybrid, method: 'DOM.getDocument', params: { depth: 1 } });
        assert.equal(docRes.ok, true);
        assert.ok(docRes.result.root && docRes.durationMs >= 0 && docRes.bytes > 0);

        // Cross-target browser escape still blocked on employee pipe
        const escapeCall = await runCli(['call', 'browser.cdp.send', '--json', JSON.stringify({ id: opened.tabHybrid, method: 'Browser.getVersion' })]);
        assert.notEqual(escapeCall.status, 0, 'Browser.getVersion must be rejected on guest boundary');

        // Phone opens hybrid canvas page (same peer switches views cleanly)
        const openHyb = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm8', action: 'mirrorOpen', target: targetHybrid, view: 'v_hyb', width: 390, height: 844
        });
        assert.equal(openHyb.kind, 'full');
        assert.ok(Buffer.byteLength(JSON.stringify(openHyb), 'utf8') <= 580000);
        const rasterNode = openHyb.nodes.find(n => n.kind === 'raster');
        assert.ok(rasterNode && rasterNode.frame && rasterNode.image?.startsWith('data:image/jpeg;base64,'), 'missing cropped canvas raster');
        assert.ok(openHyb.nodes.some(n => n.kind === 'heading' && n.text.includes('混合渲染页')), 'hybrid page must keep semantic nodes');

        // Tap & Drag on Canvas raster region with normalized [0..1] coordinates
        const tapRes = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm9', action: 'mirrorAct', target: targetHybrid, view: 'v_hyb',
          epoch: openHyb.epoch, rev: openHyb.rev, ref: rasterNode.ref, op: 'tap', frame: rasterNode.frame, x: 0.5, y: 0.5
        });
        assert.equal(tapRes.accepted, true);
        const syncHyb1 = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm10', action: 'mirrorSync', target: targetHybrid, view: 'v_hyb', epoch: openHyb.epoch, rev: openHyb.rev
        });
        assert.ok(syncHyb1.nodes.some(n => n.text && n.text.includes('taps=1')), 'canvas tap did not hit canvas: ' + JSON.stringify(syncHyb1.nodes.map(n => n.text)));
        const rasterNode2 = syncHyb1.nodes.find(n => n.ref === rasterNode.ref) || rasterNode;
        const dragRes = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm11', action: 'mirrorAct', target: targetHybrid, view: 'v_hyb',
          epoch: syncHyb1.epoch, rev: syncHyb1.rev, ref: rasterNode.ref, op: 'drag', frame: rasterNode2.frame, x: 0.2, y: 0.5, toX: 0.8, toY: 0.5
        });
        assert.equal(dragRes.accepted, true);
        const syncHyb2 = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm12', action: 'mirrorSync', target: targetHybrid, view: 'v_hyb', epoch: syncHyb1.epoch, rev: syncHyb1.rev
        });
        assert.ok(syncHyb2.nodes.some(n => n.text && n.text.includes('drags=1')), 'canvas drag did not register');

        // Pure canvas pixel-only redraw (NO DOM/input mutation): static emits zero dirty; pixel redraw emits mirrorDirty + delta!
        await wait(650);
        dirtyLog.length = 0;
        await wait(450);
        assert.equal(dirtyLog.filter(d => d.view === 'v_hyb').length, 0, 'static canvas must not emit spurious mirrorDirty');
        await okTool('browser.eval', {
          id: opened.tabHybrid,
          expression: '(() => { const c = document.getElementById("board").getContext("2d"); c.fillStyle="#f59e0b"; c.fillRect(0,0,320,180); return true; })()'
        });
        await wait(550);
        assert.ok(dirtyLog.some(d => d.peer === 'peer_1' && d.view === 'v_hyb'), 'pure canvas pixel redraw must emit mirrorDirty without DOM change');
        const syncHyb3 = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm12b', action: 'mirrorSync', target: targetHybrid, view: 'v_hyb', epoch: syncHyb2.epoch, rev: syncHyb2.rev
        });
        assert.equal(syncHyb3.kind, 'delta', 'pure canvas redraw must yield delta');
        assert.ok(syncHyb3.nodes.some(n => n.ref === rasterNode.ref && n.image), 'canvas delta must carry updated raster frame');

        // Employee polls CDP subscription and verifies live mirror render telemetry (timing + bytes)!
        const pollRes = await okTool('browser.cdp.poll', { id: opened.tabHybrid, subscriptionId: subRes.subscriptionId, afterSeq: 0, waitMs: 500 });
        const renderEv = pollRes.events.find(e => e.method === 'ox.browser.mirrorRender');
        assert.ok(renderEv, 'employee did not receive ox.browser.mirrorRender telemetry');
        assert.equal(renderEv.params.mode, 'hybrid-canvas');
        assert.ok(Number.isFinite(renderEv.params.extractMs) && Number.isFinite(renderEv.params.captureMs) && renderEv.params.payloadBytes > 0);
        assert.ok(pollRes.mirrorStats && pollRes.mirrorStats.payloadBytes > 0);
        await okTool('browser.cdp.unsubscribe', { id: opened.tabHybrid, subscriptionId: subRes.subscriptionId });

        // === TEST 4: Full-Page Narrow Fallback (DPR=1), 2nd Peer BROWSER_BUSY, and Exit Restore ===
        // Activate tabFull and grant to check viewport before/during/after narrow emulation
        await win.webContents.executeJavaScript(`(async () => {
          await window.oxDesktop.tools.call({ name: 'ui.tab.activate', input: { id: ${JSON.stringify(opened.tabFull)} } });
          await new Promise(r => setTimeout(r, 150));
          document.getElementById('browser-agent-btn').click();
          await new Promise(r => setTimeout(r, 150));
        })()`);
        const vpBefore = (await okTool('browser.eval', { id: opened.tabFull, expression: '({w:window.innerWidth,h:window.innerHeight,dpr:window.devicePixelRatio})' })).value;
        assert.ok(vpBefore.w > 450, 'expected desktop width before mirror, got ' + vpBefore.w);

        const openFull = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm13', action: 'mirrorOpen', target: targetFull, view: 'v_full', width: 390, height: 844
        });
        assert.equal(openFull.kind, 'full');
        assert.equal(openFull.nodes.length, 1);
        assert.equal(openFull.nodes[0].ref, 'full');
        assert.equal(openFull.nodes[0].kind, 'raster');
        assert.equal(openFull.nodes[0].width, 390);
        assert.equal(openFull.nodes[0].height, 844);
        assert.ok(openFull.nodes[0].image?.startsWith('data:image/jpeg;base64,'));
        assert.ok(Buffer.byteLength(JSON.stringify(openFull), 'utf8') <= 580000);

        const vpDuring = (await okTool('browser.eval', { id: opened.tabFull, expression: '({w:window.innerWidth,h:window.innerHeight,dpr:window.devicePixelRatio})' })).value;
        assert.equal(vpDuring.w, 390, 'narrow emulation width mismatch');
        assert.equal(vpDuring.h, 844, 'narrow emulation height mismatch');
        assert.ok(Math.abs(vpDuring.dpr - 1) < 1e-5, 'narrow emulation DPR must be ~1, got ' + vpDuring.dpr);

        // Second live peer gets BROWSER_BUSY, does not steal peer_1!
        await assert.rejects(
          () => driver.execute('peer_2', 'owner_2', 'owner', {
            type: 'request', id: 'm14', action: 'mirrorOpen', target: targetFull, view: 'v_other', width: 390, height: 844
          }),
          e => e.message === 'BROWSER_BUSY'
        );

        // Close mirror -> desktop viewport restored!
        const closeRes = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm15', action: 'mirrorClose', target: targetFull, view: 'v_full'
        });
        assert.equal(closeRes.closed, true);
        await wait(150);
        const vpAfter = (await okTool('browser.eval', { id: opened.tabFull, expression: '({w:window.innerWidth,h:window.innerHeight,dpr:window.devicePixelRatio})' })).value;
        assert.equal(vpAfter.w, vpBefore.w, 'desktop viewport width was not restored on mirrorClose');

        // === TEST 5: rrweb-style DOM + CSS + Incremental Patch mode (`dom-v2`) ===
        const domOpen = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm16', action: 'mirrorOpen', target: targetSemantic, view: 'v_dom', width: 390, height: 844, mode: 'dom'
        });
        assert.equal(domOpen.format, 'dom-v2');
        assert.equal(domOpen.kind, 'full');
        assert.ok(Array.isArray(domOpen.tree) && domOpen.tree[0] === 1, 'dom-v2 full must carry serialized DOM tree');
        assert.ok(domOpen.css && Array.isArray(domOpen.css.sheets) && domOpen.css.sheets.length > 0, 'dom-v2 full must carry CSS rules');
        // Find input & submit button nids from serialized tree
        function findInTree(node, pred) {
          if (!Array.isArray(node)) return null;
          if (pred(node)) return node;
          if (node[0] === 1 && Array.isArray(node[4])) {
            for (const ch of node[4]) { const r = findInTree(ch, pred); if (r) return r; }
          }
          return null;
        }
        const domInput = findInTree(domOpen.tree, n => n[0] === 1 && n[2] === 'input' && n[3]?.id === 'q');
        const domBtn = findInTree(domOpen.tree, n => n[0] === 1 && n[2] === 'button' && n[3]?.id === 'go');
        assert.ok(domInput && domBtn, 'dom-v2 tree missing #q input or #go button');
        // Static dom-v2 sync returns unchanged
        const domSame = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm17', action: 'mirrorSync', target: targetSemantic, view: 'v_dom', epoch: domOpen.epoch, rev: domOpen.rev
        });
        assert.equal(domSame.format, 'dom-v2');
        assert.equal(domSame.kind, 'unchanged');
        // Fill + click in dom-v2 triggers incremental MutationObserver patch (NOT full reload!)
        await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm18', action: 'mirrorAct', target: targetSemantic, view: 'v_dom',
          epoch: domOpen.epoch, rev: domOpen.rev, ref: 'd' + domInput[1], op: 'fill', text: 'DOM镜像测试'
        });
        await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm19', action: 'mirrorAct', target: targetSemantic, view: 'v_dom',
          epoch: domOpen.epoch, rev: domOpen.rev, ref: 'd' + domBtn[1], op: 'click'
        });
        await wait(120);
        const domPatch = await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm20', action: 'mirrorSync', target: targetSemantic, view: 'v_dom', epoch: domOpen.epoch, rev: domOpen.rev
        });
        assert.equal(domPatch.format, 'dom-v2');
        assert.equal(domPatch.kind, 'patch', 'dom-v2 mutation must return incremental patch');
        assert.ok(JSON.stringify(domPatch.ops).includes('DOM镜像测试'), 'dom-v2 patch must carry updated text');
        await driver.execute('peer_1', 'owner_1', 'owner', {
          type: 'request', id: 'm21', action: 'mirrorClose', target: targetSemantic, view: 'v_dom'
        });

        unsubDirty();
        bridge.close();
        console.log('PASS: connector DPAPI bridge + mirrorDriver + semantic/delta/redaction/dirty/STALE_PAGE_EPOCH + hybrid canvas tap/drag + full-page narrow DPR=1/BROWSER_BUSY/restore + full employee CDP send/subscribe/poll/telemetry verified on isolated profile.');
        await shell?.finishFixture?.();
        clearTimeout(hardTimer);
        try { server.close(); } catch {}
        app.exit(0);
      } catch (err) {
        console.error('FAIL:', err && err.stack ? err.stack : err);
        try { bridge?.close(); } catch {}
        try { await shell?.finishFixture?.(); } catch {}
        clearTimeout(hardTimer);
        try { server.close(); } catch {}
        app.exit(1);
      }
    });
  });

  shell = require(path.join(target, 'src', 'desktop-shell.cjs'));
}
