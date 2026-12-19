import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {runAgyOutsource} from '../agy-backend.mjs';

test('opt-in AGY game: exact model, no deadline, scoped client only, per-step estimates plus final authoritative counters',async()=>{
  const model='gemini-4-carbon-low',cwd=process.cwd(),seen=[];
  const step={conversation_id:'a',step_index:3,state:'DONE',step_type:'tool',tool_name:'run_command',
    tool_info:{parameters:{CommandLine:'node play.mjs state'},output:'DO-NOT-LOG'},usage:{input_tokens:3,output_tokens:1,cache_read_tokens:10}};
  const events=[{event:'init',conversation_id:'a',init:{model,cwd}}, {event:'step_update',step_update:step},
    {event:'step_update',step_update:step},{event:'step_update',step_update:{...step,step_index:4,tool_name:'read_file',usage:null}},
    {event:'result',result:{conversation_id:'a',status:'SUCCESS',response:'OK',usage:{input_tokens:5,output_tokens:2,cache_read_tokens:12}}}];
  const result=await runAgyOutsource({profile:{model,thinking:'low',timeoutMs:0},cwd,task:'game',benchmarkAudit:true,spawnImpl:(_,args,opts)=>{
    assert.equal(args[args.indexOf('--print-timeout')+1],'0');
    assert.equal(args[args.indexOf('--print')+1],'game');
    assert(!args.includes('--dangerously-skip-permissions'));
    const [rule]=JSON.parse(args[args.indexOf('--settings')+1]).permissions.allow;
    const regex=new RegExp(rule.slice('command(regex:'.length,-1));
    for(const ok of ['node play.mjs state','node play.mjs PlayHand 0,1','node play.mjs SellCard jokers 1'])assert(regex.test(ok));
    for(const bad of ['node -e evil','node play.mjs state; whoami','node play.mjs state > file','node play.mjs state && echo'])assert(!regex.test(bad));
    return spawn(process.execPath,['-e',`for(const e of ${JSON.stringify(events)})console.log(JSON.stringify(e))`],opts);
  }},e=>seen.push(e));
  assert.equal(result.exitCode,0);assert.equal(seen.find(e=>e.type==='agy_init').printTimeout,'0');
  assert.deepEqual(seen.filter(e=>e.type==='usage').map(e=>e.totalTokens),[14,19]);
  assert.deepEqual(seen.filter(e=>e.type==='tool_start').map(e=>e.name),['bash','agy:read_file']);
  assert(!JSON.stringify(seen).includes('DO-NOT-LOG'));
});
