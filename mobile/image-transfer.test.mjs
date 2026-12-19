import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { validateAction, commandDigest } from './protocol.mjs';
import { createImageUploads } from './image-uploads.mjs';
import { IMAGE_MAX_BYTES as MAX, IMAGE_CHUNK_BYTES as CHUNK } from './web/image-limits.js';
import { uploadImageParts, readImageParts, imageDownloadName } from './web/image-transfer.js';
import { createTalkAttachment, talkAttachmentContentPath } from '../talk-attachments.mjs';
import { listWebTalkRequests } from '../web-talk.mjs';
import { createJob, updateJob } from '../jobs.mjs';
import {prepareReplyImage} from '../reply-image-cli.mjs';
import {replyImageLines} from '../reply-image-reference.mjs';
import { createFactoryAdapter } from './factory-adapter.mjs';
import { createConnector } from './connector.mjs';
import { initialState } from './hub.mjs';
import { createNetlifyHubHandler } from './netlify-runtime.mjs';

const worker = '图片测试员工', principalId = 'owner_image_test', deviceId = 'device_image_test';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4wAAAABJRU5ErkJggg==', 'base64');
const png = size => { const bytes = Buffer.alloc(size, 19); pixel.copy(bytes); return bytes; };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
test('saving a browser image uses a safe leaf name and the actual image extension',()=>{
  assert.equal(imageDownloadName({name:'C:\\tmp\\结果.html',mimeType:'image/png'}),'结果.png');
  assert.equal(imageDownloadName({name:'../../.gif',mimeType:'image/gif'}),'牛马工厂图片.gif');
  assert.throws(()=>imageDownloadName({name:'page',mimeType:'text/html'}));
});
const startBody = (size = CHUNK + 17, uploadId = randomUUID()) => ({ worker, uploadId, size, mimeType: 'image/png', name: '原图.png' });
function temp(t) {
  const parent = resolve(tmpdir()), root = mkdtempSync(join(parent, 'ox-image50-test-'));
  assert.ok(root.startsWith(parent + sep));
  t.after(() => rmSync(root, { recursive: true, force: true })); return root;
}
function staging(t, options = {}) {
  const root = temp(t), workersDir = join(root, 'workers'); let time = Date.now(), calls = 0;
  const settings = { stateDir: root, now: () => time, createAttachment(input) { calls++; return createTalkAttachment(workersDir, input); }, ...options };
  return { root, workersDir, settings, uploads: createImageUploads(settings), get calls() { return calls; }, advance(ms) { time += ms; } };
}
function put(uploads, start, bytes, principal = principalId) {
  uploads.start(principal, start);
  for (let offset = 0; offset < bytes.length; offset += CHUNK) uploads.part(principal, { worker, uploadId: start.uploadId, offset, data: bytes.subarray(offset, offset + CHUNK).toString('base64') });
  return uploads.finish(principal, start);
}

test('chunk protocol enforces exact 50 MiB boundary, 2 MiB pieces, safe IDs and fixed fields', () => {
  assert.equal(validateAction('image.upload.start', startBody(MAX)).size, MAX);
  for (const size of [0, -1, MAX + 1, 1.1, '50']) assert.throws(() => validateAction('image.upload.start', startBody(size)), /IMAGE_TOO_LARGE_OR_INVALID/);
  for (const extra of [{ path: 'secret' }, { role: 'owner' }, { url: 'https://example.com' }]) assert.throws(() => validateAction('image.upload.start', { ...startBody(), ...extra }), /UNKNOWN_FIELD/);
  assert.throws(() => validateAction('image.upload.start', { ...startBody(), uploadId: '../secret' }), /INVALID_ID/);
  assert.throws(() => validateAction('image.upload.start', { ...startBody(), worker: 'remote:device:employee' }), /INVALID_WORKER/);
  assert.throws(() => validateAction('image.upload.start', { ...startBody(), mimeType: 'image/svg+xml' }), /INVALID_IMAGE_TYPE/);
  const part = { worker, uploadId: randomUUID(), offset: 0, data: Buffer.alloc(CHUNK).toString('base64') };
  assert.equal(validateAction('image.upload.part', part).data, part.data);
  for (const offset of [-1, 1, CHUNK + 1, MAX]) assert.throws(() => validateAction('image.upload.part', { ...part, offset }), /INVALID_IMAGE_OFFSET/);
  for (const data of ['', 'YQ', 'YQ===', '!!!!', Buffer.alloc(CHUNK + 1).toString('base64')]) assert.throws(() => validateAction('image.upload.part', { ...part, data }), /INVALID_IMAGE_CHUNK/);
  assert.throws(() => validateAction('image.read.part', { worker, attachmentId: 'example', offset: 0, readId: '../../path' }), /INVALID_ID/);
});

