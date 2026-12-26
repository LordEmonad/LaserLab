import { testWorkspace } from './testWorkspace'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, readFile, writeFile, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import express from 'express'
import { PNG } from 'pngjs'
import type { Conversation } from '../chat'
import type { LocalJob, LocalKind } from '../localMedia'

process.env.LASERLAB_TEST = '1'
delete process.env.FORTYTWO_API_KEY
delete process.env.IMGN_API_KEY
delete process.env.IMGN_API_SECRET
delete process.env.OPENAI_API_KEY
delete process.env.ANTHROPIC_API_KEY
const { createLocalMediaService, mountLocalMedia, localJobsForChat } = await import('../server/localMedia')
const store = await import('../server/store')
const { data } = store
testWorkspace(data)
type Adapter = Parameters<typeof createLocalMediaService>[1]
const MiB = 1024 * 1024
function event() {
  let release!: () => void
  const ready = new Promise<void>((r) => {
    release = r
  })
  return { ready, release }
}

async function setup(t: TestContext, overrides: Partial<Adapter> = {}, db = new DatabaseSync(':memory:')) {
  const folder = await mkdtemp(join(data, 'queue-'))
  const video = Buffer.alloc(MiB + 32, 7)
  video.write('ftypisom', 4)
  video.write('seek-window', MiB - 4)
  // Just test signatures and binary storage. No encoder or generation rig.
  const fixtures = {
    video: { mime: 'video/mp4', bytes: video },
    image: {
      mime: 'image/png',
      bytes: PNG.sync.write(new PNG({ width: 32, height: 48 })),
    },
    music: { mime: 'audio/flac', bytes: Buffer.from('fLaC' + 'x'.repeat(42)) },
  }
  const calls: string[] = []
  const output = async (kind: LocalKind, prompt: string) => {
    calls.push(prompt)
    return { file: join(folder, kind), mime: fixtures[kind].mime }
  }
  for (const [kind, f] of Object.entries(fixtures)) await writeFile(join(folder, kind), f.bytes)
  const api: Adapter = {
    h3Status: () => ({ image: true, video: true }),
    musicStatus: () => ({ music: true }),
    runH3: output,
    runMusic: async (prompt) => output('music', prompt),
    ...overrides,
  }
  const queue = createLocalMediaService(db, api)
  const app = express()
  app.use(express.json())
  if (overrides.codexImage) (await import('../server/providers')).mountProviders(app, store)
  mountLocalMedia(app, queue)
  if (db === store.db) (await import('../server/chat')).mountChat(app)
  const server = app.listen(0, '127.0.0.1')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    if (db !== store.db) db.close()
    for (const kind of Object.keys(fixtures)) await unlink(join(folder, kind))
    await rmdir(folder)
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const root = 'http://127.0.0.1:' + address.port
  const request = async <T = LocalJob>(route: string, body?: unknown, status = 200) => {
    const r = await fetch(
      root + '/api/local-media/' + route,
      body === undefined
        ? {}
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    )
    const json = await r.json()
    assert.equal(r.status, status, route + ' ' + JSON.stringify(json))
    return json as T
  }
  async function finished(id: string) {
    for (let i = 0; i < 200; i++) {
      const job = queue.lookup(id)
      if (!['queued', 'running'].includes(job.status)) return job
      await delay(5)
    }
    throw new Error('Fixture did not settle')
  }
  return { db, api, request, queue, root, calls, folder, fixtures, finished }
}

