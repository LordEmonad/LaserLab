import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { Socket } from 'node:net'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const home = resolve('.data', 'neural-voice')
const python = join(home, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const script = resolve('server/neuralVoice.py')
const voices = ['af_heart', 'am_michael', 'bf_emma'] as const
export type NeuralVoice = (typeof voices)[number]
export const neuralVoiceAvailable =
  process.env.LASERLAB_TEST !== '1' &&
  [python, script, join(home, 'kokoro-v1.0.int8.onnx'), join(home, 'voices-v1.0.bin')].every(existsSync)

type Request = {
  text: string
  voice: NeuralVoice
  signal: AbortSignal
  abort: () => void
  resolve: (clip: Buffer) => void
  reject: (error: Error) => void
}

// A single serial worker shares the model between phrases. Never queue more
// than the two calls admitted by the authenticated speech route.
let worker: ReturnType<typeof startWorker> | undefined
let active: Request | undefined
let queued: Request | undefined
let deadline: NodeJS.Timeout | undefined
let idle: NodeJS.Timeout | undefined

function startWorker() {
  const proc = spawn(python, ['-I', '-B', '-u', script, '--ready'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
    },
  })
  const lines = createInterface({ input: proc.stdout })
  // Loading the runtime, checking the weights and initialising ONNX can be
  // slow on a busy host. Give inference its own bounded deadline after READY.
  const startup = setTimeout(() => {
    if (worker?.proc === proc) finish(undefined, Error('Neural voice startup timed out.'))
  }, 35000).unref()
  function disconnect() {
    if (worker?.proc === proc) finish(undefined, Error('Local neural voice disconnected.'))
  }
  proc.once('error', disconnect)
  proc.once('exit', disconnect)
  proc.stdin.on('error', disconnect)
  proc.stdout.on('error', disconnect)
  lines.on('error', disconnect)
  lines.on('line', (line) => {
    if (worker?.proc !== proc) return
    if (!worker.ready) {
      if (line !== 'READY') return disconnect()
      clearTimeout(startup)
      worker.ready = true
      if (active) dispatch()
      else park()
      return
    }
    if (!active) return
    if (line === 'ERROR') {
      finish(undefined, Error('Could not voice this phrase.'), true)
      return
    }
    const audio = line.length <= 4_000_000 ? Buffer.from(line, 'base64') : Buffer.alloc(0)
    if (
      audio.length <= 44 ||
      audio.toString('ascii', 0, 4) !== 'RIFF' ||
      audio.toString('ascii', 8, 12) !== 'WAVE' ||
      audio.readUInt32LE(4) + 8 !== audio.length
    ) {
      finish(undefined, Error('Invalid neural voice response.'))
      return
    }
    finish(audio)
  })
  // An idle worker must never keep a CLI or test process alive. EOF on the
  // input pipe closes the Python loop when the parent shuts down.
  function keepAlive(needed: boolean) {
    const method = needed ? 'ref' : 'unref'
    proc[method]()
    for (const pipe of [proc.stdin, proc.stdout]) if (pipe instanceof Socket) pipe[method]()
  }
  return { proc, keepAlive, startup, ready: false }
}

function closeWorker() {
  clearTimeout(idle)
  clearTimeout(worker?.startup)
  const proc = worker?.proc
  worker = undefined
  proc?.stdin.destroy()
  proc?.stdout.destroy()
  proc?.kill()
}

function park() {
  if (!worker) return
  clearTimeout(idle)
  worker.keepAlive(false)
  if (worker.ready) idle = setTimeout(closeWorker, 120000).unref()
}

// The Live button can overlap cold startup with recording the first turn.
// Do not issue a synthetic phrase, reserve a queue slot or restart an active worker.
export function warmNeuralVoice() {
  if (!neuralVoiceAvailable || worker) return
  worker = startWorker()
  worker.keepAlive(false)
}

function dispatch() {
  if (!worker?.ready || !active) return
  try {
    deadline = setTimeout(() => finish(undefined, Error('Neural voice timed out.')), 22000)
    worker.proc.stdin.write(JSON.stringify({ text: active.text, voice: active.voice }) + '\n')
  } catch {
    finish(undefined, Error('Cannot send to the neural voice worker.'))
  }
}

function run(request: Request) {
  clearTimeout(idle)
  active = request
  try {
    worker ??= startWorker()
    worker.keepAlive(true)
    dispatch()
  } catch {
    finish(undefined, Error('Cannot start the neural voice worker.'))
  }
}

function finish(audio?: Buffer, problem?: Error, keepWorker = !!audio) {
  clearTimeout(deadline)
  if (!keepWorker) closeWorker()
  const current = active
  active = undefined
  if (!current) return
  current.signal.removeEventListener('abort', current.abort)
  if (audio) current.resolve(audio)
  else current.reject(problem ?? Error('Neural voice failed.'))
  if (queued) {
    const next = queued
    queued = undefined
    run(next)
  } else park()
}

export async function speakNeural(text: string, voice: NeuralVoice, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted()
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 240 ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) ||
    !voices.includes(voice)
  )
    throw Error('Invalid neural voice request.')
  if (!neuralVoiceAvailable) throw Error('Local neural voice is unavailable.')
  if (queued) throw Error('Local neural voice is busy.')
  return new Promise<Buffer>((resolve, reject) => {
    const request: Request = {
      text,
      voice,
      signal,
      resolve,
      reject,
      abort() {
        if (queued === request) {
          queued = undefined
          reject(signal.reason)
        } else if (active === request) {
          // Nothing has crossed stdin while the model is loading. If a phrase
          // has been sent, reset the worker so its output can never leak through.
          finish(undefined, signal.reason, !!worker && !worker.ready)
        }
      },
    }
    signal.addEventListener('abort', request.abort, { once: true })
    if (active) queued = request
    else run(request)
  })
}