test('shared attachment default remains 10 MiB; only explicit trusted callers can store 50 MiB', t => {
  const root = temp(t), bytes = png(MAX);
  assert.throws(() => createTalkAttachment(root, { data: bytes, declaredMimeType: 'image/png' }), /10 MiB/);
  const a = createTalkAttachment(root, { data: bytes, declaredMimeType: 'image/png', maxBytes: MAX });
  assert.equal(a.size, MAX); assert.equal(a.sha256, sha(bytes));
  assert.throws(() => createTalkAttachment(root, { data: Buffer.alloc(MAX + 1), declaredMimeType: 'image/png', maxBytes: MAX }), /50 MiB/);
  assert.throws(() => createTalkAttachment(root, { data: pixel, declaredMimeType: 'image/png', maxBytes: MAX + 1 }), /大小限制/);
  assert.throws(() => createTalkAttachment(root, { data: pixel, declaredMimeType: 'image/jpeg', maxBytes: MAX }), /MIME/);
  assert.throws(() => createTalkAttachment(root, { data: Buffer.from('<svg/>'), declaredMimeType: 'image/png', maxBytes: MAX }), /图片格式/);
});

test('staging resumes across restart, deduplicates parts/finalize and preserves original bytes', t => {
  const f = staging(t), bytes = png(CHUNK + 17), start = startBody(bytes.length);
  f.uploads.start(principalId, start);
  assert.throws(() => f.uploads.finish(principalId, start), /IMAGE_UPLOAD_INCOMPLETE/);
  assert.throws(() => f.uploads.part(principalId, { ...start, offset: CHUNK, data: bytes.subarray(CHUNK).toString('base64') }), /INVALID_IMAGE_OFFSET/);
  const part = { ...start, offset: 0, data: bytes.subarray(0, CHUNK).toString('base64') };
  f.uploads.part(principalId, part);
  assert.equal(f.uploads.part(principalId, part).received, CHUNK);
  assert.throws(() => f.uploads.part(principalId, { ...part, data: Buffer.alloc(CHUNK).toString('base64') }), /IDEMPOTENCY_CONFLICT/);
  assert.throws(() => f.uploads.start(principalId, { ...start, size: start.size + 1 }), /IDEMPOTENCY_CONFLICT/);
  const restarted = createImageUploads(f.settings);
  assert.equal(restarted.start(principalId, start).received, CHUNK);
  restarted.part(principalId, { ...start, offset: CHUNK, data: bytes.subarray(CHUNK).toString('base64') });
  const a = restarted.finish(principalId, start).attachment;
  assert.equal(restarted.finish(principalId, start).attachment.id, a.id); assert.equal(f.calls, 1);
  assert.ok(readFileSync(talkAttachmentContentPath(f.workersDir, a.id)).equals(bytes));
  const folder = readdirSync(join(f.root, 'image-uploads'))[0];
  assert.deepEqual(readdirSync(join(f.root, 'image-uploads', folder)), ['upload.json']);
});

test('staging separates principals/workers, limits unfinished uploads and expires private parts', t => {
  const f = staging(t), start = startBody(); f.uploads.start(principalId, start);
  assert.throws(() => f.uploads.start(principalId, { ...start, worker: '同机其他员工' }), /ATTACHMENT_NOT_OWNED/);
  assert.throws(() => f.uploads.finish('another_owner', start), /IMAGE_UPLOAD_EXPIRED/);
  f.uploads.start('another_owner', start); // Same opaque ID is scoped to its principal.
  for (let i = 0; i < 5; i++) f.uploads.start(principalId, startBody());
  assert.throws(() => f.uploads.start(principalId, startBody()), /IMAGE_UPLOAD_LIMIT/);
  f.advance(3600001); f.uploads.sweep(); assert.equal(readdirSync(join(f.root, 'image-uploads')).length, 0);
  assert.throws(() => f.uploads.finish(principalId, start), /IMAGE_UPLOAD_EXPIRED/);
});

test('an uncertain storage failure is not silently finalized twice', t => {
  let calls = 0;
  const f = staging(t, { createAttachment() { calls++; throw Error('storage interruption'); } });
  const start = startBody(pixel.length);
  assert.throws(() => put(f.uploads, start, pixel), /storage interruption/);
  assert.throws(() => createImageUploads(f.settings).finish(principalId, start), /DELIVERY_UNCERTAIN_REVIEW_REQUIRED/);
  assert.equal(calls, 1);
});

