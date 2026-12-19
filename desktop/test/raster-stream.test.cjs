'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {Files}=require('../src/workspace/files.cjs');
const raster=require('../src/workspace/raster.cjs');

function makePng({width=4,height=4,bitDepth=8,colorType=6,idatSize=16,includeIend=true,acTL=false}={}){
  const sig=Buffer.from('89504e470d0a1a0a','hex');
  const ihdr=Buffer.alloc(25);
  ihdr.writeUInt32BE(13,0);
  ihdr.write('IHDR',4,'ascii');
  ihdr.writeUInt32BE(width,8);
  ihdr.writeUInt32BE(height,12);
  ihdr[16]=bitDepth;ihdr[17]=colorType;ihdr[18]=0;ihdr[19]=0;ihdr[20]=0;
  ihdr.writeUInt32BE(0x12345678,21);
  const chunks=[sig,ihdr];
  if(acTL){
    const actl=Buffer.alloc(20);
    actl.writeUInt32BE(8,0);actl.write('acTL',4,'ascii');actl.writeUInt32BE(2,8);actl.writeUInt32BE(0,12);
    chunks.push(actl);
  }
  if(idatSize>0){
    const idat=Buffer.alloc(12+idatSize,0x5a);
    idat.writeUInt32BE(idatSize,0);
    idat.write('IDAT',4,'ascii');
    idat.writeUInt32BE(0x87654321,8+idatSize);
    chunks.push(idat);
  }
  if(includeIend){
    chunks.push(Buffer.from('0000000049454e44ae426082','hex'));
  }
  return Buffer.concat(chunks);
}

function makeJpeg({width=8,height=6}={}){
  const b=Buffer.alloc(32);
  b[0]=0xff;b[1]=0xd8;
  b[2]=0xff;b[3]=0xe0;b.writeUInt16BE(8,4);b.write('JFIF\0',6,'ascii');
  b[12]=0xff;b[13]=0xc0;b.writeUInt16BE(11,14);b[16]=8;
  b.writeUInt16BE(height,17);b.writeUInt16BE(width,19);b[21]=3;
  b[25]=0xff;b[26]=0xd9;
  return b;
}

function makeWebp({width=10,height=12,animated=false}={}){
  const b=Buffer.alloc(38);
  b.write('RIFF',0,'ascii');
  b.writeUInt32LE(30,4);
  b.write('WEBP',8,'ascii');
  b.write('VP8X',12,'ascii');
  b.writeUInt32LE(10,16);
  b[20]=animated?2:0;
  b.writeUIntLE(width-1,24,3);
  b.writeUIntLE(height-1,27,3);
  return b;
}

function makeBmp({width=4,height=4,topDown=false,bpp=24,compression=0,dibSize=40,padBytes=0}={}){
  const absH=Math.abs(height);
  const maskBytes=dibSize===40&&compression===3?12:0;
  const paletteEntries=bpp<=8?(1<<bpp):0;
  const offBits=14+dibSize+maskBytes+paletteEntries*4;
  const rowStride=Math.floor((width*bpp+31)/32)*4;
  const pixelBytes=rowStride*absH;
  const total=offBits+pixelBytes+padBytes;
  const b=Buffer.alloc(total,0x2a);
  b.fill(0,0,offBits);
  b[0]=0x42;b[1]=0x4d;
  b.writeUInt32LE(total,2);
  b.writeUInt32LE(0,6);
  b.writeUInt32LE(offBits,10);
  b.writeUInt32LE(dibSize,14);
  b.writeInt32LE(width,18);
  b.writeInt32LE(topDown?-absH:absH,22);
  b.writeUInt16LE(1,26);
  b.writeUInt16LE(bpp,28);
  b.writeUInt32LE(compression,30);
  b.writeUInt32LE(pixelBytes,34);
  return b;
}

