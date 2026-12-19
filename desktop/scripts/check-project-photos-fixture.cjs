'use strict';
// Exercise the installed preload/core/protocol, not a mock catalog. Only the
// native picker gesture is replaced with an in-memory, synthetic PNG selection.
async function verify(win,mode){
  return win.webContents.executeJavaScript('('+(async function(mode){
    const b=window.oxDesktop,q=id=>document.getElementById(id);
    const until=async(label,fn)=>{const end=Date.now()+10500;do{if(await fn())return;await new Promise(r=>setTimeout(r,55));}while(Date.now()<end);throw Error('project photos fixture: '+label);};
    const call=async(name,input={})=>{const r=await b.tools.call({name,input});if(!r.ok)throw Error('project photos fixture: '+name);return r.value;};
    const old=(await call('ui.state')).activeTabId;
    await call('ui.tab.open',{kind:'projects'});
    await until('project loaded',()=>!q('view-projects').hidden&&q('projects-add-photo-btn'));
    const current=async()=>(await call('projects.get',{id:'fixture-project'})).project.home;
    const input=q('projects-photo-input'),wall=()=>q('projects-photo-wall').querySelector('.proj-photo-card');
    if(mode==='create'){
      if((await current()).photos.length||!q('projects-photo-wall-wrap').hidden)throw Error('fixture home should be empty');
      const canvas=document.createElement('canvas');canvas.width=960;canvas.height=600;const ctx=canvas.getContext('2d');
      ctx.fillStyle='#226a8d';ctx.fillRect(0,0,960,600);ctx.fillStyle='#f4c24a';ctx.fillRect(180,120,240,150);
      const pick=new DataTransfer();pick.items.add(new File([await new Promise(ok=>canvas.toBlob(ok,'image/png'))],'fixture-photo.png',{type:'image/png'}));
      const open=input.click;try{input.click=()=>{};q('projects-add-photo-btn').click();}finally{input.click=open;}
      input.files=pick.files;input.dispatchEvent(new Event('change',{bubbles:true}));
      await until('wall thumbnail decoded',()=>wall()?.querySelector('img')?.naturalWidth===480);
      const thumb=wall().querySelector('img').src;if(!thumb.startsWith('oxdesk://app/project-photo/')||!thumb.endsWith('/thumb'))throw Error('expected private thumbnail route');
      const first=(await current()).photos[0];wall().focus();wall().dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
      await until('saved wall position',async()=>((await current()).photos[0].x>first.x));
      await until('cover action ready',()=>wall()?.querySelector('button[title="设为项目横幅"]')&&!q('projects-add-photo-btn')?.disabled);
      wall().querySelector('button[title="设为项目横幅"]').click();
      await until('full-size banner decoded',()=>document.querySelector('.proj-cover-img')?.naturalWidth===960&&!wall());
    }else{
      await until('saved full-size banner on reopen',()=>document.querySelector('.proj-cover-img')?.naturalWidth===960&&!wall());
      const h=await current();if(!h.coverId||h.photos.length!==1||h.coverId!==h.photos[0].id)throw Error('banner not persisted');
      const un=[...document.querySelectorAll('.proj-cover-act-btn')].find(x=>x.textContent.includes('撤下横幅'));
      if(!un)throw Error('missing uncover action');un.click();
      await until('returned to thumbnail on wall',()=>wall()?.querySelector('img')?.naturalWidth===480&&!document.querySelector('.proj-cover-img'));
    }
    if(old&&old!=='projects')await call('ui.tab.activate',{id:old});
    return true;
  }).toString()+')('+JSON.stringify(mode)+')');
}
module.exports={verify};
