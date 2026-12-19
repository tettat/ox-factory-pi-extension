'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { codexEfforts } = require('../core/catalog.cjs');

const norm = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
const safeJobId = s => typeof s === 'string' && /^[\p{L}\p{N}_-]{1,200}$/u.test(s);

async function readJsonFile(p, cap = 8 * 1024 * 1024) {
  if (norm(await fs.realpath(p)) !== norm(p)) return null;
  const f = await fs.open(p, 'r');
  try {
    const st = await f.stat();
    if (!st.isFile() || st.size > cap) return null;
    const b = Buffer.alloc(st.size);
    let n = 0;
    while (n < b.length) {
      const r = await f.read(b, n, b.length - n, n);
      if (!r.bytesRead) break;
      n += r.bytesRead;
    }
    return JSON.parse(b.toString('utf8', 0, n));
  } finally {
    await f.close();
  }
}

class LocalFlowDriver {
  constructor({ rt, lib, bridge, connectors }) {
    this.rt = rt;
    this.lib = lib;
    this.bridge = bridge;
    this.connectors = connectors;
  }

  async _ownerTools(run) {
    // Only advertise the chosen factory's public catalog. Never copy manifest contents,
    // operator keys or connector outputs into the model prompt.
    await this.lib?.init?.();
    const root = this.lib?.root;
    if (!root || path.basename(root) !== 'workers' || path.basename(path.dirname(root)) !== '.pi') return '';
    const source = require('node:crypto').createHash('sha256').update(norm(root)).digest('hex');
    if (run.connectorSource && run.connectorSource !== source) return '本次流程原工厂已切换，不要用其他工厂的连接器代替。';
    run.connectorSource = source;
    const quote = v => "'" + v.replaceAll("'", "''") + "'";
    const base = path.resolve(root, '..', '..');
    const choices = [path.join(base, 'factory-extension', 'connector-cli.mjs'), path.join(base, '.pi', 'extensions', 'ox-factory', 'connector-cli.mjs')];
    let cli;
    for (const p of choices) {
      if ((await fs.stat(p).catch(() => null))?.isFile()) { cli = p; break; }
    }
    if (this.ownerToolsCache?.root !== root || this.ownerToolsCache.expires <= Date.now()) {
      let ready = [];
      try {
        const catalog = await this.connectors?.();
        ready = (catalog?.connectors || []).filter(c => c?.state === 'ready' && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(c.id)).map(c => c.id);
      } catch { /* A dashboard outage is not evidence that a native connector is absent. */ }
      if (this.lib.root !== root) return '查询时工厂已切换，请核对原工厂。';
      this.ownerToolsCache = { root, expires: Date.now() + 60000, ready };
    }
    const ready = this.ownerToolsCache.ready;
    if (!cli && !ready.length) return '本机连接器：通过桌面工具 connectors.list 发现；一次目录查询失败不代表缺少服务。';
    const cmd = cli && ('node ' + quote(cli)), dir = ' --workers-dir ' + quote(root);
    return [
      ready.length ? '本机已启用的连接器（以操作时查询为准）：' + ready.join('、') : '本机有连接器目录，按需查询。',
      ...(cli ? [cmd + ' list' + dir, cmd + ' inspect --id ID' + dir,
        cmd + ' run --id ID --action ACTION' + dir + '（有参数用 --json 传对象）'] : ['先用桌面工具 connectors.list 查询。']),
      '先查能力、工作区和原作业，再在已有授权内调用；不要代为 enable、登录或变更权限。'
    ].join('\n');
  }

  async _resolveModel(role) {
    const pref = this.rt.store.prefs.resolve({ purpose: 'session' });
    let providerId = role?.providerId || pref?.providerId || 'codex';
    let model = role?.model || (providerId === pref?.providerId ? pref?.model : undefined);

    if (!role?.providerId && role?.modelHint) {
      const hint = role.modelHint.toLowerCase();
      try {
        const installed = (await this.rt.providers()).filter(p => p.found && p.adapter === 'chat');
        const matched = installed.find(p =>
          hint.includes(p.id.toLowerCase()) ||
          (p.name && hint.includes(p.name.toLowerCase())) ||
          (hint.includes('gemini') && p.id === 'agy')
        );
        if (matched) {
          providerId = matched.id;
          model = undefined;
        }
      } catch {
        // fallback to default provider
      }
    }
    const rawEffort = typeof role?.effort === 'string' ? role.effort.trim() : '';
    const effort = (providerId === 'codex' && rawEffort && codexEfforts.includes(rawEffort))
      ? rawEffort
      : undefined;
    return { providerId, model, effort };
  }

