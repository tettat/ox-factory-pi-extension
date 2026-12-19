import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationRadius, conversationCount, layoutPeople } from '../web/people-layout.js';
import { buildPeopleTree } from '../web/people-tree.js';
test('area above minimum is proportional to log1p turns, unknown never fabricates a count',()=>{
 const r0=conversationRadius(0,100),r1=conversationRadius(10,100),r2=conversationRadius(100,100);
 assert.ok(r0<r1&&r1<r2);assert.ok(Math.abs((r1*r1-r0*r0)/(r2*r2-r0*r0)-Math.log1p(10)/Math.log1p(100))<1e-10);
 assert.equal(conversationRadius(undefined,100),19);assert.equal(conversationRadius(-1,100),19);assert.equal(conversationRadius(Infinity,100),19);
});
test('conversation count follows history public contract, not jobs or model tool turns',()=>{
 assert.deepEqual(conversationCount({total:10,active:[{},{}]}),{count:12,incomplete:false});
 assert.equal(conversationCount({total:NaN,active:[]}),null);assert.equal(conversationCount({total:5}),null);
 assert.equal(conversationCount({total:0,active:[]}).count,0);assert.equal(conversationCount({total:3,active:[],dataWarnings:['missing']} ).incomplete,true);
});
test('layout retains all members, actual parent edges, stable coordinates and isolated roots',()=>{
 const rows=[{name:'欧卡'},...Array.from({length:12},(_,i)=>({name:'卡'+i,manager:'欧卡'})),{name:'独立'}];
 const f=buildPeopleTree(rows),a=layoutPeople(f.roots),b=layoutPeople(f.roots);
 assert.deepEqual(a,b);assert.equal(a.nodes.length,14);assert.equal(a.edges.length,12);assert.equal(a.solo.count,1);
 assert.equal(new Set(a.nodes.map(n=>n.id)).size,a.nodes.length);
 for(const n of a.nodes){assert.ok(Number.isFinite(n.x)&&Number.isFinite(n.y));assert.ok(n.x>=0&&n.y>=0&&n.x<=a.width&&n.y<=a.height);}
 for(const e of a.edges)assert.equal(e.from,'欧卡');
 for(let i=0;i<a.nodes.length;i++)for(let j=i+1;j<a.nodes.length;j++)assert.ok(Math.hypot(a.nodes[i].x-a.nodes[j].x,a.nodes[i].y-a.nodes[j].y)>88,'maximum-size nodes must not overlap');
});
test('empty and singleton graphs are finite',()=>{for(const roots of [[],buildPeopleTree([{name:'一个人'}]).roots]){const l=layoutPeople(roots);assert.ok(l.width>0&&l.height>0);}});
