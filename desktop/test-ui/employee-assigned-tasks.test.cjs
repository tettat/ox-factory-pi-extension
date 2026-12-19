'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createDeskController, detectCapabilities } = require('../renderer/state.js');
const fmt = require('../renderer/format.js');

const ok = value => ({ ok: true, value });

function makeAssignedBridge({
  workers = [
    { id: 'emp-baola', title: '豹拉', providerId: 'codex', updatedAt: 1700000000000, humanUnreadCount: 0, lastUnreadAt: null },
    { id: 'emp-niulai', title: '牛来', providerId: 'agy', updatedAt: 1700000000000, humanUnreadCount: 0, lastUnreadAt: null }
  ],
  onAssignedTasks,
  onAssignedTaskDetail,
  onGet
} = {}) {
  const counts = { get: 0, assignedTasks: 0, assignedTaskDetail: 0, markRead: 0 };
  const bridge = {
    version: 1,
    providers: {
      list: async () => ok([{ id: 'codex', name: 'Codex', found: true, adapter: 'chat', ok: true }]),
      check: async () => ok({ ok: true })
    },
    sessions: {
      list: async () => ok({ items: [] }),
      get: async () => ok({ session: null, turns: [] }),
      create: async () => ok({ id: 's1' }),
      send: async () => ok({}),
      onChange: () => () => {}
    },
    library: {
      list: async () => ok({
        source: { connected: true, label: '本机工厂 · demo', sourceId: 'src-1' },
        items: workers,
        next: null
      }),
      status: async () => ok({ online: true, canSend: true, reason: '', receipts: [] }),
      get: async ({ id }) => {
        counts.get++;
        if (onGet) return onGet(id);
        const w = workers.find(x => x.id === id) || workers[0];
        return ok({
          session: w,
          watchJobs: [],
          messages: [{ id: 'chat-1:q', role: 'user', text: '普通聊天消息', time: 1700000001000, jobId: 'chat-1' }],
          nextBefore: null
        });
      },
      markRead: async () => {
        counts.markRead++;
        return ok({ applied: true });
      },
      assignedTasks: async ({ id, limit }) => {
        counts.assignedTasks++;
        return onAssignedTasks ? onAssignedTasks(id, limit) : ok({ items: [], hasActive: false });
      },
      assignedTaskDetail: async ({ id, jobId }) => {
        counts.assignedTaskDetail++;
        return onAssignedTaskDetail ? onAssignedTaskDetail(id, jobId) : ok({ task: null });
      }
    }
  };
  return { bridge, counts };
}

async function waitUntil(fn, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 20));
  }
  assert.fail('condition not satisfied within ' + timeoutMs + 'ms');
}

test('assignedTaskStatusMeta exposes distinct Chinese labels and busy states', () => {
  assert.equal(fmt.assignedTaskStatusMeta('queued').label, '排队中');
  assert.equal(fmt.assignedTaskStatusMeta('queued').busy, true);
  assert.equal(fmt.assignedTaskStatusMeta('running').label, '进行中');
  assert.equal(fmt.assignedTaskStatusMeta('running').busy, true);
  assert.equal(fmt.assignedTaskStatusMeta('done').label, '已完成');
  assert.equal(fmt.assignedTaskStatusMeta('done').busy, false);
  assert.equal(fmt.assignedTaskStatusMeta('failed').label, '失败');
  assert.equal(fmt.assignedTaskStatusMeta('interrupted').label, '已中断');
});

