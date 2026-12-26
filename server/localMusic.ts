import { splitSong } from '../musicBrief'
import { randomInt, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import * as comfy from './localComfy'

const models = {
  diffusion_models: 'minimax_music3_dit_int8_convrot.safetensors',
  text_encoders: 'minimax_music3_text_encoder_pruned_int8_convrot.safetensors',
  vae: 'minimax_music3_dav.safetensors',
}
const nodes = [
  'UNETLoader',
  'CLIPLoader',
  'VAELoader',
  'MiniMaxMusic3TextEncode',
  'ConditioningZeroOut',
  'EmptyMiniMaxMusic3LatentAudio',
  'KSampler',
  'VAEDecodeAudioTiled',
  'SaveAudio',
]
type Status = { music: boolean; reason?: string }
type Rig = Pick<typeof comfy, 'comfyHome' | 'comfyKey' | 'ensureComfy'>

function smallFile(path: string) {
  try {
    const info = lstatSync(path)
    if (info.isFile() && info.size <= 262144) return readFileSync(path, 'utf8')
  } catch {}
  return ''
}

// The installed H3 profile uses standard model subdirectories under a local
// NVMe base_path. Never run a studio script or follow remote config paths.
function installed(home: string | undefined): Status {
  const studio = process.env.LASERLAB_MUSIC_HOME?.trim()
  const missing = {
    music: false,
    reason: 'Set LASERLAB_MUSIC_HOME and LASERLAB_H3_HOME to the local Music Studio and H3 installations.',
  }
  if (!home || !studio || !isAbsolute(studio) || /^[/\\]{2}/.test(studio)) return missing
  const profile = smallFile(join(studio, 'ace-step-ui', 'server', 'src', 'services', 'music3', 'workflow.ts'))
  if (
    !profile.includes('buildMusic3Workflow') ||
    !nodes.every((name) => profile.includes(name)) ||
    !Object.values(models).every((name) => profile.includes(name))
  )
    return { music: false, reason: 'Music Studio’s MiniMax-Music3 workflow is missing or incompatible.' }
  const root = join(home, 'ComfyUI')
  if (!smallFile(join(root, 'comfy_extras', 'nodes_minimax_music.py')).includes('MiniMaxMusic3TextEncode'))
    return { music: false, reason: 'Install the MiniMax-Music3 nodes in the configured H3 rig.' }
  const folders = [join(root, 'models')]
  const config = smallFile(join(root, 'extra_model_paths.yaml'))
  for (const line of config.split(/\r?\n/)) {
    const path = line.match(/^\s*base_path:\s*([^#\r\n]+?)\s*(?:#.*)?$/)?.[1]?.replace(/^['"]|['"]$/g, '')
    if (path && !/^[/\\]{2}/.test(path) && folders.length < 32) folders.push(resolve(root, path))
  }
  for (const [folder, name] of Object.entries(models)) {
    const present = folders.some((base) => {
      try {
        const file = lstatSync(join(base, folder, name))
        return file.isFile() && file.size > 1024 * 1024
      } catch {
        return false
      }
    })
    if (!present)
      return {
        music: false,
        reason: 'Check the local MiniMax-Music3 INT8 weights, text encoder and VAE in H3’s model folders.',
      }
  }
  return { music: true }
}

function parsePrompt(prompt: string) {
  if (typeof prompt !== 'string' || prompt.length > 4000 || prompt.includes('\0'))
    throw new Error('Use a caption and optional lyrics up to 4,000 characters.')
  const parts = splitSong(prompt)
  const caption = parts.caption
  const lyrics = parts.lyrics || (!parts.marked ? '[instrumental]' : '')
  if (!caption || !lyrics)
    throw new Error(
      'Enter a caption and add text after “Lyrics:” or omit the lyrics line for an instrumental.',
    )
  return { caption, lyrics }
}

// Fixed topology and INT8 settings of Music Studio's 12 GB Music 3 profile.
// No user-provided node types, paths or workflow JSON. Only the two literal
// text fields enter the model. No prompt expansion or lyric generation.
function workflow(input: ReturnType<typeof parsePrompt>, id: string) {
  const seed = randomInt(1, 2147483647)
  const node = (index: number, inputs: Record<string, unknown>) => ({ class_type: nodes[index - 1], inputs })
  return {
    1: node(1, { unet_name: models.diffusion_models, weight_dtype: 'default' }),
    2: node(2, { clip_name: models.text_encoders, type: 'minimax', device: 'default' }),
    3: node(3, { vae_name: models.vae }),
    4: node(4, { clip: ['2', 0], ...input, seed, max_duration: 180, cfg_scale: 1.7, top_k: 50 }),
    5: node(5, { conditioning: ['4', 0] }),
    6: node(6, { seconds: ['4', 1], batch_size: 1 }),
    7: node(7, {
      model: ['1', 0],
      positive: ['4', 0],
      negative: ['5', 0],
      latent_image: ['6', 0],
      seed,
      steps: 30,
      cfg: 1.7,
      sampler_name: 'euler',
      scheduler: 'simple',
      denoise: 1,
    }),
    8: node(8, { samples: ['7', 0], vae: ['3', 0], tile_size: 1536, overlap: 64 }),
    9: node(9, { audio: ['8', 0], filename_prefix: 'laserlab/' + id }),
  }
}

const offline =
  'The private MiniMax-Music3 worker stopped responding. Check H3 and close other GPU workloads.'
const invalid = 'The local worker did not return a verified MiniMax-Music3 FLAC file.'
const result = z.object({
  status: z.object({ status_str: z.literal('success'), completed: z.literal(true) }),
  outputs: z.object({
    '9': z.object({
      audio: z.tuple([
        z.object({ filename: z.string(), subfolder: z.literal('laserlab'), type: z.literal('output') }),
      ]),
    }),
  }),
})

async function directory(home: string, create = false) {
  try {
    const base = realpathSync(home)
    let dir = base
    for (const name of ['ComfyUI', 'output', 'laserlab']) {
      dir = join(dir, name)
      if (create && name !== 'ComfyUI')
        await mkdir(dir).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'EEXIST') throw e
        })
      if (!(await lstat(dir)).isDirectory() || relative(dir, await realpath(dir)) !== '') throw Error()
    }
    return dir
  } catch {
    throw new Error(invalid)
  }
}
async function output(home: string, id: string, data: unknown) {
  const entry = result.safeParse(data)
  if (!entry.success) {
    if (/out of memory|OutOfMemoryError|CUDA error|allocation on device/i.test(JSON.stringify(data)))
      throw new Error('MiniMax-Music3 ran out of memory. Close other GPU workloads, then retry.')
    if ((data as { status?: { status_str?: string } })?.status?.status_str === 'error')
      throw new Error('MiniMax-Music3 failed. Check the H3 models and available GPU memory.')
    throw new Error(invalid)
  }
  const name = entry.data.outputs['9'].audio[0].filename
  if (!name.startsWith(id) || !/^_\d{5}_?\.flac$/.test(name.slice(id.length))) throw new Error(invalid)
  try {
    const file = join(await directory(home), name)
    const info = await lstat(file)
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size <= 42 ||
      info.size > 128 * 1024 * 1024 ||
      relative(file, await realpath(file)) !== ''
    )
      throw Error()
    const fd = await open(file, 'r')
    try {
      const head = Buffer.alloc(8)
      await fd.read(head, 0, 8, 0)
      if (head.toString('latin1', 0, 4) !== 'fLaC' || (head[4] & 127) !== 0 || head.readUIntBE(5, 3) !== 34)
        throw Error()
    } finally {
      await fd.close()
    }
    return { file, mime: 'audio/flac' }
  } catch {
    throw new Error(invalid)
  }
}

