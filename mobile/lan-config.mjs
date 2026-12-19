// LAN is an additional, independent Hub. HTTP is an explicit private-LAN mode;
// never downgrade cloud endpoints or merge credentials/queues across Hubs.
import { isIP } from 'node:net';

export function privateIPv4(value) {
  if (typeof value !== 'string' || isIP(value) !== 4) return false;
  const [a, b] = value.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
const number = ip => ip.split('.').reduce((n, v) => ((n << 8) | Number(v)) >>> 0, 0);
export function lanNetwork(address, prefixLength) {
  if (!privateIPv4(address) || !Number.isInteger(prefixLength) || prefixLength < 16 || prefixLength > 30) throw Error('Use a private IPv4 address and a /16 to /30 LAN subnet');
  const mask = (0xffffffff << (32 - prefixLength)) >>> 0, base = (number(address) & mask) >>> 0;
  const first = [24, 16, 8, 0].map(n => (base >>> n) & 255).join('.');
  if (!privateIPv4(first)) throw Error('Subnet must stay within a private network');
  return { cidr: `${first}/${prefixLength}`, contains(ip) {
    const normalized = String(ip || '').replace(/^::ffff:/i, '');
    return privateIPv4(normalized) && ((number(normalized) & mask) >>> 0) === base;
  } };
}
export function validateLanConfig(c) {
  if (c?.version !== 1) throw Error('Invalid LAN configuration');
  lanNetwork(c.address, c.prefixLength);
  for (const p of [c.port, c.setupPort]) if (!Number.isInteger(p) || p < 1024 || p > 65535) throw Error('Invalid LAN port');
  const transport = c.transport ?? 'https';
  if (!['http', 'https'].includes(transport) || c.port === c.setupPort || c.origin !== `${transport}://${c.address}:${c.port}`) throw Error('LAN origin/ports mismatch');
  if (!Array.isArray(c.entries) || c.entries.length > 5) throw Error('Invalid entry list');
  for (const entry of c.entries) {
    const u = new URL(entry.url);
    if (u.origin !== entry.url || u.protocol !== 'https:' || u.username || u.password || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 40) throw Error('Entries must be named HTTPS origins without secrets or paths');
  }
  return c;
}
