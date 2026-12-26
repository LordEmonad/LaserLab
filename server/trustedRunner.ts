import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, join, delimiter } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { StringDecoder } from 'node:string_decoder'
import type { Command } from '../work'
import { availableCommands } from './repoRunner'
import { ModelError } from './modelStream'
import { redact } from './modelPrivacy'
import { providerKey } from './credential'
import { hasProviderSecret } from './providerPrivacy'

const win = process.platform === 'win32'
const system = process.env.SystemRoot || 'C:\\Windows'
const names = ['test', 'build', 'lint', 'typecheck']
export function trustedCommands(
  folder: string,
  files: Map<string, string>,
  source: Pick<Command, 'hash' | 'count' | 'excluded'>,
  seconds: number,
): Command[] {
  return availableCommands(files).flatMap(({ task, script }) => {
    const name = task.slice(4)
    if (
      !task.startsWith('npm:') ||
      !names.includes(name) ||
      !script ||
      script.length > 4096 ||
      /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(script) ||
      hasProviderSecret(script)
    )
      return []
    const argv = [process.execPath, '--run', name]
    const manifest = createHash('sha256').update(files.get('package.json')!).digest('hex')
    const trusted = { folder, seconds, source: source.hash, manifest }
    const hash = createHash('sha256')
      .update(JSON.stringify([trusted, script, argv]))
      .digest('hex')
    return [{ ...source, task: 'trusted:' + name, argv, script, hash, trusted }]
  })
}

// A Windows job with a single non-inheritable handle owned by this guardian
// closes the entire child tree on Stop, timeout, or exit. Fail closed if a
// machine policy prevents joining a job. No script text enters PowerShell.
const guardian = `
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
  if ($server.HasExited) { exit 125 }
  $runner=[System.Diagnostics.Process]::Start($start)
  $out=$runner.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())
  $err=$runner.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
  while (-not $runner.WaitForExit(500)) { if ($server.HasExited) { exit 125 } }
  [void]$out.Wait(500)
  [void]$err.Wait(500)
  exit $runner.ExitCode
} catch {
  [Console]::Error.WriteLine('LaserLab could not start the protected process group. Check PowerShell and Windows job permissions.')
  exit 125
}
`

function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    CI: 'true',
    NO_COLOR: '1',
    npm_config_offline: 'true',
    npm_config_update_notifier: 'false',
    PATH: [
      dirname(process.execPath),
      ...(win ? [join(system, 'System32'), system] : ['/usr/local/bin', '/usr/bin', '/bin']),
    ].join(delimiter),
  }
  if (win)
    Object.assign(env, {
      SystemRoot: system,
      windir: system,
      ComSpec: join(system, 'System32', 'cmd.exe'),
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
    })
  return env
}

export async function runTrusted(command: Command, signal: AbortSignal, onLog: (log: string) => void) {
  const scope = command.trusted
  const name = command.task.slice('trusted:'.length)
  if (!scope || !command.task.startsWith('trusted:') || !names.includes(name) || !command.script)
    throw new ModelError('Review a supported project script first.')
  signal.throwIfAborted()
  const env = environment()
  if (win)
    Object.assign(env, {
      LL_PARENT: String(process.pid),
      LL_NODE: process.execPath,
      LL_SCRIPT: name,
      LL_FOLDER: scope.folder,
      LL_MANIFEST: scope.manifest,
    })
  // Node's built-in runner runs the named package script with local tools.
  const child = spawn(
    win ? join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : process.execPath,
    win ? ['-NoProfile', '-NonInteractive', '-Command', guardian] : ['--run', name],
    {
      cwd: win ? system : scope.folder,
      shell: false,
      windowsHide: true,
      detached: !win,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    },
  )
  let reason = '',
    bytes = 0,
    raw = '',
    dirty = false
  function flush() {
    if (!dirty) return
    dirty = false
    // Keep masking work bounded even for a single minified line or binary dump.
    const text = stripVTControlCharacters(raw.replace(/^.{8193,}$/gm, '[Long line omitted]')).replace(
      /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,
      '',
    )
    onLog(redact(text, providerKey()).slice(-32000))
  }
  function groupStop() {
    if (!child.pid) return
    if (win) child.kill('SIGKILL')
    else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }
  }
  function stop(message: string) {
    if (reason) return
    reason = message
    groupStop()
  }
  const abort = () => stop('Stopped by user.')
  const timeout = setTimeout(
    () => stop('Timed out after ' + scope.seconds + ' s. The script was stopped.'),
    scope.seconds * 1000,
  )
  const output = setInterval(flush, 250)
  signal.addEventListener('abort', abort, { once: true })
  for (const stream of [child.stdout, child.stderr]) {
    let pending = ''
    const decoder = new StringDecoder('utf8')
    stream.on('data', (chunk: Buffer) => {
      if (reason) return
      bytes += chunk.length
      if (bytes > 1024 * 1024) return stop('Exceeded 1 MiB of command output. The script was stopped.')
      pending += decoder.write(chunk)
      const last = pending.lastIndexOf('\n')
      // Hold incomplete lines so a key split across writes is never persisted.
      if (last >= 0) {
        raw += pending.slice(0, last + 1)
        pending = pending.slice(last + 1)
        dirty = true
      }
    })
    stream.on('end', () => {
      pending += decoder.end()
      if (pending && !reason) {
        raw += pending + '\n'
        dirty = true
      }
    })
  }
  const exit = await new Promise<number | null>((resolve) => {
    child.once('error', () => {
      reason ||= 'Unable to start Node. Check local execution permissions.'
    })
    child.once('exit', () => {
      if (!win) groupStop()
    })
    child.once('close', resolve)
  })
  clearTimeout(timeout)
  clearInterval(output)
  signal.removeEventListener('abort', abort)
  flush()
  signal.throwIfAborted()
  return {
    exit,
    passed: !reason && exit === 0,
    detail: reason || (exit === null ? 'Script interrupted.' : 'Node runner exited with code ' + exit + '.'),
  }
}
