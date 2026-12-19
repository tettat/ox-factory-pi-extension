// Only registered local raster files / inline raster images. Never fetch a URL
// or accept a phone-supplied path; SVG and filesystem escapes are not avatars.
import { readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { avatarAsset, MAX_AVATARS } from './avatar-assets.mjs';
const LIMIT = 8 * 1024 * 1024;
const inside = (root, file) => { const r = relative(root, file); return r && r !== '..' && !r.startsWith('../') && !r.startsWith('..\\') && !isAbsolute(r); };
const raster = bytes => bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 || /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6)) || bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
export function createFactoryAvatars({ workersDir, avatarDir = process.env.OX_FACTORY_AVATAR_DIR || join(workersDir, 'avatars'), now = Date.now, convert } = {}) {
  const cache = new Map(); let current = [], engine;
  async function thumbnail(bytes) {
    if (!raster(bytes)) throw Error('INVALID_RASTER');
    if (convert) return convert(bytes);
    engine ||= import('sharp');
    const { default: sharp } = await engine;
    return sharp(bytes, { limitInputPixels: 16000000, animated: false }).rotate().resize(96, 96, { fit: 'cover' }).webp({ quality: 70, effort: 3 }).timeout({ seconds: 3 }).toBuffer();
  }
  async function one(source) {
    if (typeof source !== 'string' || !source || source.length > Math.ceil(LIMIT / 3) * 4 + 64) return null;
    let key, read;
    if (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(source)) {
      key = source;
      read = async () => { const b64 = source.slice(source.indexOf(',') + 1); const bytes = Buffer.from(b64, 'base64'); if (!bytes.length || bytes.length > LIMIT || bytes.toString('base64') !== b64) throw Error('INVALID_INLINE'); return bytes; };
    } else {
      if (!source.startsWith('/api/avatars/') || source.length > 512) return null;
      const name = decodeURIComponent(source.slice('/api/avatars/'.length));
      if (!name || /[\\/\u0000?#:]/.test(name) || !/\.(png|jpe?g|webp|gif)$/i.test(name)) return null;
      const root = await realpath(resolve(avatarDir)), file = await realpath(join(root, name));
      if (!inside(root, file)) return null;
      const info = await stat(file);
      if (!info.isFile() || info.size > LIMIT) return null;
      key = JSON.stringify([file, info.mtimeMs, info.ctimeMs, info.size]);
      read = async () => { const bytes = await readFile(file); if (bytes.length > LIMIT) throw Error('IMAGE_LIMIT'); return bytes; };
    }
    const hit = cache.get(key);
    if (hit && (hit.value || hit.retryAt > now())) return hit.value;
    try {
      const value = avatarAsset(await thumbnail(await read()));
      cache.set(key, { value });
      while (cache.size > MAX_AVATARS * 2) cache.delete(cache.keys().next().value);
      return value;
    } catch { cache.set(key, { value: null, retryAt: now() + 60000 }); return null; }
  }
  return {
    async describe(workers) {
      const refs = new Map(), assets = new Map(), entries = workers.filter(w => w.avatar).slice(0, MAX_AVATARS); let index = 0;
      // Bounded decoding; an invalid / unavailable image cannot take messaging down.
      await Promise.all([0, 1].map(async () => { while (index < entries.length) { const w = entries[index++]; try { const value = await one(w.avatar); if (value) { refs.set(String(w.name || w.id), value.hash); assets.set(value.hash, value); } } catch {} } }));
      current = [...assets.values()]; return refs;
    },
    assets: () => current,
  };
}