export function createMusic(rig: Rig) {
  let busy = false
  function musicStatus(): Status {
    return installed(rig.comfyHome())
  }
  async function runMusic(
    prompt: string,
    signal: AbortSignal,
    progress: (message: string) => void,
  ): Promise<{ file: string; mime: string }> {
    signal.throwIfAborted()
    if (busy) throw new Error('A MiniMax-Music3 render is already running.')
    const input = parsePrompt(prompt)
    const home = rig.comfyHome(),
      status = installed(home)
    if (!status.music || !home) throw new Error(status.reason)
    const deadline = AbortSignal.timeout(90 * 60_000),
      active = AbortSignal.any([signal, deadline])
    busy = true
    try {
      const base = await rig.ensureComfy(active, progress)
      active.throwIfAborted()
      if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base) || rig.comfyHome() !== home) throw new Error(offline)
      const key = rig.comfyKey()
      if (!key) throw new Error(offline)
      const id = randomUUID()
      await directory(home, true)
      async function request(path: string, body?: unknown, cancel = false) {
        // Let an in-flight submission finish validation so a fast cancellation
        // cannot reach Comfy before that exact job exists in the queue.
        const submitting = path === '/prompt'
        const timeout = AbortSignal.timeout(cancel ? 3500 : submitting ? 15000 : 30000)
        if (rig.comfyKey() !== key) throw new Error(offline)
        const response = await fetch(base + path, {
          method: body === undefined ? 'GET' : 'POST',
          redirect: 'error',
          headers: { 'X-LaserLab': key, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: cancel || submitting ? timeout : AbortSignal.any([active, timeout]),
        }).catch(() => {
          throw new Error(offline)
        })
        if (!response.ok) {
          void response.body?.cancel().catch(() => {})
          throw new Error(
            response.status === 400
              ? 'ComfyUI rejected Music 3. Check the installed nodes and INT8 models.'
              : offline,
          )
        }
        const data: unknown = await response.json().catch(() => undefined)
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(offline)
        return data as Record<string, unknown>
      }
      active.throwIfAborted()
      let finished = false
      try {
        const ack = await request('/prompt', {
          prompt_id: id,
          client_id: 'laserlab-' + id,
          prompt: workflow(input, id),
        })
        if (ack.prompt_id !== id)
          throw new Error('The local worker did not confirm this MiniMax-Music3 request.')
        active.throwIfAborted()
        progress('MiniMax-Music3 queued locally. A render can take 15–30 minutes.')
        const start = Date.now()
        let update = start + 15_000
        for (;;) {
          active.throwIfAborted()
          const data = await request('/history/' + id)
          if (Object.hasOwn(data, id)) {
            finished = true
            const media = await output(home, id, data[id])
            active.throwIfAborted()
            return media
          }
          const now = Date.now()
          if (now >= update) {
            progress('Waiting for MiniMax-Music3 · ' + Math.floor((now - start) / 1000) + ' seconds elapsed.')
            update = now + 15_000
          }
          await wait(2500, undefined, { signal: active })
        }
      } catch (error) {
        // No global interrupts or retries, even if the submission response was lost.
        if (!finished) await request('/api/jobs/' + id + '/cancel', {}, true).catch(() => {})
        signal.throwIfAborted()
        if (deadline.aborted) throw new Error('The MiniMax-Music3 render exceeded 90 minutes.')
        throw error
      }
    } finally {
      busy = false
    }
  }
  return { musicStatus, runMusic }
}
export const { musicStatus, runMusic } = createMusic(comfy)
