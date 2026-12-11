// Called only AFTER runtime/operation ownership authorization. Local image output
// for Codex's view_image; never print base64 into a model's text transcript.
import {mkdirSync,writeFileSync,readdirSync,statSync,unlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
export function phoneControlResult(workersDir,result,{now=Date.now()}={}) {
  const c=result?.command,frame=c?.result?.data;
  if(c?.action!=='control.capture'||c.state!=='done'||c.result?.ok!==true||!frame?.base64)return result;
  if(!/^[A-Za-z0-9_-]{8,100}$/.test(c.operationId)||frame.mimeType!=='image/jpeg'||typeof frame.base64!=='string'||frame.base64.length>190000||!/^[A-Za-z0-9+/]*={0,2}$/.test(frame.base64))throw Error('CONTROL_IMAGE_INVALID');
  const bytes=Buffer.from(frame.base64,'base64');
  if(bytes.length<4||bytes.length>140000||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255)throw Error('CONTROL_IMAGE_INVALID');
  const dir=join(resolve(workersDir),'phone-tools-frames');mkdirSync(dir,{recursive:true,mode:0o700});
  const files=readdirSync(dir).filter(x=>/^[A-Za-z0-9_-]{8,100}\.jpg$/.test(x)).map(name=>({name,at:statSync(join(dir,name)).mtimeMs})).sort((a,b)=>b.at-a.at);
  files.forEach((f,i)=>{if(i>=127||now-f.at>120000)unlinkSync(join(dir,f.name));});
  const imagePath=join(dir,c.operationId+'.jpg');writeFileSync(imagePath,bytes,{mode:0o600});
  const summary=structuredClone(result);delete summary.command.result.data.base64;
  Object.assign(summary.command.result.data,{imagePath,imageInstruction:'Use view_image on imagePath to observe. chatImage, if present, can be included verbatim in your reply for the source Android phone. Input is only dispatched; capture again to verify effects.'});
  return summary;
}
