'use strict';
// Exercise the same real renderer used by tab-strip clicks and link opens. Input and
// employees below are from workbench-check's isolated, two-process synthetic profile.
async function verify(win,sessionId){
  return win.webContents.executeJavaScript('('+(async function(id){
    const b=window.oxDesktop,q=s=>document.getElementById(s),pause=()=>new Promise(r=>setTimeout(r,40));
    const call=async(name,input={})=>{const x=await b.tools.call({name,input});if(!x.ok)throw Error('tabs: '+name+' '+x.error?.code);return x.value;};
    const until=async(f,label)=>{const t=Date.now()+10000;while(Date.now()<t){if(await f())return;await pause();}throw Error('tabs: '+label);};
    const state=()=>call('ui.state'),activate=id=>call('ui.tab.activate',{id}),open=kind=>call('ui.tab.open',{kind}),close=id=>call('ui.tab.close',{id});
    const active=id=>until(async()=>(await state()).activeTabId===id,'expected focus '+id);
    const employee=(await state()).activeTabId,ordinary='session:'+id;
    if(!employee.startsWith('library:'))throw Error('expected a fixture employee as the starting tab');
    for(const id of ['usage','settings','plugins'])if((await state()).tabs.some(t=>t.id===id))await close(id);
    await activate(ordinary);await open('plugins');await open('settings');await close('settings');await active('plugins');
    await close('plugins');await active(ordinary); // the intervening employee is adjacent but is not the opener
    await open('usage');await activate(employee);await activate('usage');await close('usage');await active(employee);
    await open('settings');await activate(ordinary);await close('settings');await active(ordinary); // background close
    q('nav-tab-sessions').click();
    const row=q('sessions-list').querySelector('button');if(!row)throw Error('no fixture session row');
    row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:80,clientY:160}));
    const menu=q('session-context-menu'),archive=menu.querySelector('[data-menu-action="archive"]');
    if(menu.hidden||!archive)throw Error('session archive context action missing');archive.click();
    await until(async()=>!(await b.sessions.list()).value.items.some(x=>x.id===id)&&!(await state()).tabs.some(x=>x.id===ordinary),'active row/tab removed without deleting history');
    const toggle=q('archived-toggle-btn');if(toggle.getAttribute('aria-expanded')!=='true')toggle.click();
    const restore=()=>q('archived-sessions-list').querySelector('[data-restore-session-id="'+id+'"]');
    await until(()=>{const button=restore();return button&&!button.disabled;},'archive contains a ready restore action for the original ID');restore().click();
    await until(async()=>(await b.sessions.list()).value.items.some(x=>x.id===id)&&!(await b.sessions.list({archived:true})).value.items.some(x=>x.id===id),'restore exact session');
    await call('ui.tab.open',{kind:'session',id});await activate(employee);
    q('nav-tab-library').click();await active(employee);
    return true;
  }).toString()+')('+JSON.stringify(sessionId)+')');
}
module.exports={verify};
