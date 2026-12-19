'use strict';
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fail, keys } = require('./errors.cjs');
const { localOrigin } = require('../workspace/browser.cjs');

const MAX_LOG_LINES = 40;

function probeUrl(rawUrl, timeoutMs = 1500) {
  return new Promise(resolve => {
    if (typeof rawUrl !== 'string' || !rawUrl || !localOrigin(rawUrl)) {
      resolve(false);
      return;
    }
    let u;
    try { u = new URL(rawUrl); } catch { resolve(false); return; }
    const mod = u.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: (u.pathname || '/') + (u.search || ''),
      method: 'GET',
      timeout: timeoutMs,
      rejectUnauthorized: false
    }, res => {
      res.resume();
      finish(res.statusCode > 0 && res.statusCode < 600);
    });
    req.on('timeout', () => { req.destroy(); finish(false); });
    req.on('error', () => finish(false));
    req.end();
  });
}

function buildLaunchSpec(scriptPath, platform = process.platform) {
  const ext = path.extname(scriptPath).toLowerCase();
  if (platform === 'win32') {
    if (ext === '.ps1') {
      return {
        command: 'powershell.exe',
        args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
      };
    }
    if (ext === '.bat' || ext === '.cmd') {
      return { command: 'cmd.exe', args: ['/c', scriptPath] };
    }
    if (ext === '.mjs' || ext === '.cjs' || ext === '.js') {
      return { command: 'node', args: [scriptPath] };
    }
    if (ext === '.py') {
      return { command: 'python', args: [scriptPath] };
    }
    if (ext === '.exe') {
      return { command: scriptPath, args: [] };
    }
    return { command: 'cmd.exe', args: ['/c', scriptPath] };
  }
  if (ext === '.mjs' || ext === '.cjs' || ext === '.js') {
    return { command: 'node', args: [scriptPath] };
  }
  if (ext === '.py') {
    return { command: 'python3', args: [scriptPath] };
  }
  if (ext === '.sh') {
    return { command: 'bash', args: [scriptPath] };
  }
  return { command: scriptPath, args: [] };
}

function killProcessTree(child, platform = process.platform) {
  if (!child || !child.pid) return Promise.resolve();
  const pid = child.pid;
  return new Promise(resolve => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 3000);
    timer.unref?.();
    if (child.exitCode !== null || child.signalCode !== null) {
      done();
      return;
    }
    child.once('exit', done);
    try {
      if (platform === 'win32') {
        const taskkillExe = process.env.SystemRoot
          ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe')
          : 'taskkill.exe';
        const killer = spawn(taskkillExe, ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        });
        killer.on('error', () => {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
        });
        killer.on('exit', code => {
          if (code !== 0) {
            try { child.kill('SIGKILL'); } catch { /* ignore */ }
          }
        });
      } else {
        try { process.kill(-pid, 'SIGTERM'); } catch {
          try { child.kill('SIGTERM'); } catch { /* ignore */ }
        }
      }
    } catch {
      try { child.kill(); } catch { /* ignore */ }
      done();
    }
  });
}

class ProjectApps {
  constructor(projects, { changed = () => {}, probe = probeUrl, spawner = spawn, killer = killProcessTree } = {}) {
    this.projects = projects;
    this.changed = typeof changed === 'function' ? changed : () => {};
    this.probe = probe;
    this.spawner = spawner;
    this.killer = killer;
    this.runs = new Map(); // `${root}\0${projectId}\0${appId}` -> run record
    this.closed = false;
  }

  _key(root, projectId, appId) {
    return `${root}\0${projectId}\0${appId}`;
  }

