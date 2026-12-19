'use strict';
// Deterministic vendor protocol fixture, never included in the packaged app.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const args=process.argv.slice(2),value=k=>args[args.indexOf(k)+1],say=o=>process.stdout.write(JSON.stringify(o)+'\n');
if(args.includes('acp')){
  let id;require('node:readline').createInterface({input:process.stdin}).on('line',s=>{
    const {method,params,id:n,result}=JSON.parse(s),reply=v=>say({jsonrpc:'2.0',id:n,result:v});
    const note=(k,text)=>say({jsonrpc:'2.0',method:'session/update',params:{sessionId:id,update:{sessionUpdate:k,content:{type:'text',text}}}});
    if(!method){if(n===987&&result?.outcome?.outcome!=='cancelled')process.exit(2);return;}
    if(method==='initialize')return reply({protocolVersion:1,agentCapabilities:{loadSession:true}});
    if(method==='session/new'||method==='session/load'){id=params.sessionId||'kimi_'+randomUUID();if(method==='session/load')note('agent_message_chunk','PAST');return reply({sessionId:id});}
    if(method==='session/prompt'){say({jsonrpc:'2.0',id:987,method:'session/request_permission',params:{sessionId:id}});
      note('agent_thought_chunk','HIDDEN');note('agent_message_chunk','ANSWER:'+params.prompt[0].text);return reply({stopReason:'end_turn'});}
  });
}else{
  let input='';const go=()=>{
    let id,body=input;
    if(args.includes('--tools')){
      id=value(args.includes('--resume')?'--resume':'--session-id');say({type:'system',subtype:'init',session_id:id});
      say({type:'result',subtype:'success',session_id:id,result:'ANSWER:'+body});
    }else if(args.includes('--session-dir')){
      const dir=value('--session-dir');
      if(args.includes('--session'))id=JSON.parse(fs.readFileSync(value('--session'),'utf8')).id;
      else{id=value('--session-id');fs.writeFileSync(path.join(dir,'date_'+id+'.jsonl'),JSON.stringify({type:'session',id})+'\n');}
      say({type:'session',id});say({type:'message_end',message:{role:'assistant',content:[{type:'thinking',text:'HIDDEN'},{type:'text',text:'ANSWER:'+body}]}});say({type:'agent_end'});
    }else if(args.includes('--print-timeout')){
      id=args.includes('--conversation')?value('--conversation'):randomUUID();body=JSON.parse(input).message.content;
      say({event:'init',conversation_id:id});say({event:'result',result:{status:'SUCCESS',conversation_id:id,response:'ANSWER:'+body}});
    }else if(args.includes('--disallowed-tools')){
      id=args.includes('--resume')?value('--resume'):'sess_'+randomUUID();say({type:'session.created',sessionId:id});
      say({type:'result',sessionId:id,response:'ANSWER:'+value('-p')});
    }else process.exitCode=2;
  };
  if(args.includes('--disallowed-tools'))go();else{process.stdin.on('data',b=>input+=b);process.stdin.on('end',go);}
}
