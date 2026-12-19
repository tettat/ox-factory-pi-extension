import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPeopleTree, filterPeopleTree } from '../web/people-tree.js';
const worker = (name, manager, extra = {}) => ({ name, manager, ...extra });
test('organization uses explicit managers, preserves unassigned people and excludes fired', () => {
 const f=buildPeopleTree([worker('欧卡'),worker('黄卡','欧卡'),worker('红卡','欧卡'),worker('牛来'),worker('离职',null,{status:'fired'})]);
 assert.equal(f.total,4);assert.equal(f.teams,1);assert.equal(f.roots.length,2);assert.equal(f.roots[0].id,'欧卡');assert.equal(f.roots[0].children.length,2);
});
test('search preserves ancestors and can search model or project',()=>{
 const f=buildPeopleTree([worker('欧卡'),worker('黄卡','欧卡',{model:'gpt-6.1-sol',responsibility:'OpenCut PC'})]);
 assert.equal(filterPeopleTree(f.roots,'黄卡')[0].children[0].id,'黄卡');assert.equal(filterPeopleTree(f.roots,'OpenCut').length,1);assert.equal(filterPeopleTree(f.roots,'unknown').length,0);
});
test('broken manager and cycles stay visible without recursion loops',()=>{
 const f=buildPeopleTree([worker('A','B'),worker('B','A'),worker('C','missing')]);let seen=[];const walk=n=>{seen.push(n.id);n.children.forEach(walk);};f.roots.forEach(walk);assert.deepEqual(seen.sort(),['A','B','C']);assert.ok(f.roots.some(n=>n.issue));
});
test('remote names never attach to local managers; projection does not mutate input',()=>{
 const rows=[worker('欧卡'),worker('remote:黄卡','欧卡',{remote:true})],copy=structuredClone(rows),f=buildPeopleTree(rows);assert.equal(f.roots.length,2);assert.equal(f.remote,1);assert.deepEqual(rows,copy);
});