test('local media copies are private, support seeks and survive a library reopen', async (t) => {
  const f = await setup(t)
  assert.deepEqual(await f.request('status'), { image: true, video: true, music: true })
  assert.deepEqual(f.calls, [])
  const id = randomUUID()
  const input = { kind: 'video', prompt: 'mock clip', id, seconds: 10 }
  const first = await f.request('start', input)
  assert.equal(first.id, id)
  assert.equal(first.seconds, 10)
  await f.request('start', { ...input, seconds: 5 }, 409)
  const done = await f.finished(id)
  assert.equal(done.status, 'complete')
  assert.equal(done.result?.id, id)
  const result = done.result!
  assert.equal(result.bytes, f.fixtures.video.bytes.length)
  assert.doesNotMatch(JSON.stringify(done), /queue-|\\\\|\.data/)
  assert.deepEqual(await f.request('jobs/' + id), done)
  assert.deepEqual(await f.request('start', input), done)
  await f.request('start', { ...input, prompt: 'changed' }, 409)
  assert.equal(f.calls.length, 1)
  await writeFile(join(f.folder, 'video'), 'changed source')
  const reopened = createLocalMediaService(f.db, f.api)
  assert.deepEqual(reopened.history(), [done])
  const link = f.root + result.url
  const full = await fetch(link)
  assert.equal(full.headers.get('Content-Type'), 'video/mp4')
  assert.match(full.headers.get('Content-Disposition')!, /^inline/)
  assert.equal(full.headers.get('Accept-Ranges'), 'bytes')
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), f.fixtures.video.bytes)
  for (const [range, start, end] of [
    ['bytes=0-7', 0, 7],
    ['bytes=-16', result.bytes - 16, result.bytes - 1],
    ['bytes=' + MiB + '-', MiB, result.bytes - 1],
    ['bytes=' + (MiB - 4) + '-' + (MiB + 6), MiB - 4, MiB + 6],
  ] as const) {
    const r = await fetch(link, { headers: { range } })
    assert.equal(r.status, 206)
    assert.equal(r.headers.get('Content-Range'), 'bytes ' + start + '-' + end + '/' + result.bytes)
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), f.fixtures.video.bytes.subarray(start, end + 1))
  }
  for (const range of ['bytes=9-1', 'bytes=-0', 'bytes=1-5,7-9', 'bytes=99999999-']) {
    const r = await fetch(link, { headers: { range } })
    assert.equal(r.status, 416)
    assert.equal(r.headers.get('Content-Range'), 'bytes */' + result.bytes)
  }
  const head = await fetch(f.root + result.download, { method: 'HEAD' })
  assert.match(head.headers.get('Content-Disposition')!, /^attachment;.*\.mp4"/)
  assert.equal(head.headers.get('Content-Length'), String(result.bytes))
  assert.deepEqual(await f.request('delete', { id }), { ok: true })
  assert.equal((await fetch(link)).status, 404)
  await f.request('jobs/' + id, undefined, 404)
  await f.request('start', input, 404)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM local_media_chunks').get()!.n, 0)
  assert.equal(await readFile(join(f.folder, 'video'), 'utf8'), 'changed source')
})

test('restores only renders linked to this chat or an unambiguous legacy draft', async (t) => {
  const f = await setup(t)
  const id = randomUUID()
  const chatId = randomUUID()
  const prompt = 'unique test script'
  const { createLocalDraft } = await import('../server/localDraft')
  const turn = createLocalDraft({
    prompt: 'Make a video prompt for a sunset locally',
    montage: false,
    consistency: true,
  })
  turn.answer = prompt
  const chat = { id: chatId, turns: [turn], updated: turn.start, title: 'test' }
  f.db.exec('CREATE TABLE chats(id TEXT, body TEXT)')
  const save = f.db.prepare('INSERT INTO chats VALUES(?,?)')
  save.run(chat.id, JSON.stringify(chat))
  const body = { id, kind: 'video', prompt }
  await f.request('start', body)
  await f.finished(id)
  assert.equal(localJobsForChat(chat, f.db).length, 0)
  f.db.prepare("UPDATE local_media_jobs SET body=json_remove(body,'$.chatId') WHERE id=?").run(id)
  assert.deepEqual(
    localJobsForChat(chat, f.db).map((j) => j.id),
    [id],
  )
  save.run(randomUUID(), JSON.stringify(chat))
  assert.equal(localJobsForChat(chat, f.db).length, 0)
  const current = { ...body, id: randomUUID(), chatId, prompt: 'edited' }
  await f.request('start', current)
  await f.finished(current.id)
  await f.request('start', { ...current, chatId: randomUUID() }, 409)
  assert.deepEqual(
    localJobsForChat(chat, f.db).map((j) => j.id),
    [current.id],
  )
  assert.equal(localJobsForChat({ ...chat, id: randomUUID() }, f.db).length, 0)
  await f.request('delete', { id: current.id })
  assert.equal(localJobsForChat(chat, f.db).length, 0)
  assert.deepEqual(f.calls, [prompt, 'edited'])
})

