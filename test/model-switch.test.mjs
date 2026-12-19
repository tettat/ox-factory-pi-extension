import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestModelSwitch, readModelSwitch, pendingModelSwitches, cleanSwitchHandoff, cancelModelSwitch, updatePendingModelSwitch, validateCodexSwitch } from '../model-switch.mjs';
import { scanWorkerEntries } from '../worker-registry-snapshot.mjs';

const worker={id:'测试员工',backend:'codex',model:'gpt-6.2-sol',thinking:'high',codexThreadId:'saved-thread',status:'working'};

test('switch requests queue even when busy, retain bindings, and can be cancelled before commit',()=>{
  const dir=mkdtempSync(join(tmpdir(),'ox-model-switch-'));
  try {
    const target={backend:'agy',model:'gemini-4-neon-high',thinking:'high'};
    assert.throws(()=>requestModelSwitch(dir,{...worker,remote:true},target),/本机/);
    assert.throws(()=>requestModelSwitch(dir,worker,{...target,thinking:'low'}),/匹配/);
    assert.throws(()=>requestModelSwitch(dir,{...worker,codexThreadId:null},{model:'gpt-6.2-sol',thinking:'low'}),/空白/);
    const req=requestModelSwitch(dir,worker,target);
    assert.equal(req.status,'pending');
    assert.equal(worker.codexThreadId,'saved-thread');
    assert.equal(worker.backend,'codex');
    assert.deepEqual(pendingModelSwitches(dir),[req]);
    assert.throws(()=>requestModelSwitch(dir,worker,target),/待处理/);
    assert.equal(requestModelSwitch(dir,worker,{model:worker.model,thinking:worker.thinking}).status,'cancelled');
    assert.equal(readModelSwitch(dir,req.id).status,'cancelled');
    let applied=false;
    updatePendingModelSwitch(dir,req.id,{status:'done'},()=>{applied=true;});
    assert.equal(applied,false);
    assert.deepEqual(pendingModelSwitches(dir),[]);
    const again=requestModelSwitch(dir,worker,target);
    assert.equal(updatePendingModelSwitch(dir,again.id,()=>({summaryJobId:'old-session-job'})).summaryJobId,'old-session-job');
    assert.equal(cancelModelSwitch(dir,again.id).status,'cancelled');
    const last=requestModelSwitch(dir,worker,target);
    updatePendingModelSwitch(dir,last.id,{status:'done'},()=>{
      assert.throws(()=>cancelModelSwitch(dir,last.id),/正在提交/);
    });
    assert.equal(cancelModelSwitch(dir,last.id).status,'done');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('old-session handoff is bounded and switch config preserves both backend bindings',()=>{
  const draft=cleanSwitchHandoff('看 https://example.com/a?secret=one\ntoken: abcd\n已经暂停');
  assert.match(draft,/疑似凭据已省略/);
  assert.match(draft,/已经暂停/);
  assert.doesNotMatch(draft,/ignore-running|secret=one|abcd/);
  const id=worker.id;
  const entry=(type,data)=>({type:'custom',customType:'ox-worker-'+type,data:{...data,workerId:id}});
  const state=scanWorkerEntries([entry('hire',worker),entry('config',{backend:'agy',agyConversationId:'agy-id',modelSwitchHandoff:'只读核验'}),
    entry('config',{backend:'codex'})]).get(id);
  assert.equal(state.agyConversationId,'agy-id');
  assert.equal(state.codexThreadId,'saved-thread');
  assert.equal(state.modelSwitchHandoff,'只读核验');
});

test('Codex validation checks the actual server model and effort',async()=>{
  let closed=0;
  const deps={clientFactory:()=>({connect(){},initialize(){},close(){closed++},request(){return {data:[
    {model:'gpt-6.2-sol',supportedReasoningEfforts:[{reasoningEffort:'high'}]},
  ]};}})};
  await validateCodexSwitch(worker,{model:worker.model,thinking:'high'},deps);
  await assert.rejects(validateCodexSwitch(worker,{model:worker.model,thinking:'low'},deps),/思考深度/);
  await assert.rejects(validateCodexSwitch(worker,{model:'gpt-not-a-real-model',thinking:'high'},deps),/未列出这个模型/);
  assert.equal(closed,3);
});
