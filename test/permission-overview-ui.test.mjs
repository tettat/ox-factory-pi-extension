import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { buildRouter } from '../web-server.mjs';
import { hasPermission, grantPermission, readPermissions } from '../comm.mjs';
import { upsertProject, resolveProject, setProjectMember } from '../projects.mjs';
import { setProjectOverview, resolveOverviewAsset } from '../project-overview.mjs';

test('local permission control validates identity, grants reciprocal rights, revokes only one exact record', async () => {
  const root=mkdtempSync(join(tmpdir(),'factory-permission-ui-')), dir=join(root,'.pi/workers');mkdirSync(dir,{recursive:true});
  const file=join(root,'main.jsonl'), previous=process.env.OX_FACTORY_MAIN_SESSION_FILE;
  writeFileSync(file,['Alice','Bob'].map(workerId=>JSON.stringify({type:'custom',customType:'ox-worker-hire',data:{workerId,backend:'codex',role:'programmer'}})).join('\n'));
  process.env.OX_FACTORY_MAIN_SESSION_FILE=file;
  const server=createServer(buildRouter({workersDir:dir}));
  try{
    await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
    const post=(body,origin=base)=>fetch(base+'/api/permissions',{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
    const body={operation:'grant',subject:'Alice',targets:['Bob'],actions:['message:send','work:assign'],reciprocal:true};
    const get=await(await fetch(base+'/api/permissions')).json();assert.equal(get.writable,true);assert.equal(get.employees.length,2);
    assert.equal((await post(body,'https://evil.example')).status,403);
    assert.equal((await post(body,null)).status,403);
    assert.equal((await post({...body,actions:['permission:manage']})).status,400);
    assert.equal((await post({...body,grantedBy:'秘书'})).status,400);
    assert.equal((await post({...body,targets:['missing']})).status,400);
    assert.equal((await post({...body,targets:['*']})).status,400);
    const granted=await(await post(body)).json();assert.equal(granted.grants.length,2);
    for(const [subject,target] of [['Alice','Bob'],['Bob','Alice']])for(const action of body.actions)assert.equal(hasPermission(dir,{subject,target,action}),true);
    await post(body);assert.equal(readPermissions(dir).grants.length,2,'repeated submit is idempotent');
    grantPermission(dir,{subject:'Alice',actions:['message:send'],targets:['*'],grantedBy:'用户'});
    const revoked=await post({operation:'revoke',grantId:granted.grants[0].id});assert.equal(revoked.status,200);
    assert.equal(hasPermission(dir,{subject:'Alice',action:'work:assign',target:'Bob'}),false);
    assert.equal(hasPermission(dir,{subject:'Bob',action:'work:assign',target:'Alice'}),true);
    assert.equal(hasPermission(dir,{subject:'Alice',action:'message:send',target:'Bob'}),true,'overlapping grant is preserved');
    const admin=grantPermission(dir,{subject:'Alice',actions:['*'],targets:['*']});
    assert.equal((await post({operation:'revoke',grantId:admin.id})).status,403);
  }finally{await new Promise(r=>server.close(r));if(previous===undefined)delete process.env.OX_FACTORY_MAIN_SESSION_FILE;else process.env.OX_FACTORY_MAIN_SESSION_FILE=previous;rmSync(root,{recursive:true,force:true});}
});

test('project HTML overview is owner-managed, isolated and cannot read outside published folder', async () => {
  const dir=mkdtempSync(join(tmpdir(),'factory-overview-'));
  const project=upsertProject(dir,{id:'demo',name:'Demo'});setProjectMember(dir,{project:'demo',worker:'Alice',relation:'owner'});
  const folder=join(dir,'project-overviews/demo');mkdirSync(folder,{recursive:true});writeFileSync(join(folder,'index.html'),'<h1>Demo progress</h1><script>document.body.dataset.test="ok"</script>');writeFileSync(join(folder,'style.css'),'body{color:teal}');
  assert.throws(()=>setProjectOverview(dir,{project:'demo',worker:'Bob',overview:{entry:'index.html'}}),/负责人/);
  setProjectOverview(dir,{project:'demo',worker:'Alice',overview:{entry:'index.html',height:600}});
  assert.equal(resolveProject(dir,'demo').overview.height,600);
  assert.throws(()=>setProjectOverview(dir,{project:'demo',worker:'Alice',overview:{entry:'../secret.html'}}),/相对/);
  const configured=resolveProject(dir,'demo');
  assert.throws(()=>resolveOverviewAsset(dir,configured,'../secret.html'),/非法/);
  assert.throws(()=>resolveOverviewAsset(dir,configured,'config.json'),/类型/);
  const outside=join(dir,'outside.html');writeFileSync(outside,'private');
  try{symlinkSync(outside,join(folder,'escape.html'));assert.throws(()=>resolveOverviewAsset(dir,configured,'escape.html'),/越界/);}catch(e){if(e.code!=='EPERM')throw e;}
  const server=createServer(buildRouter({workersDir:dir}));
  try{
    await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
    const state=await(await fetch(base+'/api/projects/demo/overview')).json();assert.equal(state.available,true);
    const html=await fetch(base+state.url);assert.equal(html.status,200);assert.match(html.headers.get('content-security-policy'),/sandbox allow-scripts/);assert.match(html.headers.get('content-security-policy'),/connect-src 'none'/);assert.equal(html.headers.get('cache-control'),'no-store');
    assert.equal((await fetch(base+'/api/project-overview/demo/style.css')).status,200);
    assert.equal((await fetch(base+'/api/project-overview/demo/config.json')).status,404);
    const detail=await(await fetch(base+'/api/projects/demo')).json();assert.equal(detail.ownerOverview.available,true);
    assert.equal((await fetch(base+'/api/projects/demo/overview',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.example'},body:'{"overview":null}'})).status,403);
    const clear=await fetch(base+'/api/projects/demo/overview',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:'{"overview":null}'});assert.equal(clear.status,200);assert.equal(resolveProject(dir,'demo').overview,null);
    assert.equal((await fetch(base+state.url)).status,404);
  }finally{await new Promise(r=>server.close(r));rmSync(dir,{recursive:true,force:true});}
});