  async _submitSession({ run, role, operationId, prompt, fresh, title, live, seat }) {
    if (live && !live()) throw new Error('流程已停止');
    const previous = this.rt.store?.flowTurn?.(operationId);
    let sessionId = previous?.sessionId || seat?.sessionId || (!fresh && role ? run.sessions?.[role.id] : null);
    if (!sessionId) {
      const { providerId, model, effort } = await this._resolveModel(role);
      if (live && !live()) throw new Error('流程已停止');
      const roleLabel = role?.name || (fresh ? '外包 · 独立临时会话' : '外包 · 持续会话');
      const sessionTitle = (title || `${run.title} · ${roleLabel}`).slice(0, 80);
      const session = this.rt.create({
        providerId,
        model,
        ...(effort ? { effort } : {}),
        title: sessionTitle
      });
      sessionId = session.id;
    }
    if (seat) seat.sessionId = sessionId;
    if (!fresh && role) (run.sessions ||= {})[role.id] = sessionId;
    if (!previous) this.rt.send({ sessionId, operationId, text: prompt }, { fullAccess: true });
    const session = this.rt.get({ id: sessionId, limit: 1 }).session;
    return {
      sessionId,
      handle: { kind: 'session', sessionId, operationId, outsourceTemporarySession: true },
      conversation: {
        kind: 'session',
        outsourceTemporarySession: true,
        badge: fresh ? '外包 · 独立临时会话' : '外包 · 临时会话',
        id: sessionId,
        title: session.title,
        providerId: session.providerId,
        model: session.model || null
      }
    };
  }

  _inspectSession(handle) {
    const turn = this.rt.store?.flowTurn
      ? this.rt.store.flowTurn(handle.operationId)
      : (this.rt.get({ id: handle.sessionId, limit: 50 }).turns || []).find(t => t.operationId === handle.operationId);
    if (turn?.sessionId && turn.sessionId !== handle.sessionId) return { state:'failed', error:'会话回执不匹配' };
    if (!turn) return { state: 'running' };
    if (turn.state === 'completed') return { state: 'completed', output: turn.answer || '' };
    if (turn.state === 'failed' || turn.state === 'interrupted') {
      return { state: 'failed', error: turn.error?.message || '会话执行失败' };
    }
    return { state: 'running' };
  }

  async _readEmployeeJob(root, empName, jobId) {
    if (!root || !safeJobId(jobId)) return null;
    try {
      const j = await readJsonFile(path.join(root, 'jobs', jobId + '.json'));
      if (!j || j.id !== jobId || j.worker !== empName) return null;
      return j;
    } catch {
      return null;
    }
  }

