# Windows DPAPI binds the encrypted value to the signed-in Windows account.
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'Use the FORTYTWO_API_KEY server environment variable on other platforms.' }
$path = Join-Path $PSScriptRoot '..\.data\fortytwo.dpapi'
$secret = Read-Host 'Dedicated LaserLab key (masked)' -AsSecureString
try {
  if ($secret.Length -lt 20 -or $secret.Length -gt 1024) { throw 'Invalid credential length.' }
  $encrypted = ConvertFrom-SecureString -SecureString $secret
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
  $next = $path + '.' + [Guid]::NewGuid().ToString('N')
  [IO.File]::WriteAllText($next, $encrypted, [Text.Encoding]::ASCII)
  Move-Item -LiteralPath $next -Destination $path -Force
  Write-Output 'Windows-encrypted credential saved. Restart LaserLab to load it.'
} finally { $secret.Dispose() }