function makeGif({
  canvasWidth=8,canvasHeight=8,frames=1,frameWidth=canvasWidth,frameHeight=canvasHeight,
  left=0,top=0,lzwCodeSize=2,frameDataBytes=4,commentBytes=0,trailer=true,trailingExtra=0
}={}){
  const parts=[];
  const head=Buffer.alloc(13+6);
  head.write('GIF89a',0,'ascii');
  head.writeUInt16LE(canvasWidth,6);
  head.writeUInt16LE(canvasHeight,8);
  head[10]=0x80; // 2-entry GCT (6 bytes)
  head[11]=0;head[12]=0;
  // 6 bytes GCT
  head[13]=0;head[14]=0;head[15]=0;head[16]=255;head[17]=255;head[18]=255;
  parts.push(head);

  if(frames>1){
    // NETSCAPE2.0 loop extension
    parts.push(Buffer.from('21ff0b4e45545343415045322e300301000000','hex'));
  }
  if(commentBytes>0){
    const hdr=[Buffer.from([0x21,0xfe])];
    let rem=commentBytes;
    while(rem>0){
      const chunk=Math.min(255,rem);
      const sub=Buffer.alloc(1+chunk,0x41);
      sub[0]=chunk;
      hdr.push(sub);
      rem-=chunk;
    }
    hdr.push(Buffer.from([0x00]));
    parts.push(Buffer.concat(hdr));
  }
  for(let i=0;i<frames;i++){
    // GCE
    parts.push(Buffer.from([0x21,0xf9,0x04,0x04,0x05,0x00,0x00,0x00]));
    // Image Descriptor
    const desc=Buffer.alloc(10);
    desc[0]=0x2c;
    desc.writeUInt16LE(left,1);
    desc.writeUInt16LE(top,3);
    desc.writeUInt16LE(frameWidth,5);
    desc.writeUInt16LE(frameHeight,7);
    desc[9]=0x00;
    parts.push(desc);
    parts.push(Buffer.from([lzwCodeSize]));
    let rem=frameDataBytes;
    while(rem>0){
      const chunk=Math.min(255,rem);
      const sub=Buffer.alloc(1+chunk,0x4c);
      sub[0]=chunk;
      parts.push(sub);
      rem-=chunk;
    }
    parts.push(Buffer.from([0x00]));
  }
  if(trailer)parts.push(Buffer.from([0x3b]));
  if(trailingExtra>0)parts.push(Buffer.alloc(trailingExtra,0x99));
  return Buffer.concat(parts);
}

async function withWorkspace(fn){
  const base=await fs.mkdtemp(path.join(__dirname,'tmp-oxdesk-raster-'));
  const workDir=path.join(base,'workspace');
  const stateDir=path.join(base,'state');
  await fs.mkdir(workDir,{recursive:true});
  await fs.mkdir(stateDir,{recursive:true});
  try{
    const files=new Files({
      dir:stateDir,
      mode:'allowed',
      driveType:async()=>'fixed',
      homedir:()=>path.join(base,'fake-home'),
      env:{SystemRoot:'C:\\Windows',APPDATA:'C:\\FakeProtected\\Roam',LOCALAPPDATA:'C:\\FakeProtected\\Local'}
    });
    const {rootId}=await files.grant(workDir);
    await fn({base,workDir,stateDir,files,rootId});
  }finally{
    await fs.rm(base,{recursive:true,force:true});
  }
}

async function streamAll(files,id,info){
  const chunks=[];
  let offset=0,calls=0;
  for(;;){
    const res=await files.imageChunk({id,stamp:info.stamp,offset});
    assert.ok(res,`expected chunk at offset ${offset}`);
    const raw=Buffer.from(res.data,'base64');
    assert.ok(raw.length>0&&raw.length<=raster.MAX_CHUNK_BYTES);
    assert.ok(Buffer.byteLength(res.data)<=raster.MAX_PIPE_BASE64_BYTES);
    chunks.push(raw);
    calls++;
    assert.equal(res.nextOffset,offset+raw.length);
    offset=res.nextOffset;
    if(res.done)break;
  }
  assert.equal(offset,info.size);
  return {buffer:Buffer.concat(chunks),calls};
}