test('open employee view auto-discovers newly arrived assigned task without reloading chat, follows live detail, and stops on completion', async t => {
  let phase = 0; // 0: none -> 1: queued -> 2: running + live text -> 3: done
  const { bridge, counts } = makeAssignedBridge({
    onAssignedTasks: async id => {
      if (id !== 'emp-baola') return ok({ items: [], hasActive: false });
      if (phase === 0) return ok({ items: [], hasActive: false });
      const status = phase === 1 ? 'queued' : phase === 2 ? 'running' : 'done';
      return ok({
        hasActive: status === 'queued' || status === 'running',
        items: [{
          id: 'job-niulai-1',
          assignedBy: '牛来',
          title: '牛来派活',
          project: 'factory-task',
          status,
          active: status === 'queued' || status === 'running',
          createdAt: 1700000010000,
          updatedAt: 1700000010000 + phase * 1000,
          taskSummary: '排查客户端额度',
          hasOutput: phase === 3
        }]
      });
    },
    onAssignedTaskDetail: async (id, jobId) => {
      assert.equal(id, 'emp-baola');
      assert.equal(jobId, 'job-niulai-1');
      if (phase === 1) {
        return ok({
          task: {
            id: jobId, assignedBy: '牛来', title: '牛来派活', project: 'factory-task',
            status: 'queued', active: true, createdAt: 1700000010000, updatedAt: 1700000011000,
            taskSummary: '排查客户端额度', taskBody: '排查客户端额度',
            progressBlocks: [], finalOutput: '', error: ''
          }
        });
      }
      if (phase === 2) {
        return ok({
          task: {
            id: jobId, assignedBy: '牛来', title: '牛来派活', project: 'factory-task',
            status: 'running', active: true, createdAt: 1700000010000, updatedAt: 1700000012000,
            taskSummary: '排查客户端额度', taskBody: '排查客户端额度',
            progressBlocks: [{ id: jobId + ':public:0', seq: 0, text: '正在拉取公开状态…', time: 1700000012000 }],
            finalOutput: '', error: ''
          }
        });
      }
      return ok({
        task: {
          id: jobId, assignedBy: '牛来', title: '牛来派活', project: 'factory-task',
          status: 'done', active: false, createdAt: 1700000010000, updatedAt: 1700000013000,
          taskSummary: '排查客户端额度', taskBody: '排查客户端额度',
          progressBlocks: [], finalOutput: '额度正常，无异常。', error: ''
        }
      });
    }
  });

  assert.equal(detectCapabilities(bridge).libraryAssignedTasks, true);

  const ctrl = createDeskController({
    bridge,
    isVisible: () => true,
    assignedTasksPoll: {
      listFirstMs: 40,
      listActiveDelayMs: 40,
      listIdleDelayMs: 40,
      detailFirstMs: 40,
      detailDelayMs: 40
    }
  });
  t.after(() => ctrl.destroy());

  await ctrl.init();
  await ctrl.selectLibrarySession('emp-baola');

  assert.equal(ctrl.getSnapshot().activeLibraryAssignedTasks.items.length, 0);
  const getCountAfterOpen = counts.get;

  // A new assigned task arrives while 豹拉 page stays open
  phase = 1;
  await waitUntil(() => ctrl.getSnapshot().activeLibraryAssignedTasks.items.length === 1);
  assert.equal(ctrl.getSnapshot().activeLibraryAssignedTasks.items[0].status, 'queued');
  assert.equal(counts.get, getCountAfterOpen, 'auto-discovering assigned tasks must NOT trigger full chat reload (library.get)');
  assert.equal(ctrl.getSnapshot().libraryMessages.length, 1, 'chat messages stay untouched');

  // User clicks the entry to inspect public output
  await ctrl.openLibraryAssignedTask('job-niulai-1');
  assert.equal(ctrl.getSnapshot().activeAssignedTaskId, 'job-niulai-1');
  assert.equal(ctrl.getSnapshot().activeAssignedTaskDetail.task.status, 'queued');

  // Task moves to running with live public output
  phase = 2;
  await waitUntil(() => {
    const det = ctrl.getSnapshot().activeAssignedTaskDetail?.task;
    return det && det.status === 'running' && det.progressBlocks.length === 1;
  });
  assert.equal(ctrl.getSnapshot().activeAssignedTaskDetail.task.progressBlocks[0].text, '正在拉取公开状态…');

  // Task completes -> detail updates to final result and detail follower stops polling
  phase = 3;
  await waitUntil(() => ctrl.getSnapshot().activeAssignedTaskDetail?.task?.status === 'done');
  assert.equal(ctrl.getSnapshot().activeAssignedTaskDetail.task.finalOutput, '额度正常，无异常。');
  const detailCallsAfterDone = counts.assignedTaskDetail;
  await new Promise(r => setTimeout(r, 150));
  assert.equal(counts.assignedTaskDetail, detailCallsAfterDone, 'detail follower must stop once task finishes');

  // Switching to another employee closes drawer and does not leak 豹拉's tasks
  await ctrl.selectLibrarySession('emp-niulai');
  assert.equal(ctrl.getSnapshot().activeAssignedTaskId, '');
  assert.equal(ctrl.getSnapshot().activeLibraryAssignedTasks.items.length, 0);

  // Switching back to 豹拉 still shows the finished task
  await ctrl.selectLibrarySession('emp-baola');
  assert.equal(ctrl.getSnapshot().activeLibraryAssignedTasks.items.length, 1);
  assert.equal(ctrl.getSnapshot().activeLibraryAssignedTasks.items[0].status, 'done');
});
