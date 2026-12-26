import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type express from 'express'
import { z } from 'zod'
import { neuralVoiceAvailable, speakNeural } from './neuralVoice'

const executable = join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)
export const pcVoiceAvailable = process.platform === 'win32' && existsSync(executable)
export const phraseInput = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .refine((s) => !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s)),
})

// Fixed program. Only plain text crosses stdin. Never interpret SSML, provide
// a path from the request, write an audio file or play on the host speakers.
const program = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
$voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
$stream = [IO.MemoryStream]::new()
try {
  $voice.SetOutputToWaveStream($stream)
  $english = $voice.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'en' }
  $choice = $english | Sort-Object { $_.VoiceInfo.Gender -ne 'Female' } | Select-Object -First 1
  if (-not $choice) { throw 'Missing English voice' }
  $voice.SelectVoice($choice.VoiceInfo.Name)
  $voice.Speak([string]$text)
  $voice.SetOutputToNull()
  $stream.Position = 0
  $stream.CopyTo([Console]::OpenStandardOutput())
} finally {
  $voice.Dispose()
  $stream.Dispose()
}`

export function speakOnPC(input: unknown, signal: AbortSignal): Promise<Buffer> {
  const { text } = phraseInput.parse(input)
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', program],
      {
        encoding: 'buffer',
        windowsHide: true,
        timeout: 12000,
        maxBuffer: 4 * 1024 * 1024,
        signal,
        env: {
          SystemRoot: process.env.SystemRoot,
          USERPROFILE: process.env.USERPROFILE,
          APPDATA: process.env.APPDATA,
          LOCALAPPDATA: process.env.LOCALAPPDATA,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
        },
      },
      (error, out) => {
        if (
          error ||
          out.length <= 44 ||
          out.toString('ascii', 0, 4) !== 'RIFF' ||
          out.toString('ascii', 8, 12) !== 'WAVE'
        )
          return reject(Error('PC voice is unavailable.'))
        resolve(out)
      },
    )
    child.stdin?.on('error', () => child.kill())
    child.stdin?.end(Buffer.from(text, 'utf8').toString('base64') + '\n')
  })
}

export const outputInput = phraseInput.extend({
  voice: z.enum(['af_heart', 'am_michael', 'bf_emma']).optional(),
})

export function mountSpokenReply(app: express.Express) {
  let active = 0
  app.post('/api/voice/speak', async (req, res) => {
    const input = outputInput.safeParse(req.body)
    if (!input.success) return res.status(400).json({ error: 'Invalid speech phrase.' })
    if (input.data.voice ? !neuralVoiceAvailable : !pcVoiceAvailable)
      return res.status(503).json({ error: 'Choose a device voice.' })
    if (active >= 2) return res.status(429).json({ error: 'PC voice is busy. Try again.' })
    const controller = new AbortController()
    const cancel = () => controller.abort()
    res.once('close', cancel)
    active++
    try {
      const { voice, text } = input.data
      const wav = voice
        ? await speakNeural(text, voice, controller.signal)
        : await speakOnPC({ text }, controller.signal)
      if (!res.destroyed)
        res.set({ 'Content-Type': 'audio/wav', 'Cache-Control': 'private, no-store' }).send(wav)
    } catch {
      if (!res.destroyed) res.status(503).json({ error: 'PC voice unavailable. Choose a device voice.' })
    } finally {
      res.off('close', cancel)
      active--
    }
  })
}
