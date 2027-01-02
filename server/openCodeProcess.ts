import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { get } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import type { Readable } from 'node:stream'

const windows = process.platform === 'win32'
const version = '2.4.3'
const installMessage = 'OpenCode v2.4.3 is required. Install its standalone executable outside the project.'

type Options = {
  dir: string
  project?: string
  home: string
  config: Record<string, unknown>
  signal: AbortSignal
  executable?: string
}

function inside(parent: string, file: string) {
  const path = relative(parent, file)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

function localPath(path: string) {
  return isAbsolute(path) && !/^[\\/]{2}/.test(path) && (!windows || /^[A-Za-z]:[\\/]/.test(path))
}

async function directory(path: string) {
  if (!localPath(path)) throw new Error('OpenCode requires an absolute local directory.')
  const root = await realpath(path)
  if (!localPath(root) || !(await stat(root)).isDirectory())
    throw new Error('OpenCode requires a project directory.')
  return root
}

// Never invoke shell lookup, PATHEXT, relative PATH entries or the implicit
// Windows current-directory search. Resolve symlinks before trusting a path.
async function installation(projects: string[], explicit?: string) {
  const cwd = await realpath(process.cwd())
  const safe = (path: string) =>
    localPath(path) && !projects.some((project) => inside(project, path)) && relative(cwd, path) !== ''
  const paths = [
    ...(process.env.PATH ?? '').split(delimiter).map((path) => path.replace(/^"(.*)"$/, '$1')),
    join(homedir(), '.opencode', 'bin'),
    ...(windows ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']),
  ]
  const dirs = new Set<string>()
  for (const path of paths) {
    if (!safe(path)) continue
    const dir = await realpath(path).catch(() => undefined)
    if (dir && safe(dir)) dirs.add(dir)
  }
  // Only desktop launchers set this path. A broken bundle must not silently
  // run a different installation discovered on the user's PATH.
  const selected =
    explicit ??
    (process.env.LASERLAB_DESKTOP_WINDOW === '1' ? process.env.LASERLAB_BUNDLED_OPENCODE : undefined)
  const candidates =
    selected === undefined
      ? Array.from(dirs, (dir) => join(dir, windows ? 'opencode.exe' : 'opencode'))
      : [selected]
  for (const path of candidates) {
    if (!isAbsolute(path) || !safe(dirname(path))) continue
    const exe = await realpath(path).catch(() => undefined)
    if (!exe || !safe(dirname(exe)) || (windows && !/\.exe$/i.test(exe))) continue
    try {
      const file = await stat(exe)
      if (!file.isFile()) continue
      await access(exe, constants.X_OK)
      return { exe, path: [...dirs].join(delimiter), file }
    } catch {
      continue
    }
  }
  throw new Error(installMessage)
}

async function environment(home: string, path: string) {
  const drive = parse(home).root.slice(0, -1)
  const proxy = 'http://127.0.0.1:1'
  const env: NodeJS.ProcessEnv = {
    PATH: path,
    HOME: home,
    USERPROFILE: home,
    HOMEDRIVE: drive,
    HOMEPATH: home.slice(drive.length),
    OPENCODE_TEST_HOME: home,
    OPENCODE_CONFIG_PROJECT_DISABLE: '1',
    OPENCODE_FILEWATCHER_DISABLE: '1',
    NO_COLOR: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
    GIT_CEILING_DIRECTORIES: home,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    ALL_PROXY: proxy,
    NO_PROXY: '127.0.0.1,localhost,::1',
  }
  for (const key of ['PATHEXT', 'WINDIR', 'SystemRoot', 'ComSpec', 'LANG'])
    if (process.env[key]) env[key] = process.env[key]
  for (const key of [
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'TMP',
    'TEMP',
    'TMPDIR',
    'XDG_DATA_HOME',
    'XDG_CONFIG_HOME',
    'XDG_STATE_HOME',
    'XDG_CACHE_HOME',
    'XDG_RUNTIME_DIR',
    'OPENCODE_CONFIG_DIR',
  ]) {
    const path = join(home, key)
    await mkdir(path, { mode: 0o700 })
    env[key] = path
  }
  for (const flag of [
    'PROJECT_CONFIG',
    'CLAUDE_CODE',
    'CLAUDE_CODE_SKILLS',
    'EXTERNAL_SKILLS',
    'DEFAULT_PLUGINS',
    'EXTERNAL_PLUGINS',
    'MODELS_FETCH',
    'FREE_MODELS',
    'AUTOUPDATE',
    'LSP_DOWNLOAD',
    'AUTO_COMPACT',
    'TERMINAL_TITLE',
    'FFF',
  ])
    env['OPENCODE_DISABLE_' + flag] = '1'
  return env
}

function supported(exe: string, cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    execFile(
      exe,
      ['--version'],
      { env, cwd, windowsHide: true, signal, timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 4096 },
      (error, stdout) => resolve(!error && stdout.trim() === 'opencode v' + version),
    )
  })
}