test('supports PNG, JPEG, WebP, Windows BMP, static & animated GIF with imageInfo/imageChunk and legacy image()',async()=>{
  await withWorkspace(async({workDir,files,rootId})=>{
    const samples=[
      {name:'small.png',mime:'image/png',buf:makePng({width:16,height:12,idatSize:64})},
      {name:'small.jpg',mime:'image/jpeg',buf:makeJpeg({width:32,height:24})},
      {name:'small.webp',mime:'image/webp',buf:makeWebp({width:20,height:15})},
      {name:'rgb24.bmp',mime:'image/bmp',buf:makeBmp({width:12,height:10,bpp:24})},
      {name:'topdown32.bmp',mime:'image/bmp',buf:makeBmp({width:9,height:7,topDown:true,bpp:32,compression:3})},
      {name:'v4-16bit.bmp',mime:'image/bmp',buf:makeBmp({width:11,height:9,bpp:16,dibSize:108})},
      {name:'v5-32bit.bmp',mime:'image/bmp',buf:makeBmp({width:8,height:8,bpp:32,dibSize:124})},
      {name:'pal8.bmp',mime:'image/bmp',buf:makeBmp({width:16,height:16,bpp:8})},
      {name:'static.gif',mime:'image/gif',buf:makeGif({canvasWidth:16,canvasHeight:16,frames:1})},
      {name:'anim.gif',mime:'image/gif',buf:makeGif({canvasWidth:24,canvasHeight:20,frames:4,frameDataBytes:32})}
    ];
    for(const s of samples){
      const p=path.join(workDir,s.name);
      await fs.writeFile(p,s.buf);
      const prev=await files.preview({rootId,path:s.name});
      assert.equal(prev.kind,'image',`expected image preview for ${s.name}`);
      assert.equal(prev.size,s.buf.length);
      assert.equal(prev.canOpenSystem,true);
      const id=raster.previewKey(prev.url,'GET');
      assert.ok(id,`expected valid preview UUID URL for ${s.name}`);

      const info=await files.imageInfo(id);
      assert.ok(info,`expected imageInfo for ${s.name}`);
      assert.equal(info.mime,s.mime);
      assert.equal(info.size,s.buf.length);
      assert.equal(typeof info.stamp,'string');
      assert.ok(info.stamp.length>=16);
      assert.ok(!info.stamp.includes(s.name)&&!info.stamp.toLowerCase().includes(workDir.toLowerCase()),'stamp must not leak file path');

      const streamed=await streamAll(files,id,info);
      assert.deepEqual(streamed.buffer,s.buf);

      const legacy=await files.image(id);
      assert.ok(legacy,`expected legacy files.image(id) to work for small ${s.name}`);
      assert.equal(legacy.mime,s.mime);
      assert.ok(Buffer.byteLength(legacy.data)<=raster.MAX_PIPE_BASE64_BYTES);
      assert.deepEqual(Buffer.from(legacy.data,'base64'),s.buf);
    }
  });
});

