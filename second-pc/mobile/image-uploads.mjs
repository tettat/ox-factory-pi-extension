// Connector-local, bounded staging. Upload IDs are opaque, never filesystem paths.
import { join, resolve, sep } from 'node:path';
import { existsSync, readdirSync, realpathSync, lstatSync, readFileSync, writeFileSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { Fault, hash } from './protocol.mjs';
import { readJson, writeJson } from './store.mjs';
import { IMAGE_MAX_BYTES, IMAGE_CHUNK_BYTES } from './web/image-limits.js';
const TTL = 60 * 60 * 1000;
export function createImageUploads({ stateDir, now = Date.now, createAttachment }) {
  const root = resolve(stateDir, 'image-uploads');
  const keyFor = (principalId, uploadId) => hash(JSON.stringify([principalId, uploadId]));
  const dirFor = key => join(root, key);
  const save = (key, meta) => writeJson(join(dirFor(key), 'upload.json'), meta);
  function remove(key) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Fault('INVALID_UPLOAD_ID');
    const dir = dirFor(key);
    if (!existsSync(dir)) return;
    if (lstatSync(dir).isSymbolicLink() || !realpathSync(dir).startsWith(realpathSync(root) + sep)) throw new Fault('INVALID_UPLOAD_STATE');
    rmSync(dir, { recursive: true, force: true });
  }
  function sweep() {
    if (!existsSync(root)) return [];
    const active = [];
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || !/^[a-f0-9]{64}$/.test(e.name)) continue;
      const meta = readJson(join(root, e.name, 'upload.json'), null);
      if (!meta || meta.expiresAt <= now()) { remove(e.name); continue; }
      if (!meta.attachment) active.push(meta);
    }
    return active;
  }
  function load(principalId, body) {
    const key = keyFor(principalId, body.uploadId), meta = readJson(join(dirFor(key), 'upload.json'), null);
    if (!meta || meta.expiresAt <= now()) { if (meta) remove(key); throw new Fault('IMAGE_UPLOAD_EXPIRED', 409); }
    if (meta.principalId !== principalId || meta.worker !== body.worker || meta.uploadId !== body.uploadId) throw new Fault('ATTACHMENT_NOT_OWNED', 403);
    return { key, meta };
  }
  const progress = meta => ({ uploadId: meta.uploadId, received: meta.received, size: meta.size });
  function start(principalId, body) {
    const active = sweep(), key = keyFor(principalId, body.uploadId), file = join(dirFor(key), 'upload.json');
    if (existsSync(file)) {
      const { meta } = load(principalId, body);
      if (['name', 'mimeType', 'size'].some(k => meta[k] !== body[k])) throw new Fault('IDEMPOTENCY_CONFLICT', 409);
      return progress(meta);
    }
    if (active.filter(m => m.principalId === principalId).length >= 6 || active.length >= 12 || active.reduce((n, m) => n + m.size, 0) + body.size > IMAGE_MAX_BYTES * 12) throw new Fault('IMAGE_UPLOAD_LIMIT', 429);
    const meta = { ...body, principalId, received: 0, createdAt: now(), expiresAt: now() + TTL };
    save(key, meta); return progress(meta);
  }
  function part(principalId, body) {
    const { key, meta } = load(principalId, body), bytes = Buffer.from(body.data, 'base64');
    if (meta.finishing || meta.attachment) throw new Fault('IMAGE_UPLOAD_CLOSED', 409);
    if (body.offset > meta.received || body.offset >= meta.size || bytes.length !== Math.min(IMAGE_CHUNK_BYTES, meta.size - body.offset)) throw new Fault('INVALID_IMAGE_OFFSET');
    const file = join(dirFor(key), String(body.offset) + '.part');
    if (existsSync(file)) { if (!readFileSync(file).equals(bytes)) throw new Fault('IDEMPOTENCY_CONFLICT', 409); }
    else {
      if (body.offset < meta.received) throw new Fault('INVALID_UPLOAD_STATE', 409);
      const temporary = file + '.tmp'; writeFileSync(temporary, bytes, { mode: 0o600 }); renameSync(temporary, file);
    }
    meta.received = Math.max(meta.received, body.offset + bytes.length); save(key, meta); return progress(meta);
  }
  function finish(principalId, body) {
    const { key, meta } = load(principalId, body);
    if (meta.attachment) return { attachment: meta.attachment };
    if (meta.finishing) throw new Fault('DELIVERY_UNCERTAIN_REVIEW_REQUIRED', 409);
    if (meta.received !== meta.size) throw new Fault('IMAGE_UPLOAD_INCOMPLETE', 409);
    const parts = [];
    for (let offset = 0; offset < meta.size; offset += IMAGE_CHUNK_BYTES) {
      const bytes = readFileSync(join(dirFor(key), String(offset) + '.part'));
      if (bytes.length !== Math.min(IMAGE_CHUNK_BYTES, meta.size - offset)) throw new Fault('INVALID_UPLOAD_STATE', 409);
      parts.push(bytes);
    }
    meta.finishing = true; save(key, meta);
    const attachment = createAttachment({ data: Buffer.concat(parts, meta.size), declaredMimeType: meta.mimeType, originalName: meta.name, maxBytes: IMAGE_MAX_BYTES });
    meta.attachment = attachment; save(key, meta);
    for (let offset = 0; offset < meta.size; offset += IMAGE_CHUNK_BYTES) unlinkSync(join(dirFor(key), String(offset) + '.part'));
    return { attachment };
  }
  return { start, part, finish, sweep };
}
