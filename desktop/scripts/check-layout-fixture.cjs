'use strict';
// Exercise the actual preload + renderer + OS layout persistence. Synthetic profile and drafts only.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
async function check(win,tmp,mode){
  const marker=path.join(tmp,'synthetic-window-tabs.json'),expected=mode==='reopen'?JSON.parse(fs.readFileSync(marker)):null;
  const got=await win.webContents.executeJavaScript('('+(async function(mode,expected){
    const b=window.oxDesktop,q=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));
    const call=async(name,input={})=>{const r=await b.tools.call({name,input});if(!r.ok)throw Error('layout fixture: '+name);return r.value;};
    const until=async fn=>{const end=Date.now()+9500;do{const v=await fn();if(v)return v;await wait(40);}while(Date.now()<end);throw Error('layout fixture timeout: '+mode);};
    await until(()=>Boolean(window.oxDesktop?.workspace?.restoreLayout));
    const sess=(await b.sessions.list()).value.items[0].id,lib=(await b.library.list()).value.items[0].id;
    const state=async()=>{const v=await call('ui.state');return {active:v.activeTabId,order:v.tabs.map(t=>t.id)};};
    const A='fixture unsent session text',B='未发送合成草稿';
    const write=(id,val)=>{const el=q(id);el.value=val;el.dispatchEvent(new Event('input',{bubbles:true}));};
    if(mode==='create'){
      // Actual shipped renderer → authenticated core → selected synthetic factory.
      // Its document URL is intercepted by the test guest partition; no outside site is contacted.
      await call('ui.tab.open',{kind:'projects'});
      await until(()=>!q('view-projects').hidden&&q('projects-detail-sections').querySelector('.proj-link-openable')?.textContent.includes('合成项目文档'));
      q('projects-detail-sections').querySelector('.proj-link-openable').click();
      await until(async()=>(await state()).active.startsWith('browser:'));
      await call('ui.tab.open',{kind:'connectors'});
      // The test source is deliberately NOT the running factory. Never show the real device's directory here.
      await until(()=>!q('view-connectors').hidden&&!q('connectors-error').hidden);
      for(const id of (await state()).order.filter(id=>id.startsWith('browser:')))await call('ui.tab.close',{id});
      await call('ui.tab.open',{kind:'session',id:sess});write('composer-input',A);
      await call('ui.tab.open',{kind:'settings'});
      await call('ui.tab.open',{kind:'library',id:lib});write('library-talk-input',B);
      await call('ui.tab.activate',{id:'session:'+sess});await until(()=>q('composer-input').value===A);
      await call('ui.tab.activate',{id:'library:'+lib});await until(()=>q('library-talk-input').value===B);
      return until(async()=>{const v=await state();return v.active==='library:'+lib&&v.order.includes('settings')?v:null;});
    }
    // No tool opens a tab until we have proved that the saved tabs and selection came back by themselves.
    const observed=await until(async()=>{const v=await state();return v.active===expected.active&&JSON.stringify(v.order)===JSON.stringify(expected.order)?v:null;});
    await until(()=>q('library-talk-input').value===B);
    const header=await b.sessions.get({id:sess});if(!header.ok||header.value.turns?.length)throw Error('draft unexpectedly dispatched');
    await call('ui.tab.close',{id:'library:'+lib});await until(async()=>(await state()).active==='session:'+sess);
    await call('ui.tab.activate',{id:'session:'+sess});await until(()=>q('composer-input').value===A);
    await call('ui.tab.open',{kind:'workbench'});
    return observed;
  }).toString()+')('+JSON.stringify(mode)+','+JSON.stringify(expected)+')');
  if(expected)assert.deepEqual(got,expected);else fs.writeFileSync(marker,JSON.stringify(got),{flag:'wx'});
}
module.exports={check};
