import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { LocalJob } from '../localMedia'
import { mediaProcessEnv } from './mediaProcessEnv'

type Visual = {
  width: number
  height: number
  frames: number
  brightness: number
  contrast: number
  blank: number
}
type Sound = { rate: number; channels: number; rms: number; peak: number; quietSeconds: number }
type Measured = {
  format: 'MP4' | 'FLAC' | 'PNG'
  seconds?: number
  visual?: Visual
  sound?: Sound
}
export type MediaInspection = Measured & {
  matches: string[]
  issues: { note: string; revision: string }[]
}
type Brief = Pick<LocalJob, 'kind' | 'prompt' | 'seconds'>
const round = (n: number) => Math.round(n * 10) / 10
const unit = 64 * 64 * 4

// Measure each reduced frame independently. A fade through black should
// neither look like a black clip nor artificially raise its contrast.
function appearance(pixels: Buffer, width: number, height: number): Visual {
  if (!pixels.length || pixels.length % unit) throw Error()
  let brightness = 0,
    contrast = 0,
    blank = 0
  const frames = pixels.length / unit
  for (let start = 0; start < pixels.length; start += unit) {
    let sum = 0,
      squares = 0,
      weight = 0
    for (let i = start; i < start + unit; i += 4) {
      const y = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]
      const alpha = pixels[i + 3] / 255
      sum += alpha * y
      squares += alpha * y * y
      weight += alpha
    }
    const mean = sum / (weight || 1)
    const deviation = Math.sqrt(Math.max(0, squares / (weight || 1) - mean * mean))
    brightness += mean
    contrast += deviation
    // A flat-color logo on transparent pixels can still have a visible outline.
    if (weight < 1 || (weight > 4090 && deviation < 1.4)) blank++
  }
  return {
    width,
    height,
    frames,
    blank,
    brightness: round(brightness / frames),
    contrast: round(contrast / frames),
  }
}

