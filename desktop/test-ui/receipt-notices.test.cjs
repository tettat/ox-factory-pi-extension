'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {project} = require('../src/core/live-talk.cjs');
const {planLibraryReceipts: plan} = require('../renderer/format.js');
const {mergeSpeech} = require('../renderer/state.js');

const job = { id:'j-1', task:'same question', status:'failed', errorMessage:'worker stopped', summary:'worker stopped', deliveryMode:'steer', steerDelivery:'sent' };
const receipt = { operationId:'op-1', jobId: job.id, status:'failed', text:job.task };
const history = patch => project({...job, ...patch}).messages;
test('desktop and phone: one inline notice for a synthetic failure; dismiss only the notice', () => {
  for (const rs of [[], [receipt]]) {
    const rows = history();
    const {messages, floating} = plan(rows, rs);
    assert.deepEqual(floating, []);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].text, job.task);
    assert.equal(messages[0].receiptNotice.error, job.errorMessage);
    assert.deepEqual(plan(rows, rs, id => id === job.id).messages, [rows[0]]);
    assert.equal(rows.length, 2);
    assert.ok(!rows[0].receiptNotice);
  }
});
test('cancelled but confirmed steer and completed job beat stale receipts; a parent echo alone cannot', () => {
  const cancelled = {...receipt, status:'cancelled'};
  const confirmed = history({status:'aborted', steerDelivery:'confirmed', fullOutput:'Steer accepted for active AGY session xyz'});
  const echo = project({id:'p', status:'running'}, [{id:'p:1',type:'steer',queuedJobId:job.id,text:job.task}]);
  assert.equal(plan(echo.messages, [cancelled]).messages[0].receiptNotice.status, 'cancelled');
  for (const rows of [confirmed, mergeSpeech(confirmed,[echo]),mergeSpeech(echo.messages,[{messages:confirmed}]),
      history({status:'done',fullOutput:'answer'})]) {
    const {messages,floating} = plan(rows,[cancelled]);
    assert.equal(messages[0].text, job.task);
    assert.equal(messages[0].receiptNotice, undefined);
    assert.deepEqual(floating, []);
  }
});
test('real partial reply and the original prompt survive failure, dismissal and a matching text elsewhere', () => {
  const rows = history({fullOutput:job.summary});
  const {messages, floating} = plan(rows,[receipt,{...receipt,jobId:'j-2',operationId:'op-2'}]);
  assert.equal(messages[0].receiptNotice.status,'failed');
  assert.equal(messages[1].text, job.summary);
  assert.equal(floating.length,1);
  assert.equal(floating[0].jobId,'j-2');
  assert.deepEqual(plan(rows,[receipt],()=>true).messages,rows);
});
test('unknown is not failed. Do not discard status checks or queue actions; dismiss only terminal cards', () => {
  const pending = ['unknown','sending','accepted','processing'].map(status => ({operationId:status,status}));
  const other = {...receipt,operationId:'op-2',jobId:null};
  const rs = [...pending,other,receipt];
  assert.deepEqual(plan([],rs,k=>k===job.id).floating, [...pending,other]);
  assert.deepEqual(plan([],rs,()=>true).floating, pending);
});
test('failed receipt stays actionable without history, moves to matching prompt when history arrives', () => {
  const rows=history({summary:'',errorMessage:''});
  assert.deepEqual(plan([],[receipt]).floating,[receipt]);
  const after=plan(rows,[receipt]);
  assert.equal(after.floating.length,0);
  assert.equal(after.messages[0].receiptNotice.operationId, receipt.operationId);
  assert.equal(plan(rows,[receipt],()=>true).messages[0].receiptNotice,undefined);
});
