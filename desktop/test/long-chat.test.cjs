'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID,createHash}=require('node:crypto');
const {LongChat,sendText,readText,STEP}=require('../src/core/long-chat.cjs'),{SessionStore}=require('../src/core/store.cjs');
test('one long human prompt, including Unicode across chunk boundaries, arrives exactly once and survives paged history transport',async t=>{
  const box=new LongChat(),store=new SessionStore(':memory:');t.after(()=>{box.clear();store.close();});
  const session=store.create({providerId:'codex'}),op=randomUUID();
  // Intentionally larger than one authenticated local pipe frame in UTF-8.
  const raw='中'.repeat(STEP-1)+'🙂\n'+'文档🙂\n'.repeat(2600000);
  const sig=s=>createHash('sha256').update(s).digest('hex');
  let writes=0,parts=0;
  const dispatch=async(n,i)=>{
    if(n.startsWith('chatText.')){
      assert(Buffer.byteLength(JSON.stringify(i))<2*1024*1024);
      if(n==='chatText.append')parts++;
      return box.handle(n.slice(9),i,dispatch);
    }
    if(n==='send'){const {fresh}=store.reserve(i);if(fresh)writes++;return {duplicate:!fresh};}
    return store.get(i);
  };
  const i={sessionId:session.id,text:raw,operationId:op};assert.equal((await sendText(dispatch,'send',i)).duplicate,false);
  assert(parts>1);const got=await readText(dispatch,'get',{id:session.id});assert.equal(sig(got.turns[0].prompt),sig(raw));assert.equal(writes,1);assert.equal(box.transfers.size,0);
});
test('interrupted long transfer never submits the prefix or duplicates it',async()=>{
 const box=new LongChat(),id=randomUUID(),i={sessionId:randomUUID(),operationId:id,text:'A'.repeat(980000)};let sends=0,chunk=0;
 const call=async(n,v)=>{if(n==='chatText.append'&&++chunk===2)throw Error('disconnected');if(n==='send'){sends++;return;}return box.handle(n.slice(9),v,call);};
 await assert.rejects(sendText(call,'send',i),/disconnected/);assert.equal(sends,0);assert.equal(box.transfers.size,0);
});
