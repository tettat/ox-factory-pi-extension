'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {findFactoryRoot,cleanReport,createRecovery}=require('../src/service/recovery.cjs');
test('recovery discovers the host by the launcher location, not a history folder',()=>{
  const root=path.resolve('fixture-host'),app=path.join(root,'output','candidate','win-unpacked');
  assert.equal(findFactoryRoot(app,{hint:'',valid:dir=>dir===root}),root);
  assert.equal(findFactoryRoot(app,{hint:'../other',valid:()=>false}),null);
});
test('only known component results are surfaced; tools and credentials are not rendered',()=>{
  assert.deepEqual(cleanReport({components:{web:'port-conflict',pi:'online',codex:'secret',key:'secret',netlify:'disabled'}}),
    {busy:false,components:{web:'port-conflict',pi:'online',codex:'failed',supervisor:'failed',netlify:'disabled'}});
  assert.deepEqual(cleanReport({busy:true,components:{secret:'x'}}),{busy:true,components:{}});
});
test('factory recovery does not depend on a running desktop core and coalesces re-clicks',async()=>{
  let launches=0,starts=0,done;
  const recover=createRecovery({enabled:true,appDir:'known',script:'fixed',
    manager:{start:async()=>{starts++;throw Error('desktop offline');}},
    rootOf:app=>{assert.equal(app,'known');return 'fixed-root';},
    run:(root,script)=>{assert.equal(root,'fixed-root');assert.equal(script,'fixed');launches++;return new Promise(r=>done=r);}});
  const x=recover(),y=recover();assert.equal(x,y);
  done({busy:false,components:{web:'started',pi:'online'}});
  assert.deepEqual(await x,{busy:false,components:{web:'started',pi:'online',core:'failed'}});
  assert.equal(launches,1);assert.equal(starts,1);
});
