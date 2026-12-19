'use strict';
const path=require('node:path'),{uuid,keys,fail}=require('../core/errors.cjs'),{interactiveUrl,localOrigin}=require('./browser.cjs'),{safeAbsolute,nativeCandidate,safeName,operatorName}=require('./files.cjs');
const destinations=['tab','system'];
const isOperator=actor=>actor==='ui'||actor==='operator';
class OpeningPrefs{
  constructor(db){this.db=db;db.exec('CREATE TABLE IF NOT EXISTS desktop_opening(kind TEXT PRIMARY KEY,destination TEXT NOT NULL)');}
  get(){const out={web:'tab',files:'tab'};for(const r of this.db.prepare('SELECT * FROM desktop_opening').all())if(Object.hasOwn(out,r.kind)&&destinations.includes(r.destination))out[r.kind]=r.destination;return out;}
  set(i){keys(i,['web','files']);const entries=Object.entries(i);if(!entries.length||entries.some(([,v])=>!destinations.includes(v)))fail('invalid');
    this.db.exec('BEGIN IMMEDIATE');try{for(const [k,v] of entries)this.db.prepare('INSERT OR REPLACE INTO desktop_opening VALUES(?,?)').run(k,v);this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}return this.get();}
}
const badChars=/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
function classify(raw,opts={}){
  if(typeof raw!=='string'||!raw||raw!==raw.trim()||raw.length>8192||badChars.test(raw))fail('linkUnsupported');
  if(/^(?:localhost(?=[:/?#]|$)|[a-z0-9.-]+\.(?:localhost|local|lan|home|internal)(?=[:/?#]|$)|[0-9]+\.|\[)/i.test(raw)&&localOrigin('http://'+raw))raw='http://'+raw;
  if(/^https?:/i.test(raw)){if(!interactiveUrl(raw))fail('linkUnsupported');return {kind:'web',url:new URL(raw).href};}
  let s=raw,line;const anchor=/#L([1-9]\d{0,6})(?:[-:]L?\d{1,7})?$/i.exec(s);
  if(anchor){line=Number(anchor[1]);s=s.slice(0,anchor.index);}
  if(/^file:/i.test(s)){
    // Require a local URI, never touch a remote host/UNC share, device path or shell URI.
    s=s.replace(/^file:\/\/localhost\//i,'file:///');
    if(!/^file:\/\/\/(?![\\/])/i.test(s)||/[?#\\]/.test(s))fail('linkUnsupported');
    s=s.slice(7);
  }else if(!/^(?:\/?[a-z]:[\\/])/i.test(s)&&/^[a-z][a-z0-9+.-]*:/i.test(s))fail('linkUnsupported');
  if(/%(?:2f|5c|00)/i.test(s))fail('linkUnsupported');
  try{s=decodeURIComponent(s);}catch{if(/^file:/i.test(raw))fail('linkUnsupported');}
  if(!s||s.length>2048||badChars.test(s)||/^[\\/]{2}/.test(s))fail('linkUnsupported');
  const suffix=/(\.[\w-]{1,12}):([1-9]\d{0,6})(?::\d{1,7})?$/.exec(s);
  if(suffix){line??=Number(suffix[2]);s=s.slice(0,suffix.index)+suffix[1];}
  if(/^\/[a-z]:[\\/]/i.test(s))s=s.slice(1);
  if(path.isAbsolute(s))return {kind:'absolute',path:safeAbsolute(s,opts),line};
  if(/^[\\/]|\w:/.test(s))fail('linkUnsupported');
  s=s.replace(/\\/g,'/').replace(/\/$/,'');if(!s||!s.split('/').every(t=>t==='.'||t==='..'||(opts.operatorRead?operatorName:safeName)(t)))fail('linkUnsupported');
  return {kind:'relative',path:s,line};
}
class Links{
  constructor(db,files,bus){this.files=files;this.bus=bus;this.prefs=new OpeningPrefs(db);}
  async open(i,actor='ui'){
    keys(i,['target','rootId','basePath','destination']);
    const isOp=isOperator(actor),allowBroad=isOp&&this.files.mode==='allowed';
    const pathOpts=this.files.pathOpts?this.files.pathOpts({allowBroad,operatorRead:allowBroad}):{allowBroad,operatorRead:allowBroad};
    const target=classify(i.target,pathOpts),{kind}=target;
    if(i.destination!==undefined&&!destinations.includes(i.destination)||i.rootId!==undefined&&!uuid(i.rootId)||i.basePath!==undefined&&(typeof i.basePath!=='string'||!i.rootId))fail('invalid');
    if(i.rootId&&this.files.wasBroad?.(i.rootId)&&!isOp)fail('denied');
    const destination=i.destination||this.prefs.get()[kind==='web'?'web':'files'];
    const ask=(name,input)=>this.bus.ask('native.command',name,input),confirm=async(detail,label)=>{
      await this.bus.ask('approval','links.open',{label,detail,capabilities:['仅此次打开']});
    };
    if(kind==='web'){
      if(destination==='tab'&&!isOp&&localOrigin(target.url))await confirm(target.url,'允许打开本机或局域网页面？');
      if(destination==='tab'){await this.bus.ask('ui.command','ui.tab.open',{kind:'browser',url:target.url});return {opened:'browser'};}
      if(!isOp)await confirm(target.url,'允许用系统浏览器打开？');
      await ask('links.systemWeb',{url:target.url});return {opened:'system'};
    }
    let ref,consented=false;
    const authorized=async p=>{const known=this.files.scope(p,actor);if(known)return known;
      if(allowBroad)return this.files.operatorTarget(p,actor);
      await confirm(p,destination==='system'?'用系统应用打开这个本地目标？':'允许查看这个本地文件或文件夹？');
      const result=await this.files.grantTarget(p,actor);consented=true;return result;
    };
    if(kind==='absolute'){
      ref=await authorized(target.path);
    }else{
      const hasRoot=i.rootId&&this.files.roots.has(i.rootId)&&(!this.files.isBroad?.(i.rootId)||allowBroad);
      const grant=hasRoot?{rootId:i.rootId}:await ask('files.choose',isOp?{}:{actor});
      if(!grant?.rootId)fail('cancelled');
      if(this.files.wasBroad?.(grant.rootId)&&!isOp){this.files.revokeRoot?.(grant.rootId);fail('denied');}
      try{ref=this.files.relative(grant.rootId,i.basePath||'',target.path,actor);}
      catch(e){
        if(!allowBroad||!hasRoot||e.code!=='denied'||!target.path.split('/').includes('..'))throw e;
        // The clicked file is allowed to point into a sibling directory. The destination still
        // undergoes local-drive, protected-path, symlink and normal OS permission checks.
        const base=i.basePath||'';
        if(base&&!base.split('/').every(pathOpts.operatorRead?operatorName:safeName))throw e;
        ref=await authorized(safeAbsolute(path.resolve(this.files.roots.get(grant.rootId),base,target.path),pathOpts));
      }
      // A document-only grant cannot read its siblings. An explicit link to another file
      // can independently request that one file without silently granting the parent directory.
      if(this.files.only.has(ref.rootId)&&ref.path!==this.files.only.get(ref.rootId))
        ref=await authorized(safeAbsolute(path.join(this.files.roots.get(ref.rootId),ref.path),pathOpts));
    }
    if(destination==='system'){
      const p=await nativeCandidate(await this.files.open(ref,actor),pathOpts);
      if(!isOp&&!consented)await confirm(p,'允许用系统应用打开？');
      await ask('links.systemFile',{path:p});return {opened:'system'};
    }
    const location=await this.files.describe(ref,actor);await this.bus.ask('ui.command','files.reveal',{...location,...(target.line?{line:target.line}:{})});return {opened:'files'};
  }
}
module.exports={Links,OpeningPrefs,classify};
