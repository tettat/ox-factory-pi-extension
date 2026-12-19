'use strict';
// Runs the real Electron main process, preload, sandboxed renderer and SQLite. No CDP port.
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
const noClients = process.argv.includes('--no-clients');
const args = process.argv.slice(2).filter(x=>x!=='--no-clients');
if (args.length>1) throw Error('Expected [--no-clients] [packaged executable]');
const packaged = args[0];
const exe = packaged ? path.resolve(packaged) : require('electron');
const tmp = mkdtempSync(path.join(tmpdir(), 'ox-desktop-smoke-'));
const env = { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp };
delete env.ELECTRON_RUN_AS_NODE;
if (noClients) {
  // Make none of the provider discovery roots visible to this child only; no uninstall and no service stop.
  for (const k of Object.keys(env)) if(['PATH','HOME','USERPROFILE','APPDATA','LOCALAPPDATA'].includes(k.toUpperCase())) delete env[k];
  Object.assign(env,{PATH:tmp,HOME:tmp,USERPROFILE:tmp,APPDATA:tmp,LOCALAPPDATA:tmp});
}
const start = performance.now();
const child = spawn(exe, [...(packaged ? [] : [root]), '--self-check'], { cwd: root, env, shell:false, windowsHide:true, stdio:['ignore','pipe','pipe'] });
const timer=setTimeout(() => child.kill(), 40000);
let out='', elapsed;
child.stdout.on('data', b => { out+=b; if(elapsed===undefined && out.includes('OX_DESKTOP_CHECK ')) elapsed=Math.round(performance.now()-start); });
child.stderr.on('data', b => process.stderr.write(b));
child.on('error', () => { process.exitCode=1; });
child.on('close', code => {
  clearTimeout(timer);
  try {
    const line=out.split(/\r?\n/).find(s=>s.startsWith('OX_DESKTOP_CHECK '));
    if(code!==0 || !line) throw Error('桌面宿主自检未通过 (exit '+code+')');
    const data=JSON.parse(line.slice('OX_DESKTOP_CHECK '.length));
    if (noClients && data.providers.some(p=>p.found)) throw Error('Expected an empty CLI environment.');
    console.log(JSON.stringify({ ...data, spawnToCheckMs:elapsed },null,2));
  } catch(e) { console.error(e.message); process.exitCode=1; }
  finally {
    // Only the newly-created, owned fixture parent. Never touch the normal app profile.
    if(path.dirname(tmp)===path.resolve(tmpdir()) && path.basename(tmp).startsWith('ox-desktop-smoke-'))
      rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
});
