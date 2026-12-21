import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('worker unread refresh uses a collection and handles an empty employee list', async()=>{
  const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const start=source.indexOf('async function refreshWorkerUnreadBadges()');
  const end=source.indexOf('// 路由调用计数器',start);
  assert.ok(start>0 && end>start);
  const summary={textContent:'old'};
  const list={querySelector:q=>q==='.workers__collapsed > summary'?summary:null,querySelectorAll:()=>[]};
  const context=vm.createContext({
    STATE:{currentPage:'workers'},
    api:async()=>({ok:true,data:{workers:[]}}),
    $:(selector,root)=>root?root.querySelector(selector):list,
    $$:(selector,root)=>Array.from(root.querySelectorAll(selector)),
    canReorderSnapshot:()=>false,
  });
  const helper=source.match(/function setTextIfChanged\(node, value\) \{[\s\S]*?\n  \}/);
  assert.ok(helper);
  vm.runInContext(helper[0]+'\n'+source.slice(start,end),context);
  await vm.runInContext('refreshWorkerUnreadBadges()',context);
  assert.equal(context.STATE.unreadRefreshInFlight,false);
  assert.equal(summary.textContent,'已折叠员工（0）');
});
