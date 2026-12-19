// Collaboration flow entry for local employees, including instructions arriving from a paired phone.
// Only delegates to the distributed desktop employee CLI; no shell/UI keys, DB access or alternate transport.
import {existsSync,readFileSync,statSync,mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
const exec=promisify(execFile),here=dirname(fileURLToPath(import.meta.url));
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const help='list | get 模板ID | runs [模板ID] | run 运行ID | start 模板ID [--json JSON 或 --file 参数.json] | stop 运行ID [--json JSON 或 --file 参数.json]。start 参数可含 input、bindings、occupancyOverrides、operationId；重试沿用原 operationId。';
function findEmployeeCli(){
 const paths=[join(here,'desktop','scripts','desktop-tools.cjs'),join(here,'..','projects','factory-desktop','desktop','scripts','desktop-tools.cjs')];
 if(process.env.LOCALAPPDATA)paths.push(join(process.env.LOCALAPPDATA,'Programs','ox-factory-desktop-preview','resources','desktop-tools','cli.cjs'));
 const file=paths.find(p=>existsSync(p)&&statSync(p).isFile());if(!file)throw Error('未找到本机桌面员工工具。');return file;
}
async function invoke(name,input){
 const f=findEmployeeCli(),args=['call','flows.'+name];let dir,file;
 try{if(Object.keys(input).length){const s=JSON.stringify(input);if(s.length>8000){dir=mkdtempSync(join(tmpdir(),'ox-flow-input-'));file=join(dir,'input.json');writeFileSync(file,s,{flag:'wx',mode:0o600});args.push('--file',file);}else args.push('--json',s);}
  const {stdout}=await exec(process.execPath,[f,...args],{shell:false,windowsHide:true,maxBuffer:4*1024*1024,timeout:30000});return JSON.parse(stdout);
 }catch(e){throw Error(String(e.stderr||'桌面核心未返回结果').trim().slice(0,256));}finally{if(file&&existsSync(file))unlinkSync(file);if(dir)rmdirSync(dir);}
}
export async function execute(args,call=invoke){
 const [name,...rest]=args;
 if(!name||name==='help')return {usage:help,cli:'node '+JSON.stringify(fileURLToPath(import.meta.url).split('\\').join('/')),guide:'guide 读取流程说明；运行 ID 来自 start 或 runs。'};
 const key=({get:'id',runs:'templateId',run:'id',start:'templateId',stop:'runId'})[name];if(!['list','guide','get','runs','run','start','stop'].includes(name))throw Error(help);
 const input={};if(key&&(rest.length||name!=='runs')){const id=rest.shift();if(!UUID.test(id||''))throw Error('请使用'+(key==='runId'||name==='run'?'运行':'模板')+' ID');input[key]=id;}
 if(rest.length){const [flag,value]=rest;if(!['start','stop'].includes(name)||rest.length!==2||!['--file','--json'].includes(flag))throw Error(help);
  if(flag==='--file'&&(!statSync(value).isFile()||statSync(value).size>180000))throw Error('参数文件格式或大小不正确');
  const obj=JSON.parse(flag==='--file'?readFileSync(value,'utf8').replace(/^\uFEFF/,''):value),allowed=name==='start'?['operationId','input','bindings','occupancyOverrides']:['operationId'];
  if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!allowed.includes(k)))throw Error('参数不符合 '+name+' 的格式');Object.assign(input,obj);
 }
 if(name==='start'||name==='stop'){
  if(input.operationId===undefined)input.operationId=randomUUID();if(!UUID.test(input.operationId))throw Error('operationId 需要使用 UUID');
  let x;try{x=await call(name,input);}catch(e){throw Error(e.message+'（operationId: '+input.operationId+'）');}
  return {runId:x.id,templateId:x.templateId,title:x.title,state:x.state,waitReason:x.waitReason||null,operationId:input.operationId};
 }
 return call(name,input);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
 execute(process.argv.slice(2)).then(v=>console.log(JSON.stringify(v,null,2)),e=>{console.error(e.message);process.exitCode=1;});