// Only compare explicit, measurable specifications. These checks cannot
// judge style, likeness, lyrics, artistic intent or the depicted subject.
export function reviewMeasurements(job: Brief, measured: Measured): MediaInspection {
  const { visual, seconds, sound } = measured
  const matches: string[] = []
  const issues: MediaInspection['issues'] = []
  const flag = (note: string, revision: string) => issues.push({ note, revision })
  const prompt = job.prompt.split(/\n\s*lyrics\s*:/i)[0]
  if (visual) {
    const { width, height, blank, frames, contrast, brightness } = visual
    if (blank / frames >= 0.85)
      flag(
        frames === 1
          ? 'The image appears blank or nearly uniform.'
          : 'Most sampled frames appear blank or uniform.',
        'Show the subject clearly from the first frame, with a distinct silhouette against a textured background.',
      )
    else if (brightness < 19)
      flag('Very dark overall.', 'Lift the midtones and add soft side lighting to bring out shadow detail.')
    else if (brightness > 239)
      flag('Very bright overall.', 'Reduce the highlights and preserve texture in the brightest areas.')
    else if (contrast < 12)
      flag(
        'Little separation between light and dark areas.',
        'Separate the subject from the background with stronger tonal contrast and a subtle rim light.',
      )
    const sizes = [...prompt.matchAll(/\b(\d{3,4})\s*[x×]\s*(\d{3,4})\b/gi)]
    const ratios = [...prompt.matchAll(/\b(16:9|9:16|4:3|3:4|1:1|3:2|2:3|4:5|5:4|21:9)\b/g)]
    if (sizes.length === 1) {
      const [, w, h] = sizes[0]
      if (+w === width && +h === height) matches.push('Requested dimensions')
      else
        flag(
          'The brief asks for ' + w + ' × ' + h + '. Resize or crop the exported file.',
          'Keep the focal point centered and leave space around the edges for a ' + w + ' × ' + h + ' crop.',
        )
    } else if (new Set(ratios.map(([r]) => r)).size === 1) {
      const ratio = ratios[0][0]
      const [w, h] = ratio.split(':').map(Number)
      if (Math.abs((width * h) / (height * w) - 1) < 0.02) matches.push(ratio + ' framing')
      else
        flag(
          'The output differs from the requested ' + ratio + ' frame.',
          'Center the subject and leave room around it for a ' + ratio + ' crop.',
        )
    }
  }
  if (seconds) {
    const requested =
      job.kind === 'video'
        ? (job.seconds ?? 5)
        : Number(
            /^\s*(?:caption:\s*)?(?:duration:\s*)?(\d{1,3})[ -]?(?:s|sec|seconds?)\b/im.exec(prompt)?.[1],
          )
    if (requested > 0) {
      if (Math.abs(seconds - requested) <= Math.max(0.25, requested * 0.02))
        matches.push(requested + ' s duration')
      else
        flag(
          'The brief asks for ' + requested + ' s. The file runs ' + round(seconds) + ' s.',
          job.kind === 'music'
            ? 'Finish the arrangement in ' +
                requested +
                ' seconds, with a deliberate ending on the final beat.'
            : 'Keep the action continuous for ' + requested + ' seconds and land on a clear final pose.',
        )
    }
    const silent =
      /\b(?:silent (?:video|clip|film|soundtrack)|(?:completely |fully )?muted (?:audio|soundtrack)|(?:no|without)\s+(?:any\s+)?(?:sound|audio)(?! effects?))\b/i.test(
        prompt,
      )
    const wantsAudio =
      job.kind === 'music' || /\b(?:audio|foley|sound effects?|soundtrack|dialogue|voiceover)\b/i.test(prompt)
    if (!silent && wantsAudio) {
      if (!sound || sound.peak <= -55)
        flag(
          sound ? 'The audio is effectively silent.' : 'The file has no audio track.',
          job.kind === 'music'
            ? 'Bring the lead instrument in immediately and keep it audible through the final phrase.'
            : 'Include clear, synchronized location sound and audible foreground foley throughout.',
        )
      else if (sound.rms < -37)
        flag(
          'The audio is unusually quiet.',
          'Bring the main sound forward with a steady level and clear transients.',
        )
      else if (sound.quietSeconds > seconds * 0.35)
        flag(
          'Long stretches of near silence.',
          'Keep a continuous low background layer under pauses and shorten silent gaps.',
        )
      else if (sound.peak >= -0.1 && sound.rms > -8)
        flag(
          'The mix has very little headroom.',
          'Use a less compressed mix with space for peaks and a softer low end.',
        )
      else if (job.kind === 'video') matches.push('Audible soundtrack')
    } else if (
      silent &&
      sound &&
      sound.peak > -40 &&
      /\b(?:silent video|silent clip|no audio|without (?:any )?sound)\b/i.test(prompt)
    )
      flag(
        'The brief asks for silence but the file has audible sound.',
        'Use a completely silent soundtrack with no dialogue, music or environmental sound.',
      )
  }
  return { ...measured, matches, issues }
}

const run = promisify(execFile)
const tools = (process.env.PATH ?? '')
  .split(delimiter)
  .filter((p) => isAbsolute(p) && !/^[\\/]{2}/.test(p))
  .map((p) =>
    ['ffprobe', 'ffmpeg'].map((tool) => join(p, tool + (process.platform === 'win32' ? '.exe' : ''))),
  )
  .find((pair) => pair.every((path) => existsSync(path)))
type Stream = {
  codec_type: string
  codec_name: string
  width: number
  height: number
  sample_rate: string
  channels: number
  duration?: string
}