function adapterFixture(t) {
  const root = temp(t), workersDir = join(root, 'workers'); mkdirSync(workersDir);
  const grants = { [principalId]: { actor: '用户', role: 'owner' }, other_owner: { actor: '用户', role: 'owner' } };
  let backend = 'codex';
  const options = { workersDir, stateDir: join(root, 'adapter'), grants, registry: async () => [{ id: worker, backend, status: 'idle' }, { id: '其他员工', backend: 'codex', status: 'idle' }] };
  const adapter = createFactoryAdapter(options);
  const execute = (action, body, extra = {}) => adapter.execute({ id: randomUUID(), principalId, role: 'owner', action, body, digest: commandDigest(action, validateAction(action, body)), expiresAt: Date.now() + 10000, ...extra });
  return { root, workersDir, grants, adapter, options, execute, setBackend(value) { backend = value; } };
}
test('reply images cannot cross workers or be rebound as user uploads even if the second conversation quotes the receipt', async t=>{
  const f=adapterFixture(t), file=join(f.root,'only-this-job.png');writeFileSync(file,pixel);
  const job=updateJob(createJob(f.workersDir,{worker,kind:'talk'}),{status:'running'});
  const line=prepareReplyImage({workersDir:f.workersDir,worker,jobId:job.id,file});
  const [attachmentId]=replyImageLines(line).ids;
  const other=updateJob(createJob(f.workersDir,{worker:'其他员工',kind:'talk'}),{status:'done',fullOutput:line});
  updateJob(job,{status:'done',fullOutput:line});
  const foreign=await f.execute('job.detail',{jobId:other.id});assert.deepEqual(foreign.job.attachments,[]);
  for(const action of ['image.read','image.preview','image.read.part']){
    const body={worker:'其他员工',attachmentId,...(action==='image.read.part'?{readId:randomUUID(),offset:0}:{})};
    await assert.rejects(f.execute(action,body),/ATTACHMENT_NOT_FOUND/);
  }
  await assert.rejects(f.execute('talk.send',{worker,mode:'queue',message:'',attachmentIds:[attachmentId]}),/ATTACHMENT_NOT_OWNED/);
});

test('adapter checks role, current local grant and communication permission for every chunk', async t => {
  const f = adapterFixture(t), start = startBody(pixel.length);
  assert.ok((await f.adapter.snapshot()).capabilities.includes('image-chunks-v1'));
  await assert.rejects(f.execute('image.upload.start', start, { role: 'viewer' }), /ROLE_DENIED|LOCAL_GRANT_DENIED/);
  await f.execute('image.upload.start', start);
  f.grants[principalId].revoked = true;
  await assert.rejects(f.execute('image.upload.part', { worker, uploadId: start.uploadId, offset: 0, data: pixel.toString('base64') }), /LOCAL_GRANT_DENIED/);
  f.grants[principalId].revoked = false; f.grants[principalId].actor = '没有授权的员工';
  await assert.rejects(f.execute('image.upload.finish', { worker, uploadId: start.uploadId }), /FACTORY_PERMISSION_DENIED/);
  f.grants[principalId].actor = '用户'; f.setBackend('unsupported');
  await assert.rejects(f.execute('image.upload.start', startBody(pixel.length)), /图片|image|支持/);
});

test('AGY chunked image-only talk keeps principal/worker binding and retries create exactly one request',async t=>{
  const f=adapterFixture(t);f.setBackend('agy');
  const start=startBody(pixel.length);await f.execute('image.upload.start',start);
  await f.execute('image.upload.part',{worker,uploadId:start.uploadId,offset:0,data:pixel.toString('base64')});
  const {attachment}=await f.execute('image.upload.finish',{worker,uploadId:start.uploadId});
  const body={worker,message:'',attachmentIds:[attachment.id],mode:'queue'},opts={id:randomUUID()};
  await assert.rejects(f.execute('talk.send',body,{principalId:'other_owner'}),/ATTACHMENT_NOT_OWNED/);
  await assert.rejects(f.execute('talk.send',{...body,worker:'其他员工'}),/ATTACHMENT_NOT_OWNED/);
  const first=await f.execute('talk.send',body,opts),again=await f.execute('talk.send',body,opts);
  assert.deepEqual(first,again);
  const reqs=listWebTalkRequests(f.workersDir,{worker});assert.equal(reqs.length,1);
  assert.equal(reqs[0].attachments[0].id,attachment.id);
  await assert.rejects(f.execute('talk.send',body),/ATTACHMENT_NOT_OWNED|ALREADY_BOUND/);
});

