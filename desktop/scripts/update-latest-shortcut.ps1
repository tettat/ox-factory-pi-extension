# Promote an already-verified LOCAL package. Double-clicking its shortcut launches the
# binary directly (no launcher service, hidden script, network request or elevation).
[CmdletBinding()]
param([string]$Release='', [switch]$VerifyOnly)
$ErrorActionPreference='Stop'
$dist=(Resolve-Path (Join-Path $PSScriptRoot '../dist')).Path
if($Release -and $Release -notmatch '^alpha[1-9][0-9]*$'){throw 'Invalid release directory name'}
$dirs=@(Get-ChildItem -LiteralPath $dist -Directory | Where-Object {$_.Name -match '^alpha[1-9][0-9]*$' -and (!$Release -or $_.Name -eq $Release)} | Sort-Object { [int]($_.Name.Substring(5)) } -Descending)
$target=$null
foreach($dir in $dirs){
  $file=Join-Path $dir.FullName 'LOCAL-RECEIPT.json';if(!(Test-Path -LiteralPath $file -PathType Leaf)){continue}
  $r=Get-Content -Raw -LiteralPath $file | ConvertFrom-Json
  if($r.version -ne ('0.1.0-alpha.'+$dir.Name.Substring(5)) -or $r.extractedPayloadMatches -ne $true -or $r.actualProductUiRestartAndEmployeeRead -ne $true){continue}
  if($r.file -ne ('OxFactory-Desktop-Setup-'+$r.version+'-x64.exe') -or $r.sha256 -notmatch '^[a-f0-9]{64}$'){throw 'Incomplete package receipt'}
  $installer=Join-Path $dir.FullName $r.file
  if((Get-Item -LiteralPath $installer).Length -ne $r.bytes -or (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -ne $r.sha256){throw 'Installer differs from reviewed package'}
  $target=(Get-Item -LiteralPath (Join-Path $dir.FullName 'win-unpacked/OxFactoryDesktopPreview.exe')).FullName
  # New receivers include the verified unpacked binary/ASAR digests (alpha.9 predated those fields).
  if($r.executableSha256 -and (Get-FileHash -LiteralPath $target).Hash -ne $r.executableSha256){throw 'Executable differs from reviewed package'}
  if($r.nativeImageHelperSha256 -and (Get-FileHash -LiteralPath (Join-Path (Split-Path $target) 'resources/native/OxImagePreview.exe')).Hash -ne $r.nativeImageHelperSha256){throw 'Image helper differs from reviewed package'}
  if($r.asarSha256 -and (Get-FileHash -LiteralPath (Join-Path (Split-Path $target) 'resources/app.asar')).Hash -ne $r.asarSha256){throw 'Payload differs from reviewed package'}
  break
}
if(!$target){throw 'No verified local desktop build'}
$desktop=[Environment]::GetFolderPath('DesktopDirectory')
if(!(Test-Path -LiteralPath $desktop -PathType Container)){throw 'Desktop is unavailable'}
$link=Join-Path $desktop '牛马工厂（最新版）.lnk'
$ws=New-Object -ComObject WScript.Shell
$sc=$ws.CreateShortcut($link)
if((Test-Path -LiteralPath $link) -and $sc.TargetPath -ne $target -and !([IO.Path]::GetFullPath($sc.TargetPath).StartsWith($dist+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -and $sc.TargetPath -match '\\alpha[0-9]+\\win-unpacked\\OxFactoryDesktopPreview\.exe$')){
  throw 'This shortcut belongs to another app; refusing to replace it'
}
if(!$VerifyOnly){
  $sc.TargetPath=$target;$sc.WorkingDirectory=Split-Path $target;$sc.Arguments='';$sc.IconLocation=$target+',0';$sc.WindowStyle=1
  $sc.Description='牛马工厂桌面客户端 · 最新已验收版';$sc.Save()
}
$read=$ws.CreateShortcut($link)
if(!(Test-Path -LiteralPath $link -PathType Leaf) -or $read.TargetPath -ne $target -or $read.Arguments){throw 'Latest shortcut not set to verified release'}
[PSCustomObject]@{version=$r.version;shortcut=$link;verified=$true}
