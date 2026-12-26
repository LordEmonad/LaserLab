import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { data } from './store'
import { mediaProcessEnv } from './mediaProcessEnv'

const run = promisify(execFile)
const executable = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
// Resolve the host tool from absolute PATH entries only, never the working
// directory, a project, the submitted prompt, or a request parameter.
const encoder = (process.env.PATH ?? '')
  .split(delimiter)
  .filter((p) => isAbsolute(p) && !/^[\\/]{2}/.test(p))
  .map((p) => join(p, executable))
  .find((p) => existsSync(p))
type Preview = { video: Buffer; poster: Buffer }

// Only local H3 output reaches this adapter. Derivatives are disposable and
// never replace the library master or its download.
async function encode(source: Buffer): Promise<Preview> {
  if (!encoder) throw Error('No local encoder')
  const dir = await mkdtemp(join(data, 'video-preview-'))
  try {
    await writeFile(join(dir, 'in.mp4'), source, { flag: 'wx', mode: 0o600 })
    await run(
      encoder,
      [
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'file',
        '-f',
        'mp4',
        '-i',
        'in.mp4',
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-map_metadata',
        '-1',
        '-t',
        '12',
        '-vf',
        "scale=w='min(iw,480)':h='min(ih,854)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
        '-c:v',
        'libx264',
        '-threads',
        '2',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-maxrate',
        '2200k',
        '-bufsize',
        '4400k',
        '-pix_fmt',
        'yuv420p',
        '-profile:v',
        'baseline',
        '-level:v',
        '3.1',
        '-g',
        '24',
        '-c:a',
        'aac',
        '-profile:a',
        'aac_low',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        'phone.mp4',
        '-map',
        '0:v:0',
        '-frames:v',
        '1',
        '-an',
        '-vf',
        'scale=360:-2',
        '-q:v',
        '3',
        '-threads',
        '1',
        'cover.jpg',
      ],
      { cwd: dir, env: mediaProcessEnv('ffmpeg'), windowsHide: true, timeout: 25000, maxBuffer: 32768 },
    )
    const [video, poster] = await Promise.all([
      readFile(join(dir, 'phone.mp4')),
      readFile(join(dir, 'cover.jpg')),
    ])
    if (video.toString('ascii', 4, 8) !== 'ftyp' || poster[0] !== 255) throw Error('Invalid preview')
    return { video, poster }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

// Coalesce Safari's initial two-byte probe, poster and seek requests. Bound
// both CPU work and memory, even when opening a chat with many clips.
export function phonePreviews() {
  const cache = new Map<string, Promise<Preview | undefined>>()
  let pending = 0
  let tail: Promise<unknown> = Promise.resolve()
  return {
    forget(id: string) {
      cache.delete(id)
    },
    get(id: string, read: () => Buffer) {
      const existing = cache.get(id)
      if (existing) return existing
      if (!encoder || pending >= 4) return
      pending++
      const current = tail
        .then(() => encode(read()))
        .catch(() => undefined)
        .finally(() => {
          pending--
        })
      tail = current.then(() => {})
      cache.set(id, current)
      void current.then(() => {
        const timer = setTimeout(() => {
          if (cache.get(id) === current) cache.delete(id)
        }, 180000)
        timer.unref()
      })
      if (cache.size > 6) cache.delete(cache.keys().next().value!)
      return current
    },
  }
}

// The gallery needs one small frame, not a video transcode or a full-size
// transfer per tile. Only decode media already accepted by the local adapter.
async function thumbnail(source: Buffer, kind: 'image' | 'video') {
  if (!encoder) throw Error('No local encoder')
  const dir = await mkdtemp(join(data, 'library-thumb-'))
  const input = kind === 'video' ? 'in.mp4' : 'in.png'
  try {
    await writeFile(join(dir, input), source, { flag: 'wx', mode: 0o600 })
    const { stdout } = await run(
      encoder,
      [
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'file',
        '-threads',
        '1',
        '-f',
        kind === 'video' ? 'mp4' : 'png_pipe',
        '-i',
        input,
        '-map',
        '0:v:0',
        '-map_metadata',
        '-1',
        '-an',
        '-frames:v',
        '1',
        '-vf',
        "scale=w='min(iw,420)':h='min(ih,630)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
        '-c:v',
        'mjpeg',
        '-q:v',
        '4',
        '-threads',
        '1',
        '-f',
        'image2pipe',
        'pipe:1',
      ],
      {
        cwd: dir,
        env: mediaProcessEnv('ffmpeg'),
        encoding: 'buffer',
        windowsHide: true,
        timeout: 12000,
        maxBuffer: 512 * 1024,
      },
    )
    if (stdout[0] !== 255 || stdout[1] !== 216) throw Error('Invalid preview')
    return stdout
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

export function galleryPreviews() {
  const cache = new Map<string, Promise<Buffer | undefined>>()
  const lanes: Promise<unknown>[] = [Promise.resolve(), Promise.resolve()]
  let pending = 0,
    cursor = 0
  return {
    forget(id: string) {
      cache.delete(id)
    },
    get(id: string, kind: 'image' | 'video', read: () => Buffer) {
      const prior = cache.get(id)
      if (prior) return prior
      if (!encoder || pending >= 32) return
      pending++
      const lane = cursor++ % lanes.length
      const result = lanes[lane]
        .then(() => thumbnail(read(), kind))
        .catch(() => undefined)
        .finally(() => {
          pending--
        })
      lanes[lane] = result.then(() => {})
      cache.set(id, result)
      if (cache.size > 96) cache.delete(cache.keys().next().value!)
      void result.then((image) => {
        if (!image && cache.get(id) === result) cache.delete(id)
      })
      return result
    },
  }
}
