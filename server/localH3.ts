import { daily, sol, pip } from './ecosystemMap'
import { randomInt, randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { localCast } from '../h3Prompt'
import { sameFile } from './fileIdentity'
import * as comfy from './localComfy'

type Kind = 'image' | 'video'
type Progress = (message: string) => void
type Status = { image: boolean; video: boolean; reason?: string }
type Rig = Pick<typeof comfy, 'comfyHome' | 'comfyKey' | 'ensureComfy'>
const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs })

// API graph from the general P-H3 still template. Do not execute rig scripts or
// accept workflow JSON, file names, node parameters or URLs from chat.
// The still model expects an ordered edit source followed by reference images.
// Use only the fixed, verified files on this host. Plain text still works on
// installations without the optional character packs.
function stillReferences(home: string, prompt: string) {
  const cast = localCast(prompt)
  const files = [
    ...(cast.sol ? [{ name: 'Sol', file: sol[0] }] : []),
    ...(cast.pip ? [{ name: 'Pip', file: pip[0] }] : []),
  ]
  return files.filter((ref) => present(home, 'ComfyUI', 'input', ref.file))
}

function still(
  request: string,
  seed: number,
  prefix: string,
  cast: ReturnType<typeof stillReferences>,
  edit?: string,
) {
  const refs = edit ? [{ file: edit, name: 'previous image' }] : cast
  const images: Record<string, ReturnType<typeof node>> = {}
  const inputs: Record<string, [string, number]> = {}
  refs.forEach((ref, i) => {
    const src = String(40 + i),
      scaled = String(50 + i)
    images[src] = node('LoadImage', { image: ref.file })
    const resize = ref.file === sol[0]
    if (resize)
      images[scaled] = node('ImageScaleBy', { image: [src, 0], upscale_method: 'area', scale_by: 0.5 })
    inputs['images.image_' + (i + 1)] = [resize ? scaled : src, 0]
  })
  const direction = edit
    ? 'Edit <Picture 1>. Preserve the identity, proportions, materials, colors and distinctive details of the subject in this image except where the request explicitly changes them. Apply the requested changes in one finished frame.\n'
    : refs.length
      ? 'Edit <Picture 1>. Recompose as one new finished portrait illustration. ' +
        refs
          .map((ref, i) => '<Picture ' + (i + 1) + '> is the exact character design of ' + ref.name + '.')
          .join(' ') +
        ' Match the original silhouettes, faces and clothing. Replace the poses and background with the requested scene. One of each character, no reference sheets or labels.\n'
      : ''
  return {
    ...images,
    1: node('UNETLoader', {
      unet_name: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
      weight_dtype: 'default',
    }),
    2: node('CLIPLoader', {
      clip_name: 'p-h3-image_text_encoder_w4a8.safetensors',
      type: 'minimax',
      device: 'default',
    }),
    3: node('VAELoader', { vae_name: 'p-h3-image_vae_int8_convrot.safetensors' }),
    19: node('LoraLoaderModelOnly', {
      lora_name: 'p-h3-image_lora_bf16.safetensors',
      strength_model: 1,
      model: ['1', 0],
    }),
    18: node('MiniMaxH3SigmaShift', { shift_video: 1, shift_audio: 1, model: ['19', 0] }),
    9: node('PH3ImageConditioning', {
      ...inputs,
      prompt: direction + 'Aspect ratio: 2:3\nRequest: ' + request,
      width: 1216,
      height: 1824,
      clip: ['2', 0],
      vae: ['3', 0],
    }),
    10: node('BasicGuider', { model: ['18', 0], conditioning: ['9', 0] }),
    11: node('KSamplerSelect', { sampler_name: 'er_sde' }),
    12: node('RandomNoise', { noise_seed: seed }),
    13: node('ManualSigmas', {
      sigmas: '1.0, 0.984753, 0.967905, 0.951688, 0.925372, 0.881923, 0.810083, 0.528718, 0.0',
    }),
    14: node('SamplerCustomAdvanced', {
      noise: ['12', 0],
      guider: ['10', 0],
      sampler: ['11', 0],
      sigmas: ['13', 0],
      latent_image: ['9', 1],
    }),
    15: node('VAEDecode', { samples: ['14', 0], vae: ['3', 0] }),
    16: node('SaveImage', { filename_prefix: prefix, images: ['15', 0] }),
  }
}

