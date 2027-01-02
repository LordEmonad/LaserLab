// A Windows job with a single non-inheritable handle owned by this guardian
// closes the entire child tree on Stop, timeout, or exit. Fail closed if a
// machine policy prevents joining a job. The script is fixed. Shell commands
// reach cmd.exe as data and are never evaluated as PowerShell source.
const prepare = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ChildGroup {
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] data, int size);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static void Join() {
    IntPtr handle = CreateJobObject(IntPtr.Zero, null);
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION begins with two LARGE_INTEGER
    // time limits followed by a DWORD LimitFlags. All other limits stay zero.
    byte[] limits = new byte[IntPtr.Size == 8 ? 144 : 112];
    BitConverter.GetBytes(0x2000).CopyTo(limits, 16);
    if (handle == IntPtr.Zero || !SetInformationJobObject(handle, 9, limits, limits.Length)
        || !AssignProcessToJobObject(handle, GetCurrentProcess())) throw new Exception();
  }
}
"@
  $server=[System.Diagnostics.Process]::GetProcessById([int]$env:LL_PARENT)
  [ChildGroup]::Join()
  $start=New-Object System.Diagnostics.ProcessStartInfo
  $start.UseShellExecute=$false
  $start.CreateNoWindow=$true
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
`
const script = `
  $start.FileName=$env:LL_NODE
  $start.Arguments='--run ' + $env:LL_SCRIPT
  $start.WorkingDirectory=$env:LL_FOLDER
  foreach ($k in 'LL_PARENT','LL_NODE','LL_SCRIPT','LL_FOLDER','LL_MANIFEST') { $start.EnvironmentVariables.Remove($k) }
  # Compiling the guardian takes time. Recheck the manifest immediately before
  # Node looks it up and refuse to fall through to a parent package.
  $manifest=[IO.Path]::Combine($env:LL_FOLDER, 'package.json')
  if (-not [IO.File]::Exists($manifest) -or (([IO.File]::GetAttributes($manifest) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
    [Console]::Error.WriteLine('Project manifest no longer available. Review the project again.')
    exit 125
  }
  $file=[IO.File]::OpenRead($manifest)
  try {
    $digest=[BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($file)).Replace('-','')
    if ($digest -ne $env:LL_MANIFEST) {
      [Console]::Error.WriteLine('Project manifest changed. Review the script again.')
      exit 125
    }
  } finally { $file.Dispose() }
`
// Only cmd.exe parses the supplied command. Leave the outer quotes for
// cmd /s, preserve inner quotes, and keep the payload out of the child env.
const shell = `
  $start.FileName=[IO.Path]::Combine($env:SystemRoot, 'System32', 'cmd.exe')
  $start.Arguments='/d /s /c "' + $env:LL_COMMAND + '"'
  $start.WorkingDirectory=$env:LL_FOLDER
  foreach ($k in 'LL_PARENT','LL_COMMAND','LL_FOLDER') { $start.EnvironmentVariables.Remove($k) }
`

const run = `
  if ($server.HasExited) { exit 125 }
  $runner=[System.Diagnostics.Process]::Start($start)
  $out=$runner.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())
  $err=$runner.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
  while (-not $runner.WaitForExit(500)) { if ($server.HasExited) { exit 125 } }
  # A grandchild may still hold the pipes. Allow the last output to drain,
  # then close this guardian so Windows reaps only this command's job.
  [void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($out, $err), 500)
  exit $runner.ExitCode
} catch {
  [Console]::Error.WriteLine('LaserLab could not start the protected process group. Check PowerShell and Windows job permissions.')
  exit 125
}
`

export const trustedGuardian = prepare + script + run
export const shellGuardian = prepare + shell + run
