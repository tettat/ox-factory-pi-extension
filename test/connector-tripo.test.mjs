import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatch, parseJobSpec } from '../connector-tripo.mjs';

function makeTempCfg() {
  const root = mkdtempSync(join(tmpdir(), 'tripo-test-'));
  const jobsDir = join(root, 'jobs');
  const outputsDir = join(root, 'outputs');
  mkdirSync(jobsDir, { recursive: true });
  mkdirSync(outputsDir, { recursive: true });
  return {
    root,
    cfg: {
      apiKey: 'tsk_test_only_not_real_12345',
      baseUrl: 'https://api.tripo3d.ai/v2/openapi',
      jobsDir,
      outputsDir,
    },
  };
}

test('balance returns parsed credit counts without leaking apiKey', async () => {
  const { root, cfg } = makeTempCfg();
  try {
    const res = await dispatch('balance', [], cfg, async (url, opts) => {
      assert.equal(url, 'https://api.tripo3d.ai/v2/openapi/user/balance');
      assert.equal(opts.headers.Authorization, `Bearer ${cfg.apiKey}`);
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { balance: 120, frozen: 50 } }) };
    });
    assert.deepEqual(res, { ok: true, balance: 120, frozen: 50 });
    assert.ok(!JSON.stringify(res).includes(cfg.apiKey));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parseJobSpec rejects path traversal and invalid types', () => {
  const { root, cfg } = makeTempCfg();
  try {
    assert.throws(() => parseJobSpec({ type: 'shell_exec' }, cfg.jobsDir), /INVALID_TASK_TYPE/);
    assert.throws(() => parseJobSpec({ type: 'image_to_model', image_file: '../secret.png' }, cfg.jobsDir), /INVALID_IMAGE_FILE/);
    const okSpec = parseJobSpec({ type: 'text_to_model', prompt: 'Morandi ceramic vase', pbr: true, face_limit: 8000 }, cfg.jobsDir);
    assert.equal(okSpec.type, 'text_to_model');
    assert.equal(okSpec.face_limit, 8000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('submit-job and download-model write receipt and glb with sha256', async () => {
  const { root, cfg } = makeTempCfg();
  try {
    writeFileSync(join(cfg.jobsDir, 'vase-1.json'), JSON.stringify({
      type: 'text_to_model',
      prompt: 'Simple matte white Morandi ceramic vase',
      pbr: true,
    }));

    const fakeFetch = async (url) => {
      if (url.endsWith('/task')) {
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { task_id: 'task-abc-123' } }) };
      }
      if (url.endsWith('/task/task-abc-123')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            data: {
              task_id: 'task-abc-123',
              type: 'text_to_model',
              status: 'success',
              progress: 100,
              output: { pbr_model: 'https://cdn.example.com/vase.glb' },
            },
          }),
        };
      }
      if (url === 'https://cdn.example.com/vase.glb') {
        return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('glTF_MOCK_BINARY') };
      }
      throw new Error('Unexpected URL: ' + url);
    };

    const sub = await dispatch('submit-job', ['vase-1'], cfg, fakeFetch);
    assert.equal(sub.ok, true);
    assert.equal(sub.task_id, 'task-abc-123');

    const dl = await dispatch('download-model', ['vase-1', 'task-abc-123'], cfg, fakeFetch);
    assert.equal(dl.ok, true);
    assert.equal(dl.glb_bytes, 16);
    assert.equal(readFileSync(dl.glb_path, 'utf8'), 'glTF_MOCK_BINARY');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
