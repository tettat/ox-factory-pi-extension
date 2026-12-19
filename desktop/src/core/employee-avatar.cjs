'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

// The current factory roster uses local PNG portraits. Unsupported references
// remain absent; renderer input never becomes a filename, URL, or network fetch.
const ORIGIN = 'oxdesk://app/avatars/';
const MAX_BYTES = 8 * 1024 * 1024;
const PNG = Buffer.from('89504e470d0a1a0a','hex');
const norm = p => process.platform === 'win32' ? p.toLowerCase() : p;
function avatarRef(employeeId, ref) {
  if (typeof ref !== 'string' || ref.length > 512 || !ref.startsWith('/api/avatars/')) return null;
  let name;
  try { name = decodeURIComponent(ref.slice('/api/avatars/'.length)); } catch { return null; }
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,170}\.png$/iu.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) return null;
  const key = createHash('sha256').update(employeeId+'\0'+name).digest('hex');
  return {key, name, url:ORIGIN+key};
}
function avatarKey(url, method) {
  if (method !== 'GET' || typeof url !== 'string' || !url.startsWith(ORIGIN)) return null;
  const key=url.slice(ORIGIN.length);
  return /^[a-f0-9]{64}$/.test(key) && key.length===64 ? key : null;
}
class Portraits {
  constructor(thumbnail) { this.thumbnail=thumbnail; this.cache=new Map(); }
  async read(root, ref) {
    if (!root || !ref || !this.thumbnail) return null;
    const file=path.join(root,'avatars',ref.name);
    try {
      if (norm(await fs.realpath(file))!==norm(file)) return null;
      const stat=await fs.lstat(file);
      if (!stat.isFile() || stat.size<33 || stat.size>MAX_BYTES) return null;
      const rev=ref.key+':'+stat.mtimeMs+':'+stat.size;
      if (this.cache.has(rev)) return this.cache.get(rev);
      const f=await fs.open(file,'r'); let b;
      try {
        const opened=await f.stat();
        if (opened.dev!==stat.dev || opened.ino!==stat.ino || opened.size!==stat.size || norm(await fs.realpath(file))!==norm(file)) return null;
        b=Buffer.alloc(stat.size);let n=0;
        while(n<b.length){const {bytesRead}=await f.read(b,n,b.length-n,n);if(!bytesRead)return null;n+=bytesRead;}
      } finally { await f.close(); }
      if (!b.subarray(0,8).equals(PNG) || b.readUInt32BE(8)!==13 || b.toString('ascii',12,16)!=='IHDR') return null;
      const w=b.readUInt32BE(16),h=b.readUInt32BE(20);
      if(!w || !h || w>4096 || h>4096 || w*h>16_000_000) return null;
      const out=this.thumbnail(b);
      if(!Buffer.isBuffer(out) || !out.length || out.length>64*1024) return null;
      if(this.cache.size>=128)this.cache.delete(this.cache.keys().next().value);
      this.cache.set(rev,out);return out;
    } catch {return null;}
  }
}
module.exports={avatarRef,avatarKey,Portraits};
