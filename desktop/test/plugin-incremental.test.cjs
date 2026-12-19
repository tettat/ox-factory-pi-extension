'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Plugins}=require('../src/tools/plugins.cjs'),{F}=require('../src/tools/registry.cjs');
test('repeated catalog reads reuse only unchanged parsed manifests; updates revalidate and immediately suspend changed privileges',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ox-plugin-memo-')),work=path.join(tmp,'workspace');fs.mkdirSync(work);
  const plugins=new Plugins(work,F,()=>{});t.after(()=>{plugins.close();fs.rmSync(tmp,{recursive:true,force:true});});
  const manifest={schemaVersion:1,id:'sample',name:'样例',capabilities:['ui.read'],commands:{view:[{tool:'ui.state',input:{}}]},contributes:{pages:[]}};
  plugins.propose({manifest});await plugins.enable('sample',async()=>{});
  const first=plugins.manifests.get('sample');for(let i=0;i<10;i++){assert(plugins.refresh(false).plugins[0].enabled);assert.strictEqual(plugins.manifests.get('sample'),first);}
  const file=path.join(plugins.dir,'sample','plugin.json');
  fs.writeFileSync(file,JSON.stringify({...manifest,commands:{view:[{tool:'window.state',input:{}}]}}));const updated=plugins.refresh(false).plugins[0];
  assert(!updated.enabled);assert(updated.needsApproval);assert.notStrictEqual(plugins.manifests.get('sample'),first);
  fs.unlinkSync(file);assert.deepEqual(plugins.refresh(false).plugins,[]);assert.equal(plugins.manifests.size,0);
});
