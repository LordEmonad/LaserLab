param([Parameter(Mandatory)][string]$Destination,[switch]$StageOnly)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Resolve-Path "$PSScriptRoot\..\..")
if(!( [IO.Path]::IsPathFullyQualified($Destination)) -or (Test-Path -LiteralPath $Destination)){throw 'Choose a fresh absolute build directory'}
$stage=New-Item -ItemType Directory -Path $Destination
$runtime=New-Item -ItemType Directory -Path "$stage\runtime"
$app=New-Item -ItemType Directory -Path "$stage\app"
node tools/desktop/payload.mjs "$stage\payload.zip"
if($LASTEXITCODE){throw 'Export failed'}
tar.exe -xmf "$stage\payload.zip" -C "$app"
if($LASTEXITCODE){throw 'Extraction failed'}
Copy-Item -LiteralPath "$PSScriptRoot\windows.mjs" -Destination "$app\windows.mjs"
# The optional desktop helpers also need to work without npm or a system Node installation.
foreach($name in 'LaserLab Pair.cmd','LaserLab Phone.cmd','Set LaserLab Key.cmd'){
  $path=Join-Path $app $name
  $text=[IO.File]::ReadAllText($path)
  if($name -eq 'Set LaserLab Key.cmd'){
    $text=$text.Replace('call npm run check:fortytwo','"%~dp0..\runtime\node.exe" --import tsx server/check-provider.ts')
  } else {
    $text=$text.Replace('where node.exe >nul 2>&1','"%~dp0..\runtime\node.exe" --version >nul 2>&1')
    $text=$text.Replace('Install Node.js 22.14 or newer and open LaserLab.cmd first.','Please reinstall LaserLab.')
    $text=$text -replace '(?m)^node ', '"%~dp0..\runtime\node.exe" '
  }
  if(!$text.Contains('..\runtime\node.exe') -or $text -match 'call npm|(?m)^node '){throw "Could not adapt $name"}
  [IO.File]::WriteAllText($path,$text,[Text.UTF8Encoding]::new($false))
}
$version='22.24.0'
$archive="$stage\node.zip"
Invoke-WebRequest -Uri "https://nodejs.org/dist/v$version/node-v$version-win-x64.zip" -OutFile $archive -TimeoutSec 300
if((Get-FileHash -LiteralPath $archive).Hash -ne '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'){throw 'Node archive did not pass verification'}
tar.exe -xmf $archive -C "$runtime" --strip-components 1 "node-v$version-win-x64/node.exe" "node-v$version-win-x64/LICENSE"
if($LASTEXITCODE -or (Get-FileHash "$runtime\node.exe").Hash -ne 'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825'){throw 'Unexpected Node executable'}
# Ship the baseline build so older x64 CPUs do not need AVX2.
$engineZip=Join-Path $stage 'opencode.zip'
Invoke-WebRequest -Uri 'https://github.com/anomalyco/opencode/releases/download/v2.4.3/opencode-windows-x64-baseline.zip' -OutFile $engineZip -TimeoutSec 300 -MaximumRetryCount 3
if((Get-FileHash -LiteralPath $engineZip).Hash -ne 'a065b729123d395d0d25816bc950e90b09008a2ed48cbce397f019b2711a1a53'){throw 'OpenCode archive did not pass verification'}
tar.exe -xmf $engineZip -C "$runtime" opencode.exe
if($LASTEXITCODE -or (Get-FileHash -LiteralPath "$runtime\opencode.exe").Hash -ne '83759ca32a92e7b3f1cfad7082fbb2a707abf4dc9bc3ac93be2229682d607423'){throw 'Unexpected OpenCode executable'}
Copy-Item -LiteralPath "$PSScriptRoot\OpenCode-LICENSE.txt" -Destination $runtime
Push-Location -LiteralPath $app
try {
  npm.cmd ci --ignore-scripts --no-audit --no-fund
  if($LASTEXITCODE){throw 'Dependency install failed'}
  & "$runtime\node.exe" tools/build-ui.mjs
  if($LASTEXITCODE){throw 'Build failed'}
} finally {Pop-Location}
# Generate a multi-resolution Windows icon from the app artwork.
Add-Type -AssemblyName System.Drawing
$source=[Drawing.Image]::FromFile("$app\public\icon-512.png")
$sizes=@(16,24,32,48,64,128,256)
$icon=New-Object IO.BinaryWriter([IO.File]::Create("$stage\LaserLab.ico"))
try {
  $icon.Write([int16]0);$icon.Write([int16]1);$icon.Write([int16]$sizes.Count)
  $bytes=[IO.MemoryStream]::new()
  foreach($size in $sizes){
    $bmp=[Drawing.Bitmap]::new($source,$size,$size)
    $start=$bytes.Length
    $bmp.Save($bytes,[Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    $icon.Write([byte]($size%256));$icon.Write([byte]($size%256))
    $icon.Write([int16]0);$icon.Write([int16]1);$icon.Write([int16]32)
    $icon.Write([int32]($bytes.Length-$start));$icon.Write([int32](6+16*$sizes.Count+$start))
  }
  $icon.Write($bytes.ToArray())
  $bytes.Dispose()
} finally {$icon.Dispose();$source.Dispose()}
# Bundle the pinned WebView2 bindings. Only PCs missing the Evergreen runtime need the bootstrapper.
$sdk=New-Item -ItemType Directory -Path "$stage\sdk"
$version='1.0.4402.50'
Invoke-WebRequest -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile "$sdk\webview.zip" -TimeoutSec 180
if((Get-FileHash "$sdk\webview.zip").Hash -ne 'CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'){throw 'Unexpected WebView2 SDK'}
tar.exe -xmf "$sdk\webview.zip" -C "$sdk" "lib/net462/*" "build/native/x64/WebView2Loader.dll" LICENSE.txt NOTICE.txt
if($LASTEXITCODE){throw 'SDK extraction failed'}
foreach($name in 'Core','WinForms'){Copy-Item -LiteralPath "$sdk\lib\net462\Microsoft.Web.WebView2.$name.dll" -Destination $stage}
Copy-Item -LiteralPath "$sdk\build\native\x64\WebView2Loader.dll" -Destination $stage
foreach($name in 'LICENSE','NOTICE'){Copy-Item -LiteralPath "$sdk\$name.txt" -Destination "$stage\WebView2-$name.txt"}
$bootstrap="$stage\MicrosoftEdgeWebview2Setup.exe"
Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrap -TimeoutSec 180
$sig=Get-AuthenticodeSignature -LiteralPath $bootstrap
if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,'){throw 'Unverified WebView2 bootstrapper'}
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ "/out:$stage\LaserLab.exe" "/win32icon:$stage\LaserLab.ico" "/reference:$stage\Microsoft.Web.WebView2.Core.dll" "/reference:$stage\Microsoft.Web.WebView2.WinForms.dll" "$PSScriptRoot\Windows.cs"
if($LASTEXITCODE){throw 'Launcher compile failed'}
if(!$StageOnly){
  $compiler=Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Inno Setup 6\ISCC.exe'
  if(!(Test-Path -LiteralPath $compiler)){$compiler=(Get-Command ISCC.exe -ErrorAction Stop).Source}
  & $compiler /Qp "/DStage=$stage" "/DOutput=$stage" "$PSScriptRoot\windows.iss"
  if($LASTEXITCODE -or !(Test-Path -LiteralPath "$stage\LaserLab-Setup.exe")){throw 'Installer build failed'}
}
