import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import { PNG } from 'pngjs'
import type { Generate, KatanaAuth, Kind, Model, Output } from '../imgn'
import type { OpenGallerySource } from '../server/imgnGallery'
import type { GalleryPage } from '../imgnGallery'

process.env.LASERLAB_TEST = '1'
process.env.IMGN_API_KEY = randomUUID()
process.env.IMGN_API_SECRET = randomUUID()
delete process.env.FORTYTWO_API_KEY

const { mountImgn } = await import('../server/imgn')
const { readChat, writeChat, db, studioConfig } = await import('../server/store')
const { prepareChat } = await import('../server/imgnChat')
const { createApp } = await import('../server/app')
const models: Model[] = [
  { id: 'paint', name: 'Paint', kind: 'image' },
  { id: 'film', name: 'Film', kind: 'video' },
  { id: 'write', name: 'Write', kind: 'text' },
]
const url = 'https://cdn.imgnai.com/gallery.png?signature=example'
const clip = 'https://cdn.imgnai.com/gallery.mp4?signature=example'
const png = PNG.sync.write(new PNG({ width: 4, height: 4 }))
const video = Buffer.concat([
  Buffer.from('000000186674797069736f6d00000000', 'hex'),
  Buffer.alloc(1024 * 1024 + 9, 42),
])
const calls: string[] = []
let mode = 'ok'
let started: () => void
const source: OpenGallerySource = async (u, signal) => {
  const isVideo = u.href === clip
  calls.push(u.href)
  if (mode === 'slow') {
    started()
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    signal.throwIfAborted()
  }
  const bytes = mode === 'mismatch' ? Buffer.from('<html>unsafe</html>') : isVideo ? video : png
  return {
    status: mode === 'redirect' ? 302 : 200,
    size: mode === 'huge' ? String(100 * 1024 * 1024) : String(bytes.length),
    type: mode === 'html' ? 'text/html' : isVideo ? 'video/mp4' : 'image/png',
    body: (async function* () {
      yield bytes.subarray(0, 5)
      yield bytes.subarray(5)
    })(),
    close() {},
  }
}
const provider = {
  async catalog() {
    return models
  },
  async generate(auth: KatanaAuth, task: Generate): Promise<Output> {
    if (task.prompt === 'Error') return { status: 'failed', error: 'Declined', credits: 0 }
    if (task.prompt === 'Echo') return { status: 'complete', text: auth.secret }
    if (task.prompt === 'Later') return { status: 'pending', requestId: 'test', pollAfterSeconds: 3 }
    if (task.kind === 'text') return { status: 'complete', credits: 0, text: 'Hello from the gallery.' }
    if (task.kind === 'video') return { status: 'complete', credits: 6, urls: [clip] }
    return {
      status: 'complete',
      urls: [
        url,
        'http://cdn.imgnai.com/x',
        'https://cdn.imgnai.com.attacker.example/p',
        'https://imgnai.com:8443/p',
        'https://user@imgnai.com/f',
      ],
      credits: 3,
    }
  },
  async poll(): Promise<Output> {
    return { status: 'complete', urls: [url], credits: 2.5 }
  },
}
function task(kind: Kind, prompt: string): Generate {
  return { id: randomUUID(), kind, prompt, model: models.find((m) => m.kind === kind)!.id, paid: true }
}
async function host(full = false) {
  const app = full ? createApp() : express()
  if (!full) mountImgn(app, provider, source)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  const origin = 'http://127.0.0.1:' + addr.port
  async function json(path: string, body?: unknown, status = 200) {
    if ((path === 'settings' || path === 'generate') && body)
      body = { revision: studioConfig().revision, ...Object(body) }
    const res = await fetch(
      origin + '/api/imgn/' + path,
      body
        ? {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'content-type': 'application/json', origin },
          }
        : {},
    )
    const text = await res.text()
    assert(!text.includes(process.env.IMGN_API_SECRET!) && !text.includes(process.env.IMGN_API_KEY!))
    assert.equal(res.status, status, text)
    return JSON.parse(text)
  }
  return {
    json,
    origin,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

test('gallery archives completed chat and studio results once, including deferred jobs and previous chats', async () => {
  const legacy = task('text', 'Prior chat')
  const chat = prepareChat(legacy, {}, 'Write')
  Object.assign(chat.turns[0], { end: Date.now(), answer: 'Prior response', status: 'Complete' })
  writeChat(chat)
  let server = await host()
  try {
    const old = await server.json('gallery')
    assert.equal(old.total, 1)
    assert.equal(old.items[0].text, 'Prior response')
    await server.json('gallery/' + legacy.id + '/delete', {})
    assert.equal(readChat(chat.id)?.turns.length, 1)
    await server.json('settings', { enabled: true })
    const text = task('text', 'Friendly greeting')
    const result = await server.json('generate', { ...text, chat: {} })
    const studio = task('image', 'Shimmering orbit')
    await server.json('generate', studio)
    await server.json('generate', studio)
    const delayed = task('image', 'Later')
    await server.json('generate', { ...delayed, chat: {} })
    await server.json('generate', task('image', 'Error'))
    await server.json('generate', task('text', 'Echo'))
    const page: GalleryPage = await server.json('gallery')
    assert.equal(page.total, 2)
    assert.equal(page.items.find((x) => x.kind === 'text')?.chatId, result.chatId)
    assert.equal(page.items.find((x) => x.kind === 'text')?.credits, 0)
    assert.deepEqual(page.items.find((x) => x.kind === 'image')?.urls, [url])
    assert.equal((await server.json('gallery?kind=media')).total, 1)
    assert.equal((await server.json('gallery?kind=text&q=hello')).total, 1)
    assert.equal((await server.json('gallery?limit=1&offset=1')).items.length, 1)
    assert.equal((await server.json('gallery/' + studio.id + '/favorite', { favorite: true })).favorite, true)
    assert.equal((await server.json('gallery?favorite=true')).items[0].id, studio.id)
    assert.equal(calls.length, 0)
    server.close()
    db.exec('UPDATE imgn_costs SET next=0')
    server = await host()
    await server.json('jobs/' + delayed.id)
    const fresh: GalleryPage = await server.json('gallery')
    assert.equal(fresh.total, 3)
    assert.equal(fresh.items.find((x) => x.id === delayed.id)?.prompt, 'Later')
    assert.equal(fresh.items.find((x) => x.id === delayed.id)?.credits, 2.5)
    assert.equal(fresh.items.find((x) => x.id === studio.id)?.favorite, true)
    await server.json('generate', { ...task('video', 'Animate'), reference: url })
    assert.equal(calls.length, 0)
    await server.json('gallery?limit=100', undefined, 400)
  } finally {
    server.close()
  }
})

test('strict save verifies remote MIME and size, avoids redirects, and cancels on disable', async () => {
  const server = await host()
  try {
    await server.json('settings', { enabled: true })
    const image = task('image', 'Strict')
    await server.json('generate', image)
    const path = 'gallery/' + image.id + '/save'
    await server.json(path, { index: 0, url: 'https://imgnai.com/trick' }, 400)
    await server.json(path, { index: 1 }, 400)
    assert.equal(calls.length, 0)
    for (const [name, status] of [
      ['html', 415],
      ['mismatch', 415],
      ['huge', 413],
      ['redirect', 502],
    ] as const) {
      mode = name
      await server.json(path, { index: 0 }, status)
    }
    assert.deepEqual(calls, [url, url, url, url])
    mode = 'slow'
    const wait = new Promise<void>((resolve) => (started = resolve))
    const inProgress = server.json(path, { index: 0 }, 409)
    await wait
    await server.json('settings', { enabled: false })
    await inProgress
    const off: GalleryPage = await server.json('gallery')
    assert.equal(off.savedBytes, 0)
    assert(!JSON.stringify(off).includes('signature='))
    await server.json(path, { index: 0 }, 403)
    assert.equal(calls.length, 5)
  } finally {
    mode = 'ok'
    server.close()
  }
})

test('saved media survives restart and disabled mode, supports downloads, ranges and permanent gallery deletion', async () => {
  let server = await host()
  try {
    await server.json('settings', { enabled: true })
    const img = task('image', 'Save image'),
      movie = task('video', 'Save video')
    await server.json('generate', { ...img, chat: {} })
    await server.json('generate', movie)
    const before = calls.length
    const a = await server.json('gallery/' + img.id + '/save', { index: 0 })
    const b = await server.json('gallery/' + movie.id + '/save', { index: 0 })
    await server.json('gallery/' + movie.id + '/save', { index: 0 })
    assert.equal(calls.length, before + 2)
    assert.equal(a.saved[0], '/api/imgn/gallery/' + img.id + '/media/0')
    await server.json('settings', { enabled: false })
    server.close()
    server = await host()
    const local = await server.json('gallery')
    assert.equal(local.savedBytes, png.length + video.length)
    const file = await fetch(server.origin + a.saved[0] + '?download=1')
    assert.equal(file.headers.get('Content-Type'), 'image/png')
    assert.match(
      file.headers.get('Content-Disposition')!,
      /^attachment; filename="imgnai-[a-f0-9-]+-1\.png"$/,
    )
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), png)
    for (const [header, expected] of [
      ['bytes=1048574-1048578', video.subarray(1048574, 1048579)],
      ['bytes=-8', video.subarray(-8)],
      ['bytes=1048575-', video.subarray(1048575)],
    ] as const) {
      const slice = await fetch(server.origin + b.saved[0], { headers: { Range: header } })
      assert.equal(slice.status, 206)
      assert.deepEqual(Buffer.from(await slice.arrayBuffer()), expected)
    }
    assert.equal((await fetch(server.origin + b.saved[0], { headers: { Range: 'bytes=4-2' } })).status, 416)
    await server.json('gallery/' + movie.id + '/delete', {})
    await server.json('gallery/' + img.id + '/delete', {})
    assert.equal((await server.json('gallery')).savedBytes, 0)
    assert.equal((await fetch(server.origin + b.saved[0])).status, 404)
    assert.equal(db.prepare('SELECT count(*) AS n FROM imgn_gallery_chunks').get()!.n, 0)
    assert(readChat(a.chatId))
    server.close()
    server = await host(true)
    await server.json('gallery', undefined, 401)
    assert.equal((await fetch(server.origin + a.saved[0])).status, 401)
  } finally {
    server.close()
  }
})