// These literal paths are the only permitted input packs. Their order is also
// the one-based <Picture N> order shown in the local script preview.
function referencesFor(home: string, prompt: string) {
  // Explicit picture assignments take precedence over incidental mentions in
  // staging or dialogue. Plain briefs can still name their own cast.
  const lines = prompt.match(/^[ \t]*<Picture\s+\d+>.*$/gim)
  const assigned = localCast(lines?.join('\n') ?? '')
  const cast = assigned.sol || assigned.pip ? assigned : localCast(prompt)
  const references = [...(cast.sol ? sol : []), ...(cast.pip ? pip : [])]
  for (const match of prompt.matchAll(/<(Picture|Audio|Video)\s+(\d+)>/gi)) {
    const index = Number(match[2])
    if (match[1].toLowerCase() !== 'picture' || index < 1 || index > references.length)
      throw new Error(
        'This script refers to media outside the selected local H3 picture set. Check the numbered references.',
      )
  }
  for (const name of references) {
    if (!present(home, 'ComfyUI', 'input', name)) {
      const character = sol.includes(name) ? 'Sol' : 'Pip'
      throw new Error(
        'The local ' + character + ' reference images are missing or unavailable. Check the H3 input folder.',
      )
    }
  }
  return references
}

function silentClip(prompt: string) {
  const sound = prompt.match(/^[ \t]*overall_soundscape:\s*([^\n]+)/im)?.[1]
  if (sound) return /^(?:silent(?: output)?|silence|none|no (?:audio|sound))\.?\s*$/i.test(sound)
  return /\b(?:silent (?:film|video|clip|output)|soundless|muted?(?=\s+(?:audio|sound|clip|output|video|film)\b|[.,!?;]|$)|no (?:audio|sound)|without audio)\b/i.test(
    prompt,
  )
}

// The native REF2VA node accepts 0–9 ordered images. With none, omit the
// reference inputs entirely. The caller supplies the exact approved script.
function clip(
  prompt: string,
  references: string[],
  sound: boolean,
  seed: number,
  prefix: string,
  seconds: 5 | 10,
) {
  const frames = seconds * 24
  // Native H3 joint latents require 17k+5 frames. Keep both decoded streams on the same clock.
  const aligned = Math.ceil((frames - 5) / 17) * 17 + 5
  const ids = ['137', '149', '150', '151', '152', '153', '154', '155', '156'].slice(0, references.length)
  return {
    ...Object.fromEntries(references.map((image, i) => [ids[i], node('LoadImage', { image })])),
    ...(ids.length
      ? { 119: node('VAELoader', { vae_name: 'minimax_h3_video_vae_int8_convrot.safetensors' }) }
      : {}),
    ...(sound ? { 120: node('VAELoader', { vae_name: 'minimax_h3_audio_vae_fp32.safetensors' }) } : {}),
    166: node('VAELoader', { vae_name: 'minimax_h3_sol_vae_int8_convrot.safetensors' }),
    127: node('UNETLoader', {
      unet_name: 'fasth3_omniref_8step_pruned_int8_convrot.safetensors',
      weight_dtype: 'default',
    }),
    128: node('CLIPLoader', {
      clip_name: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
      type: 'minimax',
      device: 'default',
    }),
    129: node('RandomNoise', { noise_seed: seed }),
    136: node('MiniMaxH3ReferenceToVideo', {
      prompt,
      width: 576,
      height: 1024,
      length: aligned,
      ref_image_size: 'match',
      clip: ['128', 0],
      ...(ids.length ? { vae: ['119', 0] } : {}),
      ...Object.fromEntries(ids.map((id, i) => ['ref_images.ref_image_' + i, [id, 0]])),
    }),
    141: node('MiniMaxH3SigmaShift', { model: ['127', 0], shift_video: 12, shift_audio: 3 }),
    142: node('ModelAttentionBackend', { attention: 'comfy kitchen attention', model: ['141', 0] }),
    143: node('BlockSparseAttention', {
      selection: 'vsa',
      'selection.keep_percent': 10,
      start_percent: 0,
      end_percent: 1,
      dense_blocks: '',
      min_tokens: 12288,
      extra_tokens: 256,
      sink_conditioning: 'exact_kv_and_rows',
      verbose: false,
      model: ['142', 0],
    }),
    123: node('KSamplerSelect', { sampler_name: 'euler' }),
    124: node('BasicScheduler', { scheduler: 'simple', steps: 8, denoise: 1, model: ['143', 0] }),
    125: node('SamplerCustomAdvanced', {
      noise: ['129', 0],
      guider: ['126', 0],
      sampler: ['123', 0],
      sigmas: ['124', 0],
      latent_image: ['136', 1],
    }),
    126: node('BasicGuider', { model: ['143', 0], conditioning: ['136', 0] }),
    // Decode both streams of the same joint latent for synchronized effects.
    // The local boot profile runs the rig's patched FP32 audio decoder on CPU.
    ...(sound ? { 121: node('VAEDecodeAudio', { samples: ['125', 0], vae: ['120', 0] }) } : {}),
    122: node('VAEDecode', { samples: ['125', 0], vae: ['166', 0] }),
    167: node('ImageFromBatch', { image: ['122', 0], batch_index: 0, length: frames }),
    ...(sound
      ? { 168: node('TrimAudioDuration', { audio: ['121', 0], start_index: 0, duration: seconds }) }
      : {}),
    130: node('CreateVideo', {
      fps: 24,
      bit_depth: 8,
      color_space: 'sRGB',
      codec: 'none',
      images: ['167', 0],
      ...(sound ? { audio: ['168', 0] } : {}),
    }),
    92: node('SaveVideo', {
      filename_prefix: prefix,
      format: 'auto',
      'format.codec': 'auto',
      codec: 'auto',
      video: ['130', 0],
    }),
  }
}