  async _findMatchingEmployeeJob(root, empName, handle) {
    if (!root) return null;
    const jobsDir = path.join(root, 'jobs');
    try {
      const entries = await fs.readdir(jobsDir, { withFileTypes: true });
      const candidates = [];
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.json')) continue;
        try {
          const st = await fs.stat(path.join(jobsDir, e.name));
          candidates.push({ name: e.name, mtimeMs: st.mtimeMs });
        } catch {}
      }
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const minTime = (handle.submittedAt || 0) - 10000;
      const prefix = typeof handle.promptPrefix === 'string' ? handle.promptPrefix : '';
      for (const c of candidates.slice(0, 60)) {
        if (handle.submittedAt && c.mtimeMs < minTime) break;
        const j = await readJsonFile(path.join(jobsDir, c.name)).catch(() => null);
        if (!j || j.worker !== empName) continue;
        if (handle.operationId && j.operationId) {
          if (j.operationId === handle.operationId) return j;
          continue;
        }
        if (prefix && typeof j.task === 'string' && j.task.trim().startsWith(prefix)) {
          const created = Date.parse(j.createdAt || '');
          if (!handle.submittedAt || !Number.isFinite(created) || created >= minTime) return j;
        }
      }
    } catch {}
    return null;
  }

  _resultFromJob(j) {
    if (!j) return null;
    if (j.status === 'queued' || j.status === 'running') {
      return { state: 'running' };
    }
    if (['failed', 'aborted', 'cancelled', 'interrupted'].includes(j.status)) {
      return { state: 'failed', error: String(j.error || j.summary || '员工任务失败') };
    }
    if (j.status === 'done' || j.status === 'completed') {
      const output = String(j.fullOutput || j.summary || '').trim();
      return { state: 'completed', output };
    }
    return null;
  }

  async _submitEmployee({ empRef, operationId, prompt, live }) {
    if (!empRef?.id) throw new Error('未指定固定员工');
    const emp = await this.lib.employee(empRef.id, { known: true });
    if (emp.root !== this.lib.root) throw new Error('员工不在当前工厂目录');
    if (live && !live()) throw new Error('流程已停止');
    const submittedAt = Date.now();
    const receipt = await this.bridge.talk(emp.root, emp, {
      id: emp.id,
      operationId,
      mode: 'queue',
      text: prompt
    });
    return {
      handle: {
        kind: 'employee',
        employeeId: emp.id,
        sourceId: empRef.sourceId || 'local',
        operationId,
        requestId: receipt?.requestId || null,
        jobId: receipt?.jobId || null,
        submittedAt,
        promptPrefix: String(prompt || '').trim().slice(0, 160)
      },
      conversation: {
        kind: 'employee',
        sourceId: empRef.sourceId || 'local',
        id: emp.id,
        title: emp.title || emp.name || empRef.name || emp.id
      }
    };
  }

  async _inspectEmployee(handle) {
    const emp = await this.lib.employee(handle.employeeId, { known: true });
    const receipt = await this.bridge.receipt(emp.root, emp, {
      id: emp.id,
      operationId: handle.operationId
    });
    if (receipt?.jobId && receipt.jobId !== handle.jobId) {
      handle.jobId = receipt.jobId;
    }
    if (receipt?.requestId && !handle.requestId) {
      handle.requestId = receipt.requestId;
    }

    if (receipt.status === 'failed' || receipt.status === 'rejected' || receipt.status === 'cancelled') {
      return { state: 'failed', error: receipt.error || '员工任务失败' };
    }

    // Read directly from job file whenever we already know the jobId or the receipt finished.
    let job = handle.jobId ? await this._readEmployeeJob(emp.root, emp.name, handle.jobId) : null;
    if (job?.operationId && job.operationId !== handle.operationId) job = null;
    if (!job && (receipt.status === 'completed' || receipt.status === 'delivered')) {
      job = await this._findMatchingEmployeeJob(emp.root, emp.name, handle);
      if (job?.id) handle.jobId = job.id;
    }

    if (job) {
      const fromJob = this._resultFromJob(job);
      if (fromJob) return fromJob;
    }

    if (receipt.status === 'completed') {
      const inlineReply = String(receipt.reply || receipt.answer || '').trim();
      if (inlineReply) return { state: 'completed', output: inlineReply };
      // Receipt may report completed slightly before the job file is visible; retry briefly before settling empty.
      handle.emptySince ??= Date.now();
      if (Date.now() - handle.emptySince < 2000) return { state: 'running' };
      return { state: 'completed', output: '' };
    }

    return { state: 'running' };
  }

  _employeeRefFor(run, role) {
    if (!role) return null;
    if (role.kind === 'employee') return role.employee || null;
    if (role.kind === 'binding') return run.bindings?.[role.id] || null;
    return null;
  }

  async submitOwner({ run, role, operationId, prompt, live }) {
    const tools = await this._ownerTools(run).catch(() => '');
    if (tools) prompt += '\n\n' + tools;
    if (role.kind === 'employee' || role.kind === 'binding') {
      return this._submitEmployee({ empRef: this._employeeRefFor(run, role), operationId, prompt, live });
    }
    return this._submitSession({
      run,
      role,
      operationId,
      prompt,
      fresh: false,
      live,
      title: `${run.title} · 负责人`
    });
  }

  async inspectOwner({ handle }) {
    if (!handle) return { state: 'failed', error: '缺少负责人句柄' };
    if (handle.kind === 'employee') return this._inspectEmployee(handle);
    return this._inspectSession(handle);
  }

  async submitSeat({ run, visit, seat, role, inputSnapshot, live }) {
    const node = (run.graph?.nodes || []).find(n => n.id === visit.nodeId);
    const prompt = [
      `协作运行 ${run.id} · 节点轮次 ${visit.id} · 席位 ${seat.seatId}\n协作流程「${run.title}」 · 节点「${visit.nodeTitle}」`,
      node?.brief ? `节点说明：${node.brief}` : '',
      role?.modelHint ? `模型提示：${role.modelHint}` : '',
      '',
      inputSnapshot || run.input || '请执行本节点任务。'
    ].filter(Boolean).join('\n');

    if (role.kind === 'employee' || role.kind === 'binding') {
      return this._submitEmployee({
        empRef: this._employeeRefFor(run, role),
        operationId: seat.operationId, live,
        prompt
      });
    }
    return this._submitSession({
      run,
      role,
      operationId: seat.operationId,
      prompt,
      fresh: role.kind === 'freshSession', seat,
      live,
      title: `${run.title} · ${visit.nodeTitle} · ${role.name || seat.seatId}`
    });
  }

  async inspectSeat({ seat }) {
    if (!seat.handle) return { state: 'failed', error: '缺少执行句柄' };
    if (seat.handle.kind === 'employee') return this._inspectEmployee(seat.handle);
    return this._inspectSession(seat.handle);
  }
}

module.exports = { LocalFlowDriver };
