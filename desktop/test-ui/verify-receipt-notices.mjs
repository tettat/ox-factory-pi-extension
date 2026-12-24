import assert from 'node:assert/strict';
import { verifyEmployeePage } from './verify-employee-mark-unread.mjs';

// Isolated employee history (including one phone-origin error) and native sessions.
const mock = `
(() => {
 const b = window.oxDesktop;
 const ok = value => ({ok:true,value});
 const oldget=b.library.get;
 window.__sends=0;
 const q = (id,text)=>({jobId:id,id:id+':q',role:'user',time:100,text});
 const a = (id,text)=>({jobId:id,id:id+':a',role:'assistant',time:200,kind:'final',text});
 b.library.get=async p=>{const res=await oldget(p);res.value.messages=[
   q('from-phone','from phone'),{...a('from-phone','AGY 已停止'),noticeStatus:'failed'},
   q('pc','from PC'),a('pc','partial response'),
   {...q('ok','confirmed steer'),receiptOutcome:'delivered'}
 ];return res;};
 b.library.status=async()=>ok({online:true,canSend:true,receipts:[
   {operationId:'cancel-op',jobId:'ok',text:'confirmed steer',status:'cancelled'},
   {operationId:'fail-op',jobId:'pc',text:'from PC',status:'failed'},
   {operationId:'waiting',text:'wait for ACK',status:'unknown'},
   {operationId:'single',text:'unmatched message',status:'failed'}
 ]});
 b.library.talk=async()=>{window.__sends++;return ok({})};
 b.library.receipt=async()=>ok({status:'unknown'});
 const sess={id:'s1',title:'Detached',providerId:'codex',updatedAt:Date.now()};
 b.sessions.list=async()=>ok({items:[sess]});
 b.sessions.get=async()=>ok({session:sess,turns:[
  {seq:101,operationId:'s11',prompt:'session question',state:'failed',createdAt:Date.now(),error:{code:'cli',message:'failed message'}},
  {seq:102,operationId:'s12',prompt:'second question',state:'interrupted',createdAt:Date.now()},
  {seq:103,operationId:'s13',prompt:'third question',state:'completed',createdAt:Date.now(),answer:'good answer'}
 ]});
 b.sessions.send=async()=>{window.__sends++;return ok({})};
})();
`;

await verifyEmployeePage(mock, async (cdp, waitFor) => {
  const open = async (who) => {
    await waitFor(cdp, `() => document.querySelector('#library-list button[data-library-id="${who}"]')`, 'employee ready');
    await cdp.eval(`document.querySelector('#library-list button[data-library-id="${who}"]').click()`);
    await waitFor(cdp, `() => document.querySelector('#library-messages-list [data-msg-id="pc:q"]') && document.querySelector('#library-receipts-list [data-status="unknown"]')`, 'initial history');
  };
  const inspect = () => cdp.eval(`(() => {
     const list = document.querySelector('#library-messages-list');
     const tail = document.querySelector('#library-receipts-list');
     return [list.children.length,list.querySelectorAll('[data-action="dismiss-notice"]').length,
             tail.children.length,tail.querySelectorAll('[data-action="dismiss-notice"]').length,
             tail.querySelector('[data-status="unknown"] button')?.textContent,
             list.textContent.includes('partial response'),window.__sends];
  })()`);
  await open('emp-a');
  assert.deepEqual(await inspect(),[4,2,2,1,'检查状态',true,0]);
  const click = selector => cdp.eval('document.querySelector('+JSON.stringify(selector)+').click()');
  await click('#library-messages-list [data-msg-id="pc:q"] .receipt-exception-bar button');
  assert.equal(await cdp.eval("document.querySelector('#library-talk-input').value"),'from PC');
  await click('#library-messages-list [data-msg-id="pc:q"] [data-action="dismiss-notice"]');
  await click('#library-messages-list [data-msg-id="from-phone:q"] [data-action="dismiss-notice"]');
  await click('#library-receipts-list [data-action="dismiss-notice"]');
  assert.deepEqual(await inspect(),[4,0,1,0,'检查状态',true,0]);
  assert.equal(await cdp.eval("document.querySelector('#library-talk-input').value"),'from PC');
  await open('emp-b');
  assert.deepEqual(await inspect(),[4,2,2,1,'检查状态',true,0]);
  await open('emp-a');
  assert.deepEqual(await inspect(),[4,0,1,0,'检查状态',true,0]);
  await cdp.eval("location.hash='#session/s1'");
  await waitFor(cdp,`() => document.querySelectorAll('#turns-list [data-action="dismiss-notice"]').length===2`,'independent session notices');
  await click('#turns-list [data-seq="101"] [data-action="dismiss-notice"]');
  assert.equal(await cdp.eval("document.querySelectorAll('#turns-list .turn-user-bubble').length"),3);
  assert.equal(await cdp.eval("document.querySelectorAll('#turns-list [data-action=dismiss-notice]').length"),1);
  assert.equal(await cdp.eval('window.__sends'),0);
  await cdp.send('Page.reload',{ignoreCache:true});
  await new Promise(r=>setTimeout(r, 440));
  await waitFor(cdp,`() => document.querySelectorAll('#turns-list [data-action="dismiss-notice"]').length===1`,'persistent dismissal');
  assert.equal(await cdp.eval("document.querySelector('#turns-list').textContent.includes('good answer')"),true);
  await open('emp-a');
  assert.deepEqual(await inspect(),[4,0,1,0,'检查状态',true,0]);
  assert.equal(await cdp.eval("localStorage.getItem('oxdesk-dismissed-notices-v1').includes('from PC')"),false);
});
console.log('verify-receipt-notices: PASS (real Chromium + production CSP)');
