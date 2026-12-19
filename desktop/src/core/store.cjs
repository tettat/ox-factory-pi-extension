'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { fail, uuid, keys, integer, messages } = require('./errors.cjs');
const { hasProvider,selectedModel,bindingOK,selectedEffort }=require('./catalog.cjs');
const summaryFields = 'id, provider_id AS providerId, title, model, effort, codex_account AS codexAccount, updated_at AS updatedAt, archived';
const turnFields = 'seq, op AS operationId, state, prompt, answer, error, created_at AS createdAt, finished_at AS finishedAt';
function summary(r) { return { id: r.id, providerId: r.providerId, title: r.title, model:r.model, ...(r.codexAccount?{codexAccount:r.codexAccount}:{}), ...(r.providerId==='codex'?{effort:r.effort??null}:{}), updatedAt: r.updatedAt, archived:Boolean(r.archived) }; }
function publicTurn(r) { return { ...r, error: r.error ? { code: r.error, message: messages[r.error] || messages.internal } : null }; }
class SessionStore {
  constructor(file) {
    this.db = new DatabaseSync(file);
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (![0, 1, 2, 3].includes(version)) { this.db.close(); fail('incompatible'); }
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    if (!version) this.db.exec([
      'BEGIN IMMEDIATE;',
      'CREATE TABLE sessions(id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, title TEXT NOT NULL, updated_at INTEGER NOT NULL, native_id TEXT UNIQUE, pending_binding INTEGER NOT NULL DEFAULT 0);',
      "CREATE TABLE turns(seq INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), op TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK(state IN ('running','completed','failed','interrupted')), prompt TEXT NOT NULL, answer TEXT, error TEXT, created_at INTEGER NOT NULL, finished_at INTEGER);",
      'CREATE INDEX sessions_recent ON sessions(updated_at DESC,id DESC);',
      'CREATE INDEX turns_history ON turns(session_id,seq DESC);',
      "CREATE UNIQUE INDEX one_active ON turns(session_id) WHERE state='running';",
      'PRAGMA user_version=1; COMMIT;'
    ].join('\n'));
    if(version===1&&file!==':memory:'){
      // Keep a consistent point-in-time v1 DB for users returning to alpha.2. Do not back up a fresh empty profile.
      this.db.prepare('VACUUM INTO ?').run(file+'.pre-v2-'+randomUUID()+'.bak');
    }
    if(version<2)this.db.exec([
      'BEGIN IMMEDIATE;',
      'ALTER TABLE sessions ADD COLUMN model TEXT;',
      'ALTER TABLE sessions ADD COLUMN context TEXT;',
      'CREATE TABLE employee_ops(op TEXT PRIMARY KEY, employee TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL, request_id TEXT);',
      'PRAGMA user_version=2; COMMIT;'
    ].join('\n'));
    if(version<3)this.db.exec([
      'BEGIN IMMEDIATE;',
      'ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;',
      'CREATE INDEX sessions_archive_recent ON sessions(archived,updated_at DESC,id DESC);',
      'PRAGMA user_version=3; COMMIT;'
    ].join('\n'));
    // Nullable additive extension: older v3 releases also use named columns, so rollback preserves history.
    if(!this.db.prepare('PRAGMA table_info(sessions)').all().some(c=>c.name==='effort'))this.db.exec('ALTER TABLE sessions ADD COLUMN effort TEXT');
    // Extra table only; v3 desktop versions can still open this profile.
    this.db.exec('CREATE TABLE IF NOT EXISTS phone_session_creations(op TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id))');
    if(!this.db.prepare('PRAGMA table_info(sessions)').all().some(c=>c.name==='codex_account'))this.db.exec('ALTER TABLE sessions ADD COLUMN codex_account TEXT');
    if(!this.db.prepare('PRAGMA table_info(sessions)').all().some(c=>c.name==='codex_principal'))this.db.exec('ALTER TABLE sessions ADD COLUMN codex_principal TEXT');
    this.prefs = new (require('./model-prefs.cjs').ModelPrefs)(this.db);
    this.prefs.initAttempts();
    // A previous process may already have submitted it. Never replay it.
    this.recover();
  }
  recover() {
    const now = Date.now();
    this.tx(() => {
      this.db.prepare("UPDATE sessions SET updated_at=? WHERE id IN (SELECT session_id FROM turns WHERE state='running')").run(now);
      this.db.prepare("UPDATE turns SET state='interrupted',error='interrupted',finished_at=? WHERE state='running'").run(now);
    });
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const v = fn(); this.db.exec('COMMIT'); return v; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  bindCodexLogin(id,digest){
    if(!uuid(id)||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))fail('invalid');
    const changed=this.db.prepare("UPDATE sessions SET codex_principal=? WHERE id=? AND provider_id='codex' AND (codex_principal IS NULL OR codex_principal=?)").run(digest,id,digest);
    if(!changed.changes)fail('codexLoginChanged');
  }
  raw(id) {
    if (!uuid(id)) fail('invalid');
    return this.db.prepare('SELECT ' + summaryFields + ',native_id,pending_binding,context FROM sessions WHERE id=?').get(id) || fail('notFound');
  }
  create(input) {
    keys(input, ['providerId', 'title','model','effort','codexAccount']);
    const codexAccount=input.codexAccount??null;
    if(codexAccount!==null&&(input.providerId!=='codex'||!require('./codex-accounts.cjs').valid(codexAccount)))fail('invalid');
    if (!hasProvider(input.providerId)) fail('unsupported');
    if (input.title!=null&&(typeof input.title !== 'string' || input.title.trim().length > 80)) fail('invalid');
    const id = randomUUID(), title = input.title?.trim() || '新会话', updatedAt = Date.now();
    const model=selectedModel(input.model),effort=selectedEffort(input.providerId,input.effort);
    this.db.prepare('INSERT INTO sessions(id,provider_id,title,updated_at,model,effort,codex_account) VALUES(?,?,?,?,?,?,?)').run(id, input.providerId, title, updatedAt,model,effort,codexAccount);
    return summary({id, providerId:input.providerId,title,model,effort,codexAccount,updatedAt,archived:false});
  }
  configure(input){
    keys(input,['id','model','effort']);
    if(input.model===undefined&&input.effort===undefined)fail('invalid');
    return this.tx(()=>{
      const s=this.raw(input.id);if(s.providerId!=='codex')fail('unsupported');
      const model=input.model===undefined?s.model:selectedModel(input.model);
      const effort=input.effort===undefined?(model===s.model?s.effort:null):selectedEffort(s.providerId,input.effort);
      this.db.prepare('UPDATE sessions SET model=?,effort=? WHERE id=?').run(model,effort,s.id);
      return summary({...s,model,effort});
    });
  }
  replayCreation(request) {
    if(!request)return null;
    const row=this.db.prepare('SELECT fingerprint,session_id AS id FROM phone_session_creations WHERE op=?').get(request.op);
    if(row && row.fingerprint!==request.fingerprint)fail('conflict');
    return row ? summary(this.raw(row.id)) : null;
  }
  creation(request,make) {
    return this.tx(()=>{
      const replay=this.replayCreation(request);
      if(replay)return replay;
      const s=make();
      if(request)this.db.prepare('INSERT INTO phone_session_creations VALUES(?,?,?)').run(request.op,request.fingerprint,s.id);
      return s;
    });
  }
  branch({session,messages:history,inheritSettings=false},request,profile) {
    return this.creation(request,()=>{
      const s=this.create({providerId:session.providerId,...(inheritSettings?{model:session.model,effort:session.effort,codexAccount:session.codexAccount}:{}),...(profile?{codexAccount:profile.id}:{}),title:(session.title+' · 副本').slice(0,80)});
      if(profile?.id)require('./codex-follow.cjs').remember(this.db,s.id,profile.follow);
      let left=16000;const selected=[];
      for(const m of [...history].reverse()){
        if(!left)break;
        const body=m.authorLabel?'['+m.authorLabel+'] '+m.text:m.text;
        const text=body.slice(-left);left-=text.length;selected.unshift({...m,text});
      }
      const add=this.db.prepare("INSERT INTO turns(session_id,op,state,prompt,answer,created_at,finished_at) VALUES(?,?,'completed',?,?,?,?)");
      let q=null; const put=(a)=>{add.run(s.id,randomUUID(),q?.text||'',a?.text||'',q?.time||a?.time||0,a?.time||q?.time||0);q=null;};
      for(const m of selected){if(m.role==='user'){if(q)put();q=m;}else put(m);}if(q)put();
      this.db.prepare('UPDATE sessions SET context=? WHERE id=?').run(JSON.stringify(selected.map(m=>({role:m.role,text:m.text}))),s.id);
      return s;
    });
  }
  list(input = {}) {
    keys(input, ['limit', 'before', 'archived']);
    const { limit = 50, before, archived = false } = input;
    if (!integer(limit, 1, 100)) fail('invalid');
    if (typeof archived !== 'boolean') fail('invalid');
    let rows;
    if (before !== undefined) {
      keys(before, ['updatedAt', 'id']);
      if (!integer(before.updatedAt, 0, Number.MAX_SAFE_INTEGER) || !uuid(before.id)) fail('invalid');
      rows = this.db.prepare('SELECT ' + summaryFields + ' FROM sessions WHERE archived=? AND id NOT IN (SELECT helper FROM title_jobs) AND (updated_at,id)<(?,?) ORDER BY updated_at DESC,id DESC LIMIT ?')
        .all(archived ? 1 : 0, before.updatedAt, before.id, limit + 1);
    } else rows = this.db.prepare('SELECT ' + summaryFields + ' FROM sessions WHERE archived=? AND id NOT IN (SELECT helper FROM title_jobs) ORDER BY updated_at DESC,id DESC LIMIT ?').all(archived ? 1 : 0, limit + 1);
    const items = rows.slice(0, limit).map(summary), last = items.at(-1);
    return { items, next: rows.length > limit ? { id: last.id, updatedAt: last.updatedAt } : null };
  }
  archive(input) {
    keys(input, ['id', 'archived']);
    if (!uuid(input.id) || typeof input.archived !== 'boolean') fail('invalid');
    return this.tx(() => {
      const session = this.raw(input.id);
      this.db.prepare('UPDATE sessions SET archived=? WHERE id=?').run(input.archived ? 1 : 0, input.id);
      return { ...summary(session), archived: input.archived };
    });
  }
  flowTurn(operationId) {
    if (!uuid(operationId)) return null;
    const row = this.db.prepare('SELECT session_id AS sessionId,state,answer,error FROM turns WHERE op=?').get(operationId);
    return row ? publicTurn(row) : null;
  }
  get(input) {
    keys(input, ['id', 'limit', 'beforeSeq']);
    const { id, limit = 50, beforeSeq = Number.MAX_SAFE_INTEGER } = input;
    if (!integer(limit, 1, 100) || !integer(beforeSeq, 1, Number.MAX_SAFE_INTEGER)) fail('invalid');
    const s = this.raw(id);
    const rows = this.db.prepare('SELECT ' + turnFields + ' FROM turns WHERE session_id=? AND seq<? ORDER BY seq DESC LIMIT ?').all(id, beforeSeq, limit + 1);
    const turns = rows.slice(0, limit).reverse().map(publicTurn);
    this.media?.attachHistory('session:'+id,turns);
    return { session: summary(s), turns, nextBeforeSeq: rows.length > limit ? turns[0].seq : null };
  }
  reserve(input) {
    keys(input, ['sessionId', 'operationId', 'text','attachmentIds']);
    const { sessionId, operationId, text } = input;
    const ids=require('./chat-images.cjs').idsOf(input.attachmentIds),scope='session:'+sessionId;
    if (!uuid(operationId) || !uuid(sessionId) || typeof text !== 'string' || (!text.trim()&&!ids.length)) fail('invalid');
    if(ids.length&&!this.media)fail('chatImageUnsupported');
    return this.tx(() => {
      const session = this.raw(sessionId);
      const old = this.db.prepare('SELECT session_id,prompt,op FROM turns WHERE op=?').get(operationId);
      if (old) {
        if (old.session_id !== sessionId || old.prompt !== text||JSON.stringify(this.media?.forOp(scope,operationId).map(r=>r.id)||[])!==JSON.stringify(ids)) fail('conflict');
        return { fresh: false, session };
      }
      if (this.db.prepare("SELECT 1 FROM turns WHERE session_id=? AND state='running'").get(sessionId)
        || this.db.prepare("SELECT count(*) AS n FROM turns WHERE state='running'").get().n >= 3) fail('busy');
      if (session.pending_binding && !session.native_id) fail('binding');
      const now = Date.now();
      this.db.prepare("INSERT INTO turns(session_id,op,state,prompt,created_at) VALUES(?,?,'running',?,?)").run(sessionId, operationId, text, now);
      if(ids.length)this.media.bind(scope,ids,operationId);
      this.db.prepare('INSERT INTO desktop_attempts(op) VALUES(?)').run(operationId);
      this.db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(now, sessionId);
      return { fresh: true, session };
    });
  }
  launching(id) {
    this.db.prepare('UPDATE sessions SET pending_binding=1 WHERE id=? AND native_id IS NULL').run(id);
  }
  bind(id, nativeId) {
    const session = this.raw(id);
    if (!bindingOK(session.providerId,nativeId)) fail('binding');
    if (session.native_id && session.native_id !== nativeId) fail('binding');
    try { this.db.prepare('UPDATE sessions SET native_id=?,pending_binding=0 WHERE id=?').run(nativeId, id); }
    catch { fail('binding'); }
  }
  finish(id, op, answer, error) {
    this.tx(() => {
      const now = Date.now();
      const { changes } = this.db.prepare("UPDATE turns SET state=?,answer=?,error=?,finished_at=? WHERE session_id=? AND op=? AND state='running'")
          .run(error ? 'failed' : 'completed', answer??null, error || null, now, id, op);
      if (changes) this.db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(now, id);
    });
  }
  close() { this.db.close(); }
}
module.exports = { SessionStore };