test('browser retries only its unconfirmed part with the same envelope and reports progress', async t => {
  const f = staging(t), bytes = png(CHUNK * 2 + 11), state = {}, calls = [], progress = []; let fail = true;
  const command = async (action, body, opts) => {
    calls.push({ action, body, id: opts.retry.id, deviceId: opts.deviceId });
    const result = f.uploads[action.split('.').at(-1)](principalId, body);
    if (action === 'image.upload.part' && body.offset === CHUNK && fail) { fail = false; throw Error('lost response'); }
    return result;
  };
  const args = { file: new File([bytes], '原图.png', { type: 'image/png' }), worker, deviceId, state, command, onProgress: (n, total) => progress.push([n, total]) };
  await assert.rejects(uploadImageParts(args), /lost response/);
  const a = (await uploadImageParts(args)).attachment;
  assert.equal(a.sha256, sha(bytes));
  const retries = calls.filter(c => c.action === 'image.upload.part' && c.body.offset === CHUNK);
  assert.equal(retries.length, 2); assert.equal(retries[0].id, retries[1].id);
  assert.equal(calls.filter(c => c.action === 'image.upload.part' && c.body.offset === 0).length, 1);
  assert.ok(calls.every(c => c.deviceId === deviceId)); assert.deepEqual(progress.at(-1), [bytes.length, bytes.length]);
  assert.equal(state.request, null); assert.equal(JSON.stringify(state).includes('base64'), false);
});

test('expired chunk envelopes can be retried without losing the upload ID; session switch stops further pieces', async () => {
  const state = {}, calls = []; let fail = true;
  const file = new File([pixel], 'small.png', { type: 'image/png' });
  const args = { file, worker, deviceId, state, command: async (action, body, opts) => {
    calls.push({ action, body, id: opts.retry.id });
    if (fail) { fail = false; throw Object.assign(Error('expired'), { code: 'COMMAND_EXPIRED' }); }
    if (action === 'image.upload.finish') return { attachment: { id: 'attachment', size: file.size, mimeType: file.type } };
    return { uploadId: body.uploadId, size: file.size, received: action.endsWith('start') ? 0 : file.size };
  } };
  await assert.rejects(uploadImageParts(args), /expired/); await uploadImageParts(args);
  assert.notEqual(calls[0].id, calls[1].id); assert.equal(calls[0].body.uploadId, calls[1].body.uploadId);
  let active = true, count = 0;
  await assert.rejects(uploadImageParts({ ...args, state: {}, check: () => { if (!active) throw Error('session switched'); }, command: async (action, body) => { count++; active = false; return { uploadId: body.uploadId, size: file.size, received: 0 }; } }), /session switched/);
  assert.equal(count, 1);
});

test('read helper rejects inconsistent metadata/short chunks and stops after closing the preview', async () => {
  const attachment = { id: 'attachment', mimeType: 'image/png', size: CHUNK + 1, sha256: 'fixture' }; let calls = 0, closed = false;
  await assert.rejects(readImageParts({ worker, attachmentId: attachment.id, deviceId, command: async (_, body) => ({ attachment, offset: body.offset, data: pixel.toString('base64') }) }), /分片大小/);
  await assert.rejects(readImageParts({ worker, attachmentId: attachment.id, deviceId, check: () => { if (closed) throw Error('closed'); }, command: async (_, body) => { calls++; closed = true; return { attachment, offset: body.offset, data: Buffer.alloc(CHUNK).toString('base64') }; } }), /closed/);
  assert.equal(calls, 1);
  await assert.rejects(readImageParts({ worker, attachmentId: attachment.id, deviceId, command: async (_, body) => ({ attachment: { ...attachment, sha256: body.offset ? 'changed' : 'fixture' }, offset: body.offset, data: Buffer.alloc(body.offset ? 1 : CHUNK).toString('base64') }) }), /不完整/);
});

