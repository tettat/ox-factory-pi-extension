'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto'),{DatabaseSync}=require('node:sqlite'),{PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
const {catalog,readLive,readCatalog,memoize}=require('../src/core/codex-models.cjs');
const {SessionStore}=require('../src/core/store.cjs'),{openRuntime}=require('../src/core/runtime.cjs'),{argsFor}=require('../src/core/codex.cjs');
const row={id:'codex',file:'fixture.exe',found:true,adapter:'chat'};
const raw=(m,def,levels=['low','high'])=>({model:m,displayName:m,isDefault:def,defaultReasoningEffort:'low',supportedReasoningEfforts:levels.map(reasoningEffort=>({reasoningEffort}))});
const fresh=()=>catalog([raw('listed',true),raw('other',false,['low'])],'live');
const tmp=t=>{const base=fs.realpathSync(os.tmpdir()),s=fs.mkdtempSync(path.join(base,'oxdesk-options-'));t.after(()=>{assert.equal(path.dirname(s),base);fs.rmSync(s,{recursive:true,force:true,maxRetries:5});});return s;};
const spin=async f=>{const end=Date.now()+2000;while(!f()){if(Date.now()>end)throw Error('test timed out');await new Promise(r=>setImmediate(r));}};
test('model picker queries only initialize/model-list over owned stdio; visible current-account models and exact depths only',async()=>{
  const calls=[],p=new EventEmitter();p.stdin=new PassThrough();p.stdout=new PassThrough();p.stderr=new PassThrough();p.kill=()=>true;
  p.stdin.on('data',s=>{const m=JSON.parse(s);calls.push(m);if(!m.id)return;const result=m.method==='initialize'?{}:m.params.cursor?
    {data:[raw('other',false,['low']),raw('-injected',false)],nextCursor:null}:
    {data:[raw('listed',true),{...raw('unavailable',false),hidden:true}],nextCursor:'page2'};
    setImmediate(()=>p.stdout.write(JSON.stringify({id:m.id,result})+'\n'));});
  const v=await readLive(row.file,'.',{}, {spawnImpl:(f,args,o)=>{assert.deepEqual(args,['app-server','--listen','stdio://']);assert.equal(o.shell,false);return p;}});
  assert.deepEqual(calls.map(x=>x.method),['initialize','initialized','model/list','model/list']);
  assert.equal(calls[2].params.includeHidden,false);assert.deepEqual(v,fresh());assert.equal(v.defaultModel,'listed');assert.equal(v.items[0].defaultEffort,'low');
  assert.deepEqual(v.items[1].effortLevels,['low']);assert.equal(v.allowCustom,true);
});
test('offline metadata is marked as cached; an empty live catalog must never resurrect hidden or old-account entries',async t=>{
  const home=tmp(t);fs.mkdirSync(path.join(home,'.codex'));
  fs.writeFileSync(path.join(home,'.codex','models_cache.json'),JSON.stringify({etag:'private',models:[
    {slug:'older',display_name:'Older',default_reasoning_level:'low',supported_reasoning_levels:[{effort:'low'},{effort:'bogus'}]},
    {slug:'hidden',visibility:'hide'},{slug:'--bad'}]}));
  const v=await readCatalog(row,'.',{},home,async()=>null);assert.equal(v.catalogSource,'cache');assert.deepEqual(v.items.map(x=>x.id),['older']);assert.equal(v.defaultModel,null);
  assert.deepEqual(v.effortLevels,['low']);assert(!JSON.stringify(v).includes('private'));
  assert.deepEqual((await readCatalog(row,'.',{},home,async()=>catalog([],'live'))).items,[]);
  let n=0,now=1;const get=memoize(async()=>{n++;return fresh();},()=>now);
  await Promise.all([get(row),get(row)]);await get(row);assert.equal(n,1);get.invalidate();await get(row);assert.equal(n,2);now+=61000;await get(row);assert.equal(n,3);
});
test('additive upgrade of a v3 profile preserves turns and native identity; disallow arbitrary argv and wrong providers',t=>{
  const root=tmp(t),file=path.join(root,'desktop.sqlite'),native=randomUUID();let s=new SessionStore(file);
  const a=s.create({providerId:'codex',title:'old',model:'unlisted'}),op=randomUUID();s.reserve({sessionId:a.id,text:'old',operationId:op});s.bind(a.id,native);s.finish(a.id,op,'record',null);s.close();
  const old=new DatabaseSync(file);old.exec('ALTER TABLE sessions DROP COLUMN effort');old.close();s=new SessionStore(file);
  try{
    assert.equal(s.db.prepare('PRAGMA user_version').get().user_version,3);assert.equal(s.get({id:a.id}).session.effort,null);
    assert.equal(s.configure({id:a.id,effort:'high'}).effort,'high');assert.equal(s.configure({id:a.id,model:'listed'}).effort,null);
    assert.equal(s.configure({id:a.id,effort:'low',model:null}).model,null);assert.equal(s.raw(a.id).native_id,native);assert.equal(s.get({id:a.id}).turns[0].answer,'record');
    for(const bad of [{id:a.id},{id:a.id,effort:'high -c injected=1'},{id:a.id,providerId:'pi'},{id:a.id,model:'--help'}])
      assert.throws(()=>s.configure(bad),{code:'invalid'});
    const pi=s.create({providerId:'pi'});assert.throws(()=>s.configure({id:pi.id,effort:null}),{code:'unsupported'});
    assert.throws(()=>s.create({providerId:'pi',effort:'high'}),{code:'invalid'});
    for(const nativeId of [null,native])for(const fullAccess of [false,true]){
      const args=argsFor(nativeId,'listed',[],{effort:'high',fullAccess}),i=args.indexOf('model_reasoning_effort="high"');
      assert(i>=1);assert.equal(args[i-1],'-c');assert.equal(args.includes('resume'),!!nativeId);assert(args.includes('--ignore-user-config'));
      assert(!argsFor(nativeId,null,[],{fullAccess}).some(x=>x.startsWith('model_reasoning_effort')));
    }
    assert.throws(()=>argsFor(null,null,[],{effort:{argv:'--x'}}),{code:'invalid'});
  }finally{s.close();}
});
test('changing options while running does not rewrite the active send or requeue it; reset uses advertised defaults on the exact thread',async t=>{
  const root=tmp(t),native=randomUUID(),used=[];let unblock;
  const opts={scan:async()=>[row],check:async()=>{},readModels:async()=>fresh(),
    run:async({nativeId,onBind,model,effort})=>{used.push({nativeId,model,effort});onBind(native);return new Promise(r=>{unblock=r;});}};
  const rt=openRuntime(root,opts);try{
    const s=rt.create({providerId:'codex',model:'listed',effort:'high',title:'no title helper'});
    const send=op=>rt.send({sessionId:s.id,operationId:op,text:'test'});const first=randomUUID();send(first);
    await spin(()=>used.length===1);rt.configureSession({id:s.id,model:null,effort:null});assert(send(first).duplicate);unblock('first');await spin(()=>rt.activeCount()===0);
    send(randomUUID());await spin(()=>used.length===2);unblock('next');await spin(()=>rt.activeCount()===0);
    assert.deepEqual(used,[{nativeId:null,model:'listed',effort:'high'},{nativeId:native,model:'listed',effort:'low'}]);
    assert.equal(rt.get({id:s.id}).turns.length,2);assert.equal(rt.get({id:s.id}).session.effort,null);
    const b=rt.create({providerId:'codex',model:'other',effort:'high'});rt.send({sessionId:b.id,operationId:randomUUID(),text:'bad depth'});
    await spin(()=>rt.activeCount()===0);assert.equal(rt.get({id:b.id}).turns[0].error.code,'codexEffortUnavailable');assert.equal(rt.store.raw(b.id).pending_binding,0);
    assert.equal(used.length,2);
  }finally{rt.close();}
});