test('first direct render reopens in a private chat and retries never overwrite, duplicate or revive it', async (t) => {
  const f = await setup(t, {}, store.db)
  const id = randomUUID()
  const input = { kind: 'music', prompt: 'Private bridge lyrics', id, newChat: true }
  const before = store.spending()
  const first = await f.request('start', input)
  assert.equal(first.chatId, id)
  const job = await f.finished(id)
  const response = await fetch(f.root + '/api/chat/' + id)
  assert.equal(response.status, 200)
  const { localJobs, ...chat }: Conversation & { localJobs: LocalJob[] } = await response.json()
  assert.deepEqual(localJobs, [job])
  assert.doesNotMatch(JSON.stringify(chat), /Private bridge lyrics/)
  assert.equal(chat.turns.length, 1)
  const turn = chat.turns[0]
  assert.equal(turn.localOnly, true)
  assert.equal(turn.model, 'On this computer')
  assert.equal(turn.prompt, 'Music 3')
  assert.notEqual(turn.id, id)
  assert.ok(turn.end)
  assert.equal(turn.usage.calls, 0)
  assert.deepEqual(store.spending(), before)
  chat.title = 'Renamed'
  store.writeChat(chat)
  assert.deepEqual(await f.request('start', input), job)
  await f.request('start', { ...input, prompt: 'Different lyrics' }, 409)
  assert.deepEqual(store.readChat(id), chat)
  store.deleteChat(id)
  await f.request('start', input, 409)
  assert.equal(store.readChat(id), undefined)
  assert.deepEqual(f.queue.lookup(id), job)
  assert.deepEqual(f.calls, [input.prompt])
  f.queue.remove(id)
})

test('first direct image batch commits one private chat, or rolls back the chat and every queued item', async (t) => {
  const f = await setup(t, { musicStatus: () => ({ music: false }) }, store.db)
  const id = randomUUID()
  const items = [
    { id, title: 'Private title', prompt: 'Private shot one' },
    { id: randomUUID(), prompt: 'Private shot two' },
  ]
  const before = store.chatList()
  const history = f.queue.history()
  const bad = { newChat: true, kind: 'music', prompt: 'test' }
  await f.request('start', bad, 400)
  await f.request('start', { ...bad, id, chatId: randomUUID() }, 400)
  await f.request('start', { ...bad, id }, 503)
  await f.request('images', { items, chatId: randomUUID(), newChat: true }, 400)
  await f.request(
    'images',
    { items: [items[0], { ...items[1], title: '-----BEGIN PRIVATE KEY-----' }], newChat: true },
    400,
  )
  assert.deepEqual(store.chatList(), before)
  assert.deepEqual(f.queue.history(), history)
  assert.deepEqual(f.calls, [])
  const input = { items, newChat: true }
  const jobs = await f.request<LocalJob[]>('images', input)
  assert.deepEqual(
    jobs.map((job) => job.chatId),
    [id, id],
  )
  await f.request('images', input)
  await f.request('images', { ...input, items: [...items, { id: randomUUID(), prompt: 'Extra' }] }, 409)
  await f.finished(items[1].id)
  const chat = store.readChat(id)!
  assert.equal(store.chatList().length, before.length + 1)
  assert.equal(chat.turns[0].prompt, 'H3 Image')
  assert.doesNotMatch(JSON.stringify(chat), /Private title|Private shot/)
  assert.deepEqual(
    localJobsForChat(chat).map((job) => job.id),
    items.map((item) => item.id),
  )
  assert.deepEqual(
    f.calls,
    items.map((item) => item.prompt),
  )
  // Never replace another conversation whose ID collides with a job ID.
  const collision = { ...chat, id: randomUUID(), title: 'Keep this chat' }
  store.writeChat(collision)
  await f.request('start', { id: collision.id, kind: 'image', prompt: 'New', newChat: true }, 409)
  assert.deepEqual(store.readChat(collision.id), collision)
  assert.equal(f.queue.history().length, history.length + 2)
  store.deleteChat(id)
  store.deleteChat(collision.id)
  for (const item of items) f.queue.remove(item.id)
})

