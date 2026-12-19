'use strict';
// Separate explicit host registration. Choosing a history folder NEVER grants code execution.
// Only known factory packaging layout, pinned CLI bytes, path-only personal-provider references.
const fs=require('node:fs/promises'),path=require('node:path'),{createHash}=require('node:crypto');
const {fail}=require('./errors.cjs'),{modelKey}=require('./catalog.cjs');
const parts=['.pi','tools','zcode-source','apps','zcode-cli','packages','cli','dist','zcode.cjs'];
const local=p=>path.isAbsolute(p)&&!p.startsWith('\\\\')&&!p.startsWith('//');
async function inside(root,parts) {
  const p=path.join(root,...parts),real=await fs.realpath(p);
  if(!local(real)||path.relative(p,real)!=='')fail('denied');
  const stat=await fs.stat(real);if(!stat.isFile())fail('invalid');
  return {real,stat};
}
async function inspect(root){
  if(typeof root!=='string'||!local(root))fail('invalid');root=await fs.realpath(root);
  const {real:file,stat}=await inside(root,parts);
  if(stat.size>100*1024*1024)fail('limit');
  const profiles=[];
  for(const suffix of ['', '-max']){
    try{
      const config=await inside(root,['.pi','workers','config','zcode-runtime'+suffix+'.json']);
      if(config.stat.size>65536)continue;
      const r=JSON.parse(await fs.readFile(config.real,'utf8'));
      // Do not use paths/program/flags/environment provided by a request or an untrusted workspace.
      if(!Array.isArray(r.args)||r.args.length!==1||!local(r.args[0])||path.relative(file,r.args[0])!==''||!modelKey(r.model))continue;
      const personal=(await inside(root,['.pi','workers','config','zcode-provider'+suffix+'.json'])).real;
      const builtin=(await inside(root,['.pi','tools','zcode-source','config','provider','zcode-builtin.json'])).real;
      if(!r.env || !local(r.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE) || path.relative(personal,r.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE)!==''
        || !local(r.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE)||path.relative(builtin,r.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE)!=='')continue;
      const id=r.model+(modelKey(r.thinking)?':'+r.thinking:'');
      if(modelKey(id))profiles.push({id,label:r.model+(modelKey(r.thinking)?' · '+r.thinking:''),personal,builtin});
    }catch{/* An absent preset is optional. */}
  }
  if(!profiles.length)fail('incompatible');
  return {root,file,stat,profiles};
}
const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
async function register(dir,root){
  const p=await inspect(root);const ref={root:p.root,sha256:await hash(p.file)};
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  await fs.writeFile(path.join(dir,'zcode-local.json.tmp'),JSON.stringify(ref),{mode:0o600});
  await fs.rename(path.join(dir,'zcode-local.json.tmp'),path.join(dir,'zcode-local.json'));
  return {profiles:p.profiles.length};
}
function zcodeResolver(dir){let memo;return async function(node){
  if(!node)return null;
  try{
    const f=path.join(dir,'zcode-local.json'),s=await fs.lstat(f);
    if(!s.isFile()||s.size>4096)return null;
    const ref=JSON.parse(await fs.readFile(f,'utf8'));if(!/^[a-f0-9]{64}$/.test(ref.sha256))return null;
    const p=await inspect(ref.root),k=[p.file,p.stat.size,p.stat.mtimeMs,p.stat.ctimeMs,ref.sha256].join('\n');
    if(memo!==k){if(await hash(p.file)!==ref.sha256)return null;memo=k;}
    return {file:node,prefix:[p.file],kind:'package',profiles:p.profiles};
  }catch{return null;}
};}
module.exports={register,zcodeResolver};
