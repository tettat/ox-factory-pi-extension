'use strict';

// A small, source-bound cache of public employee metadata.  It deliberately
// contains no jobs, messages, event files, or worker paths.  Library owns the
// historical scan; this module only makes the result available to list/search.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const VERSION = 1;
const MAX_SOURCES = 8;
const MAX_ROWS = 100000;
const WORKER = s => typeof s === 'string' && s.length > 0 && s.length <= 128 &&
  !/[\\/:*\u0000-\u001f]/.test(s) && s !== '.' && s !== '..';
const text = (s, n) => typeof s === 'string' ? s.replace(/\0/g, '').trim().slice(0, n) : '';
const id = s => typeof s === 'string' && s.length <= 256 && /^[\p{L}\p{N}_.:-]+$/u.test(s);
const sourceId = source => typeof source === 'string' ? source : source?.sourceId;
const digest = value => createHash('sha256').update(String(value)).digest('hex');
const ROW_KEYS = ['id', 'name', 'title', 'providerId', 'updatedAt', 'sourceLabel', 'model', 'modelSource', 'avatarUrl'];

function publicRow(row, fallbackSource) {
  if (!row || !WORKER(row.name) || !id(row.id)) return null;
  const out = {
    id: row.id,
    name: row.name,
    title: text(row.title || row.name, 100) || row.name,
    providerId: text(row.providerId, 64) || 'unknown',
    updatedAt: Number.isFinite(row.updatedAt) && row.updatedAt >= 0 ? row.updatedAt : 0,
    sourceLabel: text(row.sourceLabel || fallbackSource?.label, 160) || undefined,
  };
  if (text(row.model, 128)) {
    out.model = text(row.model, 128);
    if (['configured','recent'].includes(row.modelSource)) out.modelSource = row.modelSource;
  }
  if (text(row.avatarUrl, 2048)) out.avatarUrl = text(row.avatarUrl, 2048);
  return out;
}

function sameRow(a, b) {
  return ROW_KEYS.every(key => a?.[key] === b?.[key]);
}

function sameRows(a, b) {
  if (a.size !== b.size) return false;
  for (const [key, row] of a) if (!sameRow(row, b.get(key))) return false;
  return true;
}

class EmployeeDirectory {
  constructor(file, { now = Date.now, maxSources = MAX_SOURCES } = {}) {
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw new TypeError('file');
    this.file = file;
    this.now = now;
    this.maxSources = Math.max(1, Math.min(32, maxSources));
    this.source = null;
    this.rows = new Map();
    this.cache = new Map();
    this.revision = 0;
    this.generation = 0;
    this.loaded = false;
    this.loading = null;
    this.writing = Promise.resolve();
  }

  // Binding is synchronous so a source switch invalidates old searches and
  // cursors immediately. Disk hydration is intentionally separate and tiny.
  reset(source) {
    const token = ++this.generation;
    this.source = source && sourceId(source) ? { ...source, sourceId: sourceId(source) } : null;
    const cached = this.source && this.cache.get(this.source.sourceId);
    this.rows = new Map(cached?.items || []);
    this.loaded = false;
    this.loading = this._read(token, this.source?.sourceId || null);
    this.revision++;
    return this.snapshot();
  }

  async _read(token, wanted) {
    let parsed;
    try {
      parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') {
        if (token === this.generation) this.loaded = true;
        return;
      }
      parsed = null;
    }
    if (token !== this.generation) return;
    const sources = parsed?.version === VERSION && parsed?.sources && typeof parsed.sources === 'object'
      ? parsed.sources : {};
    for (const [key, value] of Object.entries(sources).slice(-this.maxSources)) {
      if (!id(key) || !Array.isArray(value?.items)) continue;
      const items = new Map();
      for (const row of value.items.slice(0, MAX_ROWS)) {
        const clean = publicRow(row, value);
        if (clean) items.set(clean.id, clean);
      }
      this.cache.set(key, { sourceId: key, label: text(value.label, 160), items, refreshedAt: Number(value.refreshedAt) || 0 });
    }
    const cached = wanted && this.cache.get(wanted);
    if (cached) {
      this.rows = new Map(cached.items);
      this.revision++;
    }
    this.loaded = true;
  }

  async ready() {
    if (this.loading) {
      const task = this.loading;
      await task;
      if (this.loading === task) this.loading = null;
    }
    return this.snapshot();
  }

  snapshot() {
    return {
      sourceId: this.source?.sourceId || null,
      revision: this.revision,
      loaded: this.loaded,
      count: this.rows.size,
    };
  }

  merge(source, rows) {
    const wanted = sourceId(source);
    if (!wanted || !this.source || wanted !== this.source.sourceId || !Array.isArray(rows)) return false;
    const next = new Map(this.rows);
    for (const row of rows) {
      const clean = publicRow(row, this.source);
      if (clean) {
        // The discovery pass also contains roster-only rows. Never roll a real
        // last activity back to "unknown" while the history pass is in flight.
        const old = next.get(clean.id);
        clean.updatedAt = Math.max(clean.updatedAt, old?.updatedAt || 0);
        if (old) {
          if (clean.providerId === 'unknown') clean.providerId = old.providerId;
          if (!clean.model && old.model) { clean.model = old.model; if (old.modelSource) clean.modelSource = old.modelSource; }
          if (!clean.avatarUrl && old.avatarUrl) clean.avatarUrl = old.avatarUrl;
          if (clean.title === clean.name && old.title !== old.name) clean.title = old.title;
        }
        next.set(clean.id, clean);
      }
      if (next.size >= MAX_ROWS) break;
    }
    return this._commit(wanted, next);
  }

  // Replace is used only after a complete source scan.  Unlike merge, it is
  // allowed to remove names which disappeared from the source.
  replace(source, rows) {
    const wanted = sourceId(source);
    if (!wanted || !this.source || wanted !== this.source.sourceId || !Array.isArray(rows)) return false;
    const next = new Map();
    for (const row of rows) {
      const clean = publicRow(row, this.source);
      if (clean) next.set(clean.id, clean);
      if (next.size >= MAX_ROWS) break;
    }
    return this._commit(wanted, next);
  }

  _commit(wanted, next) {
    if (sameRows(this.rows, next)) return false;
    this.rows = next;
    this.cache.set(wanted, { sourceId: wanted, label: text(this.source.label, 160), items: new Map(next), refreshedAt: this.now() });
    this.revision++;
    this._persist();
    return true;
  }

  _persist() {
    const sources = Object.create(null);
    const entries = [...this.cache.entries()].slice(-this.maxSources);
    for (const [key, value] of entries) {
      sources[key] = {
        label: value.label,
        refreshedAt: value.refreshedAt,
        items: [...value.items.values()].slice(0, MAX_ROWS),
      };
    }
    const payload = JSON.stringify({ version: VERSION, sources });
    // Keep writes ordered. A switch may queue an old source write first, but
    // the newest source write is always the final disk state.
    this.writing = this.writing.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${this.now()}.tmp`;
      await fs.writeFile(tmp, payload, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, this.file);
    }).catch(() => {});
  }

  search(query = '') {
    const q = typeof query === 'string' ? query.toLocaleLowerCase() : '';
    return [...this.rows.values()]
      .filter(row => `${row.title} ${row.name}`.toLocaleLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  }
}

module.exports = { EmployeeDirectory, publicRow, digest };
