// Only materialized, request-bound talk attachments may become ACP image blocks.
// No caller paths, remote URLs, new disk copies, or base64 in job records.
import { createHash } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import {
  materializeTalkAttachments, normalizeTalkAttachmentMentions, orderTalkAttachmentsForMentions,
  TALK_IMAGE_MAX_COUNT, TALK_IMAGE_STORAGE_MAX_BYTES,
} from './talk-attachments.mjs';

const MiB = 1024 * 1024;
export const AGY_IMAGE_SINGLE_BYTES = 2 * MiB;
export const AGY_IMAGE_TURN_BYTES = 4 * MiB;
const maxPixels = 100_000_000;
const mimes = new Map([['png','image/png'],['jpeg','image/jpeg'],['webp','image/webp'],['gif','image/gif']]);
const invalid = () => Error('AGY 图片附件无效、已变化或不属于这次发送，请重新选图');
let codec;
function rasterCodec() {
  if (codec !== undefined) return codec;
  // Standalone extension uses its own optional dependency. In the combined hub
  // the Mobile Connector already ships the same codec; no hardcoded install path.
  for (const manifest of [new URL('./package.json',import.meta.url),new URL('./mobile/package.json',import.meta.url)]) {
    if (existsSync(manifest)) try { return codec = createRequire(manifest)('sharp'); } catch {}
  }
  return codec = null;
}

async function verifiedBytes(a, root, signal) {
  if (!Number.isSafeInteger(a.size) || a.size < 1 || a.size > TALK_IMAGE_STORAGE_MAX_BYTES ||
      !/^[0-9a-f]{64}$/.test(a.sha256)) throw invalid();
  // readMetadata already checked the generated storageName. Additionally reject
  // symlinks/reparse points and read/hash from a single open descriptor.
  const path = join(root,a.storageName);
  let f;
  try {
    signal?.throwIfAborted();
    if ((await realpath(path)) !== path || !(await lstat(path)).isFile()) throw invalid();
    f = await open(path,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const st = await f.stat();
    if (!st.isFile() || st.size !== a.size) throw invalid();
    const data = Buffer.allocUnsafe(st.size);
    const hash = createHash('sha256');
    for (let offset=0; offset<data.length;) {
      signal?.throwIfAborted();
      const {bytesRead:n} = await f.read(data,offset,Math.min(256*1024,data.length-offset),offset);
      if (!n) throw invalid();
      hash.update(data.subarray(offset,offset+n)); offset+=n;
    }
    if (hash.digest('hex') !== a.sha256) throw invalid();
    return data;
  } catch { signal?.throwIfAborted(); throw invalid(); }
  finally { await f?.close(); }
}

async function imageBlock(a, root, budget, signal) {
  const bytes = await verifiedBytes(a,root,signal);
  const sharp = rasterCodec();
  if (!sharp) throw Error('本机缺少 AGY 图片解码器，请安装工厂的 sharp 依赖；本轮未发送');
  const openImage = () => sharp(bytes,{limitInputPixels:maxPixels,animated:false,failOn:'error'});
  let data, mimeType;
  try {
    const info = await openImage().metadata();
    if (mimes.get(info.format)!==a.mimeType || !info.width || !info.height || info.width*info.height>maxPixels) throw invalid();
    signal?.throwIfAborted();
    if (info.format==='png' && bytes.length<=budget && Math.max(info.width,info.height)<=4096) {
      // Re-encode to strip metadata and validate actual pixels, preserving crisp text.
      data=await openImage().rotate().png().timeout({seconds:8}).toBuffer(); mimeType='image/png';
    }
    if (!data || data.length>budget) {
      mimeType='image/jpeg';
      // Normalize orientation and animated formats (first frame) for the model.
      // The stored original, checksum and the phone's 50 MiB limit are unchanged.
      for (const [edge,quality] of [[3072,88],[2304,80],[1600,75],[1024,68]]) {
        signal?.throwIfAborted();
        data=await openImage().rotate().resize(edge,edge,{fit:'inside',withoutEnlargement:true})
          .flatten({background:'#fff'}).jpeg({quality}).timeout({seconds:8}).toBuffer();
        if (data.length<=budget) break;
      }
    }
  } catch { signal?.throwIfAborted(); throw Error('AGY 无法解码该图片（支持 PNG、JPEG、WebP、GIF，最多 1 亿像素）；本轮未发送'); }
  if (!data?.length || data.length>budget) throw Error('图片超出 AGY 单轮视觉输入预算，请缩小图片或分次发送');
  return {type:'image',mimeType,data:data.toString('base64')};
}

// Serialize conversions per process so concurrent camera uploads cannot decode
// six 50 MiB originals in parallel per worker. Never cache originals or renditions.
let tail=Promise.resolve();
export function makeAgyImagePrompt({workersDir,attachments=[],attachmentMentions=[],task='',signal},text) {
  if (!attachments.length) return undefined;
  return () => {
    const prepare=async()=>{
      signal?.throwIfAborted();
      const rid=attachments[0]?.requestId;
      if (!workersDir || !rid || typeof rid!=='string' || attachments.length>TALK_IMAGE_MAX_COUNT ||
          new Set(attachments.map(a=>a.id)).size!==attachments.length || attachments.some(a=>a.requestId!==rid)) throw invalid();
      let found,root;
      try {
        found=materializeTalkAttachments(workersDir,attachments,{requestId:rid});
        root=await realpath(join(workersDir,'attachments','web-talk'));
        if (found.some((a,i)=>attachments[i]?.path && resolve(attachments[i].path)!==resolve(a.path))) throw invalid();
      } catch { throw invalid(); }
      const mentions=normalizeTalkAttachmentMentions(task,found,attachmentMentions);
      const ordered=orderTalkAttachmentsForMentions(task,found,mentions);
      const tokens=new Map(mentions.map(m=>[m.attachmentId,m.token]));
      const mapping=mentions.length?'\n图片引用顺序：'+ordered.map((a,i)=>'第'+(i+1)+'张'+(tokens.has(a.id)?' = '+tokens.get(a.id):'')).join('；'):'';
      const blocks=[{type:'text',text:(String(text||'').trim()||'请查看随附图片。')+mapping}];
      const budget=Math.min(AGY_IMAGE_SINGLE_BYTES,Math.floor(AGY_IMAGE_TURN_BYTES/ordered.length));
      for (const a of ordered) blocks.push(await imageBlock(a,root,budget,signal));
      signal?.throwIfAborted();
      return blocks;
    };
    const ready=tail.then(prepare);
    tail=ready.then(()=>{},()=>{});
    return ready;
  };
}