async function probe(exe: string, path: string, parent: string) {
  const profile = await mkdtemp(join(parent, 'laserlab-opencode-check-'))
  try {
    return await supported(exe, profile, await environment(profile, path))
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  }
}

// Share a short-lived version check across clients. Re-evaluate project
// exclusions and binary identity first, and always recheck before serving.
let recent: { key: string; until: number; result: Promise<boolean> } | undefined

export async function openCodeAvailable(project?: string): Promise<boolean> {
  try {
    const roots = project === undefined ? [] : [await directory(project)]
    const parent = await directory(tmpdir())
    if (roots.some((root) => inside(root, parent))) return false
    const { exe, path, file } = await installation(roots)
    const key = JSON.stringify([exe, path, parent, file.dev, file.ino, file.size, file.ctimeMs, file.mtimeMs])
    if (!recent || recent.key !== key || recent.until <= Date.now()) {
      recent = { key, until: Date.now() + 30000, result: probe(exe, path, parent).catch(() => false) }
    }
    return await recent.result
  } catch {
    return false
  }
}

// --stdio prints one JSON line after binding. Never pass credentials to a
// different host or include the server's stdout/stderr in errors.
function address(stream: Readable, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    let line = ''
    const abort = () => finish()
    function finish(url?: string) {
      signal.removeEventListener('abort', abort)
      stream.off('data', read)
      stream.resume()
      if (url) resolve(url)
      else reject(new Error('OpenCode did not report a private loopback address.'))
    }
    function read(chunk: Buffer) {
      line += chunk.toString('utf8')
      if (line.length > 4096) return finish()
      const end = line.indexOf('\n')
      if (end < 0) return
      try {
        const url = JSON.parse(line.slice(0, end))?.url
        if (typeof url === 'string' && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(url)) {
          if (Number(new URL(url).port) > 0) return finish(url)
        }
      } catch {
        // Fail closed on incompatible startup output.
      }
      finish()
    }
    signal.addEventListener('abort', abort, { once: true })
    stream.on('data', read)
    if (signal.aborted) finish()
  })
}

// Use a direct, non-redirecting local request. No proxy or shared cookie jar.
function info(url: string, headers: Record<string, string>, signal: AbortSignal) {
  return new Promise<{ status?: number; body: string }>((resolve, reject) => {
    const request = get(url + '/api/info', { headers, signal, agent: false }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (part: string) => {
        body += part
        if (body.length > 16384) response.destroy(new Error('Unexpected OpenCode status response.'))
      })
      response.on('error', reject)
      response.on('end', () => resolve({ status: response.statusCode, body }))
    })
    request.on('error', reject)
  })
}