test('reference edits use the stored PNG from this conversation and bind retries to the exact source', async (t) => {
  const seen: (Buffer | undefined)[] = []
  const f = await setup(
    t,
    {
      async runH3(kind, _prompt, _signal, _progress, _seconds, reference) {
        seen.push(reference)
        return { file: join(f.folder, kind), mime: f.fixtures[kind].mime }
      },
    },
    store.db,
  )
  const source = await f.request('start', { id: randomUUID(), kind: 'image', newChat: true, prompt: 'First' })
  await f.finished(source.id)
  const chatId = source.chatId!
  const task = { id: randomUUID(), kind: 'image', prompt: 'Closer', chatId, referenceId: source.id }
  for (const invalid of [
    { chatId: randomUUID() },
    { chatId: undefined },
    { kind: 'music' },
    { kind: 'video' },
    { newChat: true },
    { referenceId: '../other.png' },
    { prompt: 'Use <Picture 2>' },
  ])
    await f.request('start', { ...task, ...invalid }, 400)
  await f.request('start', { ...task, referenceId: randomUUID() }, 404)
  await f.request(
    'images',
    { items: [{ id: task.id, prompt: task.prompt }], chatId, referenceId: source.id },
    400,
  )
  assert.equal(seen.length, 1)
  // The output file on disk may have changed. The source is the approved library copy.
  const next = PNG.sync.write(new PNG({ width: 48, height: 64 }))
  await writeFile(join(f.folder, 'image'), next)
  const queued = await f.request('start', task)
  assert.equal(queued.referenceId, source.id)
  const done = await f.finished(queued.id)
  assert.equal(done.status, 'complete')
  assert.deepEqual(seen, [undefined, f.fixtures.image.bytes])
  assert.deepEqual(await f.request('start', task), done)
  await f.request('start', { ...task, referenceId: undefined }, 409)
  await f.request('start', { ...task, referenceId: done.id }, 409)
  assert.equal(localJobsForChat(store.readChat(chatId)!).at(-1)?.referenceId, source.id)
  const malformed = { ...task, id: randomUUID() }
  const update = f.db.prepare('UPDATE local_media_chunks SET data=? WHERE id=? AND n=0')
  for (const dimension of [0, 4097]) {
    const broken = Buffer.from(f.fixtures.image.bytes)
    broken.writeUInt32BE(dimension, 16)
    update.run(broken, source.id)
    await f.request('start', malformed, 400)
  }
  const corrupt = Buffer.from(f.fixtures.image.bytes)
  corrupt[corrupt.length - 1] ^= 1
  update.run(corrupt, source.id)
  await f.request('start', malformed, 400)
  update.run(corrupt.subarray(0, 30), source.id)
  await f.request('start', malformed, 400)
  f.db
    .prepare("UPDATE local_media_jobs SET body=json_set(body, '$.result.bytes', ?) WHERE id=?")
    .run(17 * MiB, source.id)
  await f.request('start', malformed, 400)
  f.queue.remove(source.id)
  assert.deepEqual(await f.request('start', task), done)
  assert.equal(seen.length, 2)
  f.queue.remove(done.id)
  store.deleteChat(chatId)
})

test('a queued edit fails visibly if its reference disappears before dispatch', async (t) => {
  const gate = event()
  const f = await setup(
    t,
    {
      async runMusic() {
        await gate.ready
        return { file: join(f.folder, 'music'), mime: 'audio/flac' }
      },
    },
    store.db,
  )
  const { id, chatId } = await f.request('start', {
    kind: 'image',
    id: randomUUID(),
    newChat: true,
    prompt: 'First',
  })
  await f.finished(id)
  const hold = await f.request('start', { kind: 'music', chatId, prompt: 'Hold' })
  const base = { kind: 'image', chatId, prompt: 'Second' }
  await f.request('start', { ...base, referenceId: hold.id }, 400)
  const edit = await f.request('start', { ...base, referenceId: id })
  f.queue.remove(id)
  gate.release()
  const failed = await f.finished(edit.id)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error!, /no longer in the local library/)
  assert.deepEqual(f.calls, ['First'])
  f.queue.remove(edit.id)
  f.queue.remove(hold.id)
  store.deleteChat(chatId!)
})

test('manual and routine jobs share a serial queue and cancelling waiting work never starts it', async (t) => {
  const wait = event(),
    started = event()
  const f = await setup(t, {
    async runH3(kind, prompt, _signal, progress) {
      progress('Step 1 of 2')
      started.release()
      await wait.ready
      f.calls.push(prompt)
      return { file: join(f.folder, kind), mime: f.fixtures[kind].mime }
    },
  })
  const first = await f.request('start', { kind: 'image', prompt: 'First' })
  await started.ready
  assert.equal(f.queue.lookup(first.id).progress, 'Step 1 of 2')
  const abort = new AbortController()
  const routine = f.queue.run('music', 'Second', abort.signal, () => {})
  const cancelled = await f.request('start', { kind: 'image', prompt: 'Third' })
  assert.deepEqual(
    (await f.request<LocalJob[]>('history')).map((j) => j.status),
    ['queued', 'queued', 'running'],
  )
  await f.request('delete', { id: first.id }, 409)
  assert.equal((await f.request('cancel', { id: cancelled.id })).status, 'cancelled')
  assert.deepEqual(f.calls, [])
  wait.release()
  const result = await routine
  assert.equal(result.mime, 'audio/flac')
  assert.equal(f.queue.lookup(result.id).status, 'complete')
  assert.deepEqual(f.calls, ['First', 'Second'])
  assert.equal(f.queue.lookup(first.id).status, 'complete')
})

