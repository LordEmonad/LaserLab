import { request } from 'node:https'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Router } from 'express'
import { z } from 'zod'
import type { GalleryItem, GalleryPage } from '../imgnGallery'
import type { ImgnJob, Kind } from '../imgn'
import { ImgnProblem as Problem } from './imgnChat'
import { pinOrigin } from './engineNet'
import { sensitiveText } from './repoSource'
import { db, readChat } from './store'

const MiB = 1024 * 1024
const capacityBytes = 512 * MiB
const historyLimit = 500
const indexField = z.int().min(0).max(31)
const idField = z.uuid().transform((s) => s.toLowerCase())
const lookup = z.strictObject({
  kind: z.enum(['media', 'image', 'video', 'text']).optional(),
  favorite: z.enum(['true', 'false']).optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(24),
  offset: z.coerce.number().int().min(0).max(1000000).default(0),
})

export function media(raw: string) {
  try {
    if (
      typeof raw !== 'string' ||
      raw.length > 8192 ||
      !/^https:\/\//i.test(raw) ||
      /[\s\\\x00-\x1f\x7f]/.test(raw)
    )
      return false
    const u = new URL(raw)
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      /^(?:[a-z0-9][a-z0-9-]{0,62}\.)*imgnai\.com$/.test(u.hostname)
    )
  } catch {
    return false
  }
}

export type OpenGallerySource = (
  url: URL,
  signal: AbortSignal,
) => Promise<{
  status: number
  type?: string
  size?: string
  encoding?: string
  body: AsyncIterable<Uint8Array>
  close(): void
}>

// Resolve a public address once. Connect to that address while verifying the
// hostname against its certificate. No browser cookies, API key or redirects.
const openSource: OpenGallerySource = async (url, signal) => {
  const { address } = await pinOrigin(url.origin + '/', false)
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: address,
        servername: url.hostname,
        port: 443,
        method: 'GET',
        path: url.pathname + url.search,
        agent: false,
        rejectUnauthorized: true,
        signal,
        headers: { host: url.host, 'accept-encoding': 'identity', accept: 'image/*, video/*' },
      },
      (response) =>
        resolve({
          status: response.statusCode ?? 0,
          type: response.headers['content-type'],
          size: response.headers['content-length'],
          encoding: response.headers['content-encoding'],
          body: response,
          close() {
            response.destroy()
          },
        }),
    )
    req.once('error', reject)
    req.end()
  })
}

const formats = new Map<string, [string, (b: Buffer) => boolean]>([
  [
    'image/png',
    [
      'png',
      (b) =>
        b.length >= 24 &&
        b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
        b.toString('latin1', 12, 16) === 'IHDR',
    ],
  ],
  ['image/jpeg', ['jpg', (b) => b.length >= 12 && b[0] === 255 && b[1] === 216 && b[2] === 255]],
  [
    'image/webp',
    ['webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
  ],
  ['image/gif', ['gif', (b) => /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))]],
  ['image/avif', ['avif', (b) => /^ftypavi[fs]$/.test(b.toString('latin1', 4, 12))]],
  [
    'video/mp4',
    [
      'mp4',
      (b) =>
        b.length >= 16 &&
        b.toString('latin1', 4, 8) === 'ftyp' &&
        !/^avi[fs]/.test(b.toString('latin1', 8, 12)),
    ],
  ],
  [
    'video/webm',
    ['webm', (b) => b.subarray(0, 4).toString('hex') === '1a45dfa3' && b.subarray(0, 512).includes('webm')],
  ],
])
const savedBytes = () => Number(db.prepare('SELECT total(size) AS n FROM imgn_gallery_assets').get()!.n)
const tooLarge = () =>
  new Problem('This file exceeds the save limit. Images can be up to 16 MiB and videos up to 96 MiB.', 413)
const full = () => new Problem('Local gallery storage is full. Remove saved items to make room.', 409)
const invalid = () => new Problem('The provider did not return a supported image or video.', 415)
const unavailable = () =>
  new Problem('This media link is unavailable or expired. Check your imgnAI history.', 502)

