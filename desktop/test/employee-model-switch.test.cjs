'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { SessionStore } = require('../src/core/store.cjs');
const { EmployeeBridge } = require('../src/core/employee-bridge.cjs');

test('EmployeeBridge.modelSwitchStatus and modelSwitch proxy /api/model-switch with same-origin header, validation, and direct-kernel guard', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-model-switch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const store = new SessionStore(':memory:');
  t.after(() => store.close());

  const emp = { id: 'a'.repeat(64), name: '测试员', providerId: 'agy' };
  const swId = randomUUID();
  let lastPost = null;
  let pending = null;
  const req = async (route, body, _ms, _mime, extraHeaders) => {
    if (route === '/api/health') {
      return { code: 200, value: { service: 'ox-factory-web-dashboard', features: { workerTalkRequests: true } } };
    }
    if (route === '/api/model-switch?worker=' + encodeURIComponent(emp.name)) {
      return {
        code: 200,
        value: { backend: 'agy', model: 'gemini-4-neon-high', thinking: 'high', codexBound: true, pending }
      };
    }
    if (route === '/api/model-switch?id=' + encodeURIComponent(swId)) {
      return { code: 200, value: pending || { id: swId, worker: emp.name, status: 'done', backend: 'agy', model: 'gemini-4-carbon-high', thinking: 'high' } };
    }
    if (route === '/api/model-switch' && body) {
      lastPost = { body, extraHeaders };
      assert.equal(extraHeaders?.Origin, 'http://127.0.0.1:8787', 'mutation must pass same-origin local Origin header');
      if (body.operation === 'cancel') {
        pending = null;
        return { code: 200, value: { id: body.id, worker: emp.name, status: 'cancelled' } };
      }
      pending = { id: swId, worker: emp.name, backend: body.backend, model: body.model, thinking: body.thinking, status: 'pending' };
      return { code: 202, value: pending };
    }
    return { code: 404, value: { error: 'not found' } };
  };

  const bridge = new EmployeeBridge(store, { listener: async () => dir, request: req });

  // 1. Query current model switch status
  const st = await bridge.modelSwitchStatus(dir, emp, { id: emp.id });
  assert.equal(st.supported, true);
  assert.equal(st.backend, 'agy');
  assert.equal(st.model, 'gemini-4-neon-high');
  assert.equal(st.codexBound, true);
  assert.equal(st.pending, null);

  // 2. Reject invalid backend / thinking / mismatched employee id
  await assert.rejects(() => bridge.modelSwitch(dir, emp, { id: emp.id, backend: 'pi', model: 'x', thinking: 'high' }), { code: 'invalid' });
  await assert.rejects(() => bridge.modelSwitch(dir, emp, { id: emp.id, backend: 'agy', model: 'gemini-4-carbon-high', thinking: 'turbo' }), { code: 'invalid' });
  await assert.rejects(() => bridge.modelSwitch(dir, emp, { id: 'b'.repeat(64), backend: 'agy', model: 'gemini-4-carbon-high', thinking: 'high' }), { code: 'invalid' });

  // 3. Request model switch
  const sw = await bridge.modelSwitch(dir, emp, { id: emp.id, backend: 'agy', model: 'gemini-4-carbon-high', thinking: 'high' });
  assert.equal(sw.ok, true);
  assert.equal(sw.record.status, 'pending');
  assert.equal(lastPost.body.worker, emp.name);

  // 4. Poll by switchId
  const polled = await bridge.modelSwitchStatus(dir, emp, { id: emp.id, switchId: swId });
  assert.equal(polled.ok, true);
  assert.equal(polled.record.id, swId);

  // 5. Cancel switch
  const cancelled = await bridge.modelSwitch(dir, emp, { id: emp.id, operation: 'cancel', switchId: swId });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.record.status, 'cancelled');

  // 6. Direct-kernel worker returns explicit unsupported notice without calling legacy web API
  const directBridge = new EmployeeBridge(store, {
    listener: async () => dir,
    request: async () => { throw new Error('must not call legacy server for direct worker'); },
    direct: { route: async () => ({ worker: emp.name, port: 49999, secret: 'a'.repeat(64) }) }
  });
  const directSt = await directBridge.modelSwitchStatus(dir, emp, { id: emp.id });
  assert.equal(directSt.supported, false);
  assert.equal(directSt.direct, true);
});
