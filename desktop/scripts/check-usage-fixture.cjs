'use strict';
// Offline product test: seed only the disposable user's already-calculated numerical cache.
// No factory listener, conversation file, real token report, model, or production profile is used.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
function seed(tmp){
  if(path.dirname(tmp)!==path.resolve(os.tmpdir())||!/^ox-workbench-test-[A-Za-z0-9]+$/.test(path.basename(tmp)))throw Error('not a workbench test profile');
  const root=fs.realpathSync(path.join(tmp,'prior-test-factory','.pi','workers')),date=d=>[d.getFullYear(),d.getMonth()+1,d.getDate()].map((v,i)=>i?String(v).padStart(2,'0'):v).join('-');
  const now=new Date(),today=date(now),day=(n)=>date(new Date(now.getFullYear(),now.getMonth(),now.getDate()-n));
  const workers=Array.from({length:34},(_,n)=>({name:'验收样本 '+String(n+1).padStart(2,'0'),input:100000,output:20000,cached:80000,total:120000}));
  const totals={input:3400000,output:680000,cached:2720000,total:4080000};
  const db=new (require('node:sqlite').DatabaseSync)(path.join(tmp,'OxFactoryDesktopPreview','workspace-v1','desktop.sqlite'));
  try{const put=(kind,id,value)=>db.prepare('INSERT OR REPLACE INTO desktop_usage_cache VALUES(?,?,?)')
    .run(createHash('sha256').update(JSON.stringify([root,kind,id])).digest('hex'),Date.now(),JSON.stringify(value));
    put('report',today,{totals,workers});put('trend',[today,7],Array.from({length:7},(_,i)=>({date:day(6-i),...totals})));
  }finally{db.close();}
}
async function verify(win){
  return win.webContents.executeJavaScript("("+(async function(){
    const q=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms)),end=Date.now()+8000;
    async function until(f){while(!f()){if(Date.now()>end)throw Error('usage fixture timed out');await wait(25);}}
    const rows=()=>q('usage-workers-table')?.tBodies[0]?.rows?.length||0;
    await until(()=>rows()>0&&q('usage-trend-svg')?.querySelectorAll('[data-trend-date]').length===7&&q('usage-workers-svg')?.querySelectorAll('rect').length>1);
    const before=rows(),more=q('usage-workers-more-btn');
    if(!more||before>=34)throw Error('no first-page limit');more.click();await until(()=>rows()>before);
    if(q('usage-unit-group')?.querySelector('[data-usage-unit=raw]'))throw Error('obsolete unit toggle visible');
    await until(()=>q('usage-content').textContent.includes('4.08M'));
    const call=async(name,input={})=>(await window.oxDesktop.tools.call({name,input})).value;
    const numbers=await call('usage.read'),r=numbers.factory;
    if(numbers.unit!=='tokens'||r.totals.total!==4080000||r.totals.input+r.totals.output!==r.totals.total||r.trend.length!==7)throw Error('real product cache does not match raw fixture');
    const pg=await call('usage.workers',{limit:5});if(pg.count!==34||pg.items.length!==5||!pg.next)throw Error('real cursor unavailable');
    return true;
  }).toString()+")()");
}
module.exports={seed,verify};
