# First upgrade ONLY: alpha.8 has no disk tab layout. Use with the old UI idle.
# No process is killed and no permission, receipt, employee state or send is replayed.
param()
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$oldExe=(Resolve-Path (Join-Path $root 'dist/alpha8/win-unpacked/OxFactoryDesktopPreview.exe')).Path
$newExe=(Resolve-Path (Join-Path $root 'dist/alpha9/win-unpacked/OxFactoryDesktopPreview.exe')).Path
$receipt=Get-Content (Join-Path $root 'dist/alpha9/LOCAL-RECEIPT.json') -Raw|ConvertFrom-Json
if($receipt.version -ne '0.1.0-alpha.9' -or !$receipt.extractedPayloadMatches -or !$receipt.tabOrderFocusAndUnsentDraftsOnReopen -or !$receipt.twoDistinctMarkdownFoldersOneOperatorConsent -or !$receipt.fileConsentSurvivesRestartAndRevokes){throw 'Unverified target'}
$profile=Join-Path $env:APPDATA 'OxFactoryDesktopPreview'
if(Test-Path -LiteralPath (Join-Path $profile 'window-tabs-v1.dat')){throw 'A newer saved workspace already exists; will not replace it'}
$old=@(Get-Process -Name OxFactoryDesktopPreview |Where-Object {$_.MainWindowHandle -ne 0 -and $_.Path -eq $oldExe})
if($old.Count -ne 1){throw 'Expected exactly one alpha.8 window'}
$old=$old[0];$script:cli=Join-Path (Split-Path $oldExe) 'resources/desktop-tools/cli.cjs'
function tool($name,$data){$json=if($null -eq $data){'{}'}else{ConvertTo-Json $data -Compress -Depth 6}
 $raw=& node $script:cli call $name --json $json 2>$null;if($LASTEXITCODE){throw ('Old/new window unavailable: '+$name)};return ($raw|ConvertFrom-Json)}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
function textField($id){
 $el=[Windows.Automation.AutomationElement]::FromHandle($old.MainWindowHandle)
 $found=$el.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,$id))
 foreach($x in $found){$v=$null;if(!$x.Current.IsOffscreen -and $x.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$v)){return [string]$v.Current.Value}}
 throw 'Cannot preserve an editable field safely. Old window left open.'
}
$s=tool ui.state $null;if(!$s.connected -or !$s.tabs.Count){throw 'Old workspace unavailable'}
$orig=$s.activeTabId;$order=$s.tabs.id -join '|'
$tabs=@($s.tabs|ForEach-Object{[ordered]@{id=$_.id;kind=$_.kind;title=$_.title}})
$layout=[ordered]@{v=1;activeTabId=$orig;tabs=$tabs;drafts=@{}}
$current=$orig
function unchanged($expected){$v=tool ui.state $null;if(!$v.connected -or ($v.tabs.id -join '|') -cne $order -or $v.activeTabId -cne $expected){throw 'Workspace changed interactively; aborting with the old window open'}}
foreach($t in @($tabs|Where-Object {$_.kind -in 'library','session','browser'}|Sort-Object {$_.id -ne $orig})){
 unchanged $current
 if($current -cne $t.id){$null=tool ui.tab.activate @{id=$t.id};$current=$t.id}
 unchanged $current
 if($t.kind -eq 'browser'){
  $addr=textField 'browser-url-input'
  if($addr.StartsWith('https://')){$t.url=$addr}
 }else{
  $field=if($t.kind -eq 'library'){'library-talk-input'}else{'composer-input'}
  $text=textField $field;if($text.Length){$layout.drafts[$t.id]=$text}
 }
}
unchanged $current
if($current -cne $orig){$null=tool ui.tab.activate @{id=$orig}}
unchanged $orig
$active=@($tabs|Where-Object id -eq $orig)[0]
if($active.kind -in 'library','session'){$id=if($active.kind -eq 'library'){'library-talk-input'}else{'composer-input'};$t=textField $id;if($t.Length){$layout.drafts[$orig]=$t}else{$layout.drafts.Remove($orig)}}
$backupName='window-handoff-'+[guid]::NewGuid().ToString('n')+'.dpapi';$backup=Join-Path $profile $backupName
$b=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $layout -Compress -Depth 6))
$c=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
[Array]::Clear($b,0,$b.Length);[IO.File]::WriteAllBytes($backup,$c)
if(!$old.CloseMainWindow() -or !$old.WaitForExit(15000)){throw 'Could not close normally; no force used'}
$helper=Join-Path $root 'node_modules/electron/dist/electron.exe'
# Starts no window; input is already DPAPI encrypted. Never pass raw drafts via command arguments.
$sp=[Diagnostics.ProcessStartInfo]::new($helper);$sp.UseShellExecute=$false;$sp.CreateNoWindow=$true
$sp.ArgumentList.Add((Join-Path $PSScriptRoot 'seed-legacy-layout.cjs'));$sp.ArgumentList.Add('--current-profile');$sp.ArgumentList.Add($backupName)
$proc=[Diagnostics.Process]::Start($sp)
if(!$proc.WaitForExit(20000) -or $proc.ExitCode -ne 0){throw 'Handoff not committed. Recovery copy retained; no overwrite attempted.'}
Start-Process -FilePath $newExe -WorkingDirectory (Split-Path $newExe) -WindowStyle Normal
$script:cli=Join-Path (Split-Path $newExe) 'resources/desktop-tools/cli.cjs'
$end=(Get-Date).AddSeconds(35)
do{Start-Sleep -Milliseconds 450;try{$v=tool ui.state $null;if($v.connected -and ($v.tabs.id -join '|') -ceq $order -and $v.activeTabId -ceq $orig){
 if([IO.Path]::GetDirectoryName($backup) -eq $profile -and $backupName -match '^window-handoff-[a-f0-9]{32}\.dpapi$'){Remove-Item -LiteralPath $backup}
 [pscustomobject]@{release='alpha.9';tabs=$v.tabs.Count;drafts=$layout.drafts.Count;orderAndFocusRestored=$true}|ConvertTo-Json -Compress;return
}}catch{}}while((Get-Date) -lt $end)
throw 'New window launched. Live layout is different or not yet ready. Protected handoff retained.'
