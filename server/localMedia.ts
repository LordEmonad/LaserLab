import { createHash, randomUUID } from 'node:crypto'
import { constants, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import express from 'express'
import { PNG } from 'pngjs'
import { z } from 'zod'
import type { Conversation } from '../chat'
import type { LocalKind, LocalStatus, LocalJob, LocalResult } from '../localMedia'
import { imageLimit } from '../localImages'
import { sameFile } from './fileIdentity'
import { h3Status, runH3, H3ReferenceError, checkEditSource } from './localH3'
import { musicStatus, runMusic } from './localMusic'
import { codexImage, codexModelId } from './codexProvider'
import { ModelError } from './modelStream'
import { isLocalOnly, providerConfig } from './providers'
import { redact } from './modelPrivacy'
import { sensitiveText } from './repoSource'
import { data, db, stream } from './store'
import { inspectionQueue } from './mediaInspection'
import { galleryPreviews, phonePreviews } from './phoneVideo'

type Progress = (message: string) => void
type Adapter = {
  codexImage?: typeof codexImage
  h3Status: typeof h3Status
  musicStatus: typeof musicStatus
  runH3: typeof runH3
  runMusic: typeof runMusic
}
const adapters: Adapter = { h3Status, musicStatus, runH3, runMusic, codexImage }
const base = '/api/local-media'
const chunk = 1024 * 1024
const idField = z.uuid().transform((id) => id.toLowerCase())
const byId = z.strictObject({ id: idField })
const startRequest = z
  .strictObject({
    kind: z.enum(['image', 'video', 'music']),
    prompt: z.string().trim().min(1).max(4000),
    id: idField.optional(),
    chatId: idField.optional(),
    referenceId: idField.optional(),
    provider: z.literal('codex').optional(),
    codexModel: codexModelId.optional(),
    shareReference: z.literal(true).optional(),
    retryAt: z.number().int().positive().optional(),
    newChat: z.literal(true).optional(),
    seconds: z.union([z.literal(5), z.literal(10)]).optional(),
  })
  .refine((data) => data.kind === 'video' || data.seconds === undefined)
const imagesRequest = z.strictObject({
  chatId: idField.optional(),
  newChat: z.literal(true).optional(),
  items: z
    .array(
      z.strictObject({
        id: idField,
        prompt: z.string().trim().min(1).max(4000),
        title: z.string().trim().min(1).max(140).optional(),
      }),
    )
    .min(1)
    .max(imageLimit),
})
const formats = {
  image: {
    mime: 'image/png',
    ext: 'png',
    valid: (b: Buffer) =>
      b.length >= 24 &&
      b.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
      b.toString('latin1', 12, 16) === 'IHDR',
  },
  video: {
    mime: 'video/mp4',
    ext: 'mp4',
    valid: (b: Buffer) =>
      b.length >= 16 &&
      b.toString('latin1', 4, 8) === 'ftyp' &&
      !/^avi[fs]/.test(b.toString('latin1', 8, 12)),
  },
  music: {
    mime: 'audio/flac',
    ext: 'flac',
    valid: (b: Buffer) => b.length >= 42 && b.toString('latin1', 0, 4) === 'fLaC',
  },
}
class Problem extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}
function privateText(text: string) {
  // Includes all registered provider secrets, including current session keys.
  return sensitiveText(text)
}
function message(raw: string | undefined, fallback: string) {
  if (
    !raw ||
    raw.length > 360 ||
    privateText(raw) ||
    redact(raw, '') !== raw ||
    /(?:https?:\/\/|[a-z]:[\\/]|\\\\|(?:^|\s)\/[\w.-]+\/|[\p{Cc}\p{Cf}])/iu.test(raw)
  )
    return fallback
  return raw.trim() || fallback
}
function status(api: Adapter): LocalStatus {
  let h3: ReturnType<Adapter['h3Status']> = { image: false, video: false }
  let audio: ReturnType<Adapter['musicStatus']> = { music: false }
  try {
    h3 = api.h3Status()
  } catch {
    /* Report each engine independently. */
  }
  try {
    audio = api.musicStatus()
  } catch {
    /* Keep image and video available. */
  }
  return {
    image: h3.image === true,
    video: h3.video === true,
    music: audio.music === true,
    ...(!h3.image || !h3.video
      ? { h3Reason: message(h3.reason, 'Check the local H3 setup and model files.') }
      : {}),
    ...(!audio.music
      ? { musicReason: message(audio.reason, 'Check the local music setup and model files.') }
      : {}),
  }
}
export function localMediaStatus() {
  return status(adapters)
}

