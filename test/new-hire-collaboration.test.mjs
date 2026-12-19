import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { grantNewHireCollaboration, grantPermission, hasPermission, readPermissions } from '../comm.mjs';

test('new hire has two-way local collaboration, without upgrading old pairs or other actions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ox-hire-permission-'));
  try {
    const workers = [
      {id:'A'}, {id:'B',status:'vacation'}, {id:'New'}, {id:'Fired',status:'fired'}, {id:'Remote',remote:true}, {id:'*'},
    ];
    const apply = actor => grantNewHireCollaboration(dir, {workerId:'New',workers,actor});
    const allowed = (subject, action, target) => hasPermission(dir,{subject,action,target});
    const existing = grantPermission(dir,{subject:'A',actions:['message:send'],targets:['B'],grantedBy:'主agent'});
    assert.throws(()=>apply('A'),/没有权限/);
    assert.equal(readPermissions(dir).grants.length,1);
    assert.deepEqual(apply('主agent'),{peers:2,added:3});
    assert.deepEqual(apply('主agent'),{peers:2,added:0});
    for (const id of ['A','B']) for (const action of ['message:send','work:assign']) {
      assert.ok(allowed(id,action,'New'));
      assert.ok(allowed('New',action,id));
    }
    assert.ok(!allowed('A','work:assign','B'));
    for (const id of ['Fired','Remote','New','*']) assert.ok(!allowed('New','message:send',id));
    for (const action of ['message:broadcast','permission:manage','worker:fire']) assert.ok(!allowed('New',action,'A'));
    assert.ok(readPermissions(dir).grants.some(g => g.id===existing.id));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