test('abort reaches the running adapter and no later job starts until cleanup finishes', async (t) => {
  const ready = event(),
    cleanup = event(),
    seen = event()
  const f = await setup(t, {
    async runH3(_kind, _prompt, signal) {
      signal.addEventListener('abort', () => seen.release(), { once: true })
      ready.release()
      await cleanup.ready
      return { file: join(f.folder, 'image'), mime: 'image/png' }
    },
  })
  const abort = new AbortController()
  const running = f.queue.run('image', 'First', abort.signal, () => {})
  const rejected = assert.rejects(running, { name: 'AbortError' })
  await ready.ready
  const next = f.queue.start({ kind: 'music', prompt: 'Second' })
  const cancelled = f.queue.history()[1]
  abort.abort()
  await seen.ready
  assert.deepEqual(f.calls, [])
  cleanup.release()
  await rejected
  assert.equal(f.queue.lookup(cancelled.id).status, 'cancelled')
  assert.equal(f.queue.lookup(cancelled.id).result, undefined)
  assert.equal((await f.finished(next.id)).status, 'complete')
  assert.deepEqual(f.calls, ['Second'])
})

test('restart fails interrupted work, discards incomplete bytes and never runs saved jobs', async (t) => {
  const f = await setup(t)
  for (const status of ['queued', 'running']) {
    const id = randomUUID()
    f.db.prepare('INSERT INTO local_media_jobs VALUES(?,?,?)').run(
      id,
      status,
      JSON.stringify({
        id,
        kind: 'image',
        prompt: 'fixture',
        status,
        progress: 'pending',
        created: 1,
        updated: 1,
      }),
    )
    f.db.prepare('INSERT INTO local_media_chunks VALUES(?,?,?)').run(id, 0, Buffer.from('partial'))
  }
  const restored = createLocalMediaService(f.db, f.api)
  assert.deepEqual(
    restored.history().map((j) => j.status),
    ['failed', 'failed'],
  )
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM local_media_chunks').get()!.n, 0)
  assert.deepEqual(f.calls, [])
})

test('the capacity includes running jobs, repeated starts share one entry and pending work can be stopped', async (t) => {
  const entered = event(),
    wait = event()
  let starts = 0
  const f = await setup(t, {
    async runH3(_kind, _prompt, signal) {
      starts++
      entered.release()
      await wait.ready
      signal.throwIfAborted()
      throw Error('fixture')
    },
  })
  const input = { id: randomUUID(), kind: 'image', prompt: 'fixture' }
  await f.request('start', input)
  await entered.ready
  assert.equal((await f.request('start', input)).status, 'running')
  const others = Array.from({ length: 11 }, () => f.queue.start({ kind: 'video', prompt: 'waiting' }))
  await f.request('start', { kind: 'music', prompt: 'full' }, 429)
  assert.equal(f.queue.history().length, 12)
  for (const { id } of others) f.queue.cancel(id)
  await f.request('cancel', { id: input.id })
  wait.release()
  assert.equal((await f.finished(input.id)).status, 'cancelled')
  assert.ok(f.queue.history().every((job) => job.status === 'cancelled'))
  assert.equal(starts, 1)
})
test('invalid inputs, missing engines, bad outputs and diagnostics stay isolated', async (t) => {
  const lines: string[] = []
  const f = await setup(t, {
    musicStatus: () => ({ music: false, reason: 'unavailable /private/path/file' }),
    async runH3(kind, _prompt, _signal, report) {
      report('Credentials at /private/path/file')
      if (kind === 'video') throw Error('unsafe /private/path/file')
      return { file: join(f.folder, 'video'), mime: 'image/png' }
    },
  })
  assert.doesNotMatch(JSON.stringify(await f.request('status')), /private/)
  await f.request('start', { kind: 'music', prompt: 'test' }, 503)
  for (const bad of [
    { kind: 'image', prompt: '' },
    { kind: 'video', prompt: 'example', seconds: 8 },
    { kind: 'image', prompt: 'example', seconds: 5 },
    { kind: 'video', prompt: 'x'.repeat(4001) },
    { kind: 'other', prompt: 'abc' },
    { kind: 'image', prompt: 'sky', file: 'other' },
  ])
    await f.request('start', bad, 400)
  const run = (kind: LocalKind) =>
    f.queue.run(kind, 'fixture', new AbortController().signal, (line) => lines.push(line))
  await assert.rejects(run('video'), /Local generation failed/)
  await assert.rejects(run('image'), /supported media/)
  assert.doesNotMatch(JSON.stringify([...lines, ...f.queue.history()]), /private|\.data/)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM local_media_chunks').get()!.n, 0)
})

