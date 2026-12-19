import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assertLegacyDispatchMayStart, EMPLOYEE_DISPATCH_FENCE } from '../employee-dispatch-owner.mjs';

test('the existence of a handoff fence blocks legacy launch, even before its contents are available', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ox-dispatch-owner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.doesNotThrow(() => assertLegacyDispatchMayStart(dir));
  writeFileSync(join(dir, EMPLOYEE_DISPATCH_FENCE), '', { flag: 'wx' });
  assert.throws(() => assertLegacyDispatchMayStart(dir), /fenced/);
});
