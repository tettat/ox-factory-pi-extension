// Hot-loadable Codex CLI bridge. It uses the runtime-provided thread identity
// and requires ONE exact, live scheduler job; never "latest job for employee".
// This shares the factory CLI's trusted-local-process boundary. It is NOT an
// OS sandbox against arbitrary programs already allowed to edit runtime files.
import {join,resolve} from 'node:path';
import {openSync,closeSync,readSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {listHealthyJobs,hasFreshJobHeartbeat} from '../factory-extension/jobs.mjs';
import {listWebTalkRequests} from '../factory-extension/web-talk.mjs';
import {normalizeSourceDevice,sameSourceDevice} from '../factory-extension/source-device.mjs';
import {phoneAccessForWorker,readConnection} from './device-tools-access.mjs';
import {loadPcConnectorForSource} from './pc-connector.mjs';
import {createDeviceToolClient} from './device-tools-client.mjs';
import {validateDeviceTool,toolCanonical} from './device-tools.mjs';
import {readJson,writeJson,lockProcess} from './store.mjs';

const fail = code => { throw Object.assign(Error(code), {code}); };
const validId = s => typeof s==='string' && /^[A-Za-z0-9_-]{8,100}$/.test(s);
const digest = value => createHash('sha256').update(toolCanonical(value)).digest('hex');
function strictKeys(value,keys) {
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(k=>!keys.includes(k))) fail('DEVICE_TOOL_ARGUMENTS_INVALID');
}
// Older live unified kernels emit the exact turn on the authoritative event
// stream but omit it from job metadata. Recover it read-only while the live
// owner and heartbeat still match. Do not fall back to "latest turn" or text.
function liveUnifiedTurn(workersDir,job,threadId,now) {
  if(job.backend!=='codex'||!/^uk_\d+_[a-f0-9]{8}$/.test(job.ownerInstanceId||'')||
     !/^[\p{L}\p{N}_-]{1,160}$/u.test(job.id||'')||!job.startedAt)return null;
  const marker=readJson(join(workersDir,'unified-kernel-endpoint.json'),null);
  if(marker?.version!==2||marker.pid!==job.ownerPid||marker.ownerInstanceId!==job.ownerInstanceId||
     marker.ownerInstanceId.split('_')[1]!==String(marker.pid))return null;
  const file=resolve(workersDir,'events',job.id+'.jsonl');
  const cmp=p=>process.platform==='win32'?p.toLowerCase():p;
  if(typeof job.eventFile!=='string'||cmp(resolve(job.eventFile))!==cmp(file))return null;
  let fd;
  try{
    if(cmp(realpathSync(file))!==cmp(file))return null;
    fd=openSync(file,'r');
    const buf=Buffer.allocUnsafe(512*1024),n=readSync(fd,buf,0,buf.length,0);
    const rows=buf.toString('utf8',0,n).split('\n');rows.pop(); // complete records only
    const ids=new Set();
    for(const line of rows){
      if(!line.includes('"codex_turn"'))continue;
      const ev=JSON.parse(line),at=Date.parse(ev.time);
      if(ev.type!=='codex_turn')continue;
      if(ev.threadId!==threadId||!(/^[a-f0-9-]{36}$/i.test(ev.turnId||''))||
        !(at>=Date.parse(job.startedAt)&&at<=now+5000))return null;
      ids.add(ev.turnId);
    }
    return ids.size===1?[...ids][0]:null;
  }catch{return null;}finally{if(fd!==undefined)closeSync(fd);}
}
export function resolveCodexPhoneInvocation(workersDir,threadId,{now=Date.now()}={}) {
  if (typeof threadId!=='string' || !/^[0-9a-f-]{36}$/i.test(threadId)) fail('DEVICE_TOOL_RUNTIME_ID_REQUIRED');
  const jobs=listHealthyJobs(workersDir,{limit:100000});
  const active=jobs.filter(j=>j.status==='running' && j.codexThreadId===threadId);
  if (active.length!==1) fail('DEVICE_TOOL_JOB_NOT_ACTIVE');
  const job=active[0];
  const heartbeat=Date.parse(job.heartbeatAt);
  if (!job.worker || !Number.isInteger(job.ownerPid) || job.ownerPid<=0 || !hasFreshJobHeartbeat(job,{now,checkOwnerPid:true}) || heartbeat>now+5000) fail('DEVICE_TOOL_JOB_NOT_ACTIVE');
  const turnId=job.codexTurnId||liveUnifiedTurn(workersDir,job,threadId,now);
  if(!turnId)fail('DEVICE_TOOL_JOB_NOT_ACTIVE');
  const requests=listWebTalkRequests(workersDir,{worker:job.worker,limit:100000});
  const sourceFor = j => {
    const accepted=requests.filter(r=>r.status==='accepted' && r.jobId===j.id);
    const sources=accepted.map(r=>normalizeSourceDevice(r.sourceDevice));
    if (Object.hasOwn(j,'sourceDevice')) sources.push(normalizeSourceDevice(j.sourceDevice));
    if (sources.some(s=>!sameSourceDevice(s,sources[0]))) fail('DEVICE_TOOL_SOURCE_AMBIGUOUS');
    return sources[0] || null;
  };
  const sourceDevice=sourceFor(job);
  // Old scheduler versions still preserve trusted metadata in the accepted
  // ingress record. Join by exact jobId, not request order or worker name.
  const steers=jobs.filter(j=>j.queuedBehind===job.id && j.deliveryMode==='steer' && !['failed','cancelled','stale'].includes(j.status));
  for (const steer of steers) {
    if (steer.status!=='done' || steer.worker!==job.worker || !sameSourceDevice(sourceDevice,sourceFor(steer))) fail('DEVICE_TOOL_SOURCE_AMBIGUOUS');
  }
  return {worker:job.worker,jobId:job.id,threadId,turnId,sourceDevice,steerIds:steers.map(s=>s.id).sort()};
}

