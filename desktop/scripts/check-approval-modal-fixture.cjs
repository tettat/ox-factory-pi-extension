'use strict';
// Since 0.1.27 some one-time confirmations are an in-app dialog. Drive the real buttons in
// the test-owned window only. No remembered grant, operator profile, or production test hook.
async function observe(win,rules){
  const {app}=require('electron'),path=require('node:path');
  const url=new URL(win.webContents.getURL());
  if(app.isPackaged||!process.defaultApp||!/^ox-workbench-test-[a-z0-9]+$/i.test(path.basename(app.getPath('appData'))))throw Error('Expected isolated test profile');
  if(url.protocol!=='oxdesk:'||url.host!=='app'||url.pathname!=='/index.html'||url.search||url.username||url.password)throw Error('Expected fixture shell, not guest');
  const js=s=>win.webContents.executeJavaScript(s);
  await js('('+(function(rules){
    const q=id=>document.getElementById(id),seen=[],counts={};let error='';
    const off=window.oxDesktop.approvals.onRequest(req=>{
      if(req.type!=='request'){error='unexpected pre-approved request';return;}
      const rule=rules.find(r=>r.name===req.name&&(!r.label||r.label===req.label)&&r.match.some(s=>req.detail.includes(s)));
      if(!rule||seen.includes(req.requestId)||(counts[req.name]||0)>=rule.max){error='unexpected '+req.name;return;}
      seen.push(req.requestId);
      (async()=>{
        const end=Date.now()+2500;
        while(!q('approval-dialog')?.open&&Date.now()<end)await new Promise(r=>setTimeout(r,20));
        if(!q('approval-dialog')?.open||q('approval-dialog-title')?.textContent!==req.label||q('approval-remember-check')?.checked||!q('approval-dialog-detail')?.textContent.includes(rule.match.find(s=>req.detail.includes(s)))){error='confirmation did not match';return;}
        counts[req.name]=(counts[req.name]||0)+1;q('approval-allow-btn').click();
      })();
    });
    window.__oxFixtureConfirm={count:name=>{if(error)throw Error(error);return counts[name]||0;},off};
  }).toString()+')('+JSON.stringify(rules)+')');
  return {count:name=>js('window.__oxFixtureConfirm.count('+JSON.stringify(name)+')'),close:()=>js('window.__oxFixtureConfirm.off();delete window.__oxFixtureConfirm;')};
}
module.exports={observe};
