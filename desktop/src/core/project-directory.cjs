'use strict';
// Native read model of the two public project ledgers. A project tab need not
// wake the Web dashboard, enumerate jobs, run git, or wait for a Pi process.
const fs = require('node:fs/promises');
const path = require('node:path');
const {createInterface} = require('node:readline');
const {keys, fail, DeskError} = require('./errors.cjs');
const {norm,sourceInfo} = require('./library.cjs');
const {ProjectHomes}=require('./project-homes.cjs');
const {classify} = require('../workspace/links.cjs');
const {localOrigin} = require('../workspace/browser.cjs');

const str = (v, max = 2048) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const record = o => o && typeof o === 'object' && !Array.isArray(o);
const arr = v => Array.isArray(v) ? v.filter(record) : [];
const latestFirst = (a, b) => b.updatedAt.localeCompare(a.updatedAt);
const stamp = s => [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
const validId = id => typeof id === 'string' && id.trim() === id && id.length > 0 && id.length <= 256 &&
  !/[\\/\u0000-\u001f\u007f]/u.test(id) && id !== '.' && id !== '..';

async function fileInfo(root, name) {
  const file = path.join(root, name);
  try {
    const s = await fs.lstat(file, {bigint:true});
    if (!s.isFile() || s.isSymbolicLink() || norm(await fs.realpath(file)) !== norm(file)) fail('denied');
    return {file, key:stamp(s)};
  } catch (e) { if (e.code === 'ENOENT') return {file, key:null}; throw e; }
}

async function replay(info, consume) {
  if (!info.key) return;
  const handle = await fs.open(info.file, 'r');
  try {
    const s = await handle.stat({bigint:true});
    // Replaced while opening: don't read an unverified new file into the old snapshot.
    if (!s.isFile() || stamp(s) !== info.key) fail('projectCatalogUnavailable');
    if (!s.size) return;
    const stream = handle.createReadStream({encoding:'utf8', end:Number(s.size)-1, autoClose:false});
    const lines = createInterface({input:stream, crlfDelay:Infinity});
    try {
      for await (const line of lines) {
        let event; try { event = JSON.parse(line.trim()); } catch { continue; } // includes a partially appended final record
        if (record(event)) consume(event);
      }
    } finally { lines.close(); stream.destroy(); }
  } finally { await handle.close(); }
}

function applyProject(map, e) {
  const id = e.projectId || e.id;
  if (!validId(id) || !['project:upsert','project:app:set','project:member:set','project:todo:set','project:progress:add','project:worktree:set'].includes(e.type)) return;
  const p = map.get(id) || {id, name:id, status:'active', priority:'P1', summary:'', aliases:new Set(),
    truth:null, links:new Map(), apps:new Map(), members:new Map(), todos:new Map(), progress:new Map(), updatedAt:''};
  map.set(id, p);
  const updatedAt = str(e.updatedAt || e.createdAt, 64);
  if (updatedAt) p.updatedAt = updatedAt;
  if (e.type === 'project:upsert' && record(e.patch)) {
    const a = e.patch;
    for (const k of ['name','status','priority']) if (str(a[k])) p[k] = str(a[k], k === 'name' ? 300 : 64);
    if ('summary' in a) p.summary = str(a.summary,8192);
    if (Array.isArray(a.aliases)) for (const alias of a.aliases) if (str(alias)) p.aliases.add(str(alias));
    if (record(a.truth) && str(a.truth.ref)) p.truth = a.truth;
    for (const link of arr(a.links)) if (typeof link.ref === 'string' && !p.links.has(link.ref)) p.links.set(link.ref,link);
    for (const app of arr(a.apps)) {
      const script = str(app.script || app.path, 2048);
      if (!script) continue;
      const appId = str(app.id || app.label || app.name, 120) || 'app';
      if (app.status === 'removed' || app.remove === true) p.apps.delete(appId);
      else p.apps.set(appId, { id: appId, label: str(app.label || app.name, 120) || path.basename(script) || '本地体验', script, url: str(app.url, 1024), cwd: str(app.cwd, 2048), note: str(app.note, 400) });
    }
  } else if (e.type === 'project:app:set' && record(e.app)) {
    const app = e.app;
    const appId = str(app.id || app.label || app.name, 120) || 'app';
    if (app.status === 'removed' || app.remove === true) p.apps.delete(appId);
    else {
      const script = str(app.script || app.path, 2048);
      if (script) {
        p.apps.set(appId, { id: appId, label: str(app.label || app.name, 120) || path.basename(script) || '本地体验', script, url: str(app.url, 1024), cwd: str(app.cwd, 2048), note: str(app.note, 400) });
      }
    }
  } else if (e.type === 'project:member:set' && record(e.member) && str(e.member.worker)) {
    const m = e.member, key = JSON.stringify([m.worker,m.relation]);
    if (m.status === 'inactive') p.members.delete(key);
    else p.members.set(key,{worker:str(m.worker,128),relation:str(m.relation,120),note:str(m.note)});
  } else if (e.type === 'project:todo:set' && record(e.item) && str(e.item.id)) {
    const t = e.item;
    p.todos.set(t.id,{id:str(t.id),title:str(t.title),status:str(t.status,64),owner:str(t.owner,128),updatedAt});
  } else if (e.type === 'project:progress:add' && record(e.progress) && str(e.progress.id)) {
    const r = e.progress;
    p.progress.set(r.id,{id:str(r.id),summary:str(r.text || r.summary,8192),worker:str(r.owner || r.worker,128),updatedAt});
  }
}

function applyDuty(map, e) {
  if (!str(e.worker) || !str(e.project)) return;
  const key = e.key || [str(e.worker),str(e.project),str(e.relation) || 'contributor'].join('\0');
  if (e.type === 'remove' || e.status === 'removed') map.delete(key);
  else if (e.type === 'set') map.set(key,{project:str(e.project), worker:str(e.worker,128),
    relation:str(e.relation || 'contributor',120), scope:str(e.scope), updatedAt:str(e.updatedAt,64)});
}

function documents(p) {
  const links = new Map();
  if (p.truth) links.set(p.truth.ref, {...p.truth,label:p.links.get(p.truth.ref)?.label || '主文档',primary:true});
  for (const [ref,item] of p.links) if (!links.has(ref)) links.set(ref,{...item,primary:false});
  return [...links.values()];
}
function summary(p) {
  return {id:p.id,name:p.name,summary:p.summary,status:p.status,priority:p.priority,updatedAt:p.updatedAt,
    documentCount:documents(p).length, memberCount:new Set([...p.members.values()].map(x=>x.worker)).size,
    openTodoCount:[...p.todos.values()].filter(t=>!['done','dropped'].includes(t.status)).length};
}
async function documentLink(link, root) {
  const opts = {allowBroad:true,operatorRead:true}; // syntax only; links.open still authorizes the click.
  const type = str(link.type,64), label = str(link.label,256) || '文档';
  const ref = typeof link.ref === 'string' ? link.ref.trim() : '';
  const result = {type,label,primary:link.primary===true,ref:'',target:null};
  try {
    const c = classify(ref,opts);
    if (c.kind === 'web') { const u = new URL(c.url); if (u.username || u.password) return result; return {...result,ref:c.url,target:c.url}; }
    let file = c.path;
    if (c.kind === 'relative') {
      const base = path.resolve(root,'..','..');
      // Same lookup order as registered Web documents. Never resolve a relative link against the installed exe's cwd.
      const candidates = [path.join(base,'factory-extension'),base].map(dir=>path.resolve(dir,file))
        .filter(f=>{const rel=path.relative(base,f);return rel && rel !== '..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel);});
      file = null;
      for (const candidate of candidates) {
        if (await fs.access(candidate).then(()=>true,()=>false)) { file=candidate; break; }
      }
      if (!file) return {...result,ref};
    }
    const target = file + (c.line ? '#L'+c.line : '');
    return {...result,ref,target};
  } catch { return result; }
}

async function resolveLocalPath(raw, root) {
  const clean = str(raw, 2048);
  if (!clean) return '';
  if (path.isAbsolute(clean)) return path.resolve(clean);
  const base = path.resolve(root, '..', '..');
  const candidates = [base, path.join(base, 'factory-extension')].map(dir => path.resolve(dir, clean));
  for (const c of candidates) {
    if (await fs.access(c).then(() => true, () => false)) return c;
  }
  return candidates[0];
}

async function resolveProjectApp(app, root) {
  const resolvedScript = await resolveLocalPath(app.script, root);
  const resolvedCwd = app.cwd ? await resolveLocalPath(app.cwd, root) : '';
  const safeUrl = app.url && localOrigin(app.url) ? app.url : '';
  return {
    id: app.id,
    label: app.label,
    script: app.script,
    resolvedScript,
    url: safeUrl,
    cwd: app.cwd || '',
    resolvedCwd,
    note: app.note || ''
  };
}

class ProjectDirectory {
  constructor(lib) { this.lib = lib; this.entry = null; this.homes=new ProjectHomes(this); }
  async snapshot() {
    await this.lib.init();
    const root=this.lib.root, generation=this.lib.generation;
    if (!root) fail('factorySourceMissing');
    const current=()=>{if (root!==this.lib.root || generation!==this.lib.generation) fail('factorySourceChanged');};
    try {
      if (norm(await fs.realpath(root))!==norm(root)) fail('denied');
      const infos=await Promise.all(['projects.jsonl','responsibilities.jsonl'].map(name=>fileInfo(root,name)));
      current();
      const key=JSON.stringify([root,generation,...infos.map(i=>i.key)]);
      if (key!==this.entry?.key) {
        const flight=(async()=>{
          const projects=new Map(), duties=new Map();
          await Promise.all([replay(infos[0],e=>applyProject(projects,e)),replay(infos[1],e=>applyDuty(duties,e))]);
          const rows=[...projects.values()].filter(p=>p.status!=='archived').map(summary).sort((a,b)=>latestFirst(a,b)||a.id.localeCompare(b.id));
          return {root,projects,duties,rows,current};
        })();
        this.entry={key,flight};
        flight.catch(()=>{if (this.entry?.flight===flight) this.entry=null;});
      }
      const data=await this.entry.flight; current(); return data;
    } catch (e) { if (e instanceof DeskError) throw e; fail('projectCatalogUnavailable'); }
  }
  async list(input={}) { keys(input,[]); return {projects:(await this.snapshot()).rows}; }
  async context(id) {
    if (!validId(id)) fail('invalid');
    const {root,projects,duties,current}=await this.snapshot(),p=projects.get(id);
    if (!p || p.status==='archived') fail('projectNotFound');
    return {id,root,p,duties,current,sourceId:sourceInfo(root).sourceId};
  }
  async get(input) {
    keys(input,['id']); const s=await this.context(input.id),{root,p,duties,current}=s;
    const names=new Set([p.id,p.name,...p.aliases].map(s=>s.toLowerCase()));
    const links=await Promise.all(documents(p).map(link=>documentLink(link,root))); current();
    const apps=await Promise.all([...p.apps.values()].sort((a,b)=>a.id.localeCompare(b.id)).map(app=>resolveProjectApp(app,root))); current();
    let home=null,homeError;
    try {home=this.homes.read(s);} catch(e){if(e.code!=='projectHomeUnavailable')throw e;homeError=e.code;}
    return {project:{...summary(p),home,...(homeError?{homeError}:{}),links,apps,members:[...p.members.values()].sort((a,b)=>a.worker.localeCompare(b.worker)),
      responsibilities:[...duties.values()].filter(r=>names.has(r.project.toLowerCase())).sort(latestFirst)
        .map(({worker,relation,scope})=>({worker,relation,scope})),
      todos:[...p.todos.values()].sort(latestFirst),progress:[...p.progress.values()].sort(latestFirst).slice(0,50)}};
  }
}
module.exports={ProjectDirectory};
