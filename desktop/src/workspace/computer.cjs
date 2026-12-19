'use strict';
// "This PC" is a virtual location, not a filesystem path or a drive-wide grant.
const path=require('node:path'),{execFile}=require('node:child_process'),{keys,fail}=require('../core/errors.cjs');
const isId=id=>typeof id==='string'&&/^[A-Z]:$/.test(id);
function fixedLetters(){
  if(process.platform!=='win32'||!process.env.SystemRoot)fail('unsupported');
  const exe=path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const code="[IO.DriveInfo]::GetDrives() | ForEach-Object { if ('Fixed','Removable','Ram','CDRom' -contains $_.DriveType.ToString()) { [Console]::WriteLine($_.Name.Substring(0,2)) } }";
  return new Promise((resolve,reject)=>execFile(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',code],
    {shell:false,windowsHide:true,encoding:'utf8',timeout:4500,maxBuffer:2048},(err,s)=>err?reject(err):resolve(s.trim().split(/\r?\n/).filter(isId))));
}
class Computer{
  constructor(files,enumerate=fixedLetters){this.files=files;this.enumerate=enumerate;this.cached=null;this.inFlight=null;}
  async list(i={}){
    keys(i,[]);if(this.files.mode!=='allowed')return {mode:this.files.mode,drives:[]};
    if(!this.cached||this.cached.expires<Date.now()){
      this.inFlight||=Promise.resolve().then(()=>this.enumerate()).then(ids=>{
        if(!Array.isArray(ids))fail('driveListUnavailable');
        const unique=[...new Set(ids.filter(isId))].sort();this.cached={expires:Date.now()+3000,drives:unique.map(id=>({id,label:id}))};
      }).catch(()=>fail('driveListUnavailable')).finally(()=>{this.inFlight=null;});await this.inFlight;
    }
    return {mode:this.files.mode,drives:this.files.mode==='allowed'?this.cached.drives.map(x=>({...x})):[]};
  }
  async open(i){
    keys(i,['id']);if(!isId(i.id))fail('invalid');
    const {drives}=await this.list();if(!drives.some(d=>d.id===i.id))fail('denied');
    // grant rechecks DeviceType and ACL for this exact root; cached discovery is not authority.
    const result=await this.files.grant(i.id+'\\',{actor:'operator'});
    if(this.files.mode!=='allowed'){this.files.revokeRoot(result.rootId);fail('denied');}
    return result;
  }
}
module.exports={Computer,fixedLetters};
