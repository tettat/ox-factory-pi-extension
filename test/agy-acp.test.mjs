import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createInterface} from 'node:readline';
import {canSteerAgyAcp,runAgyAcp,steerAgyAcp} from '../agy-acp.mjs';
import {actualTalkDelivery} from '../talk-history.mjs';

const sid='27fca770-3da2-4c43-a9d1-8799bc787acb';
const opts={workerId:'test',model:'gemini-4-neon-high',thinking:'high',cwd:process.cwd(),conversationId:sid,prompt:'start',onBinding:id=>assert.equal(id,sid)};
const session={sessionId:sid,models:{availableModels:[{modelId:opts.model}]},
  configOptions:[{id:'model',currentValue:'gemini-4-neon'},{id:'thought_level',currentValue:'high'}]};
const vision={promptCapabilities:{image:true}};
const picture=[{type:'text',text:'look'},{type:'image',mimeType:'image/png',data:'fixture-data'}];
test('absent vision capability or bad image stops before session creation, no print fallback',async()=>{
  let loaded=0;
  const missing=await runAgyAcp({...opts,imagePrompt:async()=>{loaded++;return picture;},spawnImpl:mock(()=>assert.fail('no session/prompt permitted'))});
  assert.equal(loaded,0);assert.match(missing.errorMessage,/未声明图片/);assert.equal(missing.safeToFallback,false);assert.equal(missing.turns,0);
  const invalid=await runAgyAcp({...opts,imagePrompt:async()=>{throw Error('fixture invalid');},spawnImpl:mock(()=>assert.fail('no session allowed'),vision)});
  assert.equal(invalid.turns,0);assert.equal(invalid.safeToFallback,false);
});
test('resumed image prompt keeps original session and cannot leak a rejected payload through diagnostics',async()=>{
  let prompts=0;
  const result=await runAgyAcp({...opts,imagePrompt:async()=>picture,spawnImpl:mock((r,send,p)=>{
    if(r.method==='session/resume')return send({id:r.id,result:session});
    assert.equal(r.method,'session/prompt');assert.deepEqual(r.params,{sessionId:sid,prompt:picture});prompts++;
    p.stderr.write('fixture-data');send({id:r.id,error:{code:-32602,message:'invalid: fixture-data'}});
  },vision)});
  assert.equal(prompts,1);assert.equal(result.safeToFallback,false);assert.match(result.errorMessage,/拒绝/);
  assert.ok(!JSON.stringify(result).includes('fixture-data'));
});
test('image steer and subsequent text arrive in submission order on the original active turn; ack only after write',async()=>{
  let first, image, release, sent=0, steers;
  const order=[];
  const spawnImpl=mock((r,send)=>{
    if(r.method==='session/resume')return send({id:r.id,result:session});
    assert.equal(r.params.sessionId,sid);order.push(r.params.prompt[0].text);
    if(!first){first=r;return;}
    if(!image){assert.deepEqual(r.params.prompt,picture);image=r;return;}
    assert.equal(r.params.prompt[0].text,'after');
    send({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}});
    for(const req of [first,image,r])send({id:req.id,result:{stopReason:'end_turn'}});
  },vision);
  const gate=new Promise(resolve=>{release=resolve;});
  const result=await runAgyAcp({...opts,spawnImpl},event=>{
    if(event.type!=='agy_acp_ready')return;
    steers=Promise.all([steerAgyAcp(opts.workerId,'look',()=>sent++,async()=>{await gate;return picture;}),
      steerAgyAcp(opts.workerId,'after',()=>sent++)]);
    assert.equal(sent,0);release();
  });
  assert.equal((await steers).length,2);assert.equal(sent,2);assert.deepEqual(order,['start','look','after']);assert.equal(result.exitCode,0);
});
test('an image steer finishing preparation after end of turn is not submitted as a new turn',async()=>{
  let endFirst, release, receipt,sent=0,count=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const spawnImpl=mock((r,send)=>{
    if(r.method==='session/resume')return send({id:r.id,result:session});
    count++;endFirst=()=>{send({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'first done'}}}});
      send({id:r.id,result:{stopReason:'end_turn'}});};
  },vision);
  const main=await runAgyAcp({...opts,spawnImpl},e=>{if(e.type==='agy_acp_ready'){
    receipt=assert.rejects(steerAgyAcp(opts.workerId,'look',()=>sent++,async()=>{await gate;return picture;}),/插话未发送/);
    endFirst();setImmediate(release);
  }});
  await receipt;assert.equal(sent,0);assert.equal(count,1);assert.equal(main.output,'first done');
});
function mock(handle,capabilities={}){
  return (_command,args)=>{
    assert.deepEqual(args,['acp','--dangerously-skip-permissions']);
    const p=new EventEmitter();
    Object.assign(p,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){p.emit('close',0);}});
    const lines=createInterface({input:p.stdin});
    const send=row=>p.stdout.write(JSON.stringify({jsonrpc:'2.0',...row})+'\n');
    lines.on('line',line=>{
      const r=JSON.parse(line);
      if(r.method==='initialize')return send({id:r.id,result:{protocolVersion:1,agentCapabilities:capabilities}});
      handle(r,send,p);
    });
    p.once('close',()=>lines.close());
    return p;
  };
}
test('ACP resumes the existing ID, puts steer output in the parent and counts cached input once',async()=>{
  const requests=[],events=[];let first,steer;
  const spawnImpl=mock((r,send)=>{
    requests.push(r.method);
    if(r.method==='session/resume'){
      assert.equal(r.params.sessionId,sid);
      send({id:r.id,result:session});
    }else if(r.method==='session/prompt'){
      if(!first){first=r;return;}
      assert.equal(r.params.prompt[0].text,'new direction');
      send({id:first.id,result:{stopReason:'end_turn',usage:{inputTokens:20,outputTokens:4,cachedReadTokens:9,totalTokens:33}}});
      setImmediate(()=>{
        send({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'followed direction'}}}});
        send({id:r.id,result:{stopReason:'end_turn',usage:{inputTokens:10,outputTokens:1,cachedReadTokens:5,totalTokens:16}}});
      });
    }
  });
  const result=await runAgyAcp({...opts,spawnImpl},e=>{
    events.push(e.type);
    if(e.type==='agy_acp_ready'){
      assert.ok(canSteerAgyAcp(opts.workerId));
      steer=steerAgyAcp(opts.workerId,'new direction');
    }
  });
  assert.deepEqual(requests,['session/resume','session/prompt','session/prompt']);
  assert.equal(result.exitCode,0);
  assert.equal(result.output,'followed direction');
  assert.equal(result.totalTokens,49);
  assert.equal(result.cachedInputTokens,14);
  assert.equal(actualTalkDelivery({status:'done',turns:0,fullOutput:await steer}),'injected');
  assert.ok(events.includes('usage'));
  assert.ok(!canSteerAgyAcp(opts.workerId));
});
test('fallback is allowed before input only; native failure after input is never retried',async()=>{
  const rejected=await runAgyAcp({...opts,spawnImpl:mock((r,send)=>send({id:r.id,error:{message:'resume unavailable'}}))});
  assert.equal(rejected.safeToFallback,true);
  const broken=await runAgyAcp({...opts,spawnImpl:mock((r,send,p)=>{
    if(r.method==='session/resume')send({id:r.id,result:session});
    if(r.method==='session/prompt')p.emit('close',1);
  })});
  assert.equal(broken.safeToFallback,false);
  assert.equal(broken.stopReason,'error');
});

