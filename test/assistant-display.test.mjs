import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const context = vm.createContext({});
vm.runInContext(source.slice(source.indexOf('  function splitAssistantDisplay('), source.indexOf('  function apiCostText(')), context);
const split = text => JSON.parse(JSON.stringify(context.splitAssistantDisplay(text)));

test('separates orphan think closer and DSML without executing tool text', () => {
  assert.deepEqual(split('计划</think>好的\n<｜DSML｜tool_calls><｜DSML｜invoke name="bash">x</｜DSML｜invoke></｜DSML｜tool_calls>完成'), [
    {type:'thinking',text:'计划'}, {type:'text',text:'好的\n'},
    {type:'tool',text:'<｜DSML｜invoke name="bash">x</｜DSML｜invoke>'}, {type:'text',text:'完成'},
  ]);
});
test('does not classify ordinary prose or markers in code examples', () => {
  for (const text of ['首先我需要理解用户想要什么', '例子 `</think>` 正文', '```xml\n<think>例子</think>\n```']) {
    assert.deepEqual(split(text), [{type:'text',text}]);
  }
});
test('preserves streaming open blocks and ordinary answer', () => {
  assert.deepEqual(split('<think>还在思考'), [{type:'thinking',text:'还在思考'}]);
  assert.deepEqual(split('<think>计划</think>回答'), [{type:'thinking',text:'计划'}, {type:'text',text:'回答'}]);
  assert.deepEqual(split('回答<｜DSML｜tool_calls>未完成'), [{type:'text',text:'回答'}, {type:'tool',text:'未完成'}]);
});

let JSDOM;
try { ({JSDOM} = await import('jsdom')); }
catch { try { ({JSDOM} = await import('../../projects/oneboard/node_modules/jsdom/lib/api.js')); } catch {} }
test('renders answer outside collapsed reasoning and flags unexecuted tool syntax', {skip: !JSDOM}, () => {
  const dom = new JSDOM('<main></main>');
  const ctx = vm.createContext({document:dom.window.document, Node:dom.window.Node});
  vm.runInContext(source.slice(source.indexOf('  function el('), source.indexOf('  function loadingText(')), ctx);
  vm.runInContext("function mdNode(text){return el('div',{text})}", ctx);
  vm.runInContext(source.slice(source.indexOf('  function splitAssistantDisplay('), source.indexOf('  function apiCostText(')), ctx);
  const node = ctx.assistantResponseNode('计划</think>正文<｜DSML｜tool_calls><script>unsafe</script></｜DSML｜tool_calls>');
  assert.equal(node.querySelectorAll('details').length, 2);
  assert.ok([...node.querySelectorAll('details')].every(d => !d.open));
  assert.equal(node.children[1].textContent, '正文');
  assert.ok(node.textContent.includes('未作为工具执行'));
  assert.equal(node.querySelector('script'), null);
  dom.window.close();
});
