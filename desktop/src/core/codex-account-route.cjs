'use strict';
// Authenticated local-only transport for explicit codex-account:NAME worker bindings. Never fall back to the ordinary app-server.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{createHash,randomBytes}=require('node:crypto'),{spawnSync}=require('node:child_process');
const bad=m=>{throw Error(m);},valid=id=>typeof id==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(id)&&!['default','factory','con','prn','aux','nul','constructor','prototype'].includes(id)&&!/^(com|lpt)\d$/.test(id);
function alias(url){if(typeof url!=='string'||!url.startsWith('codex-account:'))return null;const id=url.slice(14);return valid(id)?id:bad('Invalid registered Codex account');}
function folder(id,home=os.homedir()){
 if(!valid(id))bad('Invalid Codex account');
 const dir=path.join(home,'.ox-factory-codex-accounts',id);
 if(path.relative(dir,fs.realpathSync(dir))||!fs.lstatSync(dir).isDirectory())bad('Invalid Codex account directory');
 return dir;
}
function json(f){const s=fs.lstatSync(f);if(s.isSymbolicLink()||!s.isFile()||s.size>8192)bad('Invalid account service record');return JSON.parse(fs.readFileSync(f,'utf8'));}
function crypt(data,seal){
 if(process.platform!=='win32')return data;
 const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const cmd="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::"+(seal?'Protect':'Unprotect')+"($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))";
 const p=spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',cmd],{input:data.toString('base64'),timeout:8000,windowsHide:true,encoding:'utf8',stdio:['pipe','pipe','ignore']});
 if(p.status!==0||!p.stdout)bad('Local account key unavailable');return Buffer.from(p.stdout.trim(),'base64');
}
function readRoute(id,home){
 const dir=folder(id,home),file=path.join(dir,'gateway.json'),row=json(file);
 if(process.platform!=='win32'&&(fs.statSync(file).mode&0o077))bad('Local account descriptor must be private');
 if(row.id!==id||!Number.isInteger(row.port)||row.port<1024||row.port>65535||typeof row.sealed!=='string'||row.sealed.length>4800)bad('Invalid local account service');
 const receipt=json(path.join(dir,'identity.json'));if(!/^[a-f0-9]{64}$/.test(receipt.key)||receipt.key!==row.identity)bad('Codex account identity changed');
 const key=crypt(Buffer.from(row.sealed,'base64'),false).toString('utf8');if(!/^[a-f0-9]{64}$/.test(key))bad('Invalid local account key');
 return {url:'ws://127.0.0.1:'+row.port,key,identity:row.identity};
}
function socket(id,home){const {url,key,identity}=readRoute(id,home);return {ws:new WebSocket(url,{headers:{Authorization:'Bearer '+key}}),identity};}
function identityKey(account){const v=account?.accountId||account?.id||account?.email;return typeof v==='string'&&v.trim()&&v.length<=1024?createHash('sha256').update(String(account.type)+':'+v.trim().toLowerCase()).digest('hex'):null;}
function pin(dir,key){if(!/^[a-f0-9]{64}$/.test(key))bad('Login required');const f=path.join(dir,'identity.json');try{fs.writeFileSync(f,JSON.stringify({key}),{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}if(json(f).key!==key)bad('This account alias is bound to a different login; use a new alias');}
function persist(dir,id,port,key,identity,pid){const f=path.join(dir,'gateway.json');const stamp=randomBytes(16).toString('hex');const data={id,port,identity,pid,owner:process.pid,stamp,sealed:crypt(Buffer.from(key),true).toString('base64')};
 fs.writeFileSync(f,JSON.stringify(data),{flag:'wx',mode:0o600});return ()=>{try{if(json(f).stamp===stamp)fs.unlinkSync(f);}catch{}};
}
module.exports={alias,folder,readRoute,socket,identityKey,pin,persist};
