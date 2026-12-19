'use strict';
const {createHash}=require('node:crypto'),{fail}=require('../core/errors.cjs');
const PAGE=65536;
const TEXT=/\.(?:txt|md|markdown|csv|tsv|log|js|mjs|cjs|ts|tsx|jsx|kt|kts|css|scss|less|html?|json|jsonl|ndjson|ya?ml|toml|ini|conf|properties|xml|svg|tex|sql|py|java|cs|c|cc|cpp|h|hpp|rs|go|sh|ps1|rb|swift|lua|dart|vue|svelte|gradle)$/i;
const stamp=s=>createHash('sha256').update([s.size,s.dev,s.ino,s.mtimeMs,s.ctimeMs].join(':')).digest('hex').slice(0,32);
async function page(files,ref,actor,offset,expected){
  if(!Number.isSafeInteger(offset)||offset<0||offset!==0&&!expected||expected!=null&&(typeof expected!=='string'||!/^[a-f0-9]{32}$/.test(expected)))fail('invalid');
  const p=await files.open(ref,actor);const probe=!TEXT.test(p);if(probe&&!files.readOpts?.(actor)?.operatorRead)fail('unsupported');
  const file=await files.fs.open(p,'r');
  const read=async(b,at)=>{let n=0;while(n<b.length){const {bytesRead:k}=await file.read(b,n,b.length-n,at+n);if(!k)break;n+=k;}return b.subarray(0,n);};
  try{
    const st=await file.stat(),version=stamp(st);
    if(!st.isFile()||expected&&expected!==version||stamp(await files.fs.stat(p))!==version)fail('fileContextExpired');
    if(offset>st.size||offset===st.size&&offset!==0)fail('invalid');
    const header=await read(Buffer.alloc(4),0),utf16=header[0]===255&&header[1]===254?'le':header[0]===254&&header[1]===255?'be':null;
    const bom=utf16?2:header[0]===239&&header[1]===187&&header[2]===191?3:0;
    const at=offset||bom;if(utf16&&(at-bom)%2!==0)fail('invalid');
    const buf=await read(Buffer.alloc(Math.min(Math.max(0,st.size-at),PAGE+4)),at);
    let end=Math.min(buf.length,PAGE);
    if(!utf16){if(buf.subarray(0,end).includes(0))fail('unsupported');if(offset&&(buf[0]&192)===128)fail('invalid');
      // Don't cut a multi-byte character at the edge. Return the exact next byte cursor.
      if(at+end<st.size){const orig=end;while(end>0&&end>orig-4&&(buf[end]&192)===128)end--;if(end===orig-4)fail('unsupported');}
    }else{
      if(buf.length%2&&at+buf.length===st.size)fail('unsupported');
      end-=end%2;
      if(end>=2&&at+end<st.size){const last=utf16==='le'?buf.readUInt16LE(end-2):buf.readUInt16BE(end-2);
        if(last>=0xd800&&last<=0xdbff)end-=2;}
    }
    if(end===0&&at<st.size)fail('fileContextExpired');
    const slice=buf.subarray(0,end),text=utf16?(utf16==='be'?slice.swap16():slice).toString('utf16le'):slice.toString('utf8');
    if(probe&&/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(text))fail('unsupported');
    if(utf16&&text.includes('\0'))fail('unsupported');
    if(stamp(await file.stat())!==version||await files.open(ref,actor)!==p)fail('fileContextExpired');
    return {text,offset,nextOffset:at+end<st.size?at+end:null,size:st.size,version};
  }finally{await file.close();}
}
module.exports={page,PAGE,TEXT};
