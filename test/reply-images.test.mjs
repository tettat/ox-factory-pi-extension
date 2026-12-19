import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { createJob, updateJob } from "../jobs.mjs";
import { prepareReplyImage } from "../reply-image-cli.mjs";
import { isReturnedReplyImage, replyImageLines } from "../reply-image-reference.mjs";
import { assertTalkAttachmentsUnbound, bindTalkAttachments, cleanupUnboundTalkAttachments, resolveTalkAttachmentIds, talkAttachmentContentPath } from "../talk-attachments.mjs";

function fixture(t) {
  const parent = resolve(tmpdir()), root = mkdtempSync(join(parent,"ox-reply-image-test-"));
  t.after(()=>{if(dirname(root)===parent && basename(root).startsWith("ox-reply-image-test-"))rmSync(root,{recursive:true,force:true});});
  const worker = "图片示例", workersDir = join(root,"workers"), file = join(root,"结果.png");
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4wAAAABJRU5ErkJggg==","base64");
  writeFileSync(file,pixel);
  const newJob = (name=worker) => updateJob(createJob(workersDir,{worker:name,kind:"talk",task:"fixture"}),{status:"running"});
  const job = newJob();
  const prepare = (options={})=>prepareReplyImage({workersDir,worker,file,...options});
  return {workersDir,worker,newJob,job,file,pixel,prepare};
}
test("only the owning completed reply publishes selected images; local path, human text, events and other jobs do not", t=>{
  const f=fixture(t), line=f.prepare(), [id]=replyImageLines(line).ids;
  assert.equal(f.prepare(),line); assert.ok(id); assert.ok(!line.includes(f.file));
  const [m]=resolveTalkAttachmentIds(f.workersDir,[id]);
  assert.throws(()=>assertTalkAttachmentsUnbound(f.workersDir,[m]),/已绑定/);
  assert.throws(()=>bindTalkAttachments(f.workersDir,[m],{requestId:"other"}),/其他请求/);
  const other=f.newJob("另一位");updateJob(other,{status:"done",fullOutput:line});
  updateJob(f.job,{task:line,summary:line}); // Neither a question nor a summary is proof of publication.
  assert.throws(()=>talkAttachmentContentPath(f.workersDir,id),/尚未发布/);
  updateJob(f.job,{status:"done",fullOutput:"```md\n"+line+"\n```\n> "+line});
  assert.throws(()=>talkAttachmentContentPath(f.workersDir,id),/尚未发布/);
  updateJob(f.job,{fullOutput:"结果：\n\n"+line});
  assert.equal(isReturnedReplyImage(f.workersDir,"另一位",m),false);
  assert.deepEqual(readFileSync(talkAttachmentContentPath(f.workersDir,id)),f.pixel);
  assert.equal(replyImageLines("结果：\n\n"+line,new Set([id])).text,"结果：");
  assert.throws(()=>f.prepare({jobId:f.job.id}),/正在执行/);
});
test("author ambiguity, invalid MIME, path input and slot limits fail closed",t=>{
  const f=fixture(t);f.newJob();assert.throws(()=>f.prepare(),/唯一/);
  assert.throws(()=>f.prepare({worker:"别的",jobId:f.job.id}),/本员工/);
  assert.throws(()=>f.prepare({jobId:"../jobs/anything"}),/无效/);
  const send=(opts={})=>f.prepare({jobId:f.job.id,...opts});
  assert.throws(()=>send({file:"https://example.invalid/sample.png"}),/本机/);
  writeFileSync(f.file,"not an image");assert.throws(()=>send(),/图片格式/);
  for(let i=0;i<6;i++){writeFileSync(f.file,Buffer.concat([f.pixel,Buffer.from([i])]));assert.ok(send().includes("timg_"));}
  assert.ok(send().includes("timg_")); // Same picture remains retryable when full.
  writeFileSync(f.file,Buffer.concat([f.pixel,Buffer.from([7])]));assert.throws(()=>send(),/最多/);
});
test("staged but abandoned images expire; confirmed replies survive cleanup and reload",t=>{
  const f=fixture(t), kept=f.prepare(), [keptId]=replyImageLines(kept).ids;
  writeFileSync(f.file,Buffer.concat([f.pixel,Buffer.from([2])])); const [orphanId]=replyImageLines(f.prepare()).ids;
  const later={now:new Date(Date.now()+2*86400000)};
  assert.equal(cleanupUnboundTalkAttachments(f.workersDir,later),0); // Still running.
  updateJob(f.job,{status:"done",fullOutput:kept});
  assert.equal(cleanupUnboundTalkAttachments(f.workersDir,later),1);
  assert.throws(()=>resolveTalkAttachmentIds(f.workersDir,[orphanId]));
  assert.deepEqual(readFileSync(talkAttachmentContentPath(f.workersDir,keptId)),f.pixel);
});
