param([Parameter(Mandatory=$true)][string]$Root, [switch]$InspectOnly)
$ErrorActionPreference='Stop'
$Root=(Resolve-Path -LiteralPath $Root).Path
. (Join-Path $Root 'factory-env.ps1')
. (Join-Path $Root 'factory-maintenance.ps1')
if($FactoryHome -ine $Root){throw 'Factory root mismatch'}
$dir=Join-Path $Root '.pi\service'
$stateFile=Join-Path $dir 'processes.json'
$maintenance=Join-Path $dir 'maintenance.json'
$webScript=Join-Path $FactorySource 'web-server.mjs'
$piScript=Join-Path $Root 'pi-service.mjs'
$supervisorScript=Join-Path $Root 'factory-supervisor.ps1'
$codex=$env:OX_CODEX_APP_SERVER_CMD
$codexUri=[uri]$env:OX_CODEX_ISOLATED_URL
if($codexUri.Host -ne '127.0.0.1' -or $codexUri.Scheme -ne 'ws'){throw 'Unexpected Codex listen address'}
$state=[ordered]@{}
$result=[ordered]@{}
function Read-Record([string]$path) {
  if(!(Test-Path -LiteralPath $path -PathType Leaf)){return $null}
  try{return Get-Content -LiteralPath $path -Raw | ConvertFrom-Json}catch{return $null}
}
function Import-State {
  $script:state=[ordered]@{}
  $data=Read-Record $stateFile
  if($data){foreach($property in $data.PSObject.Properties){$script:state[$property.Name]=$property.Value}}
}
function Save-State {
  $tmp="$stateFile.recovery-$PID.tmp"
  $state|ConvertTo-Json -Depth 5|Set-Content -LiteralPath $tmp -Encoding UTF8
  Move-Item -LiteralPath $tmp -Destination $stateFile -Force
}
function Find-Recorded($entry) {
  if(!$entry -or !$entry.pid -or !$entry.startedAt){return $null}
  $p=Get-Process -Id $entry.pid -ErrorAction SilentlyContinue
  if($p -and $p.StartTime.ToUniversalTime().Ticks -eq ([datetime]$entry.startedAt).ToUniversalTime().Ticks){return $p}
  return $null
}
function Get-PortProcess([int]$port) {
  $ids=@(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
  if($ids.Count -eq 0){return $null}
  if($ids.Count -ne 1){return [pscustomobject]@{ ProcessId=-1 }}
  $owner=Get-CimInstance Win32_Process -Filter "ProcessId=$($ids[0])"
  if(!$owner){return [pscustomobject]@{ ProcessId=-1 }}
  return $owner
}
function Save-Process([string]$name,$proc) {
  $state[$name]=[pscustomobject]@{pid=$proc.Id;startedAt=$proc.StartTime.ToUniversalTime().ToString('o')}
  Save-State
}
function Start-Component([string]$name,[string]$exe,[string[]]$argList) {
  # Windows PowerShell joins ArgumentList; quote individual known path arguments.
  $args=@($argList | ForEach-Object { if($_ -match '[\s"]'){'"'+($_ -replace '"','')+'"'}else{$_} })
  $log=Join-Path $dir "recovery-$name-$PID"
  $p=Start-Process -FilePath $exe -ArgumentList $args -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput "$log.stdout.log" -RedirectStandardError "$log.stderr.log"
  Save-Process $name $p
  return $p
}
function Ensure-Port([string]$name,[int]$port,[string]$exe,[string]$marker,[string[]]$args) {
  $owner=Get-PortProcess $port
  if($owner){
    if($owner.ExecutablePath -ine $exe -or !$owner.CommandLine -or $owner.CommandLine.IndexOf($marker,[StringComparison]::OrdinalIgnoreCase) -lt 0){return 'port-conflict'}
    if(!$InspectOnly){
      $known=Find-Recorded $state[$name]
      if(!$known -or $known.Id -ne $owner.ProcessId){Save-Process $name (Get-Process -Id $owner.ProcessId -ErrorAction Stop)}
    }
    return 'online'
  }
  if(Find-Recorded $state[$name]){return 'unresponsive'} # do not kill a live owner
  if($InspectOnly){return 'offline'}
  $p=Start-Component $name $exe $args
  $deadline=(Get-Date).AddSeconds(12)
  do {
    Start-Sleep -Milliseconds 400
    $owner=Get-PortProcess $port
    if($owner -and $owner.ProcessId -eq $p.Id){return 'started'}
    if($owner){return 'port-conflict'}
    if($p.HasExited){return 'failed'}
  } while((Get-Date) -lt $deadline)
  return 'unresponsive'
}
function Find-ExactProcess([string]$file,[string]$name) {
  $filter=if($name -eq 'powershell.exe'){"Name='powershell.exe' OR Name='pwsh.exe'"}else{"Name='$name'"}
  return @(Get-CimInstance Win32_Process -Filter $filter |
   Where-Object {$_.CommandLine -and $_.CommandLine.IndexOf($file,[StringComparison]::OrdinalIgnoreCase) -ge 0})
}
function Ensure-Process([string]$name,[string]$marker,[string]$image,[string]$exe,[string[]]$args) {
  $seen=@(Find-ExactProcess $marker $image)
  if($seen.Count -gt 1){return 'duplicate'}
  if($seen.Count -eq 1){
    if(!$InspectOnly){
      $known=Find-Recorded $state[$name]
      if(!$known -or $known.Id -ne $seen[0].ProcessId){Save-Process $name (Get-Process -Id $seen[0].ProcessId -ErrorAction Stop)}
    }
    return 'online'
  }
  if(Find-Recorded $state[$name]){return 'unresponsive'}
  if($InspectOnly){return 'offline'}
  $p=Start-Component $name $exe $args
  Start-Sleep -Milliseconds 400
  if($p.HasExited){return 'failed'}
  return 'started'
}
$mutex=[Threading.Mutex]::new($false,'Local\OxFactoryDesktopRecoveryV1')
$owned=$false;$token=$null
try {
  try{$owned=$mutex.WaitOne(0)}catch [Threading.AbandonedMutexException]{$owned=$true}
  if(!$owned){Write-Output '{"busy":true}';return}
  Import-State
  if(!$InspectOnly){
    $plan=Read-Record $maintenance
    if($plan -and $plan.until -and ([datetime]$plan.until).ToUniversalTime() -gt [datetime]::UtcNow){Write-Output '{"busy":true}';return}
    $token=Enter-FactoryMaintenance -Components @('web','pi','codex-isolated','connector') -Reason 'desktop-recovery' -Seconds 120
    # Existing watcher sees the maintenance fence; then reread ownership.
    if(Find-Recorded $state.supervisor){Start-Sleep -Milliseconds 5700;Import-State}
  }
  $oldHome=$env:CODEX_HOME;$oldSqlite=$env:CODEX_SQLITE_HOME
  try{
    $env:CODEX_HOME=$env:OX_CODEX_ISOLATED_HOME;$env:CODEX_SQLITE_HOME=$env:OX_CODEX_ISOLATED_HOME
    try{$result.codex=Ensure-Port 'codex-isolated' $codexUri.Port $codex $env:OX_CODEX_ISOLATED_URL @('app-server','--listen',$env:OX_CODEX_ISOLATED_URL)}catch{$result.codex='failed'}
  }finally{$env:CODEX_HOME=$oldHome;$env:CODEX_SQLITE_HOME=$oldSqlite}
  try{$result.pi=Ensure-Process 'pi' $piScript 'node.exe' $FactoryNode @($piScript)}catch{$result.pi='failed'}
  try{$result.web=Ensure-Port 'web' 8787 $FactoryNode $webScript @($webScript,'--workers-dir',(Join-Path $Root '.pi\workers'),'--host','127.0.0.1','--port','8787')}catch{$result.web='failed'}
  if($result.web -in @('online','started')){
    try{if(!(Invoke-RestMethod 'http://127.0.0.1:8787/api/health' -TimeoutSec 3).ok){$result.web='unresponsive'}}catch{$result.web='unresponsive'}
  }
  if($result.pi -in @('online','started')){
    try{& (Join-Path $Root 'check-factory-ready.ps1') -TimeoutSeconds 6 | Out-Null}catch{$result.pi='unresponsive'}
  }
  $ps=Join-Path $PSHOME 'powershell.exe'
  try{$result.supervisor=Ensure-Process 'supervisor' $supervisorScript 'powershell.exe' $ps @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$supervisorScript)}catch{$result.supervisor='failed'}
  $result.netlify=if(Test-Path -LiteralPath (Join-Path $dir 'mobile-netlify-connector\disabled.flag')){'disabled'}else{'external'}
  [pscustomobject]@{busy=$false;components=$result}|ConvertTo-Json -Depth 3 -Compress
}finally{
  if($token){Exit-FactoryMaintenance -Token $token}
  if($owned){$mutex.ReleaseMutex()}
  $mutex.Dispose()
}
