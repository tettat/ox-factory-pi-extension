import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyJournalPoll } from '../empty-journal-poll.mjs';

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'ox-poll-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'queue.jsonl');
  let time=100,calls=0;
  const poll=emptyJournalPoll(file,()=>time);
  return {file,poll,read:()=>{calls++;return [];},count:()=>calls,advance:n=>{time+=n;}};
}
test('only stable quiet scans are reusable; append, replacement and deadline force a read',t=>{
  const {file,poll,read,count,advance}=fixture(t);
  poll(read);poll(read);assert.equal(count(),1);
  writeFileSync(file,'1');poll(read);assert.equal(count(),2);
  for(let i=0;i<100;i++)poll(read);
  assert.equal(count(),2);
  appendFileSync(file,'2');poll(read);assert.equal(count(),3);
  writeFileSync(file+'.tmp','33');renameSync(file+'.tmp',file);poll(read);assert.equal(count(),4);
  advance(30000);poll(read);assert.equal(count(),5);
  advance(-1);poll(read);assert.equal(count(),6);
});
test('pending work, timeout recovery, failed reads and concurrent appends never establish a quiet queue',t=>{
  const {file,poll,read,count}=fixture(t);
  assert.throws(()=>poll(()=>{throw Error('fixture');}));
  assert.deepEqual(poll(()=>['pending']),['pending']);
  poll(read,()=>false);poll(read,()=>false);
  poll(()=>{appendFileSync(file,'new');return [];});
  poll(read);assert.equal(count(),3);
});
