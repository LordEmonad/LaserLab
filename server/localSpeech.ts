import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { Socket } from 'node:net'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type express from 'express'
import { z } from 'zod'
import { neuralVoiceAvailable, warmNeuralVoice } from './neuralVoice'
import { mediaProcessEnv } from './mediaProcessEnv'
import { mountSpokenReply, pcVoiceAvailable } from './spokenReply'

const python = resolve('.data', 'speech', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const script = resolve('server/transcribe.py')
const model = join(
  process.env.HF_HUB_CACHE || join(process.env.HF_HOME || join(homedir(), '.cache', 'huggingface'), 'hub'),
  'models--Systran--faster-whisper-base.en',
  'refs',
  'main',
)

function available() {
  return process.env.LASERLAB_TEST !== '1' && existsSync(python) && existsSync(script) && existsSync(model)
}

// Accept bounded mono 16 kHz PCM only. No file paths, compressed input or
// caller-supplied command flags. Never retain recordings or transcript logs.
export const voiceInput = z.strictObject({
  pcm: z
    .string()
    .min(8536)
    .max(1706668)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .refine((s) => {
      const len = Buffer.byteLength(s, 'base64')
      return s.length % 4 === 0 && len % 2 === 0 && len >= 6400 && len <= 1280000
    }),
})

export function mountSpeech(app: express.Express) {
  let worker: ChildProcessWithoutNullStreams | undefined
  let done: ((text?: string) => void) | undefined
  let idle: NodeJS.Timeout | undefined
  function keepAlive(needed: boolean) {
    if (!worker) return
    const method = needed ? 'ref' : 'unref'
    worker[method]()
    for (const pipe of worker.stdio) if (pipe instanceof Socket) pipe[method]()
  }
  function park() {
    if (!worker || done) return
    clearTimeout(idle)
    keepAlive(false)
    idle = setTimeout(close, 120000).unref()
  }
  function close() {
    clearTimeout(idle)
    const proc = worker
    worker = undefined
    proc?.stdin.destroy()
    proc?.stdout.destroy()
    proc?.stderr.destroy()
    proc?.kill()
    done?.()
  }
  function open() {
    const proc = spawn(python, ['-I', script], {
      windowsHide: true,
      stdio: 'pipe',
      env: mediaProcessEnv('speech'),
    })
    worker = proc
    const disconnect = () => {
      if (worker === proc) close()
    }
    proc.once('error', disconnect)
    proc.once('exit', disconnect)
    proc.stdin.on('error', disconnect)
    proc.stdout.on('error', disconnect)
    proc.stderr.on('error', disconnect)
    proc.stderr.resume()
    const lines = createInterface({ input: proc.stdout })
    lines.on('error', disconnect)
    lines.on('line', (line) => {
      if (proc !== worker) return
      try {
        const answer = JSON.parse(line)
        if (typeof answer.text !== 'string' || answer.text.length > 6000) return disconnect()
        done?.(answer.text)
      } catch {
        disconnect()
      }
    })
    return proc
  }
  mountSpokenReply(app)
  // Only start installed workers requested by a foreground voice action.
  // This endpoint accepts neither text nor audio and never reserves a slot.
  const warm = z
    .strictObject({
      transcription: z.literal(true).optional(),
      neural: z.literal(true).optional(),
    })
    .refine((v) => v.transcription || v.neural)
  app.post('/api/voice/warm', (req, res) => {
    const input = warm.safeParse(req.body)
    if (!input.success) return res.sendStatus(400)
    const transcription = input.data.transcription && available()
    const neural = input.data.neural && neuralVoiceAvailable
    if (!transcription && !neural) return res.sendStatus(503)
    try {
      if (neural) warmNeuralVoice()
      if (transcription) {
        if (!worker) open()
        park()
      }
      res.sendStatus(202)
    } catch {
      res.sendStatus(503)
    }
  })
  app.get('/api/voice/status', (_, res) =>
    res.json({
      english: available(),
      playback: pcVoiceAvailable || neuralVoiceAvailable,
      neural: neuralVoiceAvailable,
    }),
  )
  app.post('/api/voice/transcribe', (req, res) => {
    const input = voiceInput.safeParse(req.body)
    if (!input.success) return res.status(400).json({ error: 'Record up to 40 seconds and try again.' })
    if (!available())
      return res.status(503).json({ error: 'PC transcription is unavailable. Choose browser speech.' })
    if (done)
      return res.status(409).json({ error: 'The PC is transcribing another turn. Try again in a moment.' })
    clearTimeout(idle)
    const proc = worker ?? open()
    keepAlive(true)
    const timer = setTimeout(close, 30000)
    const cancel = () => {
      if (!res.writableEnded) close()
    }
    res.once('close', cancel)
    done = (text) => {
      clearTimeout(timer)
      done = undefined
      res.off('close', cancel)
      park()
      if (res.destroyed) return
      if (text === undefined)
        res.status(503).json({ error: 'PC transcription stopped. Retry or choose browser speech.' })
      else res.set('Cache-Control', 'private, no-store').json({ text })
    }
    proc.stdin.write(input.data.pcm + '\n')
  })
}