test('streams >4MiB images up to 24MiB via 512KiB chunks while blocking single-JSON files.image() bypass and avoiding full-file reads',async()=>{
  const openHandles=new Set();
  const readSizes=[];
  const trackedFs={
    ...fs,
    async open(p,flags){
      const fh=await fs.open(p,flags);
      openHandles.add(fh);
      return {
        stat:()=>fh.stat(),
        async read(buf,offset,length,position){
          readSizes.push(length);
          return fh.read(buf,offset,length,position);
        },
        async close(){
          openHandles.delete(fh);
          return fh.close();
        }
      };
    }
  };

  const base=await fs.mkdtemp(path.join(__dirname,'tmp-oxdesk-large-'));
  try{
    const files=new Files({
      dir:base,
      fs:trackedFs,
      mode:'allowed',
      driveType:async()=>'fixed',
      homedir:()=>path.join(base,'home'),
      env:{SystemRoot:'C:\\Windows',APPDATA:'C:\\FakeProtected\\Roam',LOCALAPPDATA:'C:\\FakeProtected\\Local'}
    });
    const {rootId}=await files.grant(base);

    // 1. >4MiB PNG (approx 5.2 MiB)
    const bigPng=makePng({width:12000,height:2500,idatSize:5*1024*1024+200000});
    assert.ok(bigPng.length>4*1024*1024&&bigPng.length<=24*1024*1024);
    await fs.writeFile(path.join(base,'large.png'),bigPng);

    readSizes.length=0;
    const prev=await files.preview({rootId,path:'large.png'});
    assert.equal(prev.kind,'image');
    assert.equal(openHandles.size,0,'must not hold long-lived file handles after preview');
    assert.ok(Math.max(...readSizes)<=512,'precheck on large PNG must not full-read file');

    const id=raster.previewKey(prev.url,'GET');
    assert.equal(await files.image(id),null,'legacy files.image(id) must reject >4MiB image so single JSON never bypasses limit');
    assert.equal(openHandles.size,0);

    readSizes.length=0;
    const info=await files.imageInfo(id);
    assert.ok(info);
    assert.equal(info.mime,'image/png');
    assert.equal(info.size,bigPng.length);
    assert.equal(openHandles.size,0);
    assert.ok(Math.max(...readSizes)<=512,'imageInfo on large PNG must not full-read file');

    readSizes.length=0;
    const streamed=await streamAll(files,id,info);
    assert.equal(streamed.calls,Math.ceil(bigPng.length/raster.MAX_CHUNK_BYTES));
    assert.deepEqual(streamed.buffer,bigPng);
    assert.equal(openHandles.size,0,'must close file handle after every chunk');
    assert.ok(Math.max(...readSizes)<=raster.MAX_CHUNK_BYTES,'chunk reader must never read more than 512KiB in one read');

    // 2. >4MiB BMP (1200 x 1200 x 3 = 4,320,000 + 54 bytes)
    const bigBmp=makeBmp({width:1200,height:1200,bpp:24});
    assert.ok(bigBmp.length>4*1024*1024);
    await fs.writeFile(path.join(base,'large.bmp'),bigBmp);
    const bmpPrev=await files.preview({rootId,path:'large.bmp'});
    assert.equal(bmpPrev.kind,'image');
    const bmpId=raster.previewKey(bmpPrev.url,'GET');
    assert.equal(await files.image(bmpId),null);
    const bmpInfo=await files.imageInfo(bmpId);
    assert.equal(bmpInfo.mime,'image/bmp');
    const bmpStreamed=await streamAll(files,bmpId,bmpInfo);
    assert.deepEqual(bmpStreamed.buffer,bigBmp);

    // 3. >4MiB Animated GIF (valid 3 frames, 4.3 MiB LZW payload)
    const bigGif=makeGif({canvasWidth:64,canvasHeight:64,frames:3,frameDataBytes:1450000});
    assert.ok(bigGif.length>4*1024*1024);
    await fs.writeFile(path.join(base,'large.gif'),bigGif);
    readSizes.length=0;
    const gifPrev=await files.preview({rootId,path:'large.gif'});
    assert.equal(gifPrev.kind,'image');
    assert.ok(Math.max(...readSizes)<=65536,'GIF precheck uses windowed scan, never full-reading 4.3MiB into one buffer');
    const gifId=raster.previewKey(gifPrev.url,'GET');
    assert.equal(await files.image(gifId),null);
    const gifInfo=await files.imageInfo(gifId);
    assert.equal(gifInfo.mime,'image/gif');
    const gifStreamed=await streamAll(files,gifId,gifInfo);
    assert.deepEqual(gifStreamed.buffer,bigGif);
  }finally{
    await fs.rm(base,{recursive:true,force:true});
  }
});

