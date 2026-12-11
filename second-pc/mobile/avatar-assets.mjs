// Private thumbnails, separate from the frequently-polled directory.
import { createHash } from 'node:crypto';
import { Fault, fields } from './protocol.mjs';
export const MAX_AVATARS = 128;
export const MAX_AVATAR_BYTES = 16 * 1024;
export const MAX_AVATAR_BATCH = 192 * 1024;
export const validAvatarHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const avatarHash = bytes => createHash('sha256').update(bytes).digest('hex');
export function avatarAsset(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12 || bytes.length > MAX_AVATAR_BYTES || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') throw new Fault('INVALID_AVATAR');
  return { hash: avatarHash(bytes), mimeType: 'image/webp', data: bytes.toString('base64') };
}
export function avatarReferences(snapshot) {
  return new Set((snapshot?.workers || []).map(w => w.avatar).filter(validAvatarHash).slice(0, MAX_AVATARS));
}
export function mergeAvatarAssets(previous, snapshot, incoming = []) {
  if (!Array.isArray(incoming) || incoming.length > MAX_AVATARS || Buffer.byteLength(JSON.stringify(incoming)) > MAX_AVATAR_BATCH) throw new Fault('INVALID_AVATARS');
  const refs = avatarReferences(snapshot), next = Object.fromEntries(Object.entries(previous || {}).filter(([key]) => refs.has(key)));
  for (const item of incoming) {
    fields(item, ['hash', 'mimeType', 'data']);
    if (!validAvatarHash(item.hash) || item.mimeType !== 'image/webp' || typeof item.data !== 'string' || item.data.length > Math.ceil(MAX_AVATAR_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.data)) throw new Fault('INVALID_AVATAR');
    const clean = avatarAsset(Buffer.from(item.data, 'base64'));
    if (clean.hash !== item.hash || clean.data !== item.data || !refs.has(item.hash)) throw new Fault('INVALID_AVATAR');
    next[item.hash] = clean;
  }
  return next;
}
