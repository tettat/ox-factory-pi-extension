'use strict';
// Migration tooling only. Fixed System32 PowerShell with binary stdin/stdout; no draft, key,
// paths or dynamic script fragments go on the command line, into logs or into a renderer.
const path=require('node:path'),{spawnSync}=require('node:child_process');
function dpapi(bytes,encrypt){
  if(process.platform!=='win32'||!Buffer.isBuffer(bytes)||bytes.length>2200000)throw Error('input unavailable');
  const action=encrypt?'Protect':'Unprotect',source=[
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security;",
    '$m=New-Object IO.MemoryStream;[Console]::OpenStandardInput().CopyTo($m);',
    '$r=[Security.Cryptography.ProtectedData]::'+action+'($m.ToArray(),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);',
    '[Console]::OpenStandardOutput().Write($r,0,$r.Length);',
  ].join('');
  const r=spawnSync(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',source],
    {input:bytes,windowsHide:true,timeout:10000,maxBuffer:3*1024*1024});
  if(r.status!==0||!r.stdout?.length)throw Error('DPAPI unavailable');return r.stdout;
}
module.exports={dpapi};
