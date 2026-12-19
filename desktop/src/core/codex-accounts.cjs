'use strict';
// Operator-created login directories. Identifiers are aliases, never emails, OAuth tokens or user-supplied paths.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');
const {fail}=require('./errors.cjs');
const valid=id=>typeof id==='string' && /^[a-z][a-z0-9-]{0,31}$/.test(id) && !['con','prn','aux','nul','constructor','prototype'].includes(id) && !/^(com|lpt)[0-9]$/.test(id);
const label=v=>typeof v==='string'&&v.trim()&&v.trim().length<=48&&!/[\0-\x1f\x7f]/.test(v);
function dir(p){try{const s=fs.lstatSync(p);if(s.isSymbolicLink()||!s.isDirectory()||path.relative(p,fs.realpathSync(p))!=='')fail('denied');return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
function localExisting(p){return typeof p==='string'&&path.isAbsolute(p)&&!p.startsWith('\\\\')&&!p.startsWith('//')&&dir(p);}
function data(p){const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.size>2048)fail('denied');return JSON.parse(fs.readFileSync(p,'utf8'));}
const unusableEntry=e=>e instanceof SyntaxError||['ENOENT','ENOTDIR','EACCES','EPERM','ELOOP','invalid','notFound','denied'].includes(e?.code);
function atomic(p,v){const tmp=p+'.'+randomUUID()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(v),{flag:'wx',mode:0o600});try{fs.renameSync(tmp,p);}finally{fs.rmSync(tmp,{force:true});}}
function codexAccounts({home=os.homedir(),factoryHome=process.env.OX_CODEX_ISOLATED_HOME||path.join(home,'.ox-factory-codex')}={}){
  const base=path.join(home,'.ox-factory-codex-accounts'),pref=path.join(base,'selected.json');
  const builtin=id=>id==='default'||id==='factory';
  function init(){if(!dir(base)){try{fs.mkdirSync(base,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}}if(!dir(base))fail('denied');}
  function resolve(id){
    if(!valid(id))fail('invalid');
    if(id==='default')return {id,label:'桌面默认',home:path.join(home,'.codex')};
    if(id==='factory'){if(!path.isAbsolute(factoryHome)||!dir(factoryHome))fail('notFound');return {id,label:'工厂当前',home:factoryHome};}
    if(!dir(base))fail('notFound');const p=path.join(base,id);
    if(!dir(p))fail('notFound');
    const row=data(path.join(p,'profile.json'));if(!row||row.id!==id||!label(row.label))fail('invalid');
    const location=row.external||path.join(p,'home');if(typeof location!=='string'||!path.isAbsolute(location)||location.startsWith('\\\\')||location.startsWith('//')||!dir(location))fail('notFound');
    return {id,label:row.label,home:location,external:Boolean(row.external)};
  }
  function selection(){if(!dir(base))return 'default';let r;try{r=data(pref);}catch(e){if(e.code==='ENOENT')return 'default';throw e;}if(!r||!valid(r.id))fail('invalid');resolve(r.id);return r.id;}
  function scanCatalog(){
    let skipped=0;
    const items=[];const add=id=>{const {label,external}=resolve(id),canLogin=!builtin(id)&&!external;items.push({id,label,loginAllowed:canLogin,canLogin,builtin:builtin(id),external:!!external});};add('default');
    const one=fn=>{try{fn();}catch(e){if(!unusableEntry(e))throw e;skipped++;}};
    one(()=>{if(path.isAbsolute(factoryHome)&&dir(factoryHome)&&path.relative(path.join(home,'.codex'),factoryHome)!=='')add('factory');});
    // A raw CODEX_HOME or a probe directory is not an account registration.
    // Resolve each child independently; never inspect auth or repair anything on disk.
    if(dir(base))for(const x of fs.readdirSync(base,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)))if(x.isDirectory()&&valid(x.name)&&!builtin(x.name)){one(()=>add(x.name));}
    let defaultId=null;
    one(()=>{defaultId=selection();});
    return {value:{items,defaultId},skipped};
  }
  function list(){return scanCatalog().value;}
  function create(id,title,existing){
    if(existing!==undefined&&(typeof existing!=='string'||!path.isAbsolute(existing)||existing.startsWith('\\\\')||existing.startsWith('//')||!dir(existing)))fail('invalid');
    if(!valid(id)||builtin(id)||!label(title))fail('invalid');init();const p=path.join(base,id),tmp=path.join(base,'.new-'+randomUUID());
    if(fs.existsSync(p))fail('conflict');fs.mkdirSync(tmp,{mode:0o700});try{
      fs.mkdirSync(path.join(tmp,'home'),{mode:0o700});
      fs.writeFileSync(path.join(tmp,'home','config.toml'),'cli_auth_credentials_store = "file"\n',{flag:'wx',mode:0o600});
      fs.writeFileSync(path.join(tmp,'profile.json'),JSON.stringify({id,label:title.trim(),...(existing?{external:path.resolve(existing)}:{})}),{flag:'wx',mode:0o600});fs.renameSync(tmp,p);
    }finally{for(const f of ['home/config.toml','profile.json'])fs.rmSync(path.join(tmp,f),{force:true});if(fs.existsSync(tmp)){fs.rmdirSync(path.join(tmp,'home'));fs.rmdirSync(tmp);}}
    return {id,label:title.trim()};
  }
  function setDefault(id){resolve(id);init();atomic(pref,{id});return list();}
  function pin(id,digest){if(!builtin(id)){resolve(id);const route=require('./codex-account-route.cjs');try{route.pin(route.folder(id,home),digest);}catch{fail('codexLoginChanged');}}}
  return {list,scanCatalog,resolve,selection,create,setDefault,pin};
}
function loginArgs(a){return a && !a.external && a.id!=='default' && a.id!=='factory'?['-c','cli_auth_credentials_store="file"']:[];}
function profileEnv(base,account){return {...base,CODEX_HOME:account.home,CODEX_SQLITE_HOME:account.home};}
module.exports={codexAccounts,profileEnv,loginArgs,valid,localExisting};
