import { spawnSync } from 'node:child_process';
import { readFileSync, lstatSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const docs = 'https://docs.crunchdao.com/competitions/competitions/datacrunch-2.md';
const slots = new Set(['rank', 'fixed', 'learned', 'dark']);
const check = (ok, code) => { if (!ok) throw Error(code); };
const nr = /^[1-9]\d{0,8}$/;
const slug = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const compStatuses = new Set(['open', 'upcoming', 'pending', 'closed', 'scoring', 'all']);
const num = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const duration = /^[\d .:dhms]+$/i;
const knownStatus = /^(?:created|pending|running|cleaning|completed successfully|completed with errors|bad prediction|terminated)$/i;
const knownSelection = /^(?:selected(?: \((?:automatic|manual|from prev\. round|last, by default)\))?|not selected|selectable|not selectable)$/i;
const safeText = (s, re) => typeof s === 'string' && s.length < 100 && re.test(s) ? s : null;
const score = s => (safeText(s, num) && Number.isFinite(Number(s))) ? Number(s) : null;

export function accountActionSpec(action, args) {
  if (action === 'whoami' && args.length === 0) return ['whoami'];
  if (action === 'competitions' && args.length === 1 && compStatuses.has(args[0].toLowerCase())) return ['competitions', args[0].toLowerCase()];
  if (action === 'projects' && args.length === 1 && slug.test(args[0])) return ['projects', args[0]];
  if (['project-quota', 'project-submissions', 'project-runs', 'project-selection'].includes(action) && args.length === 2 && slug.test(args[0]) && slug.test(args[1])) {
    return [action, args[0], args[1]];
  }
  if (['project-run-status', 'project-run-summary', 'project-runtimes'].includes(action) && args.length === 3 && slug.test(args[0]) && slug.test(args[1]) && nr.test(args[2])) {
    return [action, args[0], args[1], args[2]];
  }
  if (action === 'project-push' && args.length === 4 && args.every(a => slug.test(a) && !a.includes('..'))) {
    return ['project-push', args[0], args[1], args[2], args[3]];
  }
  if (action === 'project-run-create' && args.length === 4 && slug.test(args[0]) && slug.test(args[1]) && nr.test(args[2]) && slug.test(args[3])) {
    return ['project-run-create', args[0], args[1], args[2], args[3]];
  }
  if (action === 'project-run-select' && args.length === 4 && slug.test(args[0]) && slug.test(args[1]) && nr.test(args[2]) && nr.test(args[3])) {
    return ['project-run-select', args[0], args[1], args[2], args[3]];
  }
  return null;
}

export function accountRuntime() {
  const base = process.env.LOCALAPPDATA;
  check(base && isAbsolute(base), 'OPERATOR_SETUP_REQUIRED');
  const f = join(base, 'OxFactory', 'DataCrunch', 'config.json');
  const s = lstatSync(f, { throwIfNoEntry: false });
  check(s?.isFile() && s.size <= 8192, 'OPERATOR_SETUP_REQUIRED');
  const c = JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  check(c.version === 1 && typeof c.python === 'string' && isAbsolute(c.python) && /^python(?:\d+(?:\.\d+)?)?\.exe$/i.test(basename(c.python)), 'OPERATOR_SETUP_REQUIRED');
  check(lstatSync(c.python, { throwIfNoEntry: false })?.isFile(), 'OPERATOR_SETUP_REQUIRED');
  const bridge = join(c.python, '..', '..', '..', 'crunch-account-bridge.py');
  check(lstatSync(bridge, { throwIfNoEntry: false })?.isFile(), 'OPERATOR_SETUP_REQUIRED');
  return { python: c.python, bridge };
}

export function commandFor(action, args) {
  if (action === 'competition-info' && args.length === 0) return null;
  const [slot, id] = args;
  check(slots.has(slot), 'INVALID_SLOT');
  const fixed = { 'account-check':['status'], 'quota':['quota'], 'submission-list':['submission','list','--limit','10'], 'run-list':['run','list','--limit','10'] };
  if (Object.hasOwn(fixed, action) && args.length === 1) return ['--hide-tips',...fixed[action]];
  if (action === 'run-status' && args.length === 2 && nr.test(id)) return ['--hide-tips','run','show',id];
  throw Error('INVALID_ACTION_OR_ARGUMENTS');
}

export function parseOfficialOutput(action, raw, id, expectedProject) {
  const lines = raw.replace(/\r/g,'').split('\n');
  const field = (part, key) => part.find(l=> l.startsWith(`  ${key}: `))?.slice(key.length+4).trim();
  if (action === 'account-check') {
    const start=lines.indexOf('project:'), competition=lines.indexOf('competition:');
    check(competition>=0 && start>competition && field(lines.slice(competition,start),'name')==='datacrunch-2' && field(lines.slice(start,start+4),'name')===expectedProject,'PROJECT_IDENTITY_UNVERIFIED');
    return {authenticated:true,project_verified:true};
  }
  if (action === 'quota') {
    check(lines.includes('compute quota:'),'CLI_OUTPUT_SCHEMA');
    const a=Object.fromEntries(['available','remaining','used'].map(k=>[k,safeText(field(lines,k)?.replace(/ \(not enforced.*\)$/,''),duration)]));
    check(a.remaining!==null,'CLI_OUTPUT_SCHEMA');
    const daily=/^(\d{1,7})\/(\d{1,7})(?:\s|$)/.exec(field(lines,'submissions per day') ?? '');
    return {...a,submissions_per_day:daily?{used:Number(daily[1]),limit:Number(daily[2])}:null};
  }
  if (action === 'run-status') {
    const start=lines.indexOf('run:'), end=lines.indexOf('submission:');
    check(start>=0 && end>start && field(lines.slice(start,end),'id')===id,'CLI_OUTPUT_SCHEMA');
    const block=lines.slice(start,end), submission=field(lines.slice(end,end+4),'number');
    const status=safeText(field(block,'status'),knownStatus);
    check(status!==null && nr.test(submission ?? ''),'CLI_OUTPUT_SCHEMA');
    const exit=/^[+-]?\d{1,8}/.exec(field(block,'exit code') ?? '');
    const tags=['HISTORICAL_REVISION','DurationEstimator','OUT_OF_QUOTA','TIME_LIMIT','OOM'];
    const errorCategory=tags.find(t=>block.some(l=>/^(?:  error message:|    > )/.test(l)&&l.includes(t))) ?? null;
    return {run_id:Number(id),submission:Number(submission),status,selection:safeText(field(block,'selection'),knownSelection),duration:safeText(field(block,'duration'),duration),exit_code:exit?Number(exit[0]):null,error_category:errorCategory};
  }
  const isRun=action==='run-list';
  check(lines.includes(isRun?'runs:':'submissions:'),'CLI_OUTPUT_SCHEMA');
  const label=lines.indexOf(isRun?'runs:':'submissions:');
  const spans=[...(lines[label+2]??'').matchAll(/-+/g)];
  check(/^ +[- ]+$/.test(lines[label+2]??'') && spans.length===(isRun?7:5),'CLI_OUTPUT_SCHEMA');
  const split=l=>spans.map((s,i)=>l.slice(s.index,spans[i+1]?.index).trim());
  const header=split(lines[label+1]??'');
  check(header[0]===(isRun?'id':'#') && header[1]===(isRun?'status':'Message') && (!isRun || (header[2]==='subm. #' && header[6]==='selection')),'CLI_OUTPUT_SCHEMA');
  const rows=[];
  for (const line of lines.slice(label+3)) {
    if (!line.trim()) break;
    if (/^pagination:/.test(line)) break;
    const a=split(line);
    check(nr.test(a[0]??'') && a.length===header.length,'CLI_OUTPUT_SCHEMA');
    if (!isRun) rows.push({submission:Number(a[0])});
    else {
      check(nr.test(a[2]??'') && safeText(a[1],knownStatus),'CLI_OUTPUT_SCHEMA');
      rows.push({run_id:Number(a[0]),status:a[1],submission:Number(a[2]),duration:safeText(a[3],duration),displayed_score:score(a[5]),selection:safeText(a[6],knownSelection)});
    }
  }
  return {rows:rows.slice(0,10)};
}

export function workspace(slot) {
  const base=process.env.LOCALAPPDATA;
  check(base && isAbsolute(base),'OPERATOR_SETUP_REQUIRED');
  const f=join(base,'OxFactory','DataCrunch','workspaces.json');
  const s=lstatSync(f,{throwIfNoEntry:false});
  check(s?.isFile() && s.size<=8192,'OPERATOR_SETUP_REQUIRED');
  const c=JSON.parse(readFileSync(f,'utf8').replace(/^\uFEFF/,''));
  const a=c.slots?.[slot];
  check(c.version===1 && typeof c.executable==='string' && isAbsolute(c.executable) && /^crunch\.exe$/i.test(basename(c.executable)) && typeof a?.cwd==='string' && isAbsolute(a.cwd) && /^[\w.-]{1,80}$/.test(a.project??''),'OPERATOR_SETUP_REQUIRED');
  check(lstatSync(c.executable,{throwIfNoEntry:false})?.isFile() && lstatSync(a.cwd,{throwIfNoEntry:false})?.isDirectory(),'OPERATOR_SETUP_REQUIRED');
  return {exe:c.executable,cwd:a.cwd,project:a.project};
}

async function main() {
  const [action,...args]=process.argv.slice(2);
  const acctArgs=accountActionSpec(action,args);
  if (acctArgs!==null) {
    const {python,bridge}=accountRuntime();
    const slow = ['project-push', 'project-run-create', 'project-run-summary', 'project-run-select'].includes(action);
    const call=spawnSync(python,[bridge,...acctArgs],{shell:false,windowsHide:true,encoding:'utf8',timeout:slow?120000:15000,maxBuffer:256*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'}});
    if (call.error) throw Error('CRUNCH_CLI_READ_FAILED');
    let parsed=null;
    try { parsed=JSON.parse((call.stdout || '').trim()); } catch {}
    if (call.status!==0) {
      throw Error(typeof parsed?.code==='string'?parsed.code:'CRUNCH_CLI_READ_FAILED');
    }
    check(parsed && typeof parsed==='object','CLI_OUTPUT_SCHEMA');
    return parsed;
  }
  const command=commandFor(action,args);
  if (command===null) {
    // Fixed public official source; do not return untrusted Markdown or follow redirects.
    const res=await fetch(docs,{redirect:'error',signal:AbortSignal.timeout(10000)});
    check(res.ok,'OFFICIAL_SOURCE_UNAVAILABLE');
    const decoder=new TextDecoder();let src='',bytes=0;
    for await (const chunk of res.body) { bytes+=chunk.length;check(bytes<=180000,'OFFICIAL_SOURCE_SIZE');src+=decoder.decode(chunk,{stream:true}); }
    const m=/entitled\s+to\s+\*\*(\d+)\s+hours\*\*/i.exec(src), e=/thus\s+(\d+)\s+moons/i.exec(src);
    check(m&&e&&/Pearson correlation/i.test(src),'OFFICIAL_SOURCE_SCHEMA');
    return {competition:'datacrunch-2',weekly_compute_hours:Number(m[1]),embargo_moons:Number(e[1]),metric:'Pearson',source:docs};
  }
  const {exe,cwd,project}=workspace(args[0]);
  const invoke=argv=>{
    const call=spawnSync(exe,argv,{cwd,shell:false,windowsHide:true,encoding:'utf8',timeout:8500,maxBuffer:192*1024,stdio:['ignore','pipe','pipe']});
    check(!call.error && call.status===0,'CRUNCH_CLI_READ_FAILED');
    return call.stdout;
  };
  const identity=parseOfficialOutput('account-check',invoke(['--hide-tips','status']),null,project);
  return action==='account-check'?identity:parseOfficialOutput(action,invoke(command),args[1],project);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try { console.log(JSON.stringify(await main())); }
  catch(e) {
    const known=new Set(['INVALID_SLOT','INVALID_ACTION_OR_ARGUMENTS','PROJECT_IDENTITY_UNVERIFIED','CLI_OUTPUT_SCHEMA','OPERATOR_SETUP_REQUIRED','OPERATOR_LOGIN_REQUIRED','AUTH_FAILED','NOT_FOUND','API_ERROR','OFFICIAL_SOURCE_UNAVAILABLE','OFFICIAL_SOURCE_SIZE','OFFICIAL_SOURCE_SCHEMA','CRUNCH_CLI_READ_FAILED','STAGING_DIR_NOT_ALLOWLISTED','ARTIFACT_NOT_FOUND','ARTIFACT_SIZE_INVALID','ARTIFACT_INVALID','ARTIFACT_MISSING_ENTRYPOINTS','RELEASE_AUTHORIZATION_REQUIRED','RELEASE_SLOT_MISMATCH','RUNTIME_NOT_FOUND','RUNTIME_NOT_AVAILABLE','GPU_OR_PAID_RUNTIME_FORBIDDEN','SELECTION_CONFLICT','RUN_NOT_SUCCESSFUL','SELECTION_VERIFY_FAILED','VALIDATION_FAILED','FORBIDDEN_LIBRARY','DAILY_LIMIT_EXCEEDED','SERVER_ERROR','RETRYABLE_ERROR','RESTRICTED_PHASE_ACTION','SUBMISSION_CHECK_FAILED']);
    const safeCode = known.has(e.message) || /^API_ERROR_[A-Za-z0-9_]{1,80}$/.test(e.message) ? e.message : 'TRANSPORT_OR_SETUP_FAILED';
    console.log(JSON.stringify({ok:false,code:safeCode}));process.exitCode=1;
  }
}
