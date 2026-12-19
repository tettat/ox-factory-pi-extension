#!/usr/bin/env node
'use strict';
// Local employee entry point. This client never opens the shell's operator channel,
// connector channel, runs a shell command, starts the factory, or accepts a caller-provided pipe address.
const path=require('node:path'),fs=require('node:fs');
const src=fs.existsSync(path.join(__dirname,'src','service','channel.cjs'))?path.join(__dirname,'src'):path.join(__dirname,'..','src');
const {keyFor,address,connect}=require(path.join(src,'service','channel.cjs'));
async function watchCdp(c,tabId,rest,onSubscribed=()=>{}){
  let domains=[],events=['*'],duration=0,includeMirrorTelemetry=true;
  for(let i=0;i<rest.length;i++){
    const a=rest[i];
    if(a==='--domains'&&rest[i+1]){domains=rest[++i].split(',').map(s=>s.trim()).filter(Boolean);}
    else if(a==='--events'&&rest[i+1]){events=rest[++i].split(',').map(s=>s.trim()).filter(Boolean);}
    else if(a==='--duration'&&rest[i+1]){duration=Math.max(0,Number(rest[++i])||0);}
    else if(a==='--no-mirror-telemetry'){includeMirrorTelemetry=false;}
    else {console.error('Unknown watch flag: '+a);return 2;}
  }
  const sub=await c.call('tools.call',{name:'browser.cdp.subscribe',input:{id:tabId,domains,events,includeMirrorTelemetry}});
  onSubscribed(sub.subscriptionId);
  console.log(JSON.stringify({type:'subscribed',...sub}));
  await new Promise(resolve=>{
    let done=false;
    const finish=()=>{if(done)return;done=true;if(timer)clearTimeout(timer);process.removeListener('SIGINT',finish);process.removeListener('SIGTERM',finish);resolve();};
    const timer=duration>0?setTimeout(finish,duration):null;
    process.on('SIGINT',finish);process.on('SIGTERM',finish);
  });
  try{await c.call('tools.call',{name:'browser.cdp.unsubscribe',input:{id:tabId,subscriptionId:sub.subscriptionId}});}catch{}
  return 0;
}
async function main(){
  const [verb,name,flag,raw,...rest]=process.argv.slice(2);
  if(!process.env.APPDATA||process.platform!=='win32')throw Error('Windows only');
  const profile=path.join(process.env.APPDATA,'OxFactoryDesktopPreview'),key=keyFor(profile,require(path.join(src,'service','profile-key.cjs')),'agent',false);
  if(verb==='watch'&&typeof name==='string'&&name.startsWith('browser:')){
    let activeSubId=null;
    const c=await connect({file:address(profile,key),key,onChange:msg=>{
      if(msg?.type==='browser.cdp.event'&&msg.id===name&&(!activeSubId||msg.subscriptionId===activeSubId)){
        console.log(JSON.stringify(msg.event));
      }
    }});
    try{
      const args=[flag,raw,...rest].filter(v=>v!==undefined);
      return await watchCdp(c,name,args,id=>{activeSubId=id;});
    }finally{c.close();}
  }
  let q;
  if(verb==='list'&&name===undefined)q=['tools.list'];
  else if(verb==='page'&&flag===undefined&&['workbench','usage','plugins','settings','providers','flows','projects','connectors'].includes(name))
    q=['tools.call',{name:'ui.tab.open',input:{kind:name}}];
  else if(verb==='call'&&typeof name==='string'&&!rest.length&&(!flag||['--file','--json'].includes(flag))){
    let arg={};
    if(flag==='--file'){const st=fs.statSync(raw);if(!st.isFile()||st.size>180000)throw Error('input too large');arg=JSON.parse(fs.readFileSync(raw,'utf8').replace(/^\uFEFF/,''));}
    if(flag==='--json'){if(!raw||raw.length>180000)throw Error('invalid input');arg=JSON.parse(raw);}
    q=['tools.call',{name,input:arg}];
  }else {console.error('desktop-tools list | page workbench|usage|plugins|settings|providers|flows|projects|connectors | call TOOL [--file input.json | --json JSON] | watch browser:<uuid> [--domains D1,D2] [--events E1,E2] [--duration MS]');return 2;}
  const c=await connect({file:address(profile,key),key});
  try{console.log(JSON.stringify(await c.call(...q),null,2));}finally{c.close();}
}
main().then(code=>{process.exitCode=code||0;}).catch(e=>{
  const messages=require(path.join(src,'core','errors.cjs')).messages;
  console.error(Object.hasOwn(messages,e.code)?messages[e.code]:['ENOENT','ECONNREFUSED'].includes(e.code)?'未连接核心。请先打开新版牛马工厂桌面。':'调用失败，请检查工具名及输入。');process.exitCode=1;
});
