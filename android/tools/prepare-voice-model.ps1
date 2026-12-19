param([string]$Root=(Split-Path $PSScriptRoot -Parent))
$ErrorActionPreference='Stop'
$dir=Join-Path $Root 'app/src/main/assets/asr'
$file=Join-Path $dir 'vosk-model-small-cn-0.22.zip'
$hash='3af8b0e7e0f835ae9d414ce5df580237a3cfb08d586c9fbbb0f7ff29ad5b14ba'
New-Item -ItemType Directory -Force $dir | Out-Null
if(!(Test-Path -LiteralPath $file)) {
  & curl.exe --fail --location --retry 2 'https://alphacephei.com/vosk/models/vosk-model-small-cn-0.22.zip' --output "$file.part"
  if($LASTEXITCODE -ne 0){throw 'Voice model download failed'}
  if((Get-FileHash -LiteralPath "$file.part" -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hash){throw 'Voice model checksum mismatch'}
  Move-Item -LiteralPath "$file.part" -Destination $file
}
if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hash){throw 'Voice model checksum mismatch'}
Write-Output 'Verified official Vosk Chinese small model 0.22 (Apache-2.0).'