async function measure(directory: string, job: Brief, source: Buffer): Promise<MediaInspection> {
  if (!tools) throw Error()
  const [probe, decoder] = tools
  const dir = await mkdtemp(join(directory, 'media-check-'))
  try {
    const kind = job.kind
    const format = kind === 'image' ? 'PNG' : kind === 'video' ? 'MP4' : 'FLAC'
    const demuxer = kind === 'image' ? 'png_pipe' : kind === 'video' ? 'mov' : 'flac'
    await writeFile(join(dir, 'input'), source, { flag: 'wx', mode: 0o600 })
    const input = ['-max_alloc', '134217728', '-protocol_whitelist', 'file', '-f', demuxer, '-i', 'input']
    const opts = {
      cwd: dir,
      windowsHide: true,
      env: mediaProcessEnv('ffmpeg'),
      timeout: 10000,
      maxBuffer: 1024 * 1024,
      encoding: 'buffer' as const,
    }
    const { stdout } = await run(
      probe,
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,duration,sample_rate,channels:format=duration',
        '-of',
        'json',
        ...input,
      ],
      opts,
    )
    const meta = JSON.parse(stdout.toString()) as { streams: Stream[]; format: { duration?: string } }
    const video = meta.streams.find((stream) => stream.codec_type === 'video')
    const audio = meta.streams.find((stream) => stream.codec_type === 'audio')
    const result: Measured = { format }
    if (kind !== 'image') {
      const seconds = Number((kind === 'video' ? video : audio)?.duration ?? meta.format.duration)
      if (!(seconds > 0 && seconds <= (kind === 'video' ? 20 : 900))) throw Error()
      result.seconds = seconds
    }
    const decode = ['-nostdin', '-hide_banner', '-nostats', '-threads', '1', '-filter_threads', '1', ...input]
    if (kind !== 'music') {
      if (
        !video ||
        video.width < 1 ||
        video.height < 1 ||
        video.width * video.height > 32_000_000 ||
        (kind === 'image' && video.codec_name !== 'png')
      )
        throw Error()
      const filter = (kind === 'video' ? 'fps=2,' : '') + 'scale=64:64:flags=area,format=rgba'
      const frames = await run(
        decoder,
        [
          ...decode,
          '-map',
          '0:v:0',
          '-vf',
          filter,
          '-frames:v',
          kind === 'video' ? '40' : '1',
          '-threads',
          '1',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        opts,
      )
      result.visual = appearance(frames.stdout, video.width, video.height)
    } else if (audio?.codec_name !== 'flac') throw Error()
    if (audio && kind !== 'image') {
      const sound = await run(
        decoder,
        [
          ...decode,
          '-map',
          '0:a:0',
          '-t',
          kind === 'music' ? '900' : '20',
          '-af',
          'silencedetect=noise=-55dB:d=0.5,volumedetect',
          '-f',
          'null',
          '-',
        ],
        opts,
      )
      const logs = sound.stderr.toString()
      const rms = Number(/^\[Parsed_volumedetect_[^\]]+\] mean_volume: (-?[\d.]+) dB/m.exec(logs)?.[1])
      const peak = Number(/^\[Parsed_volumedetect_[^\]]+\] max_volume: (-?[\d.]+) dB/m.exec(logs)?.[1])
      if (![rms, peak, +audio.sample_rate, audio.channels].every(Number.isFinite)) throw Error()
      const quiet = [...logs.matchAll(/^\[(?:Parsed_)?silencedetect[^\]]*\].*silence_duration:\s*([\d.]+)/gm)]
      result.sound = {
        rate: +audio.sample_rate,
        channels: audio.channels,
        rms,
        peak,
        quietSeconds: round(quiet.reduce((n, m) => n + Number(m[1]), 0)),
      }
    }
    return reviewMeasurements(job, result)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

// One CPU decode at a time, even with several conversations open. Waiting
// entries retain only a reader. Duplicate requests share the same promise.
export function inspectionQueue(directory: string) {
  const results = new Map<string, Promise<MediaInspection>>()
  let tail: Promise<unknown> = Promise.resolve(),
    pending = 0
  return {
    forget(id: string) {
      results.delete(id)
    },
    get(job: LocalJob, read: () => Buffer) {
      const cached = results.get(job.id)
      if (cached) return cached
      if (!tools || pending >= 20) return
      pending++
      const report = tail.then(() => measure(directory, job, read()))
      results.set(job.id, report)
      tail = report.catch(() => results.delete(job.id)).finally(() => pending--)
      if (results.size > 128) results.delete(results.keys().next().value!)
      return report
    },
    supported: Boolean(tools),
  }
}