test('image batches commit all or none, survive retries and link to the correct chat', async (t) => {
  const { request, calls, finished, queue } = await setup(t)
  const chatId = randomUUID()
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: randomUUID(),
    prompt: 'Frame ' + i,
    title: 'Scene ' + i,
  }))
  await request('images', { items: [items[0], items[0]], chatId }, 400)
  await request('images', { items: [items[0], { ...items[1], prompt: '' }], chatId }, 400)
  await request('images', { items: [...items, ...items], chatId }, 400)
  assert.equal(queue.history().length, 0)
  const result = await request<LocalJob[]>('images', { items, chatId })
  assert.equal(result.length, 10)
  assert.ok(result.every((x) => x.kind === 'image' && x.chatId === chatId))
  await request('images', { items, chatId })
  const failedId = randomUUID()
  await request(
    'images',
    {
      items: [
        { id: failedId, prompt: 'discard me' },
        { ...items[1], prompt: 'different' },
      ],
      chatId,
    },
    409,
  )
  assert.throws(() => queue.lookup(failedId))
  await finished(items.at(-1)!.id)
  assert.deepEqual(
    calls,
    items.map((x) => x.prompt),
  )
  const jobs = await request<LocalJob[]>('progress', { ids: items.map((x) => x.id) })
  assert.ok(jobs.every((x) => x.status === 'complete'))
  assert.deepEqual(
    jobs.map((x) => x.imageTitle),
    items.map((x) => x.title),
  )
})

test('favorite status persists without changing original file or history order', async (t) => {
  const { request, finished, queue, root, fixtures } = await setup(t)
  const { id } = await request('start', { kind: 'image', prompt: 'Moon' })
  const job = await finished(id)
  const other = await request('start', { kind: 'image', prompt: 'Sun' })
  await finished(other.id)
  await request('favorite', { id, favorite: 'yes' }, 400)
  const updated = await request('favorite', { id, favorite: true })
  assert.equal(queue.lookup(id).favorite, true)
  assert.deepEqual(updated.result, job.result)
  assert.deepEqual(
    queue.history().map((j) => j.id),
    [other.id, id],
  )
  const jpg = await fetch(root + job.result!.url + '?view=thumb')
  assert.ok([200, 204].includes(jpg.status))
  if (jpg.status === 200) {
    assert.equal(jpg.headers.get('content-type'), 'image/jpeg')
    assert.equal(jpg.headers.get('cache-control'), 'private, no-store')
  }
  const original = await fetch(root + job.result!.download)
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), fixtures.image.bytes)
  await request('favorite', { id, favorite: false })
  assert.equal(queue.lookup(id).favorite, false)
  await request('delete', { id })
  await request('favorite', { id, favorite: true }, 404)
  assert.equal((await fetch(root + job.result!.url + '?view=thumb')).status, 404)
})

async function providerSettings(root: string, body: object) {
  const r = await fetch(root + '/api/providers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  assert.equal(r.status, 200)
  await r.json()
}
const enableCodex = { action: 'save', kind: 'codex', enabled: true }
const hosted = { kind: 'image', provider: 'codex', prompt: 'Blue ferry on a quiet lake' }

test('hosted images require Codex, retain their origin and model, and download from the local library', async (t) => {
  const seen: unknown[] = []
  const f = await setup(
    t,
    {
      h3Status: () => ({ image: false, video: false }),
      async codexImage(prompt, _signal, options) {
        options?.beforeSend?.()
        seen.push({ prompt, model: options?.model, reference: options?.reference })
        return f.fixtures.image.bytes
      },
    },
    store.db,
  )
  const id = randomUUID()
  const input = { ...hosted, id, newChat: true, codexModel: 'gpt-5.4' }
  await providerSettings(f.root, { ...enableCodex, enabled: false })
  await f.request('start', input, 503)
  assert.equal(store.readChat(id), undefined)
  await providerSettings(f.root, enableCodex)
  await f.request('start', input)
  const source = await f.finished(id)
  assert.equal(source.status, 'complete')
  assert.equal(source.chatId, id)
  assert.equal(source.provider, 'codex')
  assert.equal(source.codexModel, input.codexModel)
  assert.equal(store.readChat(id)?.turns[0].model, 'ChatGPT via Codex')
  assert.ok(!JSON.stringify(store.readChat(id)).includes(input.prompt))
  assert.deepEqual(await f.request('start', input), source)
  await f.request('start', { ...input, codexModel: undefined }, 409)
  await f.request('start', { ...input, codexModel: undefined, provider: undefined }, 409)
  assert.deepEqual(seen, [{ prompt: input.prompt, model: input.codexModel, reference: undefined }])
  const file = await fetch(f.root + source.result!.download)
  assert.equal(file.headers.get('content-type'), 'image/png')
  assert.match(file.headers.get('content-disposition')!, /^attachment;.*\.png"/)
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), f.fixtures.image.bytes)
  const favorite = await f.request('favorite', { id, favorite: true })
  assert.deepEqual(createLocalMediaService(f.db, f.api).lookup(id), favorite)
  assert.equal(favorite.provider, 'codex')
  assert.deepEqual(f.calls, [])
  f.queue.remove(id)
  store.deleteChat(id)
})

