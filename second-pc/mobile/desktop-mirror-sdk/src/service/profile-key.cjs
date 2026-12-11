'use strict';
const {spawnSync}=require('node:child_process'),path=require('node:path');
const {fail}=require('../core/errors.cjs');
// Windows DPAPI CurrentUser: both the shell and background service can unwrap the
// same key despite separate Chromium profiles. No secret in argv, logs or an env var.
const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
function crypt(data,protect){
  const action=protect?'Protect':'Unprotect';
  const body="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"+
    "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());"+
    "$r=[Security.Cryptography.ProtectedData]::"+action+"($b,[Text.Encoding]::UTF8.GetBytes('ox-desktop-local-v1'),[Security.Cryptography.DataProtectionScope]::CurrentUser);"+
    "[Console]::Write([Convert]::ToBase64String($r))";
  const r=spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(body,'utf16le').toString('base64')],
    {input:data.toString('base64'),encoding:'utf8',windowsHide:true,shell:false,timeout:10000,maxBuffer:16384});
  if(r.error||r.status!==0||!r.stdout||!/^[A-Za-z0-9+/]+=*$/.test(r.stdout))fail('denied');
  return Buffer.from(r.stdout,'base64');
}
module.exports={isEncryptionAvailable:()=>process.platform==='win32',encryptString:s=>crypt(Buffer.from(s),true),decryptString:b=>crypt(b,false).toString('utf8')};
