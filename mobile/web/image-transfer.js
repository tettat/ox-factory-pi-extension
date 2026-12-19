import { IMAGE_MAX_BYTES, IMAGE_CHUNK_BYTES, IMAGE_MIME_TYPES } from './image-limits.js';
export { IMAGE_MAX_BYTES } from './image-limits.js';
const validSize = size => Number.isInteger(size) && size > 0 && size <= IMAGE_MAX_BYTES;
export function imageDownloadName({name,mimeType}) {
  const ext = {'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp'}[mimeType];
  if (!ext) throw Error('不支持的图片格式');
  const base = String(name || '').split(/[\\/]/).pop().replace(/\.[^.]*$/, '').replace(/[\x00-\x1f<>:"|?*]/g, '_').trim().replace(/^[. ]+|[. ]+$/g, '').slice(0,96);
  return (base || '牛马工厂图片') + '.' + ext;
}
const fault = (code, message) => Object.assign(Error(message), { code });
async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer()); let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}
// `state` remains in RAM with the File, not in local/sessionStorage. A failed
// part retries its same envelope; confirmed parts are not resent. No compression.
export async function uploadImageParts({ file, worker, deviceId, state, command, check = () => {}, onProgress = () => {}, uuid = () => crypto.randomUUID() }) {
  if (!validSize(file.size) || !IMAGE_MIME_TYPES.includes(file.type)) throw fault('IMAGE_TOO_LARGE_OR_INVALID', '图片必须是 50 MiB 以内的 PNG、JPEG、WebP 或 GIF');
  state.uploadId ||= uuid();
  const send = async (action, body) => {
    check(); state.request ||= { id: uuid(), deviceId, action, body, createdAt: Date.now() };
    let result;
    try { result = await command(action, state.request.body, { deviceId, retry: state.request, isCurrent: () => { check(); return true; } }); }
    catch (error) {
      // A known expired envelope cannot succeed on retry. The staging upload ID
      // still deduplicates these chunk operations (unlike a business message).
      if (['COMMAND_EXPIRED', 'REQUEST_CLOCK_OR_EXPIRY', 'NOT_FOUND'].includes(error.code)) state.request = null;
      throw error;
    }
    check(); state.request = null; return result;
  };
  if (!state.started) {
    const r = await send('image.upload.start', { worker, uploadId: state.uploadId, name: String(file.name || 'image').slice(0, 160), mimeType: file.type, size: file.size });
    if (r.uploadId !== state.uploadId || r.size !== file.size || !Number.isInteger(r.received) || r.received < 0 || r.received > file.size || r.received !== file.size && r.received % IMAGE_CHUNK_BYTES) throw fault('INVALID_UPLOAD_STATE', '图片上传回执异常');
    state.offset = r.received; state.started = true;
  }
  onProgress(state.offset, file.size);
  while (state.offset < file.size) {
    check(); const offset = state.offset, end = Math.min(file.size, offset + IMAGE_CHUNK_BYTES);
    const body = state.request?.body || { worker, uploadId: state.uploadId, offset, data: await base64(file.slice(offset, end)) };
    check(); const r = await send('image.upload.part', body);
    if (r.uploadId !== state.uploadId || r.size !== file.size || r.received !== end) throw fault('INVALID_UPLOAD_STATE', '图片分片回执异常');
    state.offset = r.received; onProgress(state.offset, file.size);
  }
  const result = await send('image.upload.finish', { worker, uploadId: state.uploadId });
  if (!result.attachment?.id || result.attachment.size !== file.size || result.attachment.mimeType !== file.type) throw fault('INVALID_UPLOAD_STATE', '图片保存回执异常');
  return result;
}
export async function readImageParts({ worker, attachmentId, deviceId, command, check = () => {}, onProgress = () => {}, uuid = () => crypto.randomUUID() }) {
  const parts = [], readId = uuid(); let offset = 0, attachment;
  do {
    check(); const r = await command('image.read.part', { worker, attachmentId, readId, offset }, { deviceId, isCurrent: () => { check(); return true; } }); check();
    const a = r.attachment;
    if (!a || a.id !== attachmentId || !validSize(a.size) || !IMAGE_MIME_TYPES.includes(a.mimeType) || r.offset !== offset || typeof r.data !== 'string' || r.data.length > Math.ceil(IMAGE_CHUNK_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(r.data) || attachment && ['id', 'size', 'mimeType', 'sha256'].some(k => a[k] !== attachment[k])) throw fault('INVALID_IMAGE_CHUNK', '图片分片不完整，请重试');
    const raw = atob(r.data); if (raw.length !== Math.min(IMAGE_CHUNK_BYTES, a.size - offset)) throw fault('INVALID_IMAGE_CHUNK', '图片分片大小异常');
    parts.push(Uint8Array.from(raw, c => c.charCodeAt(0))); attachment = a; offset += raw.length; onProgress(offset, a.size);
  } while (offset < attachment.size);
  return { attachment, blob: new Blob(parts, { type: attachment.mimeType }) };
}
