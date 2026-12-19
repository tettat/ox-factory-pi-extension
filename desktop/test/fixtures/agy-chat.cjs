'use strict';
// Local ACP process used only by tests. No network, credentials or shell execution.
const {createInterface}=require('node:readline'),{randomUUID}=require('node:crypto'),a=process.argv.slice(2);
if(!a.includes('--sandbox')||a.includes('--dangerously-skip-permissions')||a[a.indexOf('--mode')+1]!=='plan'||a.at(-1)!=='acp')process.exit(3);
const mode=a[0],say=v=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...v})+'\n');
let id,inputId;
const update=(sessionUpdate,text,sessionId=id)=>say({method:'session/update',params:{sessionId,update:{sessionUpdate,content:{type:'text',text}}}});
createInterface({input:process.stdin}).on('line',l=>{
  const m=JSON.parse(l),result=v=>say({id:m.id,result:v});
  if(m.method==='initialize')return result({protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}},promptCapabilities:{image:mode==='vision'}}});
  if(['session/new','session/resume'].includes(m.method)){
    if(m.params.mcpServers.length||m.params.cwd!==process.cwd())process.exit(4);
    id=mode==='wrong'&&m.params.sessionId?randomUUID():m.params.sessionId||randomUUID();
    return result({sessionId:id,modes:{currentModeId:'plan'},models:{currentModelId:'test-model',availableModels:[{modelId:'test-model'}]}});
  }
  if(m.method==='session/prompt'){
    if(mode==='vision'){
      const img=m.params.prompt.find(x=>x.type==='image');if(img?.mimeType!=='image/png'||Buffer.from(img.data,'base64').subarray(0,8).toString('hex')!=='89504e470d0a1a0a')return process.exit(2);
      update('agent_message_chunk','收到图片');return result({stopReason:'end_turn'});
    }
    inputId=m.id;update('agent_thought_chunk','HIDDEN');update('agent_message_chunk','OTHER',randomUUID());
    if(mode==='slow'){let count=0;const iv=setInterval(()=>{update('agent_message_chunk','A');if(++count===5){clearInterval(iv);result({stopReason:'end_turn'});}},55);return;}
    if(mode==='silent'){update('agent_message_chunk','已收到');return;}
    if(mode==='read-only'||mode==='allow'||mode==='deny'){
      update('agent_message_chunk','前文');
      const toolCall={toolCallId:'t1',kind:mode==='read-only'?'edit':'execute',rawInput:{command:'echo simulated'}};
      say({id:'permit',method:'session/request_permission',params:{sessionId:id,toolCall,options:[{kind:'allow_always',optionId:'never-pick-this'},{kind:'allow_once',optionId:'once'}]}});return;
    }
    update('agent_message_chunk','答复');return result({stopReason:'end_turn',usage:{inputTokens:9,outputTokens:2,cachedReadTokens:1}});
  }
  if(m.id==='permit'){
    const ok=m.result?.outcome?.outcome==='selected'&&m.result.outcome.optionId==='once';
    if(mode==='allow'&&!ok||mode!=='allow'&&m.result?.outcome?.outcome!=='cancelled')process.exit(5);
    if(ok)update('agent_message_chunk','已允许');
    return say({id:inputId,...(ok?{result:{stopReason:'end_turn'}}:{error:{code:-32000,message:'permission denied by user'}})});
  }
});
