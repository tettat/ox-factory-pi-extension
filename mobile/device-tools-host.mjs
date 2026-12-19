import {join} from 'node:path';
import {readJob} from '../jobs.mjs';
import {phoneSourceForJob} from '../source-device.mjs';
import {loadPcConnectorForSource} from './pc-connector.mjs';

// Only the scheduler/tool runtime may supply lookupInvocation. NEVER implement
// it from tool arguments, user-message text, a worker name scan, or "latest job".
// This module does not grant permissions and does not register a live endpoint.
export function createPhoneToolHost({workersDir,lookupInvocation,authorizeTool,loadConnection=loadPcConnectorForSource}) {
  if (!workersDir || typeof lookupInvocation !== 'function' || typeof authorizeTool !== 'function') throw Error('DEVICE_TOOL_HOST_AUTH_REQUIRED');
  const read = id => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,160}$/.test(id)) throw Error('DEVICE_TOOL_JOB_NOT_ACTIVE');
    const job=readJob(join(workersDir,'jobs',id+'.json'));
    if (job.id !== id) throw Error('DEVICE_TOOL_JOB_NOT_ACTIVE');
    return job;
  };
  return { async resolveInvocation({tool,context,params}) {
    const invocation=await lookupInvocation(context);
    if (!invocation || typeof invocation.worker !== 'string' || !invocation.worker || !Array.isArray(invocation.deliveredSteerIds || [])) throw Error('DEVICE_TOOL_JOB_NOT_ACTIVE');
    const job=read(invocation.jobId), steers=(invocation.deliveredSteerIds || []).map(read);
    const sourceDevice=phoneSourceForJob(job,{worker:invocation.worker,deliveredSteers:steers});
    if (!await authorizeTool({tool,worker:invocation.worker,job,context,params})) return {authorized:false};
    // Authorization may be asynchronous. Fail closed if the bound job ended or
    // its metadata changed while it was pending; never switch to a newer job.
    const latest=read(job.id);
    const current=phoneSourceForJob(latest,{worker:invocation.worker,deliveredSteers:(invocation.deliveredSteerIds || []).map(read)});
    if (JSON.stringify(current) !== JSON.stringify(sourceDevice)) throw Error('DEVICE_TOOL_SOURCE_AMBIGUOUS');
    const config=await loadConnection(workersDir,sourceDevice);
    return {authorized:true,sourceDevice,config};
  } };
}
