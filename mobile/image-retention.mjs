// Hub-only transient byte retention. Never touches factory originals, talk
// history, uploaded attachment IDs or the client's durable image cache.
export const IMAGE_RELAY_TTL = 120000;
const binary = c => c?.action?.startsWith('image.') && Boolean(c.body?.data || c.result?.data?.data || c.result?.data?.preview?.data);
const deadline = c => ['queued', 'delivering'].includes(c.state) ? c.expiresAt : Date.parse(c.finishedAt) + IMAGE_RELAY_TTL;
export function nextImageSweep(state) {
  const times = Object.values(state.commands || {}).filter(binary).map(deadline).filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}
export function expireImagePayloads(state, now = Date.now()) {
  let changed = false;
  for (const c of Object.values(state.commands || {})) {
    if (!binary(c) || !(deadline(c) <= now)) continue;
    if (c.body?.data) c.body.data = '';
    if (['queued', 'delivering'].includes(c.state)) {
      c.result = { ok: false, error: 'COMMAND_EXPIRED', mayHaveExecuted: c.state === 'delivering' };
      c.state = 'failed'; c.finishedAt = new Date(now).toISOString();
    } else c.result = { ok: true, data: { released: true } };
    changed = true;
  }
  return changed;
}
