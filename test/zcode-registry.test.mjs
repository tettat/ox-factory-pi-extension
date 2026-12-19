import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('ZCode hire/config/restore round trip uses persisted registry fields', async () => {
  const registry = await import('../registry.ts');
  const dir = mkdtempSync(join(tmpdir(), 'ox-zcode-registry-'));
  const entries = [];
  try {
    registry.init(dir);
    registry.restoreFromEntries([]);
    registry.setPi({ appendEntry(customType, data) { entries.push({ type: 'custom', customType, data: structuredClone(data) }); } });
    registry.hire('glm-fixture', 'programmer', 'glm-test', 'high', {
      backend: 'zcode', zcodeSessionInitialized: false, zcodeCwd: dir, zcodeConfigFile: 'private.json',
    });
    registry.updateWorkerConfig('glm-fixture', { zcodeSessionId: 'native-session', zcodeSessionInitialized: true, zcodeCommand: 'node.exe' });
    registry.restoreFromEntries(entries);
    const w = registry.workers.get('glm-fixture');
    assert.equal(w.backend, 'zcode'); assert.equal(w.zcodeSessionId, 'native-session');
    assert.equal(w.zcodeSessionInitialized, true); assert.equal(w.zcodeCwd, dir);
    assert.equal(w.zcodeConfigFile, 'private.json'); assert.equal(w.zcodeCommand, 'node.exe');
    assert.match(registry.formatWorkerProfile(w), /ZCode Session/);
  } finally {
    registry.setPi(null); registry.restoreFromEntries([]);
    rmSync(dir, { recursive: true, force: true });
  }
});
