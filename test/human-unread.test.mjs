import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRouter } from '../web-server.mjs';
import { createJob, appendJobEvent, updateJob } from '../jobs.mjs';
import { sendAuthorizedMessage, listMessages } from '../comm.mjs';

test('human unread excludes staff mail/broadcast and viewing UI does not read employee inbox', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'human-unread-'));
  const server = createServer(buildRouter({ workersDir: dir }));
  try {
    const job = createJob(dir, { worker: 'Reader', kind: 'talk', project: 'talk', task: 'Read paper' });
    // An unrelated damaged historical job must not block acknowledging this worker.
    writeFileSync(join(dir,'jobs','unrelated-damaged.json'),'');
    const direct = sendAuthorizedMessage(dir, { from: '秘书', to: 'Reader', content: 'Internal mail' });
    const broadcast = sendAuthorizedMessage(dir, { from: '秘书', to: '*', content: 'Staff announcement' });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const workers = async () => (await (await fetch(base + '/api/workers')).json()).workers;
    let w = (await workers()).find(w => w.name === 'Reader');
    assert.equal(w.unreadCount, 0); assert.equal(w.unreadMessages, 0);
    appendJobEvent(job, { type: 'text', text: 'A reply addressed to the user' });
    w = (await workers()).find(w => w.name === 'Reader');
    assert.equal(w.unreadCount, 1); assert.equal(w.unreadJobUpdates, 1);
    const detail = await (await fetch(base + '/api/workers/Reader')).json();
    assert.equal(detail.unreadCount, 1); assert.equal(detail.unreadMessages, 0);
    assert.deepEqual(detail.inbox, []); assert.deepEqual(detail.unreadMessageIds, []);
    const marked = await (await fetch(base + '/api/workers/Reader/read', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    assert.equal(marked.messages.count, 0);
    w = (await workers()).find(w => w.name === 'Reader'); assert.equal(w.unreadCount, 0);
    const pending = listMessages(dir, { worker: 'Reader', unreadOnly: true });
    assert.deepEqual(new Set(pending.map(m => m.id)), new Set([direct.id, broadcast.id]));
    appendJobEvent(job, { type: 'text', text: 'Another actual reply' });
    updateJob(job, { status: 'running' });
    w = (await workers()).find(w => w.name === 'Reader'); assert.equal(w.unreadCount, 1);
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