  _appendLog(run, chunk) {
    if (!chunk) return;
    const text = String(chunk).replace(/\r\n/g, '\n');
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trimEnd();
      if (!line) continue;
      run.logs.push(line.slice(0, 400));
      if (run.logs.length > MAX_LOG_LINES) run.logs.shift();
    }
  }

  _clearWatcher(run) {
    if (run && run.watcher) {
      clearInterval(run.watcher);
      run.watcher = null;
    }
  }

  _publicView(app, run, externalReady = false) {
    if (run && (run.status === 'starting' || run.status === 'running')) {
      return {
        id: app.id,
        status: run.status,
        managed: Boolean(run.child && !run.exited),
        pid: run.pid || null,
        exitCode: null,
        logs: run.logs.slice(-20),
        url: app.url || ''
      };
    }
    if (externalReady) {
      return {
        id: app.id,
        status: 'running',
        managed: false,
        pid: null,
        exitCode: null,
        logs: run ? run.logs.slice(-20) : [],
        url: app.url || ''
      };
    }
    if (run && run.status === 'exited') {
      return {
        id: app.id,
        status: 'exited',
        managed: false,
        pid: null,
        exitCode: run.exitCode,
        logs: run.logs.slice(-20),
        url: app.url || ''
      };
    }
    return {
      id: app.id,
      status: 'stopped',
      managed: false,
      pid: null,
      exitCode: null,
      logs: [],
      url: app.url || ''
    };
  }

  _emit(projectId, appId, extra = {}) {
    if (this.closed) return;
    try {
      this.changed({ type: 'projects.app.changed', projectId, appId, ...extra });
    } catch { /* ignore */ }
  }

  async _findApp(projectId, appId) {
    const res = await this.projects.get({ id: projectId });
    const project = res?.project;
    if (!project) fail('projectNotFound');
    const apps = Array.isArray(project.apps) ? project.apps : [];
    const root = this.projects.lib?.root || '';
    if (!appId) return { root, project, apps, app: null };
    const app = apps.find(a => a && a.id === appId) || null;
    if (!app) fail('notFound');
    return { root, project, apps, app };
  }

  async status(input = {}) {
    keys(input, ['projectId']);
    if (typeof input.projectId !== 'string' || !input.projectId.trim()) fail('invalid');
    const { root, apps } = await this._findApp(input.projectId.trim());
    const out = await Promise.all(apps.map(async app => {
      const run = this.runs.get(this._key(root, input.projectId.trim(), app.id)) || null;
      if (run && (run.status === 'starting' || run.status === 'running')) {
        return this._publicView(app, run, false);
      }
      const ready = app.url ? await this.probe(app.url) : false;
      return this._publicView(app, run, ready);
    }));
    return { projectId: input.projectId.trim(), apps: out };
  }

  async start(input = {}) {
    keys(input, ['projectId', 'appId']);
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    const appId = typeof input.appId === 'string' ? input.appId.trim() : '';
    if (!projectId || !appId) fail('invalid');

    const { root, app } = await this._findApp(projectId, appId);
    const key = this._key(root, projectId, appId);
    const existing = this.runs.get(key);
    if (existing && (existing.status === 'starting' || existing.status === 'running')) {
      return { projectId, app: this._publicView(app, existing, false) };
    }

    // If URL is already reachable (started externally), open immediately without duplicating process.
    if (app.url && await this.probe(app.url)) {
      return { projectId, app: this._publicView(app, null, true), alreadyRunning: true };
    }

    const scriptPath = app.resolvedScript || '';
    if (!scriptPath || !fs.existsSync(scriptPath)) {
      fail('notFound');
    }
    const cwd = (app.resolvedCwd && fs.existsSync(app.resolvedCwd))
      ? app.resolvedCwd
      : path.dirname(scriptPath);
    const spec = buildLaunchSpec(scriptPath);

    const run = {
      key,
      projectId,
      appId,
      url: app.url || '',
      status: app.url ? 'starting' : 'running',
      child: null,
      pid: null,
      exited: false,
      exitCode: null,
      stoppedByUser: false,
      logs: [],
      watcher: null
    };
    this.runs.set(key, run);

    let child;
    try {
      child = this.spawner(spec.command, spec.args, {
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32'
      });
    } catch (err) {
      run.status = 'exited';
      run.exited = true;
      run.exitCode = -1;
      this._appendLog(run, err?.message || '启动脚本失败');
      this._emit(projectId, appId, { status: 'exited', url: run.url });
      return { projectId, app: this._publicView(app, run, false) };
    }

    run.child = child;
    run.pid = child.pid || null;

    if (child.stdout) child.stdout.on('data', d => this._appendLog(run, d));
    if (child.stderr) child.stderr.on('data', d => this._appendLog(run, d));

    child.on('error', err => {
      if (this.runs.get(key) !== run) return;
      this._clearWatcher(run);
      run.exited = true;
      run.child = null;
      run.status = 'exited';
      run.exitCode = -1;
      this._appendLog(run, err?.message || '启动进程出错');
      this._emit(projectId, appId, { status: 'exited', url: run.url });
    });

    child.on('exit', async (code) => {
      if (this.runs.get(key) !== run) return;
      this._clearWatcher(run);
      run.exited = true;
      run.child = null;
      run.exitCode = typeof code === 'number' ? code : 0;
      if (run.stoppedByUser) {
        run.status = 'stopped';
        this._emit(projectId, appId, { status: 'stopped', url: run.url });
        return;
      }
      // Launcher scripts (e.g. start-*.ps1) may spawn a background server and exit 0.
      if (run.url && run.exitCode === 0) {
        await new Promise(r => setTimeout(r, 600));
        if (this.runs.get(key) !== run || run.stoppedByUser) return;
        if (await this.probe(run.url)) {
          run.status = 'running';
          this._emit(projectId, appId, { status: 'running', url: run.url, autoOpen: true });
          return;
        }
      }
      run.status = 'exited';
      this._emit(projectId, appId, { status: 'exited', url: run.url, exitCode: run.exitCode });
    });

    // No startup timeout: keep watching gently while process is alive & starting until URL responds or user stops.
    if (run.url) {
      let probing = false;
      run.watcher = setInterval(async () => {
        if (this.closed || this.runs.get(key) !== run || run.status !== 'starting' || probing) return;
        probing = true;
        try {
          const ok = await this.probe(run.url);
          if (ok && !this.closed && this.runs.get(key) === run && run.status === 'starting') {
            this._clearWatcher(run);
            run.status = 'running';
            this._emit(projectId, appId, { status: 'running', url: run.url, autoOpen: true });
          }
        } finally {
          probing = false;
        }
      }, 800);
      run.watcher.unref?.();
    }

    this._emit(projectId, appId, { status: run.status, url: run.url });
    return { projectId, app: this._publicView(app, run, false) };
  }

  async stop(input = {}) {
    keys(input, ['projectId', 'appId']);
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    const appId = typeof input.appId === 'string' ? input.appId.trim() : '';
    if (!projectId || !appId) fail('invalid');

    const { root, app } = await this._findApp(projectId, appId);
    const key = this._key(root, projectId, appId);
    const run = this.runs.get(key);
    if (!run) {
      return { projectId, app: this._publicView(app, null, false) };
    }
    this._clearWatcher(run);
    run.stoppedByUser = true;
    const child = run.child;
    run.child = null;
    run.status = 'stopped';
    if (child && !run.exited) {
      await this.killer(child);
    }
    this.runs.delete(key);
    this._emit(projectId, appId, { status: 'stopped', url: app.url || '' });
    return { projectId, app: this._publicView(app, null, false) };
  }

  close() {
    this.closed = true;
    for (const run of this.runs.values()) {
      this._clearWatcher(run);
      run.stoppedByUser = true;
      if (run.child && !run.exited) {
        this.killer(run.child);
      }
    }
    this.runs.clear();
  }
}

module.exports = { ProjectApps, buildLaunchSpec, probeUrl };
