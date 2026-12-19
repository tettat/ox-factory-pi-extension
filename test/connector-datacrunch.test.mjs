import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolve} from 'node:path';
import {accountActionSpec,commandFor,parseOfficialOutput} from '../connector-datacrunch.mjs';
import {normalizeConnector} from '../device-connectors.mjs';
import {connectorStarterManifests} from '../connector-starters.mjs';

function table(label,headers,data) {
  const widths=headers.map((a,i)=>Math.max(a.length,...data.map(r=>r[i].length)));
  return `${label}:\n`+[headers,widths.map(n=>'-'.repeat(n)),...data].map(r=>'  '+r.map((x,i)=>x.padEnd(widths[i]+3)).join('')).join('\n')+'\n';
}
test('launcher allows only exact read actions with explicit slots',()=>{
  assert.deepEqual(commandFor('run-status',['rank','135519']),['--hide-tips','run','show','135519']);
  assert.equal(commandFor('competition-info',[]),null);
  for (const [a,p] of [['push',['fixed']],['run-select',['fixed','2']],['run-status',['rank','--help']],['quota',['../other']],['run-list',['rank','--all']]]) assert.throws(()=>commandFor(a,p));
});
test('recognizes competition and operator bound project independently',()=>{
  const out='competition:\n  name: datacrunch-2\n\nproject:\n  name: fixed-slot\n';
  assert.deepEqual(parseOfficialOutput('account-check',out,null,'fixed-slot'),{authenticated:true,project_verified:true});
  assert.throws(()=>parseOfficialOutput('account-check',out,null,'wrong-slot'));
  assert.throws(()=>parseOfficialOutput('account-check',out.replace('datacrunch-2','wrong-event'),null,'fixed-slot'));
});
test('normalizes upstream fixed-width table and leaves unscored runs null',()=>{
  const runs=table('runs',['id','status','subm. #','duration','created at','target','selection'],[
    ['135519','completed with errors','10','5m','today','(none)','not selectable'],['135518','completed successfully','1','39s','today','+0.01589','selected (from prev. round)']]);
  const out=parseOfficialOutput('run-list',runs).rows;
  assert.equal(out[0].displayed_score,null);assert.equal(out[1].displayed_score,0.01589);assert.equal(out[1].selection,'selected (from prev. round)');
  assert.throws(()=>parseOfficialOutput('run-list','runs:\nweird'));
  const sub=table('submissions',['#','Message','Size','Model','Created At'],[['5','private do not return','2 KB','0','Today']]);
  assert.deepEqual(parseOfficialOutput('submission-list',sub),{rows:[{submission:5}]});
});
test('drops error trace, user messages and tokens from readback',()=>{
  const raw='run:\n  id: 135519\n  status: completed with errors\n  selection: not selectable\n  duration: 5m\n  exit code: 1\n  error message: secret\n    > ValueError HISTORICAL_REVISION secret\nsubmission:\n  number: 10\n  message: secret\n';
  const result=parseOfficialOutput('run-status',raw,'135519');
  assert.equal(result.error_category,'HISTORICAL_REVISION');assert.ok(!JSON.stringify(result).includes('secret'));
  assert.throws(()=>parseOfficialOutput('run-status',raw,'135520'));
  assert.deepEqual(parseOfficialOutput('quota','submit quota:\n  submissions per day: 1/5 (4 remaining)\n\ncompute quota:\n  available: 15h\n  remaining: 14h\n  used: 1h'),{available:'15h',remaining:'14h',used:'1h',submissions_per_day:{used:1,limit:5}});
});
test('starter actions normalize without credential env or write operations',()=>{
  const a=normalizeConnector(connectorStarterManifests({datacrunch:{kind:'node',path:resolve('connector-datacrunch.mjs')}}).find(x=>x.id==='datacrunch'));
  assert.equal(a.actions.length,6);assert.ok(a.actions.every(b=>b.launch.env.length===0));
});
test('account-scoped actions validate competition, project, run-id, and controlled write params strictly',()=>{
  assert.deepEqual(accountActionSpec('whoami',[]),['whoami']);
  assert.deepEqual(accountActionSpec('competitions',['OPEN']),['competitions','open']);
  assert.deepEqual(accountActionSpec('projects',['synth']),['projects','synth']);
  assert.deepEqual(accountActionSpec('project-quota',['datacrunch-2','my-proj']),['project-quota','datacrunch-2','my-proj']);
  assert.deepEqual(accountActionSpec('project-run-status',['synth','my-proj','42']),['project-run-status','synth','my-proj','42']);
  assert.deepEqual(accountActionSpec('project-run-summary',['datacrunch-2','my-proj','140101']),['project-run-summary','datacrunch-2','my-proj','140101']);
  assert.deepEqual(accountActionSpec('project-runtimes',['datacrunch-2','my-proj','8']),['project-runtimes','datacrunch-2','my-proj','8']);
  assert.deepEqual(accountActionSpec('project-push',['datacrunch-2','my-proj','pubcal-20261125','slot1_odd32_even32_h13_pubcal_r1_AUTHORIZED']),['project-push','datacrunch-2','my-proj','pubcal-20261125','slot1_odd32_even32_h13_pubcal_r1_AUTHORIZED']);
  assert.deepEqual(accountActionSpec('project-run-create',['datacrunch-2','my-proj','16','powerful']),['project-run-create','datacrunch-2','my-proj','16','powerful']);
  assert.deepEqual(accountActionSpec('project-run-select',['datacrunch-2','my-proj','140200','140059']),['project-run-select','datacrunch-2','my-proj','140200','140059']);
  for (const [a,p] of [
    ['whoami',['extra']],['competitions',['bogus']],['projects',['../etc']],['project-runs',['synth','bad;cmd']],
    ['project-run-status',['synth','my-proj','0']],['push',['synth','my-proj']],
    ['project-push',['datacrunch-2','my-proj','../escape','zip1']],
    ['project-push',['datacrunch-2','my-proj','pubcal-20261125','sub/zip1']],
    ['project-run-create',['datacrunch-2','my-proj','0','powerful']],
    ['project-run-select',['datacrunch-2','my-proj','140200','0']],
  ]) {
    assert.equal(accountActionSpec(a,p),null);
  }
});