function present(home: string, ...parts: string[]) {
  try {
    const file = join(home, ...parts)
    return lstatSync(file).isFile() && relative(file, realpathSync(file)) === ''
  } catch {
    return false
  }
}

function installed(home: string | undefined): Status {
  if (!home)
    return { image: false, video: false, reason: 'Set LASERLAB_H3_HOME to an installed local H3 rig.' }
  const image = present(home, 'still.py')
  const video =
    present(home, 'queue_workflow.py') &&
    (present(home, 'ComfyUI', 'comfy_extras', 'nodes_minimax_h3.py') ||
      present(home, 'ComfyUI', 'user', 'default', 'workflows', daily))
  if (image && video) return { image, video }
  return {
    image,
    video,
    reason:
      !image && !video
        ? 'H3 still and daily video templates are missing.'
        : !image
          ? 'The H3 still template is missing.'
          : 'The H3 video workflow or native nodes are missing.',
  }
}

const unavailable = 'Local H3 did not respond. Check the installed rig.'
const noOutput = 'H3 did not return a valid output for this render.'
export class H3ReferenceError extends Error {}

export function checkEditSource(kind: string, prompt: string) {
  if (
    kind !== 'image' ||
    /<(?:Picture\s+(?!1>)|Audio\s+|Video\s+)\d+>|@(?:Image|Audio|Video)\d+/i.test(prompt)
  )
    throw new H3ReferenceError('A local still edit accepts one source image. Refer to it as <Picture 1>.')
}

