import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareComputerDraft,smokeTask} from '../connector-codex-computer.mjs';

test('the official deep link is a composer draft, not auto-execution', () => {
  const draft = prepareComputerDraft(smokeTask);
  const url = new URL(draft.url);
  assert.equal(url.protocol, 'codex:');
  assert.equal(url.hostname, 'new');
  assert.equal(url.searchParams.get('prompt'), draft.prompt);
  assert.deepEqual([...url.searchParams.keys()], ['prompt']);
  assert.match(draft.prompt, /plugin:\/\/computer-use@openai-bundled/);
  assert.equal(draft.state, 'awaiting-desktop-user');
});

test('untrusted text stays inside one parameter and malformed text is rejected', () => {
  const task = '看测试窗口 &path=C:\\Other#fragment\n只读';
  const url = new URL(prepareComputerDraft(task).url);
  assert.equal(url.searchParams.has('path'), false);
  assert.equal(url.hash, '');
  assert.ok(url.searchParams.get('prompt').endsWith(task));
  for (const bad of ['', ' ', 'a'.repeat(1001), 'bad\0text', null]) assert.throws(() => prepareComputerDraft(bad));
});