type ApprovedReference = { id: string; digest: string }
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
type Slot = {
  job: LocalJob
  controller: AbortController
  notify?: Progress
  // Never expose or persist consent in a reusable job object.
  approvedReference?: ApprovedReference
  finish: (job: LocalJob) => void
}

// One shared queue services HTTP requests and scheduled routines. Only this
// process owns the workspace lease. Reopening never replays an interrupted job.
export function createLocalMediaService(database: DatabaseSync, api: Adapter) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS local_media_jobs(id TEXT PRIMARY KEY, status TEXT NOT NULL, body TEXT);
    CREATE TABLE IF NOT EXISTS local_media_chunks(id TEXT NOT NULL,n INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(id,n)) WITHOUT ROWID;
  `)
  const read = database.prepare('SELECT body FROM local_media_jobs WHERE id=?')
  const write = database.prepare('UPDATE local_media_jobs SET status=?,body=? WHERE id=?')
  const purge = database.prepare('DELETE FROM local_media_chunks WHERE id=?')
  const insert = database.prepare('INSERT INTO local_media_chunks VALUES(?,?,?)')
  function save(job: LocalJob) {
    job.updated = Math.max(job.created, Date.now())
    write.run(job.status, JSON.stringify(job), job.id)
    // Tell connected clients a job changed state instead of waiting on poll intervals.
    stream.emit('update')
  }
  function lookup(id: string): LocalJob {
    const raw = read.get(id)?.body
    if (!raw) throw new Problem('This item is no longer in the local library.', 404)
    return JSON.parse(String(raw))
  }
  function hostedEngine(job: Pick<LocalJob, 'prompt' | 'codexModel'>) {
    if (isLocalOnly()) throw new Problem('Local-only mode is on. ChatGPT image generation is paused.', 403)
    if (!api.codexImage || providerConfig('codex/chatgpt')?.kind !== 'codex')
      throw new Problem('Enable Codex and sign in with ChatGPT in Providers to generate an image.', 503)
    if (privateText(job.prompt) || (job.codexModel && privateText(job.codexModel)))
      throw new Problem('Remove private credentials from the prompt or model.')
    return api.codexImage
  }
  // Read only immutable, completed local results. Check again at dispatch so
  // deleting a queued edit's source cannot turn it into a text-only render.
  function referenceImage(id: string, chatId?: string | null, approval?: ApprovedReference) {
    const source = lookup(id)
    const file = source.result
    if (
      !chatId ||
      source.chatId !== chatId ||
      source.id !== id ||
      source.status !== 'complete' ||
      source.kind !== 'image' ||
      file?.id !== id ||
      file.kind !== 'image' ||
      file.mime !== 'image/png' ||
      !database.prepare('SELECT 1 FROM chats WHERE id=?').get(chatId)
    )
      throw new Problem('Choose a completed local image from this conversation.')
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 45 || file.bytes > 16 * chunk)
      throw new Problem('Choose a valid reference PNG of up to 16 MiB.')
    const count = Math.ceil(file.bytes / chunk)
    const rows = database
      .prepare(
        'SELECT n, CASE WHEN length(data)<=? THEN data END AS data FROM local_media_chunks WHERE id=? ORDER BY n LIMIT ?',
      )
      .all(chunk, id, count + 1)
    const invalid = new Problem('This reference image is damaged or incomplete. Choose another local image.')
    if (rows.length !== count) throw invalid
    const bytes = Buffer.concat(
      rows.map(({ n, data }, i) => {
        if (
          n !== i ||
          !(data instanceof Uint8Array) ||
          data.length !== Math.min(chunk, file.bytes - i * chunk)
        )
          throw invalid
        return data
      }),
    )
    if (!approval) return checkedPng(bytes, invalid)
    // The exact bytes were decoded at approval. Do not decode them again on
    // the event loop or trust a same-ID replacement while waiting for Codex.
    if (approval.id !== id || approval.digest !== digest(bytes))
      throw new Problem('The selected reference changed before sending.')
    return bytes
  }
  function checkedPng(bytes: Buffer, invalid: Problem) {
    // Bound both hosted results and references before decoding any pixels.
    if (!Buffer.isBuffer(bytes) || bytes.length < 45 || bytes.length > 16 * chunk) throw invalid
    if (
      !formats.image.valid(bytes) ||
      bytes.readUInt32BE(8) !== 13 ||
      bytes[28] !== 0 ||
      bytes.readBigUInt64BE(bytes.length - 8) !== 0x49454e44ae426082n
    )
      throw invalid
    const width = bytes.readUInt32BE(16),
      height = bytes.readUInt32BE(20)
    if (!width || !height || width > 4096 || height > 4096 || width * height > 8_000_000)
      throw new Problem('Images must be at most 8 megapixels and 4,096 pixels per side.')
    try {
      PNG.sync.read(bytes)
    } catch {
      throw invalid
    }
    return bytes
  }
  function storeHosted(slot: Slot, output: Buffer): LocalResult {
    const bytes = checkedPng(output, new Problem('ChatGPT did not return a valid PNG image.'))
    const { id } = slot.job
    const url = base + '/download/' + id
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      slot.controller.signal.throwIfAborted()
      insert.run(id, offset / chunk, bytes.subarray(offset, offset + chunk))
    }
    return {
      id,
      kind: 'image',
      url,
      download: url + '?download=1',
      bytes: bytes.length,
      mime: formats.image.mime,
    }
  }
  for (const item of database
    .prepare("SELECT id FROM local_media_jobs WHERE status IN ('running','queued')")
    .all()) {
    const job = lookup(String(item.id))
    purge.run(job.id)
    save({
      ...job,
      status: 'failed',
      progress: 'Interrupted',
      error: 'LaserLab stopped before finishing. Start a new job to retry.',
    })
  }

  const previews = phonePreviews()
  const tiles = galleryPreviews()
  const inspections = inspectionQueue(data)
  const waiting: Slot[] = []
  let active: Slot | undefined

  // Only adapter-provided local files reach this function. Never expose input
  // paths, follow links, or delete originals. A partial copy is never playable.
  async function store(slot: Slot, output: { file: string; mime: string }): Promise<LocalResult> {
    const {
      job,
      controller: { signal },
    } = slot
    const { id, kind } = job
    const format = formats[kind]
    const invalid = new Problem('The local engine did not produce a supported media file.')
    if (output.mime !== format.mime || !isAbsolute(output.file) || !(await lstat(output.file)).isFile())
      throw invalid
    const fd = await open(output.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const before = await fd.stat()
      if (!before.size || !Number.isSafeInteger(before.size) || !(await sameFile(output.file, fd)))
        throw invalid
      const buf = Buffer.allocUnsafe(Math.min(before.size, chunk))
      for (let offset = 0; offset < before.size; offset += chunk) {
        signal.throwIfAborted()
        const length = Math.min(chunk, before.size - offset)
        let have = 0
        while (have < length) {
          const { bytesRead } = await fd.read(buf, have, length - have, offset + have)
          if (!bytesRead) throw invalid
          have += bytesRead
        }
        signal.throwIfAborted()
        if (!offset && !format.valid(buf)) throw invalid
        insert.run(id, offset / chunk, buf.subarray(0, length))
      }
      const after = await fd.stat()
      if (
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        !(await sameFile(output.file, fd))
      )
        throw invalid
      const url = base + '/download/' + id
      return { id, kind, url, download: url + '?download=1', bytes: after.size, mime: format.mime }
    } finally {
      await fd.close()
    }
  }

  function progress(slot: Slot, raw: string) {
    if (active !== slot || slot.controller.signal.aborted || slot.job.status !== 'running') return
    const line = message(
      raw,
      slot.job.provider === 'codex' ? 'Generating with ChatGPT…' : 'Generating locally…',
    )
    if (slot.job.progress === line) return
    slot.job.progress = line
    save(slot.job)
    try {
      slot.notify?.(line)
    } catch {
      /* A disconnected progress viewer must not interrupt the engine. */
    }
  }
  async function execute(slot: Slot) {
    const {
      job,
      controller: { signal },
    } = slot
    try {
      signal.throwIfAborted()
      job.status = 'running'
      const report = (line: string) => progress(slot, line)
      report(job.provider === 'codex' ? 'Starting ChatGPT image generation…' : 'Starting local generation…')
      signal.throwIfAborted()
      let result: LocalResult
      if (job.provider === 'codex') {
        const generate = hostedEngine(job)
        if (job.referenceId !== slot.approvedReference?.id)
          throw new Problem('Approve the selected image before sharing it with ChatGPT.')
        const reference = job.referenceId
          ? referenceImage(job.referenceId, job.chatId, slot.approvedReference)
          : undefined
        const output = await generate(job.prompt, signal, {
          model: job.codexModel,
          progress: report,
          reference,
          // Authentication and model discovery can take time. Recheck privacy
          // and the exact reference before any user content leaves the host.
          beforeSend: () => {
            signal.throwIfAborted()
            try {
              hostedEngine(job)
              if (slot.approvedReference)
                referenceImage(slot.approvedReference.id, job.chatId, slot.approvedReference)
            } catch (error) {
              if (error instanceof Problem) throw new ModelError(error.message)
              throw error
            }
          },
        })
        signal.throwIfAborted()
        report('Saving to the local library…')
        result = storeHosted(slot, output)
      } else {
        const output =
          job.kind === 'music'
            ? await api.runMusic(job.prompt, signal, report)
            : await api.runH3(
                job.kind,
                job.prompt,
                signal,
                report,
                job.seconds,
                job.referenceId ? referenceImage(job.referenceId, job.chatId) : undefined,
              )
        signal.throwIfAborted()
        report('Saving to the local library…')
        result = await store(slot, output)
      }
      signal.throwIfAborted()
      job.result = result
      job.status = 'complete'
      job.progress = 'Saved to the local library.'
      save(job)
    } catch (error) {
      delete job.result
      job.status = signal.aborted ? 'cancelled' : 'failed'
      job.progress = signal.aborted ? 'Cancelled' : 'Generation failed'
      if (!signal.aborted)
        job.error =
          error instanceof Problem || error instanceof H3ReferenceError
            ? error.message
            : job.provider === 'codex'
              ? message(
                  error instanceof ModelError ? error.message : undefined,
                  'ChatGPT image generation failed. Check your sign-in and usage limits.',
                )
              : 'Local generation failed. Check the engine and available disk space.'
      purge.run(job.id)
      save(job)
    } finally {
      active = undefined
      slot.finish(job)
      schedule()
    }
  }
  function schedule() {
    if (active || !waiting.length) return
    active = waiting.shift()!
    const slot = active
    queueMicrotask(
      () =>
        void execute(slot).catch(() => {
          /* A failed storage operation is recovered at restart. */
        }),
    )
  }
  function cancel(id: string) {
    const index = waiting.findIndex((s) => s.job.id === id)
    if (index >= 0) {
      const [slot] = waiting.splice(index, 1)
      slot.controller.abort()
      slot.job.status = 'cancelled'
      slot.job.progress = 'Cancelled before starting.'
      save(slot.job)
      slot.finish(slot.job)
      return slot.job
    }
    if (active?.job.id === id) {
      active.controller.abort()
      active.job.progress =
        active.job.provider === 'codex' ? 'Stopping ChatGPT image generation…' : 'Stopping local generation…'
      save(active.job)
      return active.job
    }
    return lookup(id)
  }
  type Submission = z.infer<typeof startRequest> & { title?: string }
  function enqueue(input: Submission, notify?: Progress) {
    const { kind, prompt, id = randomUUID() } = input
    const seconds = kind === 'video' ? (input.seconds ?? 5) : undefined
    if (privateText(prompt)) throw new Problem('Remove private credentials from the prompt.')
    if (input.provider === 'codex') hostedEngine(input)
    // Retry only the exact failed attempt the user just reviewed. Claim its slot
    // inside submit's transaction so double taps and stale tabs cannot rerun it.
    if (input.retryAt !== undefined) {
      const prior = lookup(id)
      if (
        !input.chatId ||
        input.provider !== 'codex' ||
        prior.provider !== 'codex' ||
        prior.kind !== 'image' ||
        prior.chatId !== input.chatId ||
        prior.updated !== input.retryAt ||
        (prior.status !== 'failed' && prior.status !== 'cancelled') ||
        prior.result
      )
        throw new Problem('This image request has changed. Reopen the chat before retrying.', 409)
    } else if (read.get(id)) {
      const existing = lookup(id)
      if (
        (existing.chatId ?? null) !== (input.chatId ?? null) ||
        existing.referenceId !== input.referenceId ||
        existing.provider !== input.provider ||
        existing.codexModel !== input.codexModel ||
        existing.kind !== kind ||
        existing.prompt !== prompt ||
        (kind === 'video' && (existing.seconds ?? 5) !== seconds)
      )
        throw new Problem('That job ID is already in use.', 409)
      return { job: existing, done: Promise.resolve(existing) }
    }
    if (waiting.length + Number(!!active) >= imageLimit)
      throw new Problem('The local queue is full. Wait for a job or cancel one.', 429)
    let approvedReference: ApprovedReference | undefined
    if (input.referenceId) {
      if (!input.provider) checkEditSource(kind, prompt)
      const bytes = referenceImage(input.referenceId, input.chatId)
      if (input.shareReference) approvedReference = { id: input.referenceId, digest: digest(bytes) }
    }
    const available = !input.provider && status(api)
    if (available && !available[kind])
      throw new Problem(
        (kind === 'music' ? available.musicReason : available.h3Reason) ?? 'This local model is unavailable.',
        503,
      )
    const now = Math.max(Date.now(), (input.retryAt ?? 0) + 1)
    const job: LocalJob = {
      id,
      chatId: input.chatId ?? null,
      ...(input.referenceId ? { referenceId: input.referenceId } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.codexModel ? { codexModel: input.codexModel } : {}),
      ...(input.title ? { imageTitle: input.title } : {}),
      kind,
      prompt,
      ...(seconds ? { seconds } : {}),
      status: 'queued',
      progress: input.provider === 'codex' ? 'Queued for ChatGPT image generation.' : 'In the local queue.',
      created: now,
      updated: now,
    }
    if (input.retryAt !== undefined) write.run(job.status, JSON.stringify(job), id)
    else
      database.prepare('INSERT INTO local_media_jobs VALUES(?,?,?)').run(id, job.status, JSON.stringify(job))
    stream.emit('update')
    const done = new Promise<LocalJob>((finish) =>
      waiting.push({
        job,
        notify,
        finish,
        controller: new AbortController(),
        approvedReference,
      }),
    )
    return { job, done }
  }
  // A private first message needs a parent turn for subsequent chat requests.
  // Only the queue holds the actual prompts, lyrics and per-image titles.
  function privateChat(items: Submission[]) {
    const { id, kind, chatId } = items[0]
    if (!id || chatId) throw new Problem('A new conversation requires a job ID and no existing chat ID.')
    if (read.get(id)) {
      // A lost response can be retried without replacing edits, reviving a deleted
      // chat or tacking extra jobs onto the original submission.
      const existing = database
        .prepare("SELECT 1 FROM chats WHERE id=? AND json_extract(body,'$.turns[0].localOnly')=1")
        .get(id)
      if (!existing || items.some((item) => !item.id || !read.get(item.id)))
        throw new Problem('This request has changed. Check the local library before trying again.', 409)
      return id
    }
    const now = Date.now()
    const hosted = items[0].provider === 'codex'
    const name = hosted ? 'ChatGPT Image' : { image: 'H3 Image', video: 'H3 Video', music: 'Music 3' }[kind]
    const chat: Conversation = {
      id,
      title: hosted ? name : 'Local · ' + name,
      updated: now,
      turns: [
        {
          localOnly: true,
          id: randomUUID(),
          prompt: name,
          model: hosted ? 'ChatGPT via Codex' : 'On this computer',
          effort: '',
          start: now,
          end: now,
          status: 'Complete',
          answer: '',
          web: false,
          attachments: [],
          actions: [],
          sources: [],
          omitted: 0,
          usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 0 },
        },
      ],
    }
    // Never upsert a user-supplied UUID over an unrelated conversation.
    const saved = database
      .prepare('INSERT INTO chats(id,title,updated,body) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING')
      .run(id, chat.title, now, JSON.stringify(chat))
    if (!saved.changes) throw new Problem('That conversation ID is already in use.', 409)
    return id
  }
  // Commit both the conversation and the entire approved selection before
  // scheduling anything, even if the client disconnects.
  function submit(items: Submission[], newChat?: true) {
    const initial = waiting.length
    let jobs: LocalJob[]
    database.exec('BEGIN IMMEDIATE')
    try {
      const chatId = newChat ? privateChat(items) : items[0].chatId
      jobs = items.map((item) => {
        if (item.title && privateText(item.title))
          throw new Problem('Remove private credentials from the image title.')
        return enqueue({ ...item, chatId }).job
      })
      database.exec('COMMIT')
    } catch (error) {
      waiting.splice(initial)
      database.exec('ROLLBACK')
      throw error
    }
    schedule()
    return jobs
  }
  function start(body: unknown) {
    const { newChat, ...input } = startRequest.parse(body)
    if ((input.provider && input.kind !== 'image') || (input.codexModel && !input.provider))
      throw new Problem('Only ChatGPT image requests can choose a Codex model.')
    if (input.retryAt !== undefined && (!input.id || !input.chatId || newChat || !input.provider))
      throw new Problem('Retry a ChatGPT image from its original conversation.')
    const sharing = input.provider === 'codex' && !!input.referenceId
    if (sharing !== !!input.shareReference)
      throw new Problem(
        sharing
          ? 'Approve the selected image before sharing it with ChatGPT.'
          : 'Only a ChatGPT image edit can share a reference.',
      )
    if (input.referenceId && (newChat || !input.chatId || input.kind !== 'image'))
      throw new Problem('Only a still image in an existing conversation can use a local reference.')
    return submit([input], newChat)[0]
  }
  function startImages(body: unknown) {
    const { chatId, newChat, items } = imagesRequest.parse(body)
    if (new Set(items.map((x) => x.id)).size !== items.length) throw new Problem('Choose distinct image IDs.')
    return submit(
      items.map((item) => ({ ...item, kind: 'image', chatId })),
      newChat,
    )
  }
  async function run(
    kind: LocalKind,
    prompt: string,
    signal: AbortSignal,
    notify: Progress,
    seconds?: 5 | 10,
  ) {
    signal.throwIfAborted()
    const { job, done } = enqueue(startRequest.parse({ kind, prompt, seconds }), notify)
    schedule()
    const abort = () => cancel(job.id)
    signal.addEventListener('abort', abort, { once: true })
    try {
      const final = await done
      signal.throwIfAborted()
      if (final.status === 'cancelled') throw new DOMException('Local generation cancelled.', 'AbortError')
      if (!final.result) throw new Problem(final.error ?? 'Local generation failed.')
      return final.result
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
  function remove(id: string) {
    const job = lookup(id)
    if (job.status === 'queued' || job.status === 'running')
      throw new Problem('Cancel the job and wait for it to stop before removing it.', 409)
    database.exec('BEGIN IMMEDIATE')
    try {
      purge.run(id)
      previews.forget(id)
      tiles.forget(id)
      inspections.forget(id)
      // Keep only the request ID to avoid replaying an old submission.
      write.run('deleted', null, id)
      database.exec('COMMIT')
      stream.emit('update')
    } catch (e) {
      database.exec('ROLLBACK')
      throw e
    }
  }
  function readFileBytes(id: string, size: number) {
    const rows = database.prepare('SELECT data FROM local_media_chunks WHERE id=? ORDER BY n').all(id)
    const bytes = Buffer.concat(rows.map((row) => row.data as Uint8Array))
    if (bytes.length !== size) throw Error('Missing media')
    return bytes
  }
  return {
    status: () => status(api),
    async inspect(id: string) {
      const job = lookup(id)
      const file = job.result
      if (!file || job.status !== 'complete') throw new Problem('This item is not ready to check.', 409)
      if (!inspections.supported)
        return { unavailable: 'Install FFmpeg and ffprobe together on this PC, then restart LaserLab.' }
      if (file.bytes > 64 * 1024 * 1024) return { unavailable: 'Local checks support files up to 64 MB.' }
      const checking = inspections.get(job, () => readFileBytes(id, file.bytes))
      if (!checking) throw new Problem('Other files are being checked. Try again shortly.', 429)
      const result = await checking.catch(() => ({
        unavailable: 'Could not decode this file for local checks. Preview it before using it.',
      }))
      lookup(id)
      return result
    },
    startImages,
    favorite(id: string, favorite: boolean) {
      const job = lookup(id)
      if (job.status !== 'complete' || !job.result)
        throw new Problem('Only finished media can be saved as a favorite.', 409)
      job.favorite = favorite
      write.run(job.status, JSON.stringify(job), id)
      stream.emit('update')
      return job
    },
    start,
    lookup,
    run,
    cancel,
    remove,
    history: (): LocalJob[] =>
      database
        .prepare('SELECT body FROM local_media_jobs WHERE body IS NOT NULL ORDER BY rowid DESC')
        .all()
        .map((r) => JSON.parse(String(r.body))),
    async stream(id: string, req: express.Request, res: express.Response) {
      const job = lookup(id)
      const file = job.result
      if (!file || job.status !== 'complete') throw new Problem('This item is not ready for playback.', 404)
      const mobile = req.query.view === 'phone'
      const cover = req.query.view === 'cover'
      const readMedia = () => readFileBytes(id, file.bytes)
      const jpeg = (bytes?: Buffer) => {
        if (res.destroyed) return
        lookup(id)
        if (!bytes) return res.status(204).end()
        return res
          .set({
            'Cache-Control': 'private, no-store',
            'Content-Type': 'image/jpeg',
            'X-Content-Type-Options': 'nosniff',
            'Cross-Origin-Resource-Policy': 'same-origin',
          })
          .send(bytes)
      }
      if (req.query.view === 'thumb' && req.query.download !== '1') {
        if (job.kind === 'music' || file.bytes > 32 * 1024 * 1024) return res.status(204).end()
        return jpeg(await tiles.get(id, job.kind, readMedia))
      }
      let buffered: Buffer | undefined
      if (
        (mobile || cover) &&
        job.kind === 'video' &&
        file.bytes <= 32 * 1024 * 1024 &&
        req.query.download !== '1'
      ) {
        const preview = await previews.get(id, readMedia)
        if (cover) return jpeg(preview?.poster)
        if (res.destroyed) return
        lookup(id) // The item may have been deleted while encoding.
        buffered = preview?.video
      } else if (cover) return res.status(204).end()
      const range = req.headers.range
      const bytes = buffered?.length ?? file.bytes
      const part = range === undefined ? { start: 0, end: bytes - 1 } : byteRange(range, bytes)
      if (!part)
        return res
          .status(416)
          .set('Content-Range', 'bytes */' + bytes)
          .end()
      const { start, end } = part
      const download =
        req.query.download === '1' || (mobile && req.query.save === '1') ? 'attachment' : 'inline'
      const { mime, ext } = formats[job.kind]
      res.set({
        'Content-Length': String(end - start + 1),
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, no-store',
        'Content-Disposition': download + '; filename="laserlab-' + id + '.' + ext + '"',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-origin',
      })
      if (range) res.status(206).set('Content-Range', 'bytes ' + start + '-' + end + '/' + bytes)
      if (req.method === 'HEAD') return res.end()
      if (buffered) return res.end(buffered.subarray(start, end + 1))
      const readChunk = database.prepare('SELECT data FROM local_media_chunks WHERE id=? AND n=?')
      function* stream() {
        for (let i = Math.floor(start / chunk); i <= Math.floor(end / chunk); i++) {
          const data = readChunk.get(id, i)?.data
          if (!(data instanceof Uint8Array)) throw new Error('This item is unavailable.')
          yield data.subarray(Math.max(0, start - i * chunk), end + 1 - i * chunk)
        }
      }
      await pipeline(Readable.from(stream()), res).catch(() => res.destroy())
    },
  }
}
function byteRange(raw: string, size: number) {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(raw)
  if (!match || (!match[1] && !match[2])) return
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  if (start <= end && start < size) return { start, end }
}

type RigFolders = { h3Home: string | null; musicHome: string | null }
type RigState = { saved: RigFolders; active: RigFolders; restartRequired: boolean }
const rigRequest = z.strictObject({
  h3Home: z.string().nullable().optional(),
  musicHome: z.string().nullable().optional(),
})
function rigFile() {
  return join(data, 'local-rig.json')
}
function rigPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > 500) return null
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null
  if (!isAbsolute(raw) || /^[\\/]{2}/.test(raw) || /^[A-Za-z]:(?![\\/])/.test(raw)) return null
  return raw
}
function readRig(): RigFolders {
  try {
    const raw = JSON.parse(readFileSync(rigFile(), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { h3Home: null, musicHome: null }
    return {
      h3Home: rigPath(raw.LASERLAB_H3_HOME),
      musicHome: rigPath(raw.LASERLAB_MUSIC_HOME),
    }
  } catch {
    return { h3Home: null, musicHome: null }
  }
}
function envRigHome(key: 'LASERLAB_H3_HOME' | 'LASERLAB_MUSIC_HOME') {
  const value = process.env[key]
  return typeof value === 'string' && value.length ? value : null
}
function rigState(): RigState {
  const saved = readRig()
  const active = {
    h3Home: envRigHome('LASERLAB_H3_HOME'),
    musicHome: envRigHome('LASERLAB_MUSIC_HOME'),
  }
  return {
    saved,
    active,
    restartRequired: saved.h3Home !== active.h3Home || saved.musicHome !== active.musicHome,
  }
}
function checkedRigFolder(raw: string, label: string) {
  const fail = () => new Problem(`Choose an existing local folder for the ${label}.`)
  const value = rigPath(raw)
  if (value === null) throw fail()
  let real: string
  try {
    real = realpathSync(value)
    if (!statSync(real).isDirectory()) throw fail()
  } catch (e) {
    if (e instanceof Problem) throw e
    throw fail()
  }
  return value
}
function writeRig(rig: RigFolders) {
  const payload: Record<string, string> = {}
  if (rig.h3Home) payload.LASERLAB_H3_HOME = rig.h3Home
  if (rig.musicHome) payload.LASERLAB_MUSIC_HOME = rig.musicHome
  const target = rigFile()
  const temp = join(data, 'local-rig.' + randomUUID() + '.tmp')
  try {
    writeFileSync(temp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(temp, target)
  } catch (e) {
    try {
      rmSync(temp, { force: true })
    } catch {
      /* The original config remains in place. */
    }
    throw e
  }
}
type LocalMediaService = ReturnType<typeof createLocalMediaService>
let shared: LocalMediaService | undefined
const service = () => (shared ??= createLocalMediaService(db, adapters))
// Read-only view for reopening a conversation. Keep media and its script out of
// the saved transcript, model context and exports. Explicit null means library-only.
export function localJobsForChat(chat: Conversation, database = db) {
  const drafts = chat.turns.filter((t) => t.localDraft?.kind === 'video')
  const candidates = database
    .prepare(
      `
    SELECT body FROM local_media_jobs
    WHERE body IS NOT NULL AND (
      json_extract(body,'$.chatId') = ? OR
      (? AND json_type(body,'$.chatId') IS NULL AND status = 'complete' AND json_extract(body,'$.kind') = 'video')
    ) ORDER BY rowid
  `,
    )
    .all(chat.id, Number(!!drafts.length))
  return candidates.flatMap((row) => {
    const job: LocalJob = JSON.parse(String(row.body))
    const draft = drafts.findLast((t) => t.answer === job.prompt && t.start <= job.created)
    if (job.chatId !== chat.id) {
      // Legacy renders have no thread ID. Require a unique, exact, recent draft.
      if (!draft || job.created - draft.start > 3600000) return []
      const matches = database
        .prepare(
          `
        SELECT DISTINCT c.id FROM chats c, json_each(c.body, '$.turns') t
        WHERE json_extract(t.value,'$.localDraft.kind') = 'video'
          AND json_extract(t.value,'$.answer') = ?
          AND json_extract(t.value,'$.start') BETWEEN ? AND ?
        LIMIT 2
      `,
        )
        .all(job.prompt, job.created - 3600000, job.created)
      if (matches.length !== 1 || matches[0].id !== chat.id) return []
    }
    return [{ ...job, sourcePrompt: draft?.localDraft?.brief }]
  })
}

// The same validated queue and idempotency keys handle manual and automatic renders.
export function submitPreparedMedia(body: unknown, batch = false) {
  return batch ? service().startImages(body) : [service().start(body)]
}

export async function runLocalMedia(
  kind: LocalKind,
  prompt: string,
  signal: AbortSignal,
  progress: Progress,
  seconds?: 5 | 10,
): Promise<LocalResult> {
  return service().run(kind, prompt, signal, progress, seconds)
}
export function mountLocalMedia(app: express.Router, queue: LocalMediaService = service()) {
  const routes = express.Router()
  routes.get('/rig', (_req, res) => res.json(rigState()))
  routes.post('/rig', (req, res) => {
    const parsed = rigRequest.safeParse(req.body)
    if (!parsed.success)
      throw new Problem('Only the H3 home and music home folders can be saved for the local rig.')
    const current = readRig()
    const next: RigFolders = { ...current }
    const { h3Home, musicHome } = parsed.data
    if (h3Home !== undefined)
      next.h3Home = h3Home === null || h3Home === '' ? null : checkedRigFolder(h3Home, 'H3 home')
    if (musicHome !== undefined)
      next.musicHome =
        musicHome === null || musicHome === '' ? null : checkedRigFolder(musicHome, 'music home')
    writeRig(next)
    res.json({ ...rigState(), note: 'Saved. Restart LaserLab to apply the new local rig.' })
  })
  routes.get('/status', (_req, res) => res.json(queue.status()))
  routes.get('/history', (_req, res) => res.json(queue.history()))
  routes.get('/jobs/:id', (req, res) => res.json(queue.lookup(idField.parse(req.params.id))))
  routes.get('/inspect/:id', async (req, res) => {
    res.set('Cache-Control', 'private, no-store').json(await queue.inspect(idField.parse(req.params.id)))
  })
  routes.post('/images', (req, res) => res.json(queue.startImages(req.body)))
  routes.post('/progress', (req, res) => {
    const { ids } = z.strictObject({ ids: z.array(idField).min(1).max(imageLimit) }).parse(req.body)
    res.json(
      ids.flatMap((id) => {
        try {
          return [queue.lookup(id)]
        } catch (e) {
          if (e instanceof Problem && e.status === 404) return []
          throw e
        }
      }),
    )
  })
  routes.post('/start', (req, res) => res.json(queue.start(req.body)))
  routes.post('/favorite', (req, res) => {
    const { id, favorite } = z.strictObject({ id: idField, favorite: z.boolean() }).parse(req.body)
    res.json(queue.favorite(id, favorite))
  })
  routes.post('/cancel', (req, res) => res.json(queue.cancel(byId.parse(req.body).id)))
  routes.post('/delete', (req, res) => {
    queue.remove(byId.parse(req.body).id)
    res.json({ ok: true })
  })
  routes.get('/download/:id', async (req, res) => {
    await queue.stream(idField.parse(req.params.id), req, res)
  })
  routes.use(((error, _req, res, next) => {
    if (res.headersSent) return next(error)
    if (error instanceof Problem) return res.status(error.status).json({ error: error.message })
    if (
      error instanceof H3ReferenceError ||
      (error instanceof z.ZodError && error.issues.some((issue) => issue.path[0] === 'referenceId'))
    )
      return res.status(400).json({
        error: error instanceof H3ReferenceError ? error.message : 'Choose a valid local image reference.',
      })
    if (error instanceof z.ZodError)
      return res.status(400).json({ error: 'Choose a supported model and enter up to 4,000 characters.' })
    res.status(500).json({ error: 'The local media library is unavailable.' })
  }) as express.ErrorRequestHandler)
  app.use(base, routes)
}
