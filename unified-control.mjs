// Replaceable management process. No AI handles, owner files or writer lock.
// There is no private listening port. The host only hands us accepted sockets.
import { createUnifiedKernelServer, buildWriterFence } from './unified-kernel-server.mjs';
import { methods, protocol } from './control-contract.mjs';

if (!process.send || !process.connected) throw Error('Missing inherited management IPC');
const pending = new Map(), sockets = new Set();
let seq = 0, server, active = false, draining = false, inFlight = 0;
process.once('disconnect', () => process.exit(0));

function send(msg) {
  if (!process.connected) return;
  process.send(msg, err => { if (err) process.exit(1); });
}
function rpc(method, args) {
  if (pending.size >= 256) return Promise.reject(Object.assign(Error('执行服务忙'), {statusCode:503}));
  const id = ++seq;
  return new Promise((resolve,reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(Object.assign(Error('执行服务未确认，请核对原操作状态，不要重复提交'), {statusCode:504}));
    }, 60_000);
    pending.set(id,{resolve,reject,timeout});
    send({type:'call',id,method,args});
  });
}
function maybeDone() {
  if (!draining || inFlight || pending.size) return;
  if (!sockets.size) process.exit(0);
}
async function prepare(m) {
  if (m.protocol !== protocol || server) throw Error('Control protocol mismatch');
  const { cfg, defaultWorker, workersDir, ownerInstanceId } = m;
  const assertExclusive = buildWriterFence(workersDir,cfg);
  assertExclusive(defaultWorker);
  const kernel = { workersDir, ownerInstanceId };
  for (const name of methods) kernel[name] = (...args) => rpc(name,args);
  server = createUnifiedKernelServer({
    kernel, secret:cfg.secret, defaultWorker, assertExclusive,
    allowLoopbackMobileApi: cfg.allowLoopbackMobileApi !== false,
  });
  // Exercise the candidate's real route handler before obtaining any socket.
  // No additional listener or diagnostic credential is exposed.
  const [handle]=server.listeners('request');
  async function check(url, headers, code) {
    let status, body;
    const req={method:'GET',url,headers:{host:'127.0.0.1',...headers},socket:{remoteAddress:'127.0.0.1'}};
    await handle(req,{writeHead:n=>{status=n;},end:data=>{body=JSON.parse(data);}});
    if(status!==code) throw Error('Control route failed');
    return body;
  }
  const auth={authorization:'Bearer '+cfg.secret};
  const status=await check('/status?probe=1',auth,200);
  if (status.version!==2 || !status.online || !status.canSend) throw Error('Invalid probe');
  await check('/status?probe=1',{},401);
  await check('/status?probe=1',{...auth,origin:'https://invalid.invalid'},403);
  if(cfg.allowLoopbackMobileApi!==false) {
    const health=await check('/api/health',{},200);
    if(health.ownerInstanceId!==ownerInstanceId || health.service!=='ox-factory-unified-kernel')
      throw Error('Ownership mismatch');
  }
  server.prependListener('request',(req,res) => {
    // A pooled connection can race the handover: never reset an idle
    // socket under the next HTTP write. Let it serve one last request.
    if (draining) res.setHeader('connection','close');
    inFlight++;
    res.once('close', () => { inFlight--; maybeDone(); });
  });
  // Warm the IPC path as well as the new code; never dispatch work on standby.
  const workers = await kernel.listWorkers();
  if (!Array.isArray(workers)) throw Error('Invalid host response');
  send({type:'ready',protocol,count:workers.length});
}
process.on('message',(m,socket) => {
  if (m.type === 'init') {
    prepare(m).catch(() => process.exit(1));
  } else if (m.type === 'result') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timeout);
    if (m.error) p.reject(Object.assign(Error(m.error), {statusCode:m.statusCode}));
    else p.resolve(m.result);
    maybeDone();
  } else if (m.type === 'activate' && server && !draining) {
    active = true;
    send({type:'active',protocol});
  } else if (m.type === 'socket' && socket) {
    if (!active || draining) { socket.destroy(); return; }
    sockets.add(socket);
    socket.once('close', () => { sockets.delete(socket); maybeDone(); });
    server.emit('connection',socket);
    socket.resume();
  } else if (m.type === 'retire') {
    active = false; draining = true;
    // No more accepts. Existing connections close after the next response
    // or their normal keep-alive timeout, not mid-body or mid-write.
    maybeDone();
  }
});