// The client supplies only a library ID. Keep an exclusive handle open so
// cleanup can verify that the path still points to this job's own file.
async function stageEdit(home: string, bytes: Buffer) {
  try {
    const dir = join(home, 'ComfyUI', 'input')
    if (!(await lstat(dir)).isDirectory() || relative(dir, await realpath(dir))) throw Error()
    const name = 'laserlab-edit-' + randomUUID() + '.png'
    const path = join(dir, name)
    const handle = await open(path, 'wx', 0o600)
    const cleanup = async () => {
      try {
        if (await sameFile(path, handle)) await unlink(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          throw new H3ReferenceError(
            'Could not remove the temporary edit image. Check the local H3 input folder.',
          )
      } finally {
        await handle.close()
      }
    }
    try {
      await handle.writeFile(bytes)
      if (!(await sameFile(path, handle))) throw Error()
      return { name, cleanup }
    } catch (error) {
      await cleanup()
      throw error
    }
  } catch {
    throw new H3ReferenceError('Could not prepare the reference image. Check the local H3 input folder.')
  }
}
const record = z.object({
  status: z.object({ status_str: z.string(), completed: z.boolean().optional() }),
  outputs: z.record(z.string(), z.unknown()).optional(),
})
const saved = z.object({
  images: z.tuple([
    z.object({ type: z.literal('output'), subfolder: z.literal('laserlab'), filename: z.string() }),
  ]),
})

// Establish the directory before a write and verify it again before handing the
// file to the media store. Never join paths supplied in an arbitrary history row.
async function outputDir(home: string, create: boolean) {
  const base = await realpath(home)
  let dir = base
  for (const part of ['ComfyUI', 'output', 'laserlab']) {
    dir = join(dir, part)
    if (create && part !== 'ComfyUI') {
      try {
        await mkdir(dir)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    if (!(await lstat(dir)).isDirectory() || relative(dir, await realpath(dir)) !== '')
      throw new Error(noOutput)
  }
  return dir
}
async function output(home: string, id: string, kind: Kind, raw: unknown) {
  const parsed = saved.safeParse(raw)
  if (!parsed.success) throw new Error(noOutput)
  const name = parsed.data.images[0].filename,
    image = kind === 'image'
  if (!name.startsWith(id) || !(image ? /^_\d{5}_\.png$/ : /^_\d{5}_\.mp4$/).test(name.slice(id.length)))
    throw new Error(noOutput)
  try {
    const file = join(await outputDir(home, false), name)
    const stat = await lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 16) throw Error()
    const handle = await open(file, 'r')
    try {
      const head = Buffer.alloc(12)
      await handle.read(head, 0, 12, 0)
      if (image ? head.toString('hex', 0, 8) !== '89504e470d0a1a0a' : head.toString('ascii', 4, 8) !== 'ftyp')
        throw Error()
    } finally {
      await handle.close()
    }
    return { file, mime: image ? 'image/png' : 'video/mp4' }
  } catch {
    throw new Error(noOutput)
  }
}

// Inject the boot helper in tests to exercise the entire HTTP exchange without
// starting Python, touching a real rig or allocating GPU memory.
export function createH3(rig: Rig) {
  let busy = false
  function h3Status(): Status {
    return installed(rig.comfyHome())
  }
  async function runH3(
    kind: Kind,
    prompt: string,
    signal: AbortSignal,
    progress: Progress,
    seconds: 5 | 10 = 5,
    reference?: Buffer,
  ): Promise<{ file: string; mime: string }> {
    signal.throwIfAborted()
    if (seconds !== 5 && seconds !== 10) throw new Error('Choose 5 or 10 seconds for a local video.')
    if (busy) throw new Error('A local H3 render is already running.')
    if (
      (kind !== 'image' && kind !== 'video') ||
      typeof prompt !== 'string' ||
      !prompt.trim() ||
      prompt.length > 4000 ||
      prompt.includes('\0')
    )
      throw new Error('Use a prompt of 1 to 4,000 characters.')
    const home = rig.comfyHome(),
      status = installed(home)
    if (!home || !status[kind]) throw new Error(status.reason)
    if (reference) checkEditSource(kind, prompt)
    const references = kind === 'video' ? referencesFor(home, prompt) : []
    const castImages = kind === 'image' && !reference ? stillReferences(home, prompt) : []
    const sound = kind === 'video' && !silentClip(prompt)
    let edit: Awaited<ReturnType<typeof stageEdit>> | undefined
    busy = true
    try {
      const deadline = AbortSignal.timeout(30 * 60_000)
      const running = AbortSignal.any([signal, deadline])
      const base = await rig.ensureComfy(running, progress)
      if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base) || rig.comfyHome() !== home)
        throw new Error(unavailable)
      const key = rig.comfyKey()
      if (!key) throw new Error(unavailable)
      try {
        await outputDir(home, true)
      } catch {
        throw new Error(noOutput)
      }
      const id = randomUUID(),
        prefix = 'laserlab/' + id,
        seed = randomInt(1, 2147483647)
      if (reference) edit = await stageEdit(home, reference)
      const graph =
        kind === 'image'
          ? still(prompt.trim(), seed, prefix, castImages, edit?.name)
          : clip(prompt, references, sound, seed, prefix, seconds)
      async function request(path: string, body?: unknown, cancel = false): Promise<Record<string, unknown>> {
        if (rig.comfyKey() !== key) throw new Error(unavailable)
        // Once submitted, finish the local acknowledgement before sending cancel.
        // Otherwise a fast abort can reach Comfy while the job is still validating.
        const submitting = path === '/prompt'
        const limit = AbortSignal.timeout(cancel ? 3500 : submitting ? 15_000 : 30_000)
        const res = await fetch(base + path, {
          method: body === undefined ? 'GET' : 'POST',
          redirect: 'error',
          signal: cancel || submitting ? limit : AbortSignal.any([running, limit]),
          headers: { 'X-LaserLab': key, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        }).catch(() => {
          throw new Error(unavailable)
        })
        if (!res.ok) {
          await res.body?.cancel().catch(() => {})
          throw new Error(
            path === '/prompt' && res.status === 400
              ? 'H3 rejected the template. Check installed models and ComfyUI nodes.'
              : unavailable,
          )
        }
        const data: unknown = await res.json().catch(() => undefined)
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(unavailable)
        return data as Record<string, unknown>
      }
      progress(
        kind === 'image'
          ? 'Preparing a 2:3 MiniMax H3 still' +
              (edit
                ? ' with the selected local image as the only reference.'
                : castImages.length
                  ? ' with ' + castImages.map((r) => r.name).join(' and ') + ' references.'
                  : '.')
          : 'Preparing a 9:16 MiniMax H3 clip · ' +
              (references.length ? references.length + ' local picture references' : 'text only') +
              (sound ? ' · synchronized audio.' : ' · silent.'),
      )
      running.throwIfAborted()
      let terminal = false
      try {
        const submitted = await request('/prompt', {
          client_id: 'laserlab-' + id,
          prompt_id: id,
          prompt: graph,
        })
        if (submitted.prompt_id !== id) throw new Error('The local H3 rig did not confirm the submitted job.')
        running.throwIfAborted()
        const started = Date.now()
        progress('Submitted once to local ComfyUI. Waiting for the render.')
        let update = started + 10_000
        for (;;) {
          running.throwIfAborted()
          const history = await request('/history/' + id)
          if (Object.hasOwn(history, id)) {
            terminal = true
            const result = record.safeParse(history[id])
            if (
              !result.success ||
              result.data.status.status_str !== 'success' ||
              result.data.status.completed === false
            )
              throw new Error(
                'The local H3 render failed. Check available memory, model files and the ComfyUI log.',
              )
            const media = await output(home, id, kind, result.data.outputs?.[kind === 'image' ? '16' : '92'])
            running.throwIfAborted()
            return media
          }
          const now = Date.now()
          if (now >= update) {
            progress('Waiting for local H3 · ' + Math.round((now - started) / 1000) + ' seconds elapsed.')
            update = now + 10_000
          }
          await wait(2000, undefined, { signal: running })
        }
      } catch (error) {
        // This rig's scoped cancellation handles pending and running jobs atomically.
        // Never call the global interrupt endpoint or clear the shared queue.
        if (!terminal) await request('/api/jobs/' + id + '/cancel', {}, true).catch(() => {})
        signal.throwIfAborted()
        if (deadline.aborted) throw new Error('The local H3 render exceeded 30 minutes.')
        throw error
      }
    } finally {
      try {
        await edit?.cleanup()
      } finally {
        busy = false
      }
    }
  }
  return { h3Status, runH3 }
}
export const { runH3, h3Status } = createH3(comfy)
