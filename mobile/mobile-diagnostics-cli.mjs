#!/usr/bin/env node
// Local operator/employee query. Never prints command bodies, cookies, raw
// exceptions, attachment paths, task text, or device credentials.
import {join,resolve} from 'node:path';
import {existsSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readJson} from './store.mjs';
import {diagnosticEvents} from './mobile-diagnostics-wire.mjs';
const uuid=/^(?:voice-)?[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const safeTag=v=>typeof v==='string' && /^[A-Z0-9_]{2,60}$/.test(v)?v:undefined;
export function incidentSummary(root,{hours=24,operation,now=Date.now()}={}) {
  if (!Number.isFinite(hours)||hours<=0||hours>168||operation!==undefined&&!uuid.test(operation))throw Error('Invalid hours or operation');
  const since=now-hours*3600000,rows=[];
  for(const route of ['lan','cloudflare']) {
    const dir=join(root,'.pi','mobile-'+route,'connector');
    for(const e of readJson(join(dir,'mobile-diagnostics.json'),{events:[]}).events) {
      const {source,receivedAt,...body}=e;
      if(receivedAt<since || operation&&body.operation!==operation || !diagnosticEvents([body]))continue;
      rows.push({route,side:'phone',time:new Date(body.at).toISOString(),received:new Date(receivedAt).toISOString(),stage:body.stage,code:body.code,
        http:body.http,ms:body.ms,heartbeatAgeMs:body.age,transport:body.transport,appCode:body.build,operation:body.operation});
    }
    for(const e of readJson(join(dir,'connector-incidents.json'),{events:[]}).events) {
      if(!Number.isSafeInteger(e.at)||e.at<since||operation&&e.operation!==operation||!['sync','talk.send','task.assign','snapshot','hub.sync','hub.authorize','command.execute'].includes(e.stage))continue;
      rows.push({route,side:'computer',time:new Date(e.at).toISOString(),stage:e.stage,code:safeTag(e.code),ms:e.ms,
        reason:safeTag(e.reason),proof:safeTag(e.proof),directory:['unified-kernel','legacy-web'].includes(e.source)?e.source:undefined,operation:uuid.test(e.operation)?e.operation:undefined,attempt:e.attempt});
    }
    // Only do heavier receipt lookups for an explicitly selected operation.
    if(operation && route==='lan'){
      const c=readJson(join(root,'.pi','mobile-lan','hub-state.json'),{})?.commands?.[operation];
      if(c?.action==='talk.send')rows.push({route,side:'hub',stage:c.state,time:c.finishedAt||c.createdAt,code:safeTag(c.result?.error),operation});
    }
  }
  return rows.sort((a,b)=>b.time.localeCompare(a.time));
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const argv=process.argv.slice(2), opts={};let root=existsSync(join(process.cwd(),'.pi','workers'))?process.cwd():fileURLToPath(new URL('../',import.meta.url));
  for(let i=0;i<argv.length;i+=2){if(argv[i]==='--hours')opts.hours=Number(argv[i+1]);else if(argv[i]==='--operation'&&argv[i+1])opts.operation=argv[i+1];else if(argv[i]==='--root'&&argv[i+1])root=resolve(argv[i+1]);else throw Error('Use --hours 1..168, --operation REQUEST_UUID, or --root FACTORY_DIR');}
  const rows=incidentSummary(root,opts);
  console.log(JSON.stringify({count:rows.length,events:rows.slice(0,100)},null,2));
}
