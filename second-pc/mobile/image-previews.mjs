// Connector-local raster conversion. Never fetch URLs or accept client paths.
import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Fault } from './protocol.mjs';
import { IMAGE_MAX_BYTES } from './web/image-limits.js';

export const IMAGE_PREVIEW_MAX_BYTES = 160 * 1024;
export function createImagePreviews() {
  const cache = new Map(); let engine;
  return async function preview(path, attachment) {
    const info = await stat(path);
    if (!info.isFile() || info.size !== attachment.size || info.size > IMAGE_MAX_BYTES) throw new Fault('IMAGE_TOO_LARGE_OR_INVALID');
    const key = JSON.stringify([path, info.size, info.mtimeMs, info.ctimeMs, attachment.sha256]);
    if (cache.has(key)) return cache.get(key);
    const flight = (async () => {
      engine ||= import('sharp'); const { default: sharp } = await engine;
      const options = { limitInputPixels: 100000000, animated: false };
      for (const edge of [768, 512, 320]) {
        const { data, info: output } = await sharp(path, options).rotate()
          .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 70, effort: 3 }).timeout({ seconds: 5 }).toBuffer({ resolveWithObject: true });
        if (data.length <= IMAGE_PREVIEW_MAX_BYTES) return { mimeType: 'image/webp', size: data.length,
          width: output.width, height: output.height, sha256: createHash('sha256').update(data).digest('hex'), data: data.toString('base64') };
      }
      throw new Fault('IMAGE_PREVIEW_UNAVAILABLE');
    })();
    cache.set(key, flight);
    while (cache.size > 12) cache.delete(cache.keys().next().value);
    try { return await flight; } catch { cache.delete(key); throw new Fault('IMAGE_PREVIEW_UNAVAILABLE'); }
  };
}
