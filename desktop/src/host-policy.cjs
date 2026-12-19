'use strict';
const ORIGIN = 'oxdesk://app', ENTRY = ORIGIN + '/index.html';
const mime = { html:'text/html; charset=UTF-8',js:'application/javascript; charset=UTF-8', css:'text/css; charset=UTF-8',
  svg:'image/svg+xml',png:'image/png',webp:'image/webp',woff2:'font/woff2' };
const assets = Object.create(null);
for (const file of require('../renderer/assets.json')) {
  if (typeof file !== 'string' || !/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:[.-][A-Za-z0-9_-]+)*$/.test(file)) throw Error('Invalid static resource name');
  const ext = file.split('.').at(-1);
  if (!Object.hasOwn(mime,ext) || (ext==='html' && file!=='index.html') || Object.hasOwn(assets,'/'+file)) throw Error('Invalid static resource');
  assets['/'+file] = [file,mime[ext]];
}
Object.freeze(assets);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
function assetFor(url, method) {
  if (method !== 'GET') return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'oxdesk:' || u.host !== 'app' || u.username || u.password || u.search || u.hash) return null;
    return Object.hasOwn(assets, u.pathname) ? assets[u.pathname] : null;
  } catch { return null; }
}
function trustedSender(event, wc) {
  const f = event.senderFrame;
  // A hash route is local UI state, never a new document. Child frames have no bridge.
  return Boolean(wc && !wc.isDestroyed() && event.sender === wc && f && f === wc.mainFrame && f.url.split('#')[0] === ENTRY);
}
module.exports = { ORIGIN, ENTRY, CSP, assetFor, trustedSender };
