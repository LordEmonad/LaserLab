import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

type Worker = { home: string; process: ChildProcess; key: string; ready: Promise<string> }
let worker: Worker | undefined
const launcher = fileURLToPath(new URL('./localh3/musicComfy.py', import.meta.url))

function python(home: string) {
  return process.platform === 'win32'
    ? join(home, '.venv', 'Scripts', 'python.exe')
    : join(home, '.venv', 'bin', 'python')
}

// Discovery must be cheap and passive. Don't touch an existing Comfy port,
// probe the GPU or import any code from the configured installation here.
export function comfyHome(): string | undefined {
  const configured = process.env.LASERLAB_H3_HOME?.trim()
  if (!configured || !isAbsolute(configured) || /^[/\\]{2}/.test(configured)) return
  try {
    const root = realpathSync(configured)
    if (/^[/\\]{2}/.test(root)) return
    if ([python(root), join(root, 'ComfyUI', 'main.py'), launcher].every((path) => statSync(path).isFile()))
      return root
  } catch {}
}

function environment() {
  const env: NodeJS.ProcessEnv = {}
  for (const name of [
    'SystemRoot',
    'WINDIR',
    'COMSPEC',
    'PATH',
    'PATHEXT',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'LOCALAPPDATA',
    'APPDATA',
    'PROGRAMDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'CUDA_PATH',
    'LANG',
    'LD_LIBRARY_PATH',
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return {
    ...env,
    PYTORCH_ALLOC_CONF: 'expandable_segments:True',
    CUDA_VISIBLE_DEVICES: '0',
    CUDA_MODULE_LOADING: 'LAZY',
    H3_AUDIO_VAE_CPU: '1',
    TORCH_CUDNN_V8_API_DISABLED: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    DO_NOT_TRACK: '1',
    HF_HUB_OFFLINE: '1',
    TRANSFORMERS_OFFLINE: '1',
  }
}

const bootError =
  'Could not start the private H3 worker. Check the H3 environment and close other GPU workloads.'
function start(home: string): Worker {
  const root = join(home, 'ComfyUI'),
    key = randomBytes(32).toString('hex')
  const scratch = mkdtempSync(join(tmpdir(), 'laserlab-comfy-'))
  // The worker and its pipes are unreferenced after boot. On normal server
  // shutdown Node can't wait for the child's asynchronous close handler.
  const exitCleanup = () => {
    try {
      if (dirname(scratch) === tmpdir()) rmSync(scratch, { recursive: true, force: true })
    } catch {
      /* A still-open temporary file may be locked by the worker. */
    }
  }
  const cleanup = () => {
    process.removeListener('exit', exitCleanup)
    if (dirname(scratch) === tmpdir())
      void rm(scratch, { recursive: true, force: true, maxRetries: 2 }).catch(() => {})
  }
  const user = join(scratch, 'user')
  function spawnPrivate() {
    mkdirSync(user)
    return spawn(
      python(home),
      [
        '-B',
        '-I',
        '-u',
        launcher,
        '--listen',
        '127.0.0.1',
        '--port',
        '0',
        '--offline',
        '--disable-auto-launch',
        '--disable-assets',
        '--disable-metadata',
        '--use-sage-attention',
        '--disable-pinned-memory',
        '--disable-comfy-compiler',
        '--disable-mmap',
        '--fast-disk',
        '--reserve-vram',
        '0.8',
        '--preview-method',
        'taesd',
        '--input-directory',
        join(root, 'input'),
        '--output-directory',
        join(root, 'output'),
        '--temp-directory',
        join(scratch, 'temp'),
        '--user-directory',
        user,
        '--database-url',
        'sqlite:///:memory:',
      ],
      { cwd: root, env: environment(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
    )
  }
  let child: ReturnType<typeof spawnPrivate>
  try {
    child = spawnPrivate()
  } catch {
    cleanup()
    throw new Error(bootError)
  }
  const ready = new Promise<string>((resolve, reject) => {
    process.once('exit', exitCleanup)
    const timer = setTimeout(() => fail(), 180_000)
    const fail = () => {
      clearTimeout(timer)
      if (worker?.process === child) worker = undefined
      // Closing our dedicated pipe only affects the worker we spawned.
      child.stdin.destroy()
      reject(new Error(bootError))
    }
    child.once('error', fail)
    child.once('exit', fail)
    child.once('close', cleanup)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    let response = ''
    child.stdout.setEncoding('ascii')
    child.stdout.on('data', (part: string) => {
      response += part
      if (response.length > 8) return fail()
      if (!response.includes('\n')) return
      const port = Number(response.trim())
      if (!/^\d+\r?\n$/.test(response) || port < 1024 || port > 65535) return fail()
      clearTimeout(timer)
      child.unref()
      for (const pipe of [child.stdin, child.stdout]) (pipe as { unref?: () => void }).unref?.()
      resolve('http://127.0.0.1:' + port)
    })
    child.stdin.write(key + '\n')
  })
  return { home, key, process: child, ready }
}

export function comfyKey(): string {
  if (!worker || worker.process.exitCode !== null || worker.process.signalCode !== null)
    throw new Error('The private H3 worker has stopped. Close other GPU workloads and retry.')
  return worker.key
}

/** Call only after a user approves an actual local job. Shared across adapters. */
export async function ensureComfy(signal: AbortSignal, progress: (message: string) => void): Promise<string> {
  signal.throwIfAborted()
  const home = comfyHome()
  if (!home) throw new Error('Set LASERLAB_H3_HOME to a configured local H3 installation.')
  if (process.env.LASERLAB_TEST === '1') throw new Error('Local GPU startup is disabled during tests.')
  if (worker && worker.home !== home) throw new Error('Restart LaserLab after changing LASERLAB_H3_HOME.')
  if (!worker) {
    progress('Starting the private local H3 worker…')
    signal.throwIfAborted()
    try {
      worker = start(home)
    } catch {
      throw new Error(bootError)
    }
  }
  const current = worker
  let cancel!: () => void
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    const url = await Promise.race([current.ready, stopped])
    signal.throwIfAborted()
    if (worker !== current) throw new Error(bootError)
    return url
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
