'use strict';
// Transport fragmentation for the trusted desktop window. Keep the pipe's frame
// bound; it is not the human message size. No temporary plaintext files, partial
// sends, prompt clipping, model calls on retry, or methods on the agent channel.
const {randomUUID}=require('node:crypto'),{fail,keys,uuid}=require('./errors.cjs');
const STEP=192*1024,BIG=768*1024,READ=new Set(['get','library.get','library.live']);
class LongChat{
  constructor(){this.transfers=new Map();}
  clear(){for(const v of this.transfers.values())clearTimeout(v.timer);this.transfers.clear();}
  drop(id){clearTimeout(this.transfers.get(id)?.timer);this.transfers.delete(id);}
  add(v){if(this.transfers.size>=8)fail('busy');const id=randomUUID(),timer=setTimeout(()=>this.drop(id),120000);timer.unref?.();
    this.transfers.set(id,{...v,timer});return id;}
  get(id,type){const v=this.transfers.get(id);if(!uuid(id)||v?.type!==type)fail('notFound');v.timer.refresh();return v;}
  async handle(cmd,i,run){
    if(cmd==='open'){keys(i,['name','input']);if(!['send','library.talk'].includes(i.name)||!i.input||Object.hasOwn(i.input,'text')||!uuid(i.input.operationId))fail('invalid');
      return {id:this.add({type:'in',name:i.name,input:i.input,at:0,chunks:[]})};}
    if(cmd==='append'){keys(i,['id','at','text']);const v=this.get(i.id,'in');
      if(i.at!==v.at||typeof i.text!=='string'||!i.text.length||i.text.length>STEP)fail('invalid');
      v.chunks.push(i.text);v.at+=i.text.length;return {at:v.at};}
    if(cmd==='finish'){keys(i,['id','length']);const v=this.get(i.id,'in');if(!v.at||v.at!==i.length)fail('invalid');
      this.drop(i.id);return run(v.name,{...v.input,text:v.chunks.join('')});}
    if(cmd==='cancel'){keys(i,['id']);this.drop(i.id);return true;}
    if(cmd==='read'){keys(i,['name','input']);if(!READ.has(i.name))fail('denied');
      const value=await run(i.name,i.input),rows=value.turns||value.messages||value.groups?.flatMap(g=>g.messages)||[];
      if(rows.reduce((n,r)=>n+(r.prompt?.length||0)+(r.answer?.length||0)+(r.text?.length||0),0)<BIG)return {value};
      const json=JSON.stringify(value);return {id:this.add({type:'out',json}),length:json.length};}
    if(cmd==='part'){keys(i,['id','at']);const v=this.get(i.id,'out');if(!Number.isSafeInteger(i.at)||i.at<0||i.at>=v.json.length)fail('invalid');
      const text=v.json.slice(i.at,i.at+STEP);return {text};}
    fail('unsupported');
  }
}
async function sendText(call,name,i){
  if(typeof i?.text!=='string'||i.text.length<BIG)return call(name,i);
  const {text,...input}=i,{id}=await call('chatText.open',{name,input});try{
    for(let at=0;at<text.length;at+=STEP){const piece=text.slice(at,at+STEP);const r=await call('chatText.append',{id,at,text:piece});if(r.at!==at+piece.length)fail('conflict');}
    return await call('chatText.finish',{id,length:text.length});
  }finally{await call('chatText.cancel',{id}).catch(()=>{});}
}
async function readText(call,name,input){
  let v;try{v=await call('chatText.read',{name,input});}catch(e){if(e?.code!=='unsupported')throw e;return call(name,input);}
  if(Object.hasOwn(v,'value'))return v.value;
  if(!uuid(v.id)||!Number.isSafeInteger(v.length)||v.length<=0)fail('invalid');
  const parts=[];try{
    for(let at=0;at<v.length;){const {text}=await call('chatText.part',{id:v.id,at});if(typeof text!=='string'||!text.length||text.length>STEP||at+text.length>v.length)fail('invalid');parts.push(text);at+=text.length;}
    return JSON.parse(parts.join(''));
  }finally{await call('chatText.cancel',{id:v.id}).catch(()=>{});}
}
module.exports={LongChat,sendText,readText,STEP,BIG};