test('50 MiB originals round-trip through real Netlify limits, Hub auth and Connector without bloating snapshots', async t => {
  const f = adapterFixture(t), origin = 'https://fixture.netlify.app', siteId = '11111111-2222-3333-4444-555555555555', secret = 'fixture-device-secret-32-characters', pairing = 'fixture-pairing-not-production';
  const context = { site: { id: siteId, url: origin }, deploy: { context: 'production', published: true }, ip: '192.0.2.10' };
  let value = initialState({ principalId, deviceId, deviceName: 'image fixture', deviceSecret: secret, pairingCode: pairing, adminSecret: 'fixture-admin' }), revision = 1, maxState = 0, maxRequest = 0, maxResponse = 0;
  const store = {
    async getWithMetadata() { return { data: structuredClone(value), etag: String(revision) }; },
    async setJSON(_, data, options) { assert.equal(options.onlyIfMatch, String(revision)); value = structuredClone(data); maxState = Math.max(maxState, Buffer.byteLength(JSON.stringify(value))); return { modified: true, etag: String(++revision) }; },
  };
  const handler = createNetlifyHubHandler({ store, origin, siteId });
  const fetchImpl = async (url, options = {}) => {
    const bytes = Buffer.byteLength(options.body || ''); maxRequest = Math.max(maxRequest, bytes); assert.ok(bytes < 4 * 1024 * 1024);
    const response = await handler(new Request(url, options), context), text = await response.text();
    maxResponse = Math.max(maxResponse, Buffer.byteLength(text)); assert.ok(Buffer.byteLength(text) < 5 * 1024 * 1024);
    return new Response(text, { status: response.status, headers: response.headers });
  };
  const request = (path, body, headers = {}) => fetchImpl(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const connector = createConnector({ hub: origin, credential: secret, stateDir: join(f.root, 'connector'), adapter: f.adapter, fetchImpl, maxSyncBodyBytes: 3.5 * 1024 * 1024 });
  await connector.cycle();
  const login = await request('/api/login', { code: pairing }); assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0], me = await (await request('/api/me', undefined, { cookie })).json(), auth = { cookie, 'x-ox-csrf': me.csrf };
  const command = async (action, body, options = {}) => {
    const envelope = options.retry || { id: randomUUID(), deviceId, action, body, createdAt: Date.now() };
    const posted = await request('/api/commands', envelope, auth); assert.ok([200, 202].includes(posted.status), await posted.text());
    await connector.cycle(); await connector.cycle();
    const response = await request('/api/commands/' + envelope.id, undefined, auth), result = (await response.json()).command.result;
    if (!result.ok) throw Object.assign(Error(result.error), { code: result.error }); return result.data;
  };
  const start = startBody(MAX), envelope = { id: randomUUID(), deviceId, action: 'image.upload.start', body: start, createdAt: Date.now() };
  assert.equal((await request('/api/commands', envelope)).status, 401);
  assert.equal((await request('/api/commands', envelope, { cookie })).status, 403);
  assert.equal((await request('/api/commands', { ...envelope, deviceId: 'another_device' }, auth)).status, 403);
  const bytes = png(MAX), uploaded = await uploadImageParts({ file: new File([bytes], 'original.png', { type: 'image/png' }), worker, deviceId, state: {}, command });
  const attachmentId = uploaded.attachment.id;
  assert.equal(uploaded.attachment.sha256, sha(bytes));
  assert.ok(readFileSync(talkAttachmentContentPath(f.workersDir, attachmentId)).equals(bytes));
  assert.ok(Object.values(value.commands).filter(c => c.action === 'image.upload.part').every(c => c.body.data === ''));
  const snapshot = await (await request('/api/state', undefined, auth)).json();
  assert.ok(!snapshot.commands.some(c => c.action.startsWith('image.')));
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) < 20000);
  await assert.rejects(f.execute('image.read.part', { worker: '其他员工', attachmentId, readId: randomUUID(), offset: 0 }), /ATTACHMENT_NOT_FOUND/);
  await assert.rejects(f.execute('image.read.part', { worker, attachmentId, readId: randomUUID(), offset: 0 }, { principalId: 'other_owner' }), /ATTACHMENT_NOT_FOUND/);
  const read = await readImageParts({ worker, attachmentId, deviceId, command });
  assert.equal(sha(Buffer.from(await read.blob.arrayBuffer())), sha(bytes));
  assert.equal(Object.values(value.commands).filter(c => c.action === 'image.read.part').length, 1);
  assert.ok(maxState < 3 * 1024 * 1024, 'only one chunk retained, not an entire original image');
  await command('talk.send', { worker, message: 'fixture only', attachmentIds: [attachmentId] });
  const requests = listWebTalkRequests(f.workersDir, { worker });
  assert.equal(requests.length, 1); assert.equal(requests[0].attachments[0].size, MAX);
  t.diagnostic(JSON.stringify({ originalBytes: MAX, maxRequest, maxResponse, maxState }));
});