test('sending a local reference to ChatGPT requires explicit one-job approval and same-chat ownership', async (t) => {
  const seen: (Buffer | undefined)[] = []
  const pause = event()
  const f = await setup(
    t,
    {
      async codexImage(prompt, _signal, options) {
        if (prompt === 'Wait for permission') await pause.ready
        options!.beforeSend!()
        seen.push(options?.reference)
        return f.fixtures.image.bytes
      },
    },
    store.db,
  )
  await providerSettings(f.root, enableCodex)
  const source = await f.request('start', { kind: 'image', prompt: 'Boat', id: randomUUID(), newChat: true })
  await f.finished(source.id)
  const edit = {
    ...hosted,
    id: randomUUID(),
    chatId: source.chatId,
    referenceId: source.id,
    shareReference: true,
  }
  await f.request('start', { ...edit, shareReference: undefined }, 400)
  await f.request('start', { ...edit, provider: undefined }, 400)
  await f.request('start', { ...edit, chatId: randomUUID() }, 400)
  await f.request('start', { ...edit, referenceId: undefined }, 400)
  await f.request('start', edit)
  const result = await f.finished(edit.id)
  assert.equal(result.status, 'complete')
  assert.equal(result.referenceId, source.id)
  assert.ok(!('shareReference' in result))
  assert.deepEqual(await f.request('start', edit), result)
  await f.request('start', { ...edit, id: randomUUID(), shareReference: undefined }, 400)
  const pending = await f.request('start', { ...edit, id: randomUUID(), prompt: 'Wait for permission' })
  const waiting = await f.request('start', { ...edit, id: randomUUID(), referenceId: result.id })
  // Replace the approved result with a different valid PNG while the queue is busy.
  const replacement = PNG.sync.write(new PNG({ width: 67, height: 64 }))
  f.db.prepare('UPDATE local_media_chunks SET data=? WHERE id=? AND n=0').run(replacement, result.id)
  f.db
    .prepare("UPDATE local_media_jobs SET body=json_set(body, '$.result.bytes', ?) WHERE id=?")
    .run(replacement.length, result.id)
  f.queue.remove(source.id)
  pause.release()
  assert.equal((await f.finished(pending.id)).status, 'failed')
  assert.match((await f.finished(waiting.id)).error!, /reference changed/)
  assert.deepEqual(seen, [f.fixtures.image.bytes])
  assert.deepEqual(f.calls, ['Boat'])
  f.queue.remove(result.id)
  f.queue.remove(pending.id)
  f.queue.remove(waiting.id)
  store.deleteChat(source.id)
})

test('Local-only and disabling Codex block new, waiting and connecting jobs before any content is sent', async (t) => {
  const waiting: string[] = []
  const sent: string[] = []
  let pause = event()
  const f = await setup(t, {
    async codexImage(prompt, _signal, options) {
      waiting.push(prompt)
      await pause.ready
      options!.beforeSend!()
      sent.push(prompt)
      return f.fixtures.image.bytes
    },
  })
  for (const privacy of [true, false]) {
    await providerSettings(f.root, enableCodex)
    pause = event()
    const active = await f.request('start', hosted)
    const queued = await f.request('start', hosted)
    assert.equal(queued.status, 'queued')
    await providerSettings(
      f.root,
      privacy ? { action: 'privacy', localOnly: true } : { ...enableCodex, enabled: false },
    )
    await f.request('start', hosted, privacy ? 403 : 503)
    pause.release()
    for (const job of [active, queued]) {
      const done = await f.finished(job.id)
      assert.equal(done.status, 'failed')
      assert.match(done.error!, privacy ? /Local-only/ : /Enable Codex/)
    }
    await providerSettings(f.root, { action: 'privacy', localOnly: false })
  }
  assert.deepEqual(waiting, [hosted.prompt, hosted.prompt])
  assert.deepEqual(sent, [])
  assert.deepEqual(f.calls, [])
})