test('enforces 24MiB size limit, 16384 max side, 40MP single frame, and GIF total frame / cumulative canvas decode cost limits',async()=>{
  await withWorkspace(async({workDir,files,rootId})=>{
    // Within new geometry limits (> old 8192 / 24MP, <= new 16384 / 40MP)
    const allowedWide=makePng({width:16384,height:2000,idatSize:32}); // 32.768 MP <= 40MP
    await fs.writeFile(path.join(workDir,'wide-ok.png'),allowedWide);
    const okPrev=await files.preview({rootId,path:'wide-ok.png'});
    assert.equal(okPrev.kind,'image');

    const badCases=[
      // Side > 16384
      {name:'side-over.png',buf:makePng({width:16385,height:10})},
      {name:'side-over.bmp',buf:makeBmp({width:16385,height:1,bpp:8})},
      {name:'side-over.jpg',buf:makeJpeg({width:10,height:16385})},
      {name:'side-over.webp',buf:makeWebp({width:16385,height:10})},
      {name:'side-over.gif',buf:makeGif({canvasWidth:16385,canvasHeight:10,frames:1})},
      // Single frame pixels > 40MP (8000 * 5001 = 40,008,000 > 40,000,000)
      {name:'mp-over.png',buf:makePng({width:8000,height:5001})},
      {name:'mp-over.jpg',buf:makeJpeg({width:8000,height:5001})},
      {name:'mp-over.webp',buf:makeWebp({width:8000,height:5001})},
      {name:'mp-over.gif',buf:makeGif({canvasWidth:8000,canvasHeight:5001,frames:1})},
      // GIF total frames > MAX_GIF_FRAMES (256)
      {name:'too-many-frames.gif',buf:makeGif({canvasWidth:4,canvasHeight:4,frames:raster.MAX_GIF_FRAMES+1,frameDataBytes:2})},
      // GIF cumulative logical canvas decode cost > MAX_GIF_PIXELS (100MP):
      // Logical canvas 4000x3000 = 12MP (valid single frame <= 40MP), 9 frames => 108MP > 100MP, even with 2x2 sub-frames!
      {name:'canvas-bomb.gif',buf:makeGif({canvasWidth:4000,canvasHeight:3000,frames:9,frameWidth:2,frameHeight:2,frameDataBytes:2})},
      // GIF frame outside logical screen bounds
      {name:'frame-oob.gif',buf:makeGif({canvasWidth:16,canvasHeight:16,frames:1,frameWidth:10,frameHeight:10,left:8,top:8})},
      // Unverifiable animated formats (animated WebP, APNG)
      {name:'anim.webp',buf:makeWebp({width:32,height:32,animated:true})},
      {name:'apng.png',buf:makePng({width:32,height:32,acTL:true})}
    ];

    for(const c of badCases){
      await fs.writeFile(path.join(workDir,c.name),c.buf);
      const res=await files.preview({rootId,path:c.name});
      assert.equal(res.kind,'unsupported',`expected ${c.name} to be rejected in preview`);
      assert.equal(res.url,undefined);
    }

    // File > 24MiB (sparse or allocated 24MiB + 64B)
    const over24Path=path.join(workDir,'over24m.png');
    const fh=await fs.open(over24Path,'w');
    try{
      const head=makePng({width:16,height:16,idatSize:16,includeIend:false});
      await fh.write(head,0,head.length,0);
      await fh.truncate(raster.MAX_RASTER_BYTES+64);
    }finally{await fh.close();}
    const over24Prev=await files.preview({rootId,path:'over24m.png'});
    assert.equal(over24Prev.kind,'unsupported');
  });
});