async function download(source: OpenGallerySource, raw: string, kind: Kind, signal: AbortSignal) {
  if (!media(raw) || kind === 'text') throw invalid()
  const response = await source(new URL(raw), signal)
  try {
    if (response.status !== 200) throw unavailable()
    const type = response.type?.split(';')[0].toLowerCase().trim() ?? ''
    const format = formats.get(type)
    if (!type.startsWith(kind + '/') || !format || (response.encoding && response.encoding !== 'identity'))
      throw invalid()
    const max = kind === 'video' ? 96 * MiB : 16 * MiB
    const room = capacityBytes - savedBytes()
    const expected = response.size === undefined ? undefined : Number(response.size)
    if (expected !== undefined) {
      if (!Number.isSafeInteger(expected) || expected < 1) throw invalid()
      if (expected > max) throw tooLarge()
      if (expected > room) throw full()
    }
    // Chunks are bounded even if the remote server streams one byte at a time.
    const chunks: Buffer[] = []
    let size = 0
    for await (const b of response.body) {
      signal.throwIfAborted()
      if (size + b.length > max) throw tooLarge()
      if (size + b.length > room) throw full()
      for (let pos = 0; pos < b.length;) {
        const start = size % MiB
        if (!start) chunks.push(Buffer.allocUnsafe(MiB))
        const n = Math.min(b.length - pos, MiB - start)
        chunks.at(-1)!.set(b.subarray(pos, pos + n), start)
        size += n
        pos += n
      }
    }
    if (!size || (expected !== undefined && size !== expected)) throw unavailable()
    chunks[chunks.length - 1] = chunks.at(-1)!.subarray(0, size % MiB || MiB)
    if (!format[1](chunks[0])) throw invalid()
    return { chunks, size, type }
  } finally {
    response.close()
  }
}

function transaction(fn: () => void) {
  db.exec('BEGIN IMMEDIATE')
  try {
    fn()
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

// Only successful, sanitized output gets indexed. Never persist the input
// image, message history, credentials, or an entire provider response.
function record(job: ImgnJob, prompt: string, created = Date.now()) {
  if (
    job.status !== 'complete' ||
    !idField.safeParse(job.id).success ||
    !['image', 'video', 'text'].includes(job.kind)
  )
    return
  const urls = (job.urls ?? []).filter(media).slice(0, 32)
  const text = job.text?.slice(0, 128000)
  if ((!text && !urls.length) || sensitiveText(prompt)) return
  db.prepare(
    'INSERT OR IGNORE INTO imgn_gallery (id,kind,prompt,model,created,urls,answer,credits,chatId) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(
    job.id,
    job.kind,
    prompt.slice(0, 32000),
    job.model,
    created,
    JSON.stringify(urls),
    text && sensitiveText(text) ? '[Private content hidden]' : (text ?? null),
    job.credits ?? null,
    job.chatId ?? null,
  )
  // Saved assets never disappear due to automatic retention. Prefer to keep
  // favorites and use the remaining slots for the most recent results.
  db.prepare(
    'DELETE FROM imgn_gallery WHERE id IN (SELECT id FROM imgn_gallery g WHERE NOT EXISTS(SELECT 1 FROM imgn_gallery_assets a WHERE a.id=g.id) ORDER BY favorite,created,rowid LIMIT MAX(0,(SELECT COUNT(*) FROM imgn_gallery)-?))',
  ).run(historyLimit)
}

function initialize(exposed: (v: string) => boolean) {
  const first = !db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='imgn_gallery'").get()
  transaction(() => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS imgn_gallery(id TEXT PRIMARY KEY, kind TEXT, prompt TEXT, model TEXT, created INTEGER, urls TEXT, answer TEXT, credits REAL,chatId TEXT,favorite INTEGER NOT NULL DEFAULT 0);' +
        'CREATE TABLE IF NOT EXISTS imgn_gallery_assets(id TEXT, idx INTEGER, mime TEXT, size INTEGER, PRIMARY KEY(id,idx), FOREIGN KEY(id) REFERENCES imgn_gallery(id) ON DELETE CASCADE);' +
        'CREATE TABLE IF NOT EXISTS imgn_gallery_chunks(id TEXT, idx INTEGER, n INTEGER, data BLOB, PRIMARY KEY(id,idx,n), FOREIGN KEY(id,idx) REFERENCES imgn_gallery_assets(id,idx) ON DELETE CASCADE)',
    )
    // Backfill once. A deleted entry must not return when LaserLab restarts.
    if (!first) return
    const chats = db
      .prepare('SELECT id FROM chats WHERE instr(body,?) ORDER BY updated DESC LIMIT ?')
      .all('"imgn":', historyLimit)
    let slots = historyLimit
    for (const row of chats) {
      const chat = readChat(String(row.id))
      if (!chat) continue
      for (const t of [...chat.turns].reverse()) {
        const meta = t.imgn
        if (!meta || !t.end || t.error || meta.job !== t.id || !t.model.startsWith('imgnai/')) continue
        const job: ImgnJob = {
          id: t.id,
          kind: meta.kind,
          model: t.model.slice(7),
          status: 'complete',
          urls: meta.urls,
          text: t.answer,
          chatId: chat.id,
          credits: meta.credits,
        }
        if (!exposed(JSON.stringify([job, t.prompt]))) record(job, t.prompt, t.end)
        if (!--slots) return
      }
    }
  })
}

