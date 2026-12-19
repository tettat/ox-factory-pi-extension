'use strict';
// Policy and progress contain no login credentials, message text or native thread IDs.
// Additive tables: old v3 desktop cores can keep serving the same WAL unmodified.
const {randomUUID}=require('node:crypto');
const {fail}=require('./errors.cjs');
function has(db,table){
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}
function atomic(db,fn){
  db.exec('BEGIN IMMEDIATE');
  try{const result=fn();db.exec('COMMIT');return result;}
  catch(e){db.exec('ROLLBACK');throw e;}
}
function setupPolicy(db){
  db.exec('CREATE TABLE IF NOT EXISTS codex_session_policy(id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,follow INTEGER NOT NULL,revision TEXT NOT NULL)');
}
function policy(db,r){
  const saved=has(db,'codex_session_policy')&&db.prepare('SELECT follow,revision FROM codex_session_policy WHERE id=?').get(r.id);
  if(saved)return {follow:!!saved.follow,revision:saved.revision};
  // A legacy session with a named binding predating the rollout might be
  // explicitly assigned. Never guess it is safe to move such a session.
  return {follow:!r.codex_account||r.codex_account===plan(db)?.target,revision:null};
}
function remember(db,id,follow){
  setupPolicy(db);
  db.prepare('INSERT OR REPLACE INTO codex_session_policy(id,follow,revision) VALUES(?,?,?)').run(id,Number(follow),randomUUID());
}
function plan(db){
  return has(db,'codex_factory_policy')?db.prepare('SELECT * FROM codex_factory_policy WHERE slot=1').get():null;
}
function guard(db,epoch){
  if(epoch!==undefined && (plan(db)?.epoch??null)!==epoch)fail('codexSwitchChanged');
}
function setup(db){
  setupPolicy(db);
  db.exec('CREATE TABLE IF NOT EXISTS codex_factory_policy(slot INTEGER PRIMARY KEY CHECK(slot=1),epoch TEXT NOT NULL,scope TEXT NOT NULL,target TEXT NOT NULL,principal TEXT NOT NULL,updated INTEGER NOT NULL,owner TEXT,expires INTEGER);'+
    'CREATE TABLE IF NOT EXISTS codex_factory_progress(kind TEXT NOT NULL,id TEXT NOT NULL,label TEXT NOT NULL,state TEXT NOT NULL,reason TEXT,PRIMARY KEY(kind,id));'+
    'CREATE INDEX IF NOT EXISTS codex_factory_waiting ON codex_factory_progress(state,kind);');
}
const visible="FROM sessions s WHERE provider_id='codex' AND archived=0 AND NOT EXISTS(SELECT 1 FROM title_jobs WHERE helper=s.id)";
function enrollSessions(db){
  // Remember classification before changing the target. Also covers sessions
  // created via phone/CLI on pre-policy cores after an earlier batch.
  const previous=plan(db)?.target||null;
  db.prepare("INSERT OR IGNORE INTO codex_session_policy(id,follow,revision) SELECT s.id,CASE WHEN s.codex_account IS NULL OR s.codex_account=? THEN 1 ELSE 0 END,lower(hex(randomblob(16))) "+visible).run(previous);
}
function begin(db,{scope,target,principal,workers}){
  setup(db);enrollSessions(db);
  const epoch=randomUUID();
  db.prepare('INSERT OR REPLACE INTO codex_factory_policy(slot,epoch,scope,target,principal,updated) VALUES(1,?,?,?,?,?)').run(epoch,scope,target,principal,Date.now());
  db.exec('DELETE FROM codex_factory_progress');
  db.prepare("INSERT INTO codex_factory_progress(kind,id,label,state) SELECT 'session',s.id,s.title,"+
    "CASE WHEN (SELECT follow FROM codex_session_policy WHERE id=s.id)=0 THEN 'pinned' WHEN s.codex_account=? AND (s.codex_principal=? OR s.codex_principal IS NULL) THEN 'applied' ELSE 'waiting' END "+visible).run(target,principal);
  addWorkers(db,workers,target);
  return epoch;
}
function addWorkers(db,workers,target){
  const put=db.prepare("INSERT OR IGNORE INTO codex_factory_progress(kind,id,label,state) VALUES('employee',?,?,?)");
  let count=0;
  for(const w of workers)count+=put.run(w.id,w.label,!w.follow?'pinned':w.accountId===target?'applied':'waiting').changes;
  if(count)db.prepare('UPDATE codex_factory_policy SET updated=?').run(Date.now());
  return count;
}
function progress(db,epoch,kind,id,state,reason=null){
  if(!epoch||plan(db)?.epoch!==epoch)return;
  const r=db.prepare("UPDATE codex_factory_progress SET state=?,reason=? WHERE kind=? AND id=? AND (state<>? OR reason IS NOT ?)").run(state,reason,kind,id,state,reason);
  if(r.changes)db.prepare('UPDATE codex_factory_policy SET updated=?').run(Date.now());
}
function summary(db){
  const p=plan(db),out={accountId:p?.target??null,updatedAt:p?.updated??0,applied:0,pinned:0,failed:0,waiting:0,errors:[]};
  if(p){
    for(const {state,n} of db.prepare('SELECT state,count(*) AS n FROM codex_factory_progress GROUP BY state').all())out[state]=n;
    if(out.failed)out.errors=db.prepare("SELECT label,reason FROM codex_factory_progress WHERE state='failed' ORDER BY kind,id LIMIT 16").all();
  }
  return {...out,running:out.waiting>0};
}
function pending(db){
  if(!plan(db))return [];
  return db.prepare("SELECT kind,id FROM codex_factory_progress WHERE state='waiting' ORDER BY kind,id").all();
}
module.exports={policy,remember,plan,guard,atomic,begin,progress,summary,pending,addWorkers};
