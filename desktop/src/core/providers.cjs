'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { homedir } = require('node:os');
const { execFile } = require('node:child_process');
const { fail } = require('./errors.cjs');
const {CATALOG,modelKey}=require('./catalog.cjs');
const DISABLED = ['shell_tool', 'code_mode_host', 'hooks', 'plugins', 'browser_use', 'browser_use_external', 'in_app_browser', 'remote_plugin'];
const allowedEnv = new Set('PATH SYSTEMROOT WINDIR SYSTEMDRIVE USERPROFILE USERNAME APPDATA LOCALAPPDATA PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) COMSPEC HOMEDRIVE HOMEPATH HOME TMP TEMP TMPDIR LANG LC_ALL HTTP_PROXY HTTPS_PROXY NO_PROXY ALL_PROXY SSL_CERT_FILE SSL_CERT_DIR'.split(' '));
function cliEnv(env = process.env, home = homedir()) {
  // Let the vendor CLI use its own ordinary local login; never pass the factory host's identity.
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => allowedEnv.has(k.toUpperCase()))), CODEX_HOME: path.join(home, '.codex') };
}
function registeredNpmPrefix(env) {
  return Object.entries(env).find(([key])=>key.toLowerCase()==='npm_config_prefix')?.[1]?.trim();
}
function candidates(id, env, platform, arch, home, cwd) {
  const win = platform === 'win32', p = win ? path.win32 : path.posix;
  const local = s => s && p.isAbsolute(s) && (!win || /^[A-Za-z]:[\\/]/.test(s));
  const norm = s => win ? p.resolve(s).toLowerCase() : p.resolve(s);
  const raw = Object.entries(env).find(([k]) => k.toLowerCase() === 'path')?.[1] || '';
  const dirs = raw.split(p.delimiter).map(s => s.trim().replace(/^"(.*)"$/, '$1')).filter(local);
  const prefix = registeredNpmPrefix(env);
  if (local(prefix)) dirs.push(win ? prefix : p.join(prefix, 'bin'));
  if (local(home)) dirs.push(p.join(home, '.local', 'bin'));
  if (win && local(env.APPDATA)) dirs.push(p.join(env.APPDATA, 'npm'));
  if (win && id === 'agy' && local(env.LOCALAPPDATA)) dirs.push(p.join(env.LOCALAPPDATA, 'agy', 'bin'));
  if (win && id === 'kimi' && local(home)) dirs.push(p.join(home,'.kimi-code','bin'));
  const seen = new Set(), files = [];
  for (const dir of dirs) {
    const key = norm(dir);
    if (seen.has(key) || (local(cwd) && key === norm(cwd))) continue;
    seen.add(key);
    if (!win) { files.push([p.join(dir, id), 'native']); continue; }
    files.push([p.join(dir, id + '.exe'), 'native']);
    if (id === 'codex' && ['arm64', 'x64'].includes(arch)) {
      const triple = (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc';
      const root = p.join(dir, 'node_modules', '@openai', 'codex');
      const vendor = p.join(root, 'node_modules', '@openai', 'codex-win32-' + arch, 'vendor', triple);
      for (const base of [vendor, p.join(root, 'vendor', triple)]) for (const sub of ['bin', 'codex'])
        files.push([p.join(base, sub, 'codex.exe'), 'native']);
    }
    for (const ext of ['.cmd', '.ps1', '.bat']) files.push([p.join(dir, id + ext), 'launcher']);
  }
  return files;
}
async function findFile(file) {
  try {
    const real = await fs.realpath(file);
    if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(real)) return null;
    if (!(await fs.stat(real)).isFile()) return null;
    if (process.platform !== 'win32') await fs.access(real, fs.constants.X_OK);
    return real;
  } catch { return null; }
}
async function managedCodex(root, find, read = fs.readdir) {
  // The desktop app can supply a native CLI without putting it on an already running GUI's PATH.
  // Look only one level inside its known installation bin, not at user profiles or arbitrary apps.
  if (!root || !/^[A-Za-z]:[\\/]/.test(root)) return null;
  const base = path.win32.join(root, 'OpenAI', 'Codex', 'bin');
  try {
    const direct=await find(path.win32.join(base,'codex.exe'));
    if (direct?.toLowerCase().endsWith('.exe')) return direct;
    const entries=await read(base,{withFileTypes:true});
    const dirs=entries.filter(d=>d.isDirectory() && !d.isSymbolicLink() && /^[a-f0-9]{8,64}$/i.test(d.name));
    // Several retained builds may coexist. Do not guess by sorting opaque hashes.
    const found=[];
    if(dirs.length>16) return null;
    for (const d of dirs) {const exe=await find(path.win32.join(base,d.name,'codex.exe')); if(exe?.toLowerCase().endsWith('.exe')) found.push(exe);}
    return found.length===1?found[0]:null;
  } catch { return null; }
}
function compareVersions(a,b){
  const parse=s=>/^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?$/.exec(s||'');
  const l=parse(a),r=parse(b);if(!l||!r)return Number(Boolean(l))-Number(Boolean(r));
  for(let i=1;i<4;i++){const diff=Number(l[i])-Number(r[i]);if(diff)return diff;}
  if(!l[4]||!r[4])return Number(!l[4])-Number(!r[4]);
  const x=l[4].split('.'),y=r[4].split('.');
  for(let i=0;i<Math.max(x.length,y.length);i++){
    if(x[i]===y[i])continue;if(x[i]===undefined)return -1;if(y[i]===undefined)return 1;
    const n=/^\d+$/.test(x[i]),m=/^\d+$/.test(y[i]);
    if(n&&m)return Number(x[i])-Number(y[i]);if(n!==m)return n?-1:1;
    return x[i]<y[i]?-1:1;
  }
  return 0;
}
async function factoryCodexCandidates(home,read){
  // Factory installers use this stable relative layout; never inspect scripts,
  // credentials, or a process command line to pick a binary.
  if(!/^[A-Za-z]:[\\/]/.test(home||''))return [];
  const base=path.win32.join(home,'Tools','ox-factory');
  try {
    return (await read(base,{withFileTypes:true})).filter(d=>d.isDirectory()&&!d.isSymbolicLink()&&/^codex-runtime-\d+\.\d+\.\d+(?:-[\w.-]+)?$/i.test(d.name))
      .sort((a,b)=>compareVersions(b.name.slice(14),a.name.slice(14))).slice(0,8)
      .map(d=>path.win32.join(base,d.name,'bin','codex.exe'));
  }catch{return [];}
}
const codexVersions=new Map();
async function codexVersion(file,cwd){
  let stat;try{stat=await fs.stat(file)}catch{return null;}
  const key=[file,stat.mtimeMs,stat.size].join('|');if(codexVersions.has(key))return codexVersions.get(key);
  if(codexVersions.size>=64)codexVersions.clear();
  const pending=probe(file,['--version'],cwd).then(r=>{
    const version=r.ok&&/^codex-cli\s+(\d+\.\d+\.\d+(?:-[\w.-]+)?)\s*$/m.exec(r.out)?.[1];
    if(!version)codexVersions.delete(key);return version||null;
  });codexVersions.set(key,pending);return pending;
}
const packages={claude:[['@anthropic-ai/claude-code','cli.js']],pi:[['@earendil-works/pi-coding-agent','dist/bundle/cli.js'],['@mariozechner/pi-coding-agent','dist/cli.js']],zcode:[['@zcode/cli','dist/zcode.cjs']]};
async function nodePackage(id,opts) {
  if(!packages[id])return null;
  const {env,platform,arch,home,cwd,find}=opts,p=platform==='win32'?path.win32:path.posix;
  const bins=candidates('node',env,platform,arch,home,cwd).filter(([,type])=>type==='native').map(([f])=>f);
  let node;
  for(const b of bins){const x=await find(b);if(x && (platform!=='win32'||x.toLowerCase().endsWith('node.exe'))){node=x;break;}}
  if(!node)return null;
  const roots = new Set(bins.map(b=>p.join(p.dirname(b),'node_modules')));
  if(platform!=='win32') for(const b of bins) {
    // Standard Unix global layout: <prefix>/bin/node and <prefix>/lib/node_modules.
    roots.add(p.join(p.dirname(p.dirname(b)),'lib','node_modules'));
  }
  for(const root of roots)for(const [pkg,bin] of packages[id]){
    const entry=await find(p.join(root,pkg,bin));
    if(entry && /\.(?:c?js)$/i.test(entry))return {file:node,prefix:[entry],kind:'package'};
  }
  return null;
}
async function discover({ env = process.env, platform = process.platform, arch = process.arch, home = homedir(), cwd = process.cwd(), find = findFile, readDirs = fs.readdir, zcode=null,versionOf=find===findFile?codexVersion:async()=>null } = {}) {
  return Promise.all(CATALOG.map(async ([id, name]) => {
    let file = null, kind = null;
    const codexFiles=new Set();
    const listed=candidates(id, env, platform, arch, home, cwd);
    if(id==='codex'&&platform==='win32')for(const f of await factoryCodexCandidates(home,readDirs))listed.push([f,'native']);
    for (const [candidate, type] of listed) {
      const found = await find(candidate);
      if (!found) continue;
      if (type === 'native' && (platform !== 'win32' || found.toLowerCase().endsWith('.exe'))) {
        if(id==='codex'){codexFiles.add(found);continue;}
        file = found; kind = type; break;
      }
      kind = 'launcher'; // Presence only. Never pass a shim to cmd.exe or PowerShell.
      if (id !== 'codex') break;
    }
    if(id==='codex'){
      if(platform==='win32'){const found=await managedCodex(env.LOCALAPPDATA,find,readDirs);if(found)codexFiles.add(found);}
      const native=[...codexFiles].slice(0,24);
      if(native.length){
        const versions=native.length>1?await Promise.all(native.map(f=>Promise.resolve().then(()=>versionOf(f,cwd)).catch(()=>null))):[null];
        const best=versions.reduce((at,v,i)=>compareVersions(v,versions[at])>0?i:at,0);
        file=native[best];kind='native';
      }
    }
    let extra={};
    if(!file || id==='zcode' && zcode){
      let trusted=null;
      if(id==='zcode' && typeof zcode==='function'){
        for(const [f,t] of candidates('node',env,platform,arch,home,cwd)){if(t!=='native')continue;const n=await find(f);
          if(n && (platform!=='win32'||n.toLowerCase().endsWith('node.exe'))){trusted=await zcode(n);break;}}
      }
      const pkg=trusted||await nodePackage(id,{env,platform,arch,home,cwd,find});
      if(pkg){extra=pkg;kind=pkg.kind;file=pkg.file;}
    }
    return { ...extra,id,name,found:Boolean(kind),kind,file,adapter:file&&(id!=='zcode'||kind==='package')?'chat':'detect-only' };
  }));
}
function publicProvider({id,name,found,kind,adapter}) { return {id,name,found,kind,adapter}; }
function probe(exe, args, cwd, options={}) {
  return new Promise(resolve => {
    execFile(exe, args, { shell: false, windowsHide: true, cwd, env: options.account?require('./codex-accounts.cjs').profileEnv(cliEnv(),options.account):cliEnv(), timeout: 10000, maxBuffer: 1024*1024, encoding:'utf8' },
      (error, stdout, stderr) => resolve({ ok: !error, out: stdout || (options.help && stderr) || '', exit: error?.code }));
  });
}
async function checkProvider(row, cwd, run = probe) {
  if (!row?.found) fail('missing');
  if (row.adapter !== 'chat') fail('incompatible');
  if (!row.file) fail('incompatible');
  const read = (args,opts) => run(row.file, [...(row.prefix||[]), ...require('./codex-accounts.cjs').loginArgs(row.account), ...args], cwd,row.account?{...opts,account:row.account}:opts);
  if(row.id!=='codex'){
    const needs={claude:['--tools','--resume','--strict-mcp-config','--session-id','--setting-sources'],pi:['--session-dir','--session-id','--no-tools','--no-extensions','--no-context-files'],agy:['--conversation','--input-format','--mode','--sandbox'],kimi:['acp','--model','--plan'],zcode:['--resume','--mode','--disallowed-tools','--prompt']};
    const h=await read(['--help'],{help:true});
    if(!needs[row.id]||!needs[row.id].every(x=>h.out.includes(x)))fail('incompatible');
    let version=(h.out.match(/\bzcode\s+(\d+\.\d+\.\d+)/i)||[])[1];
    if(!version && row.id!=='agy'){const v=await read(['--version']);version=(v.out.match(/\b(\d+\.\d+\.\d+(?:[-.][\w.-]+)?)/)||[])[1];}
    if(row.id==='claude'){const status=await read(['auth','status']);let logged;try{logged=JSON.parse(status.out).loggedIn;}catch{}if(!status.ok||logged===false)fail('login');}
    return {id:row.id,version:version||'CLI',ready:true,auth:row.id==='claude'?'verified':'unverified'};
  }
  const [v, features, start, resume] = await Promise.all([
    read(['--version']), read(['features','list']), read(['exec','--help']), read(['exec','resume','--help'])
  ]);
  const version = /^codex-cli\s+(\d+\.\d+\.\d+(?:[-.][\w.-]+)?)\s*$/m.exec(v.out)?.[1];
  if (!v.ok || !version || !features.ok || ![...DISABLED, 'skip_host_skill_discovery'].every(k => new RegExp('^' + k + '\\s', 'm').test(features.out))
    || ![start, resume].every(r => r.ok && ['--ignore-user-config', '--json', '--skip-git-repo-check'].every(f => r.out.includes(f)))) fail('incompatible');
  if (!(await read(['login', 'status'])).ok) fail('login');
  return { id: row.id, version, ready: true };
}
async function providerModels(row,cwd,run=probe,home=homedir()){
  if(!row?.file)fail('missing');
  if(row.id==='codex')return require('./codex-models.cjs').readCatalog(row,cwd,row.account?require('./codex-accounts.cjs').profileEnv(cliEnv(process.env,home),row.account):cliEnv(process.env,home),home);
  const items=new Map(),add=(id,label=id)=>{if(modelKey(id)&&typeof label==='string')items.set(id,{id,label:label.replace(/[\u0000-\u001f]/g,' ').slice(0,100)});};
  async function meta(file,limit){const s=await fs.lstat(file);if(!s.isFile()||s.size>limit)throw Error('unavailable');return fs.readFile(file,'utf8');}
  if(row.id==='zcode'){for(const v of row.profiles||[])add(v.id,v.label);return {items:[...items.values()],allowCustom:false};}
  try {
    if(row.id==='claude')for(const id of ['sonnet','opus','haiku'])add(id);
    if(row.id==='kimi'){const toml=await meta(path.join(home,'.kimi-code','config.toml'),1024*1024);for(const l of toml.split(/\r?\n/)){const m=/^\s*\[models\.(?:"([^"]+)"|'([^']+)'|([\w-]+))\]\s*(?:#.*)?$/.exec(l);if(m)add(m[1]||m[2]||m[3]);}}
    if(['agy','pi'].includes(row.id)){
      const a=row.id==='agy'?['models']:['--no-tools','--no-extensions','--no-skills','--no-context-files','--list-models'];
      const r=await run(row.file,[...(row.prefix||[]),...a],cwd);
      if(r.ok)for(const line of r.out.replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/)){
        const [a,b]=row.id==='agy'?line.split('\t'):line.trim().split(/\s+/);
        if(!b||a==='provider')continue; if(row.id==='agy')add(a,b);else if(modelKey(a)&&modelKey(b))add(a+'/'+b,b+' · '+a);
      }
    }
  }catch{/* No credential file is used as a fallback; validated custom model IDs are still allowed. */}
  return {items:[...items.values()],allowCustom:true};
}
module.exports = { CATALOG, DISABLED, candidates, discover, publicProvider, cliEnv, checkProvider, providerModels,probe,compareVersions };