test('a second steer can join while the first steer is working after the initial prompt ends',async()=>{
  let first, sentOne, sentTwo, completeFirst, completeSecond, interrupt;
  const spawnImpl=mock((r,send)=>{
    if(r.method==='session/resume')return send({id:r.id,result:session});
    if(r.method!=='session/prompt')return;
    const text=r.params.prompt[0].text;
    if(text==='start'){first=r;return;}
    if(text==='one'){
      completeFirst=()=>send({id:r.id,result:{stopReason:'end_turn'}});
      send({id:first.id,result:{stopReason:'end_turn',usage:{inputTokens:2,outputTokens:0}}});
      return;
    }
    assert.equal(text,'two');
    completeSecond=()=>{
      send({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'both steers'}}}});
      send({id:r.id,result:{stopReason:'end_turn'}});
    };
  });
  const result=await runAgyAcp({...opts,spawnImpl,signal:AbortSignal.timeout(1000)},e=>{
    if(e.type==='agy_acp_ready')sentOne=steerAgyAcp(opts.workerId,'one');
    if(e.type==='usage'&&!interrupt){
      interrupt=setImmediate(()=>{
        assert.ok(canSteerAgyAcp(opts.workerId));
        sentTwo=steerAgyAcp(opts.workerId,'two');
        completeFirst();
        setImmediate(()=>completeSecond());
      });
    }
  });
  assert.equal(result.output,'both steers');
  assert.match(await sentOne,/Steer accepted/);
  assert.match(await sentTwo,/Steer accepted/);
});
