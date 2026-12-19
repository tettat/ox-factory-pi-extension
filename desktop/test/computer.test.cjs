'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{Computer}=require('../src/workspace/computer.cjs');
test('This PC enumerates once, only when allowed, without opening a disk or a picker; select one fixed volume explicitly',async()=>{
  let n=0,opens=[];const files={mode:'ask',grant:async(p,options)=>{opens.push({p,options});return {rootId:'fixture',label:'F:'};}};
  const c=new Computer(files,async()=>{n++;return ['F:', 'C:', 'F:', '\\\\remote\\share','C:\\private','A:BAD'];});
  for(const mode of ['ask','declined']){files.mode=mode;assert.deepEqual(await c.list(),{mode,drives:[]});}assert.equal(n,0);
  files.mode='allowed';const [a,b]=await Promise.all([c.list(),c.list()]);assert.deepEqual(a,b);
  assert.deepEqual(a.drives.map(v=>v.id),['C:','F:']);assert.equal(n,1);assert.equal(opens.length,0);
  await c.open({id:'F:'});assert.equal(opens.length,1);assert.equal(opens[0].p,'F:\\');
  await assert.rejects(c.open({id:'Z:'}),{code:'denied'});await assert.rejects(c.open({id:'C:\\anything'}),{code:'invalid'});
  files.mode='declined';assert.deepEqual((await c.list()).drives,[]);await assert.rejects(c.open({id:'F:'}),{code:'denied'});
});