export async function startOpenCode({ dir, project, home, config, signal, executable }: Options): Promise<{
  url: string
  headers: Record<string, string>
  close: () => Promise<void>
}> {
  signal.throwIfAborted()
  const roots = [await directory(dir)]
  if (project !== undefined) {
    const original = await directory(project)
    if (inside(original, roots[0]) || inside(roots[0], original))
      throw new Error('OpenCode requires a separate workspace outside the project.')
    roots.push(original)
  }
  // Built-in selectors control the tool allowlist. Never rewrite those rules
  // or let an external plugin source reach the package installer.
  if (
    config.plugin !== undefined ||
    (config.plugins !== undefined &&
      (!Array.isArray(config.plugins) ||
        config.plugins.some((id) => typeof id !== 'string' || !/^-?opencode\.[\w.*-]+$/.test(id))))
  )
    throw new Error('OpenCode only accepts built-in plugin selectors.')
  const content = JSON.stringify(config)
  const { exe, path } = await installation(roots, executable)
  signal.throwIfAborted()
  const profileError = 'OpenCode requires a private profile outside the project.'
  if (roots.some((root) => inside(root, resolve(home)))) throw new Error(profileError)
  await mkdir(home, { recursive: true, mode: 0o700 })
  const parent = await realpath(home)
  if (roots.some((root) => inside(root, parent))) throw new Error(profileError)
  const profile = await mkdtemp(join(parent, 'opencode-'))
  const cleanup = () => rm(profile, { recursive: true, force: true, maxRetries: 4 })
  let close: () => Promise<void> = cleanup
  let error = installMessage
  try {
    // Start outside the project so the runtime cannot autoload its .env.
    // The API caller supplies the target location when creating a session.
    const env = await environment(profile, path)
    const opts = { env, cwd: profile, windowsHide: true }
    signal.throwIfAborted()
    if (!(await supported(exe, profile, env, signal))) throw new Error()
    signal.throwIfAborted()
    error = 'OpenCode could not start its private local server.'
    const password = randomBytes(32).toString('base64url')
    const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') }
    // Only a local gateway token belongs in config. The real provider key
    // stays in LaserLab. --stdio consumes and unsets the server password.
    const child = spawn(exe, ['serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'], {
      ...opts,
      env: { ...env, OPENCODE_CONFIG_CONTENT: content, OPENCODE_PASSWORD: password },
      detached: !windows,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    child.stdin.on('error', () => {})
    const ended = new AbortController()
    const exited = new Promise<void>((resolve) => {
      const done = () => {
        ended.abort()
        resolve()
      }
      child.once('error', done)
      child.once('exit', done)
    })
    let closing: Promise<void> | undefined
    const stop = () => void close().catch(() => {})
    async function shutdown() {
      signal.removeEventListener('abort', stop)
      // EOF releases the server's ownership lease even on parent process
      // death. Force-stop an unresponsive server and its descendants.
      child.stdin.end()
      const force = setTimeout(() => {
        if (ended.signal.aborted || !child.pid) return
        if (windows) {
          const kill = join(env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
          execFile(kill, ['/pid', String(child.pid), '/T', '/F'], { ...opts, timeout: 2000 }, () => {
            if (!ended.signal.aborted) child.kill('SIGKILL')
          })
        } else {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            child.kill('SIGKILL')
          }
        }
      }, 2000)
      await exited
      clearTimeout(force)
      child.stdout.destroy()
      await cleanup()
    }
    close = () => (closing ??= shutdown())
    signal.addEventListener('abort', stop, { once: true })
    child.stdout.once('error', stop)
    void exited.then(stop)
    const ready = AbortSignal.any([signal, ended.signal, AbortSignal.timeout(20000)])
    const url = await address(child.stdout, ready)
    error = 'OpenCode could not verify its private server and version.'
    if ((await info(url, {}, ready)).status !== 401) throw new Error()
    const authenticated = await info(url, headers, ready)
    const data = JSON.parse(authenticated.body)
    if (authenticated.status !== 200 || data?.pid !== child.pid || data?.version !== version)
      throw new Error()
    ready.throwIfAborted()
    return { url, headers, close }
  } catch {
    await close()
    signal.throwIfAborted()
    throw new Error(error)
  }
}
