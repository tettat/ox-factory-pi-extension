'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {ProjectDirectory}=require('../src/core/project-directory.cjs');
const {connectorDirectory}=require('../src/core/connector-directory.cjs');
const {openBusiness}=require('../src/service/business.cjs');
const {clean}=require('../src/workspace/layout.cjs');
const {FrontBus}=require('../src/tools/front-bus.cjs');

async function fixture(t) {
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'ox-native-catalog-'));
  t.after(async()=>{assert.equal(path.dirname(base),path.resolve(os.tmpdir()));await fs.rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  const root=path.join(base,'.pi','workers');await fs.mkdir(path.join(root,'jobs'),{recursive:true});
  const lib={root,generation:1,async init(){}};
  const append=(file,...rows)=>fs.appendFile(path.join(root,file),rows.map(r=>typeof r==='string'?r:JSON.stringify(r)).join('\n')+'\n');
  return {base,root,lib,append,dir:new ProjectDirectory(lib)};
}
const ev=(id,type,payload)=>({projectId:id,updatedAt:'2026-09-01T00:00:00Z',type,...payload});
const project=(id,patch)=>ev(id,'project:upsert',{patch});

test('project ledger and Web domain agree; append updates both summary and detail without Web or jobs',async t=>{
  const {root,dir,append}=await fixture(t), original=await import('../../projects.mjs');
  const doc={type:'feishu',label:'设计',ref:'https://example.com/design'};
  await append('projects.jsonl','{bad',project('a',{name:'甲',aliases:['别名'],links:[doc],truth:doc}),
    ev('a','project:member:set',{member:{worker:'乙',relation:'lead',status:'active',note:'负责人'}}),
    ev('a','project:member:set',{member:{worker:'丙',relation:'developer',status:'active'}}),
    ev('a','project:member:set',{member:{worker:'丙',relation:'developer',status:'inactive'}}),
    ev('a','project:todo:set',{item:{id:'t',title:'验收',owner:'乙',status:'doing'}}),
    ev('a','project:progress:add',{progress:{id:'p',text:'已实现',owner:'乙'}}),project('b',{status:'archived'}));
  await append('responsibilities.jsonl',{type:'set',project:'别名',worker:'乙',relation:'lead',scope:'交付'},
    {type:'set',project:'a',worker:'丙',scope:'旧职责'},{type:'remove',project:'a',worker:'丙'});
  const canonical=original.listProjects(root);
  const [a,b]=await Promise.all([dir.list(),dir.list()]);
  assert.deepEqual(a.projects.map(p=>p.id),canonical.map(p=>p.id));assert.deepEqual(a,b);
  assert.equal(a.projects[0].memberCount,1);assert.equal(a.projects[0].openTodoCount,1);assert.equal(a.projects[0].documentCount,1);
  const {project:p}=await dir.get({id:'a'});assert.equal(p.name,canonical[0].name);
  assert.deepEqual(p.members.map(m=>m.worker),canonical[0].members.map(m=>m.worker));assert.equal(p.links[0].target,doc.ref);assert.equal(p.links[0].primary,true);
  assert.equal(p.progress[0].summary,canonical[0].progress[0].text);assert.equal(p.progress[0].worker,'乙');
  assert.deepEqual(p.responsibilities,[{worker:'乙',relation:'lead',scope:'交付'}]);assert.equal(p.todos[0].title,'验收');
  await append('projects.jsonl',ev('a','project:todo:set',{item:{id:'t',status:'done',title:'完成'}}));
  assert.equal((await dir.list()).projects[0].openTodoCount,0);assert.equal((await dir.get({id:'a'})).project.todos[0].title,'完成');
  await assert.rejects(dir.get({id:'b'}),{code:'projectNotFound'});await assert.rejects(dir.get({id:'../x'}),{code:'invalid'});
});
test('registered links open via existing workspace policy, not a renderer path or arbitrary URI',async t=>{
  const {base,dir,append}=await fixture(t);
  await fs.mkdir(path.join(base,'factory-extension','docs'),{recursive:true});await fs.mkdir(path.join(base,'docs'));
  await fs.writeFile(path.join(base,'factory-extension','docs','guide.md'),'guide');
  await fs.writeFile(path.join(base,'docs','host.md'),'host');
  const refs=['docs/guide.md','docs/host.md','docs/missing.md','javascript:alert(1)','https://user:pw@example.com',
    'http://127.0.0.1:8787/','../../../../outside.txt'];
  await append('projects.jsonl',project('a',{links:refs.map((ref,i)=>({label:String(i),type:'doc',ref}))}));
  const {project:p}=await dir.get({id:'a'});
  assert.deepEqual(p.links.map(x=>x.target),[path.join(base,'factory-extension','docs','guide.md'),path.join(base,'docs','host.md'),
    null,null,null,'http://127.0.0.1:8787/',null]);
  assert(p.links.every(link=>link.primary===false));assert(!JSON.stringify(p).includes('user:pw'));
});
test('missing source vs empty directory vs replaced source stay distinct; no stale project rows',async t=>{
  const {base,lib,dir,append}=await fixture(t);
  assert.deepEqual(await dir.list(),{projects:[]});
  await append('projects.jsonl',project('a',{name:'旧工厂'}));assert.equal((await dir.list()).projects.length,1);
  lib.root=path.join(base,'other');++lib.generation;await fs.mkdir(lib.root);
  assert.deepEqual(await dir.list(),{projects:[]});await assert.rejects(dir.get({id:'a'}),{code:'projectNotFound'});
  lib.root=null;await assert.rejects(dir.list(),{code:'factorySourceMissing'});
  await assert.rejects(dir.list({file:'projects.jsonl'}),{code:'invalid'});
});
test('connectors use only verified local GET, preserve public setup and actions, never pass through config',async()=>{
  const lib={root:'fixture',generation:1,async init(){}},calls=[];
  const pub={deviceId:'device-fixture',config:{secret:'not-for-ui'},connectors:[{
    id:'unit',name:'单元',state:'needs-setup',description:'本机',setup:'在本机配置',env:{secret:'not-for-ui'},
    actions:[{id:'inspect',label:'查看',description:'查看状态',params:{anything:true},launch:{path:'not-for-ui'}}]}]};
  const bridge={async verified(r){calls.push(r);return r===lib.root;},async request(...args){calls.push(args);return {code:200,value:pub};}};
  const projected=await connectorDirectory(lib,bridge);
  assert.deepEqual(calls,['fixture',['/api/connectors']]);
  assert.deepEqual(projected,{deviceId:'device-fixture',connectors:[{id:'unit',name:'单元',state:'needs-setup',description:'本机',setup:'在本机配置',actions:[{id:'inspect',label:'查看',description:'查看状态'}]}]});
  pub.connectors[0].setup='配置 SOME_TOKEN=fixture-only 或 Bearer fixture-only；https://test:fixture-only@example.com';
  assert(!JSON.stringify(await connectorDirectory(lib,bridge)).includes('fixture-only'));
  await assert.rejects(connectorDirectory(lib,bridge,{url:'http://example.com'}),{code:'invalid'});
  await assert.rejects(connectorDirectory(lib,{...bridge,verified:async()=>false,request:()=>assert.fail()}),{code:'connectorCatalogUnavailable'});
  await assert.rejects(connectorDirectory(lib,{...bridge,request:async()=>{++lib.generation;return {code:200,value:pub};}}),{code:'factorySourceChanged'});
  await assert.rejects(connectorDirectory(lib,{...bridge,request:async()=>({code:503})}),{code:'connectorCatalogUnavailable'});
});
test('connectors read the unified kernel for managed roots without depending on legacy web',async()=>{
  const lib={root:'fixture',generation:1,async init(){}},route={version:2},calls=[];
  const bridge={
    direct:{async route(root){assert.equal(root,'fixture');return route;},async request(r,...args){assert.equal(r,route);calls.push(args);return {code:200,value:{deviceId:'host',connectors:[]}};}},
    verified(){assert.fail('legacy lookup must not run');},
    request(){assert.fail('legacy fetch must not run');}
  };
  assert.deepEqual(await connectorDirectory(lib,bridge),{deviceId:'host',connectors:[]});
  assert.deepEqual(calls,[['/api/connectors']]);
  bridge.direct.request=async()=>({code:503});
  await assert.rejects(connectorDirectory(lib,bridge),{code:'connectorCatalogUnavailable'});
  bridge.direct.request=async()=>{++lib.generation;return {code:200,value:{connectors:[]}};};
  await assert.rejects(connectorDirectory(lib,bridge),{code:'factorySourceChanged'});
});
test('installed tool registry and restorable tabs expose the catalogs without a new unrestricted IPC endpoint',async t=>{
  const {base,root,append}=await fixture(t);
  await append('projects.jsonl',project('demo',{name:'样板'}));
  const host=openBusiness(path.join(base,'workspace'),{isolated:true,listener:async()=>root,
    request:async route=>({code:200,value:route==='/api/health'?{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}:
      route==='/api/connectors'?{deviceId:'device-test',connectors:[]}:assert.fail('unexpected request')})});
  try {
  const call=(name,input={})=>host.dispatch('tools.call',{name,input});
  await host.dispatch('library.choose',root);
  assert.deepEqual((await call('projects.list')).projects.map(p=>p.name),['样板']);
  assert.equal((await call('projects.get',{id:'demo'})).project.id,'demo');assert.deepEqual(await call('connectors.list'),{deviceId:'device-test',connectors:[]});
  const catalog=await host.dispatch('tools.list');assert(catalog.tools.some(t=>t.name==='projects.get'));
  assert(!catalog.tools.some(t=>t.name==='connectors.run'));
  const tabs=['projects','connectors'].map(kind=>({kind,id:kind,title:kind})),layout={v:1,tabs,activeTabId:'connectors'};
  assert.deepEqual(clean(layout).tabs,tabs);const bus=new FrontBus(()=>{});bus.publish({tabs,activeTabId:'projects'});assert.equal(bus.snapshot().tabs.length,2);
  } finally { host.close(); }
});
