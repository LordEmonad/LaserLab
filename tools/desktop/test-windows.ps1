param([Parameter(Mandatory)][string]$Build,[switch]$StageOnly)
$ErrorActionPreference='Stop'
$Build=(Resolve-Path -LiteralPath $Build).ProviderPath
if($StageOnly){
  $root=$Build
} else {
  if($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows'){throw 'Use a disposable hosted Windows runner.'}
  $root=Join-Path $env:RUNNER_TEMP 'LaserLab install check'
  if(Test-Path -LiteralPath $root){throw 'Choose a new destination.'}
  $setup=Start-Process -FilePath "$Build\LaserLab-Setup.exe" -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART',('/DIR="'+$root+'"')) -PassThru -WindowStyle Hidden -Wait
  if($setup.ExitCode -ne 0){throw "Install failed $($setup.ExitCode)"}
  foreach($location in 'DesktopDirectory','Programs'){
    $shortcut=Join-Path ([Environment]::GetFolderPath($location)) 'LaserLab.lnk'
    if(!(Test-Path -LiteralPath $shortcut)){throw "Missing $location shortcut"}
  }
}
if((Get-FileHash -LiteralPath "$root\runtime\node.exe").Hash -ne 'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825'){throw 'Unexpected installed runtime'}
$marker=Join-Path $root 'app\.data\workspace\desktop-test'
foreach($name in 'LaserLab Pair.cmd','LaserLab Phone.cmd','Set LaserLab Key.cmd'){
  if(!([IO.File]::ReadAllText("$root\app\$name")).Contains('..\runtime\node.exe')){throw "Missing bundled runtime path in $name"}
}
if(Test-Path -LiteralPath "$root\app\.data\workspace"){throw 'Refusing to touch an existing workspace'}
if((Get-FileHash -LiteralPath "$root\runtime\opencode.exe").Hash -ne '83759ca32a92e7b3f1cfad7082fbb2a707abf4dc9bc3ac93be2229682d607423'){throw 'Missing or incorrect bundled OpenCode'}
$env:LASERLAB_DESKTOP_SMOKE='1'
$probe=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$probe.Start()
$env:LASERLAB_PORT=$probe.LocalEndpoint.Port.ToString()
$probe.Stop()
$base='http://127.0.0.1:'+$env:LASERLAB_PORT
# Exercise the installed executable without a globally installed Node or npm.
$env:Path="$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
foreach($round in 1..2){
  if($round -eq 2 -and !$StageOnly){
    $againSetup=Start-Process -FilePath "$Build\LaserLab-Setup.exe" -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART',('/DIR="'+$root+'"')) -PassThru -WindowStyle Hidden -Wait
    if($againSetup.ExitCode -ne 0 -or (Get-Content -LiteralPath $marker) -ne 'still here'){throw 'Upgrade did not preserve the workspace.'}
  }
  $ready=$false
  $p=Start-Process -FilePath "$root\LaserLab.exe" -PassThru -WindowStyle Hidden
  try {
    foreach($attempt in 1..85){
      if($p.HasExited){break}
      try {if((Invoke-RestMethod "$base/health" -TimeoutSec 2).service -eq 'LaserLab'){$ready=$true;break}} catch {}
      Start-Sleep -Milliseconds 400
    }
    if(!$ready){
      if(Test-Path -LiteralPath "$root\app\.data\Launcher.log"){Get-Content -LiteralPath "$root\app\.data\Launcher.log" -Tail 15}
      throw 'Workspace did not start.'
    }
    if((Invoke-WebRequest "$base/lab").Content -notmatch 'id="root"'){throw 'Missing workspace'}
    if((Invoke-WebRequest "$base/api/state" -SkipHttpErrorCheck).StatusCode -ne 401){throw 'Missing session check'}
    if(!(Test-Path -LiteralPath "$root\app\.data\workspace\lab.sqlite")){throw 'Missing database'}
    if($round -eq 1) {Set-Content -LiteralPath $marker -Value 'still here'}
    elseif((Get-Content -LiteralPath $marker) -ne 'still here'){throw 'Workspace not preserved'}
    foreach($attempt in 1..100){
      $lines=[IO.File]::ReadAllText("$root\app\.data\Launcher.log")
      if($lines -match 'LL_WINDOW|#access='){throw 'Sensitive launch data in log'}
      if($lines.Contains('Desktop workspace rendered.') -or $p.HasExited){break}
      Start-Sleep -Milliseconds 400
    }
    if(!$lines.Contains('Desktop workspace rendered.')){throw "WebView2 did not render the signed-in workspace. $lines"}
    & "$root\runtime\node.exe" "$PSScriptRoot\test-key.mjs" "$root\app" "$base" "$round"
    if($LASTEXITCODE -or [IO.File]::ReadAllText("$root\app\.data\Launcher.log").Contains('desktop-fixture-')){throw 'Credential check failed'}
    $again=Start-Process -FilePath "$root\LaserLab.exe" -PassThru -WindowStyle Hidden
    if(!$again.WaitForExit(8000) -or $p.HasExited){throw 'Second launch did not reuse the app'}
    Write-Output "Launch $round passed with the authenticated editor inside Microsoft WebView2."
  } finally {
    Set-Content -LiteralPath "$root\close-test" -Value 1
    if(!$p.WaitForExit(15000)){throw 'Launcher did not exit'}
    Remove-Item -LiteralPath "$root\close-test"
  }
  $alive=$false
  try {$alive=!!(Invoke-RestMethod "$base/health" -TimeoutSec 2)}catch {}
  if($alive){throw 'Server did not exit'}
}
if(!$StageOnly){
  $uninstall=Start-Process -FilePath "$root\unins000.exe" -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART') -Wait -PassThru -WindowStyle Hidden
  if($uninstall.ExitCode -ne 0 -or (Test-Path -LiteralPath "$root\LaserLab.exe") -or (Get-Content -LiteralPath $marker) -ne 'still here'){throw 'Uninstall failed or removed user data'}
  Write-Output 'Uninstall preserved the workspace.'
}
