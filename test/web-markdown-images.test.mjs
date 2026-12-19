import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const escSource = source.slice(source.indexOf('  function esc('), source.indexOf('  // ---- 轻量级 markdown'));
const mdSource = source.slice(source.indexOf('  function md('), source.indexOf('  function mdNode('));
const context = vm.createContext({});
vm.runInContext(`${escSource}\n${mdSource}\nglobalThis.render = md;`, context);
test('markdown images render in detail with safe preview and original link', () => {
 const html = context.render('![截图](https://example.com/screen.png)');
 assert.match(html, /<img /);
 assert.match(html, /loading="lazy"/);
 assert.match(html, /referrerpolicy="no-referrer"/);
 assert.match(html, /alt="截图"/);
 assert.match(context.render('![图](/api/talk-attachments/abc/content)'), /<img /);
});
test('markdown images reject unsafe sources and escape attributes', () => {
 for (const url of ['javascript:alert', 'file:///etc/passwd', 'data:image/svg+xml,bad', '//evil.example/x', '/Users/me/x.png']) {
  assert.doesNotMatch(context.render(`![图](${url})`), /<img /);
 }
 assert.doesNotMatch(context.render('![\" onerror=\"bad](https://example.com/x.png)'), /alt="" onerror=/);
 assert.doesNotMatch(context.render('![图](https://example.com/x.png)', {compact:true}), /<img /);
});
test('code examples stay literal and ordinary links still work', () => {
 assert.doesNotMatch(context.render('`![图](https://example.com/x.png)`'), /<img /);
 assert.doesNotMatch(context.render('```\n![图](https://example.com/x.png)\n```'), /<img /);
 assert.match(context.render('[链接](https://example.com)'), /<a href=/);
});

test('nested inline code inside bold retains file names and columns without placeholder IDs', () => {
 const input = '**有监督标签，在 `y.reduced.parquet` 的 `target` 列里。**';
 for (const options of [{}, {compact:true,max:1000}]) {
  const html=context.render(input,options);
  assert.match(html, /<strong>有监督标签，在 <code>y\.reduced\.parquet<\/code> 的 <code>target<\/code> 列里。<\/strong>/);
  assert.doesNotMatch(html, /\u0001\d+\u0001/);
 }
});

test('nested placeholders restore in headings, lists, quotes, links and table cells', () => {
 const inputs = [
  '# **`column_name`**', '- **`column_name`**', '> **`column_name`**',
  '*`column_name`*', '__`column_name`__', '[`column_name`](https://example.com)',
  '| 字段 |\n|---|\n| **`column_name`<br>说明** |'
 ];
 for(const input of inputs){
  const html=context.render(input);
  assert.match(html, /<code>column_name<\/code>/);
  assert.doesNotMatch(html, /\u0001\d+\u0001/);
 }
 assert.match(context.render('**a<br>b**'), /<strong>a<br>b<\/strong>/);
 assert.match(context.render('**`<img src=x onerror=bad>`**'), /<strong><code>&lt;img/);
 assert.doesNotMatch(context.render('**`<img src=x onerror=bad>`**'), /<img/);
});