function rangeOf(header: string | undefined, size: number) {
  if (!header) return { start: 0, end: size - 1 }
  const m = /^bytes=(\d{0,12})-(\d{0,12})$/.exec(header)
  if (!m || (!m[1] && !m[2])) return
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1
  if (start <= end) return { start, end }
}

type GalleryRow = Record<string, string | number | bigint | null | Uint8Array>

export function mountGallery(
  router: Router,
  enabled: () => boolean,
  exposed: (value: string) => boolean,
  source: OpenGallerySource = openSource,
) {
  initialize(exposed)
  const pending = new Map<string, AbortController>()
  function cancel(id?: string) {
    for (const [key, controller] of pending) if (!id || key.startsWith(id + '/')) controller.abort()
  }
  function present(row: GalleryRow): GalleryItem {
    const id = String(row.id)
    const urls = (JSON.parse(String(row.urls)) as string[]).map((u) =>
      enabled() && media(u) && !exposed(u) ? u : '',
    )
    const saved = urls.map(() => null) as (string | null)[]
    for (const { idx } of db.prepare('SELECT idx FROM imgn_gallery_assets WHERE id=?').all(id)) {
      const i = Number(idx)
      if (i >= 0 && i < saved.length) saved[i] = '/api/imgn/gallery/' + id + '/media/' + i
    }
    return {
      id,
      kind: String(row.kind) as Kind,
      prompt: String(row.prompt),
      model: String(row.model),
      created: Number(row.created),
      favorite: !!row.favorite,
      urls,
      saved,
      ...(row.answer && { text: String(row.answer) }),
      ...(row.chatId && { chatId: String(row.chatId) }),
      ...(row.credits !== null && { credits: Number(row.credits) }),
    }
  }
  function get(id: string) {
    const row = db.prepare('SELECT * FROM imgn_gallery WHERE id=?').get(id)
    if (!row) throw new Problem('This gallery entry is no longer available.', 404)
    return present(row)
  }
  router.get('/gallery', (req, res) => {
    const { kind, q, favorite, offset, limit } = lookup.parse(req.query)
    const filter = kind === 'media' ? "kind IN ('image','video')" : kind ? 'kind=?' : '1'
    const search = q?.trim().toLowerCase() ?? ''
    const where =
      ' WHERE ' +
      filter +
      (favorite === 'true' ? ' AND favorite=1' : '') +
      (search ? " AND instr(lower(prompt || ' ' || model || ' ' || coalesce(answer,'')),?)>0" : '')
    const params = [...(kind && kind !== 'media' ? [kind] : []), ...(search ? [search] : [])]
    const total = Number(db.prepare('SELECT COUNT(*) AS n FROM imgn_gallery' + where).get(...params)!.n)
    const items = db
      .prepare('SELECT * FROM imgn_gallery' + where + ' ORDER BY created DESC,rowid DESC LIMIT ? OFFSET ?')
      .all(...params, limit, offset)
      .map(present)
    res.json({ items, total, savedBytes: savedBytes(), capacityBytes } satisfies GalleryPage)
  })
  router.post('/gallery/:id/favorite', (req, res) => {
    const id = idField.parse(req.params.id)
    const { favorite } = z.strictObject({ favorite: z.boolean() }).parse(req.body)
    db.prepare('UPDATE imgn_gallery SET favorite=? WHERE id=?').run(Number(favorite), id)
    res.json(get(id))
  })
  router.post('/gallery/:id/delete', (req, res) => {
    const id = idField.parse(req.params.id)
    z.strictObject({}).parse(req.body)
    cancel(id)
    db.prepare('DELETE FROM imgn_gallery WHERE id=?').run(id)
    res.json({ ok: true })
  })
  router.post('/gallery/:id/save', async (req, res) => {
    if (!enabled()) throw new Problem('Enable imgnAI before saving remote media.', 403)
    const id = idField.parse(req.params.id)
    const { index } = z.strictObject({ index: indexField }).parse(req.body)
    const item = get(id)
    const url = item.urls[index]
    if (!url || item.kind === 'text') throw new Problem('Choose an available gallery image or video.')
    if (item.saved[index]) return res.json(item)
    const key = id + '/' + index
    if (pending.has(key) || pending.size >= 2)
      throw new Problem('Another save is in progress. Try again shortly.', 409)
    const control = new AbortController()
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(45000)])
    pending.set(key, control)
    const abort = () => control.abort()
    res.once('close', abort)
    try {
      const file = await download(source, url, item.kind, signal)
      if (!enabled() || signal.aborted || get(id).urls[index] !== url)
        throw new Problem('The gallery changed during the save.', 409)
      transaction(() => {
        if (savedBytes() + file.size > capacityBytes) throw full()
        db.prepare('INSERT INTO imgn_gallery_assets VALUES(?,?,?,?)').run(id, index, file.type, file.size)
        const insert = db.prepare('INSERT INTO imgn_gallery_chunks VALUES(?,?,?,?)')
        file.chunks.forEach((b, n) => insert.run(id, index, n, b))
      })
      res.json(get(id))
    } catch (e) {
      if (e instanceof Problem) throw e
      if (signal.aborted) throw new Problem('The media save stopped or timed out.', 409)
      throw unavailable()
    } finally {
      pending.delete(key)
      res.off('close', abort)
    }
  })
  router.get('/gallery/:id/media/:index', async (req, res) => {
    const id = idField.parse(req.params.id)
    const index = indexField.parse(
      Number(
        z
          .string()
          .regex(/^(?:0|[1-9]\d?)$/)
          .parse(req.params.index),
      ),
    )
    const asset = db.prepare('SELECT mime,size FROM imgn_gallery_assets WHERE id=? AND idx=?').get(id, index)
    const type = String(asset?.mime)
    const format = formats.get(type)
    if (!asset || !format) throw new Problem('This file is not saved locally.', 404)
    const size = Number(asset.size)
    const range = rangeOf(req.headers.range, size)
    if (!range)
      return res
        .status(416)
        .set('Content-Range', 'bytes */' + size)
        .end()
    const { start, end } = range
    const disposition = req.query.download === '1' ? 'attachment' : 'inline'
    res.set({
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Content-Disposition':
        disposition + '; filename="imgnai-' + id + '-' + (index + 1) + '.' + format[0] + '"',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
    if (req.headers.range) res.status(206).set('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
    // Fetch one chunk at a time with stream backpressure, including video seeks.
    const read = db.prepare('SELECT data FROM imgn_gallery_chunks WHERE id=? AND idx=? AND n=?')
    function* stream() {
      for (let n = Math.floor(start / MiB); n <= Math.floor(end / MiB); n++) {
        const data = read.get(id, index, n)?.data
        if (!(data instanceof Uint8Array)) throw Error('Saved media unavailable.')
        yield data.subarray(Math.max(0, start - n * MiB), Math.min(data.length, end + 1 - n * MiB))
      }
    }
    await pipeline(Readable.from(stream()), res).catch(() => res.destroy())
  })
  return {
    record,
    cancel,
    hasImage(url: string) {
      return !!db
        .prepare(
          "SELECT 1 FROM imgn_gallery g,json_each(g.urls) u WHERE g.kind='image' AND u.value=? LIMIT 1",
        )
        .get(url)
    },
  }
}