test('rejects corrupted, truncated, wrong-format, disguised extension, SVG, HTML, and executable files',async()=>{
  await withWorkspace(async({workDir,files,rootId})=>{
    const validPng=makePng({width:8,height:8,idatSize:32});
    const validGif=makeGif({canvasWidth:8,canvasHeight:8,frames:2,frameDataBytes:16});
    const validBmp=makeBmp({width:8,height:8,bpp:24});
    const validWebp=makeWebp({width:8,height:8});
    const validJpeg=makeJpeg({width:8,height:8});

    const cases=[
      // SVG / HTML / Executable / Script
      {name:'vector.svg',buf:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>')},
      {name:'svg-as.png',buf:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>')},
      {name:'html-as.gif',buf:Buffer.from('<!DOCTYPE html><html><body><script>alert(1)</script></body></html>')},
      {name:'exe-as.bmp',buf:Buffer.from('4d5a90000300000004000000ffff0000b8000000000000004000000000000000','hex')},
      {name:'cmd-as.png',buf:Buffer.from('@echo off\r\ncalc.exe\r\n')},
      // Disguised / mismatched extensions
      {name:'gif-in.png',buf:validGif},
      {name:'png-in.bmp',buf:validPng},
      {name:'bmp-in.gif',buf:validBmp},
      {name:'webp-in.jpg',buf:validWebp},
      // Truncated files
      {name:'trunc-short.png',buf:validPng.subarray(0,20)},
      {name:'trunc-iend.png',buf:validPng.subarray(0,validPng.length-6)},
      {name:'trunc-pixels.bmp',buf:validBmp.subarray(0,validBmp.length-4)},
      {name:'trunc-notrailer.gif',buf:makeGif({canvasWidth:8,canvasHeight:8,frames:2,trailer:false})},
      {name:'trunc-midframe.gif',buf:validGif.subarray(0,validGif.length-5)},
      {name:'trunc-riff.webp',buf:validWebp.subarray(0,32)},
      {name:'trunc-sof.jpg',buf:validJpeg.subarray(0,18)},
      // Corrupted headers / blocks
      {name:'zero-frames.gif',buf:makeGif({canvasWidth:8,canvasHeight:8,frames:0})},
      {name:'bad-lzw.gif',buf:makeGif({canvasWidth:8,canvasHeight:8,frames:1,lzwCodeSize:15})},
      {name:'empty-lzw.gif',buf:makeGif({canvasWidth:8,canvasHeight:8,frames:1,frameDataBytes:0})},
      {name:'trailing-junk.gif',buf:makeGif({canvasWidth:8,canvasHeight:8,frames:1,trailingExtra:4})},
      {name:'bad-planes.bmp',buf:(()=>{const b=Buffer.from(validBmp);b.writeUInt16LE(2,26);return b;})()},
      {name:'bad-bpp.bmp',buf:(()=>{const b=Buffer.from(validBmp);b.writeUInt16LE(12,28);return b;})()},
      {name:'bad-comp.bmp',buf:(()=>{const b=Buffer.from(validBmp);b.writeUInt32LE(1,30);return b;})()}
    ];

    for(const c of cases){
      await fs.writeFile(path.join(workDir,c.name),c.buf);
      const prev=await files.preview({rootId,path:c.name});
      assert.notEqual(prev.kind,'image',`must not preview ${c.name} as image`);
      assert.equal(prev.url,undefined);
    }
  });
});

test('enforces sequential chunk offsets, stamp binding, mid-stream file replacement/modification, and root/broad revocation',async()=>{
  await withWorkspace(async({workDir,files,rootId})=>{
    // Create a 1.2 MiB PNG (3 chunks: 512KiB, 512KiB, ~200KiB)
    const buf1=makePng({width:64,height:64,idatSize:1200000});
    const filePath=path.join(workDir,'stream.png');
    await fs.writeFile(filePath,buf1);

    const prev=await files.preview({rootId,path:'stream.png'});
    const id=raster.previewKey(prev.url,'GET');
    const info=await files.imageInfo(id);
    assert.ok(info);

    // Reject invalid inputs and out-of-order / skipped offsets
    assert.equal(await files.imageInfo('not-a-uuid'),null);
    assert.equal(await files.imageChunk(null),null);
    assert.equal(await files.imageChunk({id,stamp:info.stamp,offset:-1}),null);
    assert.equal(await files.imageChunk({id,stamp:info.stamp,offset:0,extra:1}),null);
    assert.equal(await files.imageChunk({id,stamp:'wrong-stamp',offset:0}),null);
    assert.equal(await files.imageChunk({id,stamp:info.stamp,offset:raster.MAX_CHUNK_BYTES}),null,'must reject skipping offset 0');
    assert.equal(await files.imageChunk({id,stamp:info.stamp,offset:100}),null,'must reject non-sequential offset');

    // Read chunk 0
    const c0=await files.imageChunk({id,stamp:info.stamp,offset:0});
    assert.ok(c0&&!c0.done);
    assert.equal(c0.nextOffset,raster.MAX_CHUNK_BYTES);

    // Reject skipping chunk 1 to chunk 2
    assert.equal(await files.imageChunk({id,stamp:info.stamp,offset:raster.MAX_CHUNK_BYTES*2}),null);

    // Mid-stream file replacement stops streaming with old stamp
    const buf2=makePng({width:32,height:32,idatSize:900000});
    await fs.writeFile(filePath,buf2);
    assert.equal(await files.imageChunk({id,stamp:info.stamp,offset:c0.nextOffset}),null,'must stop when file is replaced mid-stream');
    assert.equal(await files.imageChunk({id,stamp:info.stamp,offset:0}),null,'old stamp must remain invalid after replacement');

    // Re-fetching imageInfo binds new stamp for the replaced valid image
    const info2=await files.imageInfo(id);
    assert.ok(info2);
    assert.notEqual(info2.stamp,info.stamp);
    assert.equal(info2.size,buf2.length);
    const c2_0=await files.imageChunk({id,stamp:info2.stamp,offset:0});
    assert.ok(c2_0&&!c2_0.done);

    // Mid-stream root revocation stops streaming immediately
    files.revokeRoot(rootId);
    assert.equal(await files.imageChunk({id,stamp:info2.stamp,offset:c2_0.nextOffset}),null);
    assert.equal(await files.imageInfo(id),null);
    assert.equal(await files.image(id),null);
  });
});

test(' enforces broad access revocation and single-file grant directory isolation',async()=>{
  await withWorkspace(async({workDir,files})=>{
    const aPath=path.join(workDir,'a.bmp');
    const bPath=path.join(workDir,'b.bmp');
    await fs.writeFile(aPath,makeBmp({width:16,height:16,bpp:24}));
    await fs.writeFile(bPath,makeBmp({width:16,height:16,bpp:24}));

    // Single-file grant via grantTarget only exposes a.bmp, never sibling b.bmp
    const singleGrant=await files.grantTarget(aPath,'ui');
    const prevA=await files.preview(singleGrant);
    assert.equal(prevA.kind,'image');
    await assert.rejects(()=>files.preview({rootId:singleGrant.rootId,path:'b.bmp'}),err=>err.code==='denied');

    // Directory cannot be previewed as file
    const dirGrant=await files.grant(workDir);
    await assert.rejects(()=>files.preview({rootId:dirGrant.rootId,path:''}),err=>err.code==='invalid');

    // Broad root revocation via setFileAccess(false) stops active image stream
    const broadTarget=await files.operatorTarget(bPath,'operator');
    const prevB=await files.preview(broadTarget,'operator');
    assert.equal(prevB.kind,'image');
    const idB=raster.previewKey(prevB.url,'GET');
    const infoB=await files.imageInfo(idB);
    assert.ok(infoB);
    files.setFileAccess(false);
    assert.equal(await files.imageInfo(idB),null);
    assert.equal(await files.imageChunk({id:idB,stamp:infoB.stamp,offset:0}),null);
  });
});