test('Codex images share the serial queue, propagate cancellation and never fall back to H3', async (t) => {
  const aborted = event()
  const finish = event()
  const seen: string[] = []
  const f = await setup(t, {
    async codexImage(prompt, signal) {
      seen.push(prompt)
      signal.addEventListener('abort', aborted.release, { once: true })
      await finish.ready
      return f.fixtures.image.bytes
    },
  })
  await providerSettings(f.root, enableCodex)
  const active = await f.request('start', hosted)
  const queued = await f.request('start', { ...hosted, prompt: 'Skip' })
  const local = await f.request('start', { kind: 'image', prompt: 'Local' })
  assert.equal((await f.request('cancel', { id: queued.id })).status, 'cancelled')
  await f.request('cancel', { id: active.id })
  await aborted.ready
  assert.equal(f.queue.lookup(local.id).status, 'queued')
  finish.release()
  assert.equal((await f.finished(active.id)).status, 'cancelled')
  assert.equal((await f.finished(local.id)).status, 'complete')
  assert.deepEqual(f.calls, ['Local'])
  assert.deepEqual(seen, [hosted.prompt])
  assert.equal((await fetch(f.root + '/api/local-media/download/' + active.id)).status, 404)
})

test('a reviewed ChatGPT image retry claims the failed attempt once and respects fresh consent', async (t) => {
  let calls = 0
  const f = await setup(
    t,
    {
      async codexImage() {
        if (++calls === 1) throw new Error('offline')
        return f.fixtures.image.bytes
      },
    },
    store.db,
  )
  await providerSettings(f.root, enableCodex)
  const id = randomUUID()
  await f.request('start', { ...hosted, id, newChat: true })
  const failed = await f.finished(id)
  assert.equal(failed.status, 'failed')
  const retry = { ...hosted, id, chatId: id, retryAt: failed.updated, prompt: 'A red ferry' }
  await f.request('start', { ...retry, chatId: randomUUID() }, 409)
  await f.request('start', { ...retry, referenceId: randomUUID() }, 400)
  await f.request('start', { ...retry, provider: undefined }, 400)
  await f.request('start', { ...retry, retryAt: failed.updated - 1 }, 409)
  assert.equal(calls, 1)
  await f.request('start', retry)
  await f.request('start', retry, 409)
  const done = await f.finished(id)
  assert.equal(done.status, 'complete')
  assert.equal(done.prompt, retry.prompt)
  assert.equal(calls, 2)
  await f.request('start', { ...retry, retryAt: done.updated }, 409)
  assert.deepEqual(f.calls, [])
})
test('Codex images reject inappropriate options, credentials, invalid PNGs and unsafe diagnostics', async (t) => {
  const secret = 'synthetic-secret-112358'
  const f = await setup(t, {
    async codexImage(prompt, _signal, options) {
      options?.progress?.('Using ' + secret)
      if (prompt === 'invalid') return f.fixtures.image.bytes.subarray(0, 46)
      throw Error('Unsafe provider stack at /private/path with ' + secret)
    },
  })
  await providerSettings(f.root, enableCodex)
  await providerSettings(f.root, { action: 'save', kind: 'openai', key: secret })
  for (const patch of [
    { kind: 'video' },
    { kind: 'music' },
    { provider: 'unknown' },
    { codexModel: '../model' },
    { provider: undefined, codexModel: 'gpt-5.4' },
    { prompt: 'Draw ' + secret },
    { codexModel: secret },
  ])
    await f.request('start', { ...hosted, ...patch }, 400)
  assert.deepEqual(f.queue.history(), [])
  for (const prompt of ['invalid', 'unavailable']) {
    const { id } = await f.request('start', { ...hosted, prompt })
    const job = await f.finished(id)
    assert.equal(job.status, 'failed')
    assert.equal(job.result, undefined)
    assert.doesNotMatch(JSON.stringify(job), /synthetic-secret|private|stack/)
  }
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM local_media_chunks').get()!.n, 0)
  assert.deepEqual(f.calls, [])
  await providerSettings(f.root, { action: 'remove', kind: 'openai' })
  await providerSettings(f.root, { action: 'remove', kind: 'codex' })
})
