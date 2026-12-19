'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const {RunStore}=require('../src/flows/run-store.cjs');
test('history is indexed, stable across head inserts and ties between different templates',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());const store=new RunStore(db),a=randomUUID(),b=randomUUID(),pub=randomUUID(),ids=[];
  function add(templateId,seq,at){const id=randomUUID();store.create({id,templateId,publicationId:pub,seq,title:'fixture',state:'completed',createdAt:at,updatedAt:at,finishedAt:at});return id;}
  for(let i=1;i<=75;i++){ids.push(add(a,i,100),add(b,i,100));}
  const first=store.list({limit:9});assert.equal(first.items.length,9);assert.ok(first.nextCursor);
  const fresh=add(a,76,101);let page=first,seen=[];
  do{seen.push(...page.items.map(r=>r.id));if(!page.nextCursor)break;page=store.list({limit:9,cursor:page.nextCursor});}while(true);
  assert.equal(seen.length,150);assert.deepEqual(new Set(seen),new Set(ids));assert.ok(!seen.includes(fresh));
  const scoped=store.list({templateId:a,limit:1});assert.equal(scoped.items[0].id,fresh);
  assert.throws(()=>store.list({templateId:b,cursor:scoped.nextCursor}),e=>e.code==='flowInvalid');
  assert.throws(()=>store.list({cursor:'not a cursor'}),e=>e.code==='flowInvalid');
  assert.equal(store.list({templateId:a,limit:100}).nextCursor,null);assert.equal(store.list({templateId:randomUUID()}).items.length,0);
});