test('bounded history retains local files and favors starred items during automatic eviction', async () => {
  const server = await host()
  try {
    await server.json('settings', { enabled: true })
    const item = task('image', 'Kept offline')
    await server.json('generate', item)
    await server.json('gallery/' + item.id + '/save', { index: 0 })
    const star = task('text', 'Starred')
    await server.json('generate', star)
    await server.json('gallery/' + star.id + '/favorite', { favorite: true })
    db.prepare('UPDATE imgn_gallery SET created=0 WHERE id IN (?,?)').run(item.id, star.id)
    const add = db.prepare(
      "INSERT INTO imgn_gallery(id,kind,prompt,model,created,urls,answer) VALUES(?,'text','History','writer',?,'[]','Previous')",
    )
    db.exec('BEGIN')
    for (let n = 1; n <= 500; n++) add.run(randomUUID(), n)
    db.exec('COMMIT')
    await server.json('generate', task('text', 'Most recent'))
    const result = await server.json('gallery')
    assert.equal(result.total, 500)
    assert.equal(result.items[0].prompt, 'Most recent')
    assert.equal((await server.json('gallery?favorite=true&q=Starred')).items[0].id, star.id)
    const saved = await server.json('gallery?q=Kept')
    assert.equal(saved.items[0].id, item.id)
    assert.equal((await fetch(server.origin + saved.items[0].saved[0])).status, 200)
  } finally {
    server.close()
  }
})
