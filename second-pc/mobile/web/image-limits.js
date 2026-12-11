// A 50 MiB original is carried as small authenticated commands, never one JSON body.
export const IMAGE_MAX_BYTES = 50 * 1024 * 1024;
export const IMAGE_CHUNK_BYTES = 2 * 1024 * 1024;
export const IMAGE_INLINE_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