export function createCodexPhoneRuntime({workersDir,threadId,fetchImpl,now=Date.now,lookup=resolveCodexPhoneInvocation}) {
  workersDir=resolve(workersDir);
  const runtimeDir=join(workersDir,'phone-tools-operations');
  return { async execute(route,params={}) {
    if (!['list','call','result','ack','wait'].includes(route)) fail('DEVICE_TOOL_ARGUMENTS_INVALID');
    strictKeys(params,route==='list'?[]:route==='call'?['deviceId','operationId','createdAt','action','body']:['operationId']);
    if (route!=='list' && !validId(params.operationId)) fail('DEVICE_TOOL_ARGUMENTS_INVALID');
    const invocation=lookup(workersDir,threadId,{now:now()});
    const grant=phoneAccessForWorker(workersDir,invocation.worker,now());
    if (route==='call' && !grant.actions.includes(params.action)) fail('DEVICE_TOOL_LOCAL_DENIED');
    // Only admin-reviewed local configuration can select the non-source Hub.
    // A source from another known Hub is allowed only if it is the SAME local
    // Connector selected in this employee's grant; never borrow another grant.
    let config=readConnection(workersDir,grant.connectorConfig);
    if (invocation.sourceDevice) {
      const sourceConfig=loadPcConnectorForSource(workersDir,invocation.sourceDevice);
      const approved=[config,...(grant.sourceConnectorConfigs || []).map(file=>readConnection(workersDir,file))];
      if (!approved.some(c=>c.hub===sourceConfig.hub && c.credential===sourceConfig.credential)) fail('DEVICE_TOOL_HUB_NOT_AUTHORIZED');
      config=sourceConfig;
    }
    const client=createDeviceToolClient({...config,...(fetchImpl?{fetchImpl}:{})});
    try {
    let request=params;
    if (route==='call') {
      const target=params.deviceId || invocation.sourceDevice?.deviceId;
      if (!validId(target)) fail('DEVICE_TOOL_TARGET_REQUIRED');
      if (!Number.isSafeInteger(params.createdAt)) fail('DEVICE_TOOL_ARGUMENTS_INVALID');
      request={operationId:params.operationId,deviceId:target,createdAt:params.createdAt,action:params.action,body:validateDeviceTool(params.action,params.body)};
    }
    // Recheck both job and grant immediately before touching the transport.
    if (toolCanonical(lookup(workersDir,threadId,{now:now()}))!==toolCanonical(invocation) || toolCanonical(phoneAccessForWorker(workersDir,invocation.worker,now()))!==toolCanonical(grant)) fail('DEVICE_TOOL_INVOCATION_CHANGED');
    if (route==='list') return client.list();
    const file=join(runtimeDir,params.operationId+'.json'),unlock=lockProcess(file+'.lock');
    try {
      let record=readJson(file,null);
      if (record && (record.worker!==invocation.worker || record.jobId!==invocation.jobId || record.threadId!==invocation.threadId || record.turnId!==invocation.turnId || record.hub!==config.hub)) fail('DEVICE_TOOL_OPERATION_NOT_OWNED');
      if (route==='call') {
        const hash=digest(request);
        if (record && record.digest!==hash) fail('DEVICE_TOOL_OPERATION_CONFLICT');
        if (!record) {
          record={version:1,worker:invocation.worker,jobId:invocation.jobId,threadId:invocation.threadId,turnId:invocation.turnId,hub:config.hub,action:request.action,digest:hash,createdAt:now()};
          // Reserve before networking so uncertainty can only retry this exact
          // operation. Never store calendar titles, body, result or credentials.
          writeJson(file,record);
        }
        return await client.call(request);
      }
      if (!record) fail('DEVICE_TOOL_OPERATION_NOT_OWNED');
      if (!grant.actions.includes(record.action)) fail('DEVICE_TOOL_LOCAL_DENIED');
      if (route==='wait') {
        const deadline=Date.now()+90000;
        while(true) {
          // Waiting must not extend a cancelled employee's authority.
          if(toolCanonical(lookup(workersDir,threadId,{now:now()}))!==toolCanonical(invocation) || toolCanonical(phoneAccessForWorker(workersDir,invocation.worker,now()))!==toolCanonical(grant))fail('DEVICE_TOOL_INVOCATION_CHANGED');
          const seen=client.revision(),result=await client.result(params.operationId);
          if(['done','failed'].includes(result.command?.state)||Date.now()>=deadline)return result;
          await client.wait(seen,Math.min(5000,deadline-Date.now()));
        }
      }
      return await client[route](params.operationId);
    } finally { unlock(); }
    } finally { client.close(); }
  }};
}
