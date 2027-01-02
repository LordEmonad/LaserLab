import { spawn } from 'node:child_process'
import { trustedGuardian } from './windowsJob'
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
    win ? ['-NoProfile', '-NonInteractive', '-Command', trustedGuardian] : ['--run', name],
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
