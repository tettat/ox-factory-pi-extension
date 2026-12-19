'use strict';
// Real files, real Chromium decoders. This harness runs only in a disposable product workbench.
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
function largeBmp(w=1366,h=1200){const stride=(w*3+3)&~3,len=54+stride*h,b=Buffer.alloc(len,0);
  b.write('BM');b.writeUInt32LE(len,2);b.writeUInt32LE(54,10);b.writeUInt32LE(40,14);b.writeInt32LE(w,18);b.writeInt32LE(h,22);
  b.writeUInt16LE(1,26);b.writeUInt16LE(24,28);b.writeUInt32LE(stride*h,34);b.fill(116,54);return b;}
function movingGif(){return Buffer.from('47494638396101000100800000000000ffffff'+
  '21f90400050000002c0000000001000100000202440100'+'21f90400050000002c00000000010001000002024c0100'+'3b','hex');}
async function verify(win,dir,run){
  const dataUrl=async(type)=>await win.webContents.executeJavaScript("(()=>{const c=document.createElement('canvas');c.width=5;c.height=3;const x=c.getContext('2d');x.fillStyle='#2060b0';x.fillRect(0,0,5,3);return c.toDataURL("+JSON.stringify(type)+");})()");
  for(const [name,w,h,bytes] of [['animated.gif',1,1,movingGif()],['wide.bmp',1366,1200,largeBmp()],['ordinary.jpg',5,3,'image/jpeg'],['ordinary.webp',5,3,'image/webp']]){
    let data=bytes;if(typeof data==='string'){const url=await dataUrl(data);if(!url.startsWith('data:'+data+';base64,'))throw Error('fixture codec unavailable');data=Buffer.from(url.split(',')[1],'base64');}
    const file=path.join(dir,name);fs.writeFileSync(file,data);
    await run("const before=q('files-preview-img')?.getAttribute('src');await call('links.open',{target:"+JSON.stringify(pathToFileURL(file).href)+"});"+
      "await until(()=>{const img=q('files-preview-img');return img&&!img.hidden&&img.complete&&img.naturalWidth==="+w+"&&img.naturalHeight==="+h+"&&img.src!==before&&img.src.startsWith('oxdesk://app/file-preview/');},'actual local image decode: "+name+"');");
  }
  const big=path.join(dir,'large-at-original.bmp');fs.writeFileSync(big,largeBmp(4096,2400));
  await run("await call('links.open',{target:"+JSON.stringify(pathToFileURL(big).href)+"});"+
    "await until(()=>{const e=q('files-preview-img');return e?.src.includes('/local-tiles/')&&e.complete&&e.naturalWidth===1600;},'large image fit did not decode');"+
    "const tile=new Image();tile.src=q('files-preview-img').src.replace(/fit$/,'5/3');await tile.decode();"+
    "if(tile.naturalWidth!==256||tile.naturalHeight!==96)throw Error('incorrect original-scale tile');"+
    "const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;const ctx=canvas.getContext('2d');ctx.drawImage(tile,255,95,1,1,0,0,1,1);"+
    "if(ctx.getImageData(0,0,1,1).data[0]!==116)throw Error('wrong edge pixel');"+
    "q('files-img-zoom-btn').click();await until(()=>!q('files-tiled-wrap').hidden&&[...q('files-tiled-canvas').querySelectorAll('img')].some(i=>i.complete&&i.naturalWidth>0),'no interactive original zoom');"+
    "const vp=q('files-tiled-viewport');vp.scrollTo(vp.scrollWidth,vp.scrollHeight);vp.dispatchEvent(new Event('scroll'));"+
    "await until(()=>[...q('files-tiled-canvas').querySelectorAll('img')].some(i=>i.src.endsWith('/5/3')&&i.complete&&i.naturalWidth===256),'no tile at end of pan');");
  const txt=path.join(dir,'long-public.txt');fs.writeFileSync(txt,'PAGE_ONE '+('A'.repeat(65536))+' PAGE_TWO');
  await run("await call('links.open',{target:"+JSON.stringify(pathToFileURL(txt).href)+"});"+
    "await until(()=>!q('files-text-pager').hidden&&q('files-preview-text').textContent.startsWith('PAGE_ONE'),'paged text did not open');"+
    "q('files-page-next-btn').click();await until(()=>q('files-preview-text').textContent.endsWith('PAGE_TWO')&&!q('files-preview-text').textContent.includes('PAGE_ONE'),'no actual second text page');"+
    "q('files-page-prev-btn').click();await until(()=>q('files-preview-text').textContent.startsWith('PAGE_ONE'),'could not return to first text page');");
}
module.exports={verify,largeBmp,movingGif};
