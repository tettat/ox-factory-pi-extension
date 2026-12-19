'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { fail, keys, uuid } = require('../core/errors.cjs');
const { FlowTemplates, cleanEmployeeRef, bindingsFor } = require('./templates.cjs');
const { FlowReservations } = require('./reservations.cjs');
const { RunStore, TERMINAL_STATES, deterministicUuid } = require('./run-store.cjs');
const {
  effectiveOccupancy,
  resolveRole,
  resourceKeyForRole,
  planVisit,
  runnableVisits,
  releaseGroupsNotContaining,
  advanceVisit
} = require('./visits.cjs');
const { buildCoordinatorPrompt, parseCoordinatorActions } = require('./controller-protocol.cjs');
const { LEGACY_FORMAT_WAIT, clearWait, scheduleWait, decide } = require('./owner-policy.cjs');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const TRANSIENT_CODES = new Set(['coreUnavailable', 'timedOut', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE']);
const OWNER_RETRY_DELAYS_MS = [3000, 6000, 12000, 20000];

class Coordinator {
  constructor({ db, driver, changed = () => {}, pollMs = 250, now = Date.now }) {
    this.db = db;
    this.driver = driver;
    this.changed = changed;
    this.pollMs = pollMs;
    this.now = now;
    this.templates = new FlowTemplates(db, changed);
    this.locks = new FlowReservations(db);
    this.runsStore = new RunStore(db);
    this.closed = false;
    this.ticking = new Map();
    this.tickQueued = new Set();
    this.timer = null;
    this.timerAt = null;
    this.locks.promoteWaiting();
    this.runsStore.recoverLegacyFormatWaits(this.now(), LEGACY_FORMAT_WAIT);
    this._schedulePoll();
  }

  _schedulePoll() {
    if (this.closed) return;
    const now = this.now(), delay = this.runsStore.pollDelay(now, this.pollMs);
    if (delay === null) { clearTimeout(this.timer); this.timer = this.timerAt = null; return; }
    if (this.timer && this.timerAt <= now + delay) return;
    clearTimeout(this.timer);
    this.timerAt = now + delay;
    this.timer = setTimeout(() => {
      this.timer = this.timerAt = null;
      void this.tickAll();
    }, Math.min(delay, 2147483647));
    this.timer.unref?.();
  }

  listTemplates(input) { return this.templates.list(input); }
  getTemplate(input) { return this.templates.get(input); }
  saveTemplate(input, actor) { return this.templates.save(input, actor); }
  publishTemplate(input) { return this.templates.publish(input); }

  runs(input = {}) {
    keys(input, ['templateId', 'limit', 'cursor']);
    if (input.templateId !== undefined && !uuid(input.templateId)) fail('flowInvalid');
    return this.runsStore.list(input);
  }

  run(input) {
    keys(input, ['id']);
    const doc = this.runsStore.raw(input.id);
    return this.runsStore.detail(doc);
  }

  start(input) {
    keys(input, ['templateId', 'operationId', 'input', 'bindings', 'occupancyOverrides']);
    if (!uuid(input.templateId)) fail('flowInvalid');
    const op = input.operationId || randomUUID();
    if (!uuid(op)) fail('flowInvalid');
    if (input.input !== undefined && (typeof input.input !== 'string' || input.input.length > 64000)) fail('flowInvalid');

    const tpl = this.templates.get({ id: input.templateId });
    if (!tpl.publishedId) fail('flowNotPublished');
    const pub = this.templates.getPublication(tpl.publishedId);
    const graph = pub.graph;
    const req = bindingsFor(graph);

    const bindings = {};
    const rawBindings = input.bindings && typeof input.bindings === 'object' && !Array.isArray(input.bindings)
      ? input.bindings
      : {};
    for (const b of req.bindings) {
      const ref = cleanEmployeeRef(rawBindings[b.roleId]);
      if (!ref) fail('flowInvalid');
      bindings[b.roleId] = ref;
    }

    const occupancyOverrides = {};
    const rawOcc = input.occupancyOverrides && typeof input.occupancyOverrides === 'object' && !Array.isArray(input.occupancyOverrides)
      ? input.occupancyOverrides
      : {};
    for (const [roleId, occ] of Object.entries(rawOcc)) {
      if (occ === 'exclusive' || occ === 'shared') {
        occupancyOverrides[roleId] = occ;
      } else if (occ !== 'decide' && occ !== 'coordinator' && occ !== undefined) {
        fail('flowChooseOccupancy');
      }
    }

    const textInput = typeof input.input === 'string' ? input.input.trim() : '';
    const fp = digest(['start', tpl.id, pub.id, textInput, bindings, occupancyOverrides]);

    const outcome = this.runsStore.tx(() => {
      const existingOp = this.runsStore.findOp(op);
      if (existingOp) {
        if (existingOp.kind !== 'start' || existingOp.fp !== fp) fail('conflict');
        return { detail: this.runsStore.detail(this.runsStore.raw(existingOp.runId)), duplicate: true };
      }

      const ownerRole = graph.roles.find(r => r.id === graph.owner);
      if (!ownerRole) fail('flowInvalid');

      const now = Date.now();
      const runId = randomUUID();
      const seq = this.runsStore.nextSeq(tpl.id);

      const ownerInfo = {
        roleId: ownerRole.id,
        name: ownerRole.name,
        kind: ownerRole.kind,
        occupancy: occupancyOverrides[ownerRole.id] || ownerRole.occupancy,
        ...(ownerRole.occupancyNote ? { occupancyNote: ownerRole.occupancyNote } : {}),
        ...(ownerRole.kind === 'employee' && ownerRole.employee ? { employee: ownerRole.employee } : {}),
        ...(ownerRole.kind === 'binding' && bindings[ownerRole.id] ? { employee: bindings[ownerRole.id] } : {})
      };

      const doc = {
        id: runId,
        seq,
        templateId: tpl.id,
        publicationId: pub.id,
        title: pub.title,
        state: 'queued',
        waitReason: null,
        error: null,
        input: textInput,
        graph,
        owner: ownerInfo,
        bindings,
        occupancyOverrides,
        sessions: {},
        ownerTurn: null,
        ownerTurnSeq: 0,
        visits: [],
        reports: [],
        interventions: [],
        result: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: null
      };

      // Try acquiring run owner lock immediately so queued vs running is honest from the first frame
      const ownerResKey = resourceKeyForRole(doc, ownerRole);
      if (ownerResKey) {
        const res = this.locks.acquire({
          resourceKey: ownerResKey,
          runId,
          scope: 'run',
          holderId: 'run-owner',
          parentHolder: null,
          mode: effectiveOccupancy(ownerRole, doc)
        });
        if (res.granted) {
          doc.state = 'running';
          doc.waitReason = null;
        } else {
          doc.state = 'queued';
          doc.waitReason = '等待负责人空闲';
        }
      } else {
        doc.state = 'running';
      }

      this.runsStore.create(doc);
      const detail = this.runsStore.detail(doc);
      this.runsStore.recordOp(op, runId, 'start', fp, { id: runId });
      return { detail, duplicate: false };
    });

    if (!outcome.duplicate) {
      this.changed({ type: 'flows.changed', runId: outcome.detail.id, templateId: tpl.id });
      void this.tick(outcome.detail.id);
    }
    return outcome.detail;
  }

  intervene(input) {
    keys(input, ['runId', 'operationId', 'text']);
    if (!uuid(input.runId)) fail('flowInvalid');
    const op = input.operationId || randomUUID();
    if (!uuid(op)) fail('flowInvalid');
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (!text || text.length > 16000) fail('flowInvalid');
    const fp = digest(['intervene', input.runId, text]);

    const outcome = this.runsStore.tx(() => {
      const existingOp = this.runsStore.findOp(op);
      if (existingOp) {
        if (existingOp.kind !== 'intervene' || existingOp.fp !== fp) fail('conflict');
        return { detail: this.runsStore.detail(this.runsStore.raw(existingOp.runId)), duplicate: true };
      }

      const doc = this.runsStore.raw(input.runId);
      if (TERMINAL_STATES.has(doc.state)) fail('flowEnded');

      doc.interventions.push({
        id: randomUUID(),
        text,
        delivered: false,
        createdAt: Date.now()
      });
      if (doc.state === 'waiting') {
        doc.state = 'running';
        clearWait(doc);
      }
      doc.idleChecks = 0;
      doc.parseRetryCount = 0;
      doc.parseRetryNotice = null;
      this.runsStore.save(doc);
      const detail = this.runsStore.detail(doc);
      this.runsStore.recordOp(op, doc.id, 'intervene', fp, { id: doc.id });
      return { detail, duplicate: false };
    });

    if (!outcome.duplicate) {
      this.changed({ type: 'flows.changed', runId: outcome.detail.id, templateId: outcome.detail.templateId });
      void this.tick(outcome.detail.id);
    }
    return outcome.detail;
  }

  stop(input) {
    keys(input, ['runId', 'operationId']);
    if (!uuid(input.runId)) fail('flowInvalid');
    const op = input.operationId || randomUUID();
    if (!uuid(op)) fail('flowInvalid');
    const fp = digest(['stop', input.runId]);

    let wokeRuns = [];
    const outcome = this.runsStore.tx(() => {
      const existingOp = this.runsStore.findOp(op);
      if (existingOp) {
        if (existingOp.kind !== 'stop' || existingOp.fp !== fp) fail('conflict');
        return { detail: this.runsStore.detail(this.runsStore.raw(existingOp.runId)), duplicate: true };
      }

      const doc = this.runsStore.raw(input.runId);
      if (!TERMINAL_STATES.has(doc.state)) {
        const now = Date.now();
        doc.state = 'stopped';
        doc.waitReason = null;
        doc.finishedAt = now;
        for (const v of doc.visits || []) {
          if (v.state === 'running' || v.state === 'queued') {
            v.state = 'stopped';
            v.waitReason = null;
            v.finishedAt = now;
            for (const s of v.seats || []) {
              if (s.state === 'running' || s.state === 'queued') {
                s.state = 'stopped';
                s.waitReason = null;
                s.finishedAt = now;
              }
            }
          }
        }
        this.runsStore.save(doc);
        wokeRuns = this.locks.releaseRun(doc.id);
      }

      const detail = this.runsStore.detail(doc);
      this.runsStore.recordOp(op, doc.id, 'stop', fp, { id: doc.id });
      return { detail, duplicate: false };
    });

    if (!outcome.duplicate) {
      this.changed({ type: 'flows.changed', runId: outcome.detail.id, templateId: outcome.detail.templateId });
      for (const wokeId of wokeRuns) {
        if (wokeId !== outcome.detail.id) void this.tick(wokeId);
      }
    }
    return outcome.detail;
  }

  async tickAll() {
    if (this.closed) return;
    const ids = this.runsStore.activeRunIds(this.now());
    for (const id of ids) {
      await this.tick(id);
    }
    this._schedulePoll();
  }

  async tick(runId) {
    if (this.closed) return;
    if (this.ticking.has(runId)) {
      this.tickQueued.add(runId);
      await this.ticking.get(runId);
      return;
    }
    const loop = (async () => {
      do {
        this.tickQueued.delete(runId);
        await this._tickOnce(runId);
      } while (!this.closed && this.tickQueued.has(runId));
    })();
    this.ticking.set(runId, loop);
    try {
      await loop;
    } finally {
      if (this.ticking.get(runId) === loop) this.ticking.delete(runId);
    }
  }

  _persistIfNotStopped(doc) {
    if (this.closed) return false;
    const current = this.runsStore.raw(doc.id);
    if (TERMINAL_STATES.has(current.state) && current.state !== doc.state) {
      return false;
    }
    // Preserve any newly arrived interventions added while this tick was awaiting driver I/O
    if (Array.isArray(current.interventions) && current.interventions.length > (doc.interventions || []).length) {
      const seen = new Set((doc.interventions || []).map(m => m.id));
      for (const m of current.interventions) {
        if (!seen.has(m.id)) doc.interventions.push(m);
      }
      if (doc.state === 'waiting') { doc.state = 'running'; clearWait(doc); doc.idleChecks = 0; }
    }
    this.runsStore.save(doc);
    return true;
  }

  async _advanceBranches(doc, wokeRuns) {
    const active = (doc.visits || []).filter(v => v.state === 'running' || v.state === 'queued');
    if (!active.length) return { dirty: false, pending: false };
    const eligible = runnableVisits(doc, active);
    const groups = [...new Set(eligible.map(v => v.groupId).filter(Boolean))].sort();
    let dirty = false;
    if (doc.lockGroupsKey !== JSON.stringify(groups)) {
      for (const id of releaseGroupsNotContaining(doc, this.locks, groups)) wokeRuns.add(id);
      doc.lockGroupsKey = JSON.stringify(groups);
      dirty = true;
    }
    const live = () => !this.closed && this.runsStore.live(doc.id);
    for (const v of eligible) {
      if (!live()) break;
      const advanced = await advanceVisit(doc, v, { locks: this.locks, driver: this.driver, live, now: this.now });
      if (advanced.changed) dirty = true;
      for (const id of advanced.wokeRuns) wokeRuns.add(id);
    }
    const pending = active.filter(v => v.state === 'running' || v.state === 'queued');
    const why = pending.length && !pending.some(v => v.state === 'running') ? (pending[0].waitReason || '等待执行人空闲') : null;
    if (doc.waitReason !== why) { doc.waitReason = why; dirty = true; }
    return { dirty, pending: Boolean(pending.length) };
  }

  async _tickOnce(runId) {
    if (this.closed) return;
    {
      let doc = this.runsStore.raw(runId);
      if (TERMINAL_STATES.has(doc.state)) return;

      let dirty = false;
      const wokeRuns = new Set();

      // 1. If queued waiting on run owner, check if reservation has been promoted
      if (doc.state === 'queued') {
        const ownerRole = resolveRole(doc, doc.owner.roleId);
        const ownerKey = resourceKeyForRole(doc, ownerRole);
        if (ownerKey) {
          const state = this.locks.holderState(doc.id, 'run-owner');
          if (state === 'none') {
            const res = this.locks.acquire({
              resourceKey: ownerKey,
              runId: doc.id,
              scope: 'run',
              holderId: 'run-owner',
              parentHolder: null,
              mode: effectiveOccupancy(ownerRole, doc)
            });
            if (!res.granted) return;
          } else if (state !== 'active') {
            return;
          }
        }
        doc.state = 'running';
        doc.waitReason = null;
        dirty = true;
      }

      const branches = await this._advanceBranches(doc, wokeRuns);
      dirty ||= branches.dirty;
      const live = () => !this.closed && this.runsStore.live(runId);
      if (!live()) return;
      if (branches.pending) {
        if (dirty && this._persistIfNotStopped(doc)) this.changed({ type: 'flows.changed', runId, templateId: doc.templateId });
        for (const id of wokeRuns) if (id !== runId) void this.tick(id);
        this._schedulePoll();
        return;
      }

      const hasPendingIntervention = (doc.interventions || []).some(m => !m.delivered);
      if (doc.state === 'waiting') {
        if (!hasPendingIntervention && !(Number.isFinite(doc.wakeAt) && doc.wakeAt <= this.now())) {
          this._schedulePoll();
          return;
        }
        if (!hasPendingIntervention && !doc.ownerTurn && doc.waitMode !== 'capacity') doc.resumeReason = doc.waitReason;
        doc.state = 'running';
        clearWait(doc);
        dirty = true;
      }

      // 4. Coordinator turn: inspect in-flight owner turn or submit a new one
      const ownerRole = resolveRole(doc, doc.owner.roleId);
      if (!ownerRole) {
        doc.state = 'failed';
        doc.error = '找不到流程负责人配置';
        for (const rId of this.locks.releaseRun(doc.id)) wokeRuns.add(rId);
        if (this._persistIfNotStopped(doc)) {
          this.changed({ type: 'flows.changed', runId: doc.id, templateId: doc.templateId });
        }
        return;
      }

      if (!doc.ownerTurn) {
        doc.ownerTurnSeq = (doc.ownerTurnSeq || 0) + 1;
        const operationId = deterministicUuid([doc.id, 'owner-turn', doc.ownerTurnSeq]);
        const prompt = buildCoordinatorPrompt(doc);
        const deliveringIds = (doc.interventions || []).filter(m => !m.delivered).map(m => m.id);
        try {
          const sub = await this.driver.submitOwner({ run: doc, role: ownerRole, operationId, prompt, live });
          if (!live()) return;
          if (sub?.sessionId && ownerRole.kind === 'session') {
            doc.sessions[ownerRole.id] = sub.sessionId;
          }
          if (sub?.conversation) {
            doc.owner.conversation = sub.conversation;
          }
          doc.ownerTurn = {
            seq: doc.ownerTurnSeq,
            operationId,
            handle: sub?.handle || null,
            deliveringIds,
            startedAt: Date.now()
          };
          doc.ownerSubmitRetries = 0;
          doc.resumeReason = null;
          dirty = true;
          if (!this._persistIfNotStopped(doc)) return;
        } catch (err) {
          if (!live()) return;
          if (err?.code === 'busy' && ownerRole.kind === 'session') {
            doc.ownerTurnSeq--; // admission failed before the operation started
            scheduleWait(doc, '等待本机负责人会话空闲', 15, this.now(), 'capacity');
            if (this._persistIfNotStopped(doc)) this.changed({ type:'flows.changed', runId, templateId:doc.templateId });
            this._schedulePoll();
            return;
          }
          if (TRANSIENT_CODES.has(err?.code) && (doc.ownerSubmitRetries || 0) < OWNER_RETRY_DELAYS_MS.length) {
            const attempt = (doc.ownerSubmitRetries || 0) + 1;
            doc.ownerTurnSeq--; // preflight failed before dispatch; reuse deterministic operationId
            doc.ownerSubmitRetries = attempt;
            doc.state = 'waiting';
            doc.waitMode = 'capacity';
            doc.waitReason = `本机工厂服务暂时不可达，正在第 ${attempt}/${OWNER_RETRY_DELAYS_MS.length} 次自动重试派发负责人`;
            doc.wakeAt = this.now() + OWNER_RETRY_DELAYS_MS[attempt - 1];
            if (this._persistIfNotStopped(doc)) this.changed({ type:'flows.changed', runId, templateId:doc.templateId });
            this._schedulePoll();
            return;
          }
          doc.state = 'failed';
          doc.error = err?.message || '联系流程负责人失败';
          for (const rId of this.locks.releaseRun(doc.id)) wokeRuns.add(rId);
          if (this._persistIfNotStopped(doc)) {
            this.changed({ type: 'flows.changed', runId: doc.id, templateId: doc.templateId });
          }
          for (const wId of wokeRuns) if (wId !== doc.id) void this.tick(wId);
          return;
        }
      }

      // Inspect owner turn
      let status;
      const prevOwnerJobId = doc.ownerTurn.handle?.jobId || null;
      const prevEmptySince = doc.ownerTurn.handle?.emptySince;
      try {
        status = await this.driver.inspectOwner({ run: doc, role: ownerRole, handle: doc.ownerTurn.handle });
      } catch (err) {
        if (!live()) return;
        if (['coreUnavailable','timedOut','ETIMEDOUT','ECONNRESET','ECONNREFUSED','EPIPE'].includes(err?.code)) {
          scheduleWait(doc, '重新查询同一负责人回执，不重发任务', null, this.now(), 'receipt');
          if (this._persistIfNotStopped(doc)) this.changed({ type:'flows.changed', runId, templateId:doc.templateId });
          this._schedulePoll();
          return;
        }
        status = { state: 'failed', error: err?.message || '检查负责人状态失败' };
      }
      if (!live()) return;
      if ((doc.ownerTurn?.handle?.jobId || null) !== prevOwnerJobId || doc.ownerTurn?.handle?.emptySince !== prevEmptySince) {
        dirty = true;
      }

      if (status?.state === 'completed') {
        const delivered = new Set(doc.ownerTurn.deliveringIds || []);
        for (const m of doc.interventions || []) {
          if (delivered.has(m.id)) m.delivered = true;
        }
        doc.ownerTurn = null;
        dirty = true;

        const decision = decide(doc, parseCoordinatorActions(status.output || ''));
        for (const r of decision.reports || []) {
          const text = r.text.trim().slice(0, 4000);
          const nodeId = typeof r.nodeId === 'string' ? r.nodeId : null;
          const last = doc.reports.at(-1);
          if (!last || last.text !== text || last.nodeId !== nodeId)
            doc.reports.push({ id: randomUUID(), text, nodeId, createdAt: Date.now() });
        }
        const act = decision.control;
        if (decision.error || (!act && !decision.dispatches?.length)) {
          const retries = (Number(doc.parseRetryCount) || 0) + 1;
          doc.parseRetryCount = retries;
          doc.parseRetryNotice = (decision.error || '上一轮没有可执行的下一步。') + ' 请返回 flow-actions，派发、约时复查、结束，或提出只能由用户决定的问题。';
          if (retries <= 2) { doc.state = 'running'; clearWait(doc); }
          else scheduleWait(doc, '负责人将自动修正动作格式', null, this.now(), 'protocol');
        } else {
          doc.parseRetryCount = 0;
          doc.parseRetryNotice = null;
          if (act?.action !== 'flows.wait') doc.idleChecks = 0;
          clearWait(doc);
          if (decision.dispatches.length) {
            doc.state = 'running';
            for (const d of decision.dispatches) planVisit(doc, d);
            // Durably consume the owner turn and assign all seat operation IDs before external I/O.
            if (!this._persistIfNotStopped(doc)) return;
            const batch = await this._advanceBranches(doc, wokeRuns);
            dirty ||= batch.dirty;
          } else if (act.action === 'flows.ask' || (act.action === 'flows.wait' && act.until === 'user')) {
            doc.state = 'waiting';
            doc.waitMode = 'user';
            doc.waitReason = String(act.question || act.reason || '需要用户决定').trim().slice(0, 1000);
          } else if (act.action === 'flows.wait') {
            scheduleWait(doc, String(act.reason || '复查原任务状态').trim().slice(0, 1000), act.retryAfterSeconds, this.now());
          } else if (act.action === 'flows.finish' || act.action === 'flows.fail') {
            if (act.action === 'flows.finish') {
              if (typeof act.report === 'string' && act.report.trim()) doc.reports.push({ id: randomUUID(), text: act.report.trim().slice(0, 4000), nodeId: null, createdAt: Date.now() });
              doc.result = typeof act.result === 'string' ? act.result : '';
              doc.state = 'completed';
            } else {
              doc.state = 'failed';
              doc.error = typeof act.reason === 'string' && act.reason.trim() ? act.reason.trim().slice(0, 500) : '流程执行失败';
            }
            doc.finishedAt = Date.now();
            for (const id of this.locks.releaseRun(doc.id)) wokeRuns.add(id);
          }
        }
      } else if (status?.state === 'failed') {
        doc.ownerTurn = null;
        doc.state = 'failed';
        doc.waitReason = null;
        doc.error = status.error || '流程负责人执行失败';
        doc.finishedAt = Date.now();
        for (const rId of this.locks.releaseRun(doc.id)) wokeRuns.add(rId);
        dirty = true;
      }

      if (dirty && this._persistIfNotStopped(doc)) {
        this.changed({ type: 'flows.changed', runId: doc.id, templateId: doc.templateId });
      }
      for (const wId of wokeRuns) {
        if (wId !== doc.id) void this.tick(wId);
      }
      this._schedulePoll();
    }
  }

  close() {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

module.exports = { Coordinator };
