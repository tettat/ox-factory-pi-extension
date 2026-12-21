// The execution service, not its replaceable management process, owns the
// writer lock, listening socket, lanes, backend pipes and task settlement.
import { releaseStamp, sameRelease, loadDispatch } from './dispatch-release.mjs';
import { fork } from 'node:child_process';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync, statSync } from 'node:fs';
import { once } from 'node:events';
import { methods, protocol, publicJob, reads } from './control-contract.mjs';
import { controlPaths, atomicJson, validateReload } from './kernel-control.mjs';
import { registerUnifiedEndpoint, clearUnifiedEndpoint } from './kernel-endpoint.mjs';

const entry = new URL('./unified-control.mjs', import.meta.url);
const unavailable = socket => socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
const remove = file => { try { unlinkSync(file); } catch {} };
function send(g, packet, socket) {
  try {
    if (!g.child.connected) throw Error('disconnected');
    g.child.send(packet, socket, err => {
      if (err) socket?.destroy();
    });
  } catch { socket?.destroy(); }
}
export async function startExecutionHost({ kernel, cfg, assertExclusive, defaultWorker,
  controlEntry=entry, startupTimeout=15000, onReady=()=>{}, handleSignals=true }) {
  const dir = kernel.workersDir, owner = kernel.ownerInstanceId;
  const paths = controlPaths(dir);
  const retired = new Set();
  let installed=releaseStamp();
  let current, warming, last, stopping=false, maintenance, restart, attempts=0, registered=false;
  const listener = createServer({pauseOnConnect:true}, socket => {
    socket.on('error', () => socket.destroy());
    if (!current || !current.child.connected || stopping) return unavailable(socket);
    // Pass the original socket once, with Host/Origin and peer IP intact.
    // No HTTP proxy, alternative port, or retry of a potentially accepted write.
    send(current,{type:'socket'},socket);
  });
  function publish() {
    const s = {protocol,pid:process.pid,owner,release:installed,controlPid:current?.child.pid,
      generation:current?.id,installedAt:current?.since,warming:!!warming,
      retiring:retired.size,last};
    try { atomicJson(paths.state,s); } catch { console.warn('Control status write failed'); }
    return s;
  }
  function stillOwner() {
    assertExclusive(defaultWorker);
    const lock=JSON.parse(readFileSync(dir+'/unified-kernel.lock','utf8'));
    if (lock.pid!==process.pid) throw Error('Execution lock changed');
    if (registered) {
      const endpoint=JSON.parse(readFileSync(dir+'/unified-kernel-endpoint.json','utf8'));
      if (endpoint.ownerInstanceId!==owner || endpoint.pid!==process.pid || endpoint.port!==cfg.port)
        throw Error('Execution endpoint changed');
    }
  }
  async function call(g,m) {
    if (!Number.isSafeInteger(m.id) || !Array.isArray(m.args) || !methods.includes(m.method)) return;
    try {
      // The standby has only the roster for its readiness check. A retiring
      // process can only finish sockets accepted before the routing swap.
      if (g!==current && !retired.has(g) && !(g===warming && m.method==='listWorkers'))
        throw Error('Inactive control generation');
      if (!reads.has(m.method)) stillOwner();
      let result=await kernel[m.method](...m.args);
      if(m.method==='submit'||m.method==='status') result=publicJob(result);
      send(g,{type:'result',id:m.id,result});
    } catch(e) {
      send(g,{type:'result',id:m.id,error:e.message || '执行失败',statusCode:e.statusCode});
    }
  }
  function retire(g) {
    if (!g?.child.connected) return;
    retired.add(g);
    send(g,{type:'retire'});
    // Only the management child we created. Never signal an owner or an AI.
    g.grace=setTimeout(()=>{ if (retired.has(g)) g.child.kill(); },90000);
    g.grace.unref();
  }
  function autoRecover() {
    if(stopping || current || warming || restart || !registered) return;
    // A control crash does not close the execution kernel. No operation is replayed.
    restart=setTimeout(()=>{
      restart=null;
      if(!current && !stopping) void replace().catch(autoRecover);
    },Math.min(10000,200 * (2 ** Math.min(6,attempts++))));
  }
  function replace(nonce) {
    if(stopping || warming) return Promise.reject(Error('Control busy'));
    return new Promise((resolve,reject)=>{
      stillOwner();
      const candidate=releaseStamp();
      if(candidate.fixed!==installed.fixed || (!nonce && !sameRelease(candidate,installed)))
        throw Error('Service update or unconfirmed control files');
      const child=fork(controlEntry,[],{
        windowsHide:true,execArgv:[],serialization:'advanced',
        stdio:['ignore','ignore','ignore','ipc'],
      });
      const g={id:randomUUID(), child, state:'starting'};
      warming=g;
      if(registered) publish();
      const fail=()=>{
        if(warming!==g) return;
        clearTimeout(g.timer);
        warming=null;
        if(nonce) last={nonce,ok:false};
        if(registered) publish();
        if(child.exitCode===null && !child.killed) child.kill();
        reject(Error('Control candidate did not start'));
        autoRecover();
      };
      g.timer=setTimeout(fail,startupTimeout);
      child.on('error',fail);
      child.once('exit',()=>{
        clearTimeout(g.grace);
        if(warming===g) return fail();
        retired.delete(g);
        if(g===current) {
          current=null;
          if(Date.now()-Date.parse(g.since)>60000) attempts=0;
          autoRecover();
        }
        if(registered && !stopping) publish();
      });
      child.on('message',m=>{
        if(m?.type==='call') { void call(g,m); return; }
        if(g!==warming) return;
        if(m?.protocol!==protocol) return fail();
        if(m.type==='ready' && g.state==='starting') {
          g.state='warming';
          void (async()=>{
            if(candidate.dispatch!==installed.dispatch) {
              const mod=await loadDispatch(candidate);
              if(g!==warming) return;
              g.commit=kernel.stageDispatch(mod);
            }
            if(!sameRelease(candidate,releaseStamp())) throw Error('Release changed');
            g.state='ready';
            send(g,{type:'activate'});
          })().catch(fail);
          return;
        }
        if(m.type!=='active' || g.state!=='ready') return fail();
        try {
          stillOwner();
          if(!sameRelease(candidate,releaseStamp())) throw Error('Release changed');
          g.commit?.();
          g.commit=null;
          installed=candidate;
        } catch { return fail(); }
        clearTimeout(g.timer);
        g.since=new Date().toISOString();
        const old=current;
        current=g;
        warming=null;
        if(nonce) last={nonce,ok:true};
        retire(old);
        if(registered) publish();
        resolve(g);
      });
      send(g,{type:'init',protocol,workersDir:dir,ownerInstanceId:owner,defaultWorker,
        cfg:{secret:cfg.secret,legacyPaused:cfg.legacyPaused,allowLoopbackMobileApi:cfg.allowLoopbackMobileApi}});
    });
  }
  function tick() {
    if (warming || !current) return;
    const st=statSync(paths.request,{throwIfNoEntry:false});
    if(!st) return;
    let m;
    try {
      if(st.isFile() && st.size<=1024) m=JSON.parse(readFileSync(paths.request,'utf8'));
    } catch {
      if(Date.now()-st.mtimeMs<2000) return; // exclusive create still being written
    }
    if(!validateReload(cfg.secret,m,owner,current?.id) || last?.nonce===m.nonce) {
      remove(paths.request); return;
    }
    // Claim the single-use request before starting a candidate.
    unlinkSync(paths.request);
    void replace(m.nonce).catch(()=>{
      if (last?.nonce!==m.nonce) { last={nonce:m.nonce,ok:false}; publish(); }
    });
  }

  // A cold service shutdown is distinct from a control upgrade. No force close.
  async function close() {
    if (stopping) return;
    if (warming) throw Error('Control upgrade pending');
    if (kernel.listWorkers().some(w=>w.activeJobId||w.queueLength))
      throw Error('Active execution; use control reload instead');
    stopping=true;
    try { await kernel.close(); }
    catch(e){stopping=false;throw e;}
    clearInterval(maintenance);
    clearTimeout(restart);
    if(handleSignals) {
      process.off('SIGTERM',shutdown);
      process.off('SIGINT',shutdown);
    }
    registered=false;
    clearUnifiedEndpoint(dir,owner);
    remove(paths.state);
    const old=current;
    current=null;
    retire(old);
    listener.close();
  }
  const shutdown=()=>void close().catch(()=>console.warn('Execution owner busy; refused cold shutdown'));
  try {
    listener.listen(cfg.port,'127.0.0.1');
    await once(listener,'listening');
    await replace();
    registerUnifiedEndpoint(dir,{port:cfg.port,ownerInstanceId:owner});
    registered=true;
    // Only advertise/start the first scheduler after both endpoint and
    // control are ready. A management reload never performs cold recovery.
    kernel.activateDispatch();
    const state=publish();
    maintenance=setInterval(()=>{
      try { tick(); } catch { console.warn('Control maintenance unavailable'); }
    },300);
    if(handleSignals) {
      process.on('SIGTERM',shutdown);
      process.on('SIGINT',shutdown);
    }
    onReady(state);
    return {close,status:publish};
  } catch (error) {
    stopping=true;
    clearInterval(maintenance);
    clearTimeout(restart);
    listener.close();
    if (current) retire(current);
    if (registered) clearUnifiedEndpoint(dir,owner);
    await kernel.close();
    throw error;
  }
}
