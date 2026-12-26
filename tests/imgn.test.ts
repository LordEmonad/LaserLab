import { testWorkspace } from './testWorkspace'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import express from 'express'
import type { Generate, KatanaAuth, Output } from '../imgn'

process.env.LASERLAB_TEST = '1'
delete process.env.IMGN_API_KEY
delete process.env.IMGN_API_SECRET
delete process.env.FORTYTWO_API_KEY
const { mountImgn } = await import('../server/imgn')
const { ImgnKeys } = await import('../server/imgnKeys')
const { studioDefaults } = await import('../shared')
const { data, db, studioConfig, settings } = await import('../server/store')
testWorkspace(data)
const auth = { key: randomUUID(), secret: randomUUID() }
const rendered = 'https://cdn.imgnai.com/output/result.png?signature=fixture'

test('credentials use memory unless protected storage is explicitly requested', () => {
  const file = join(data, 'imgn.dpapi')
  const vault = new ImgnKeys(data)
  assert.equal(vault.status().configured, false)
  vault.replace(auth)
  assert.equal(vault.status().storage, 'session')
  assert.equal(existsSync(file), false)
  assert.equal(new ImgnKeys(data).status().configured, false)
  if (process.platform === 'win32') {
    vault.replace(auth, true)
    assert.equal(readFileSync(file, 'utf8').includes(auth.secret), false)
    const loaded = new ImgnKeys(data)
    assert.deepEqual(loaded.read(), auth)
    assert.equal(loaded.status().storage, 'windows')
    loaded.replace(undefined)
    assert.equal(existsSync(file), false)
  } else assert.throws(() => vault.replace(auth, true))
  process.env.IMGN_API_KEY = auth.key
  process.env.IMGN_API_SECRET = auth.secret
  try {
    const env = new ImgnKeys(data)
    assert.equal(env.status().storage, 'environment')
    assert.throws(() => env.replace(auth))
    assert.deepEqual(env.read(), auth)
  } finally {
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
  }
})

test('Katana requires opt-in and paid confirmation, submits once, polls and filters media', async () => {
  const app = express()
  let submits = 0,
    polls = 0,
    catalogs = 0
  let ready!: () => void
  const started = new Promise<void>((ok) => {
    ready = ok
  })
  let unblock!: () => void
  const blocked = new Promise<void>((done) => {
    unblock = done
  })
  const provider = {
    async catalog() {
      catalogs++
      return [{ id: 'example', name: 'Example', kind: 'image' as const }]
    },
    async generate(keys: KatanaAuth, task: Generate, active?: () => boolean): Promise<Output> {
      assert(active?.())
      assert.deepEqual(keys, auth)
      submits++
      if (task.prompt === 'throw') throw Error(auth.secret)
      if (task.prompt === 'echo') return { status: 'complete', text: 'Unsafe ' + auth.key }
      if (task.prompt === 'slow') {
        ready()
        await blocked
        assert(!active?.())
      }
      if (task.kind === 'image') return { status: 'pending', requestId: 'remote-1', pollAfterSeconds: 3 }
      if (task.kind === 'video') return { status: 'complete', urls: ['https://cdn.imgnai.com/film.mp4'] }
      return { status: 'complete', text: 'OK' }
    },
    async poll(keys: KatanaAuth, requestId: string): Promise<Output> {
      assert.deepEqual(keys, auth)
      assert.equal(requestId, 'remote-1')
      polls++
      return {
        status: 'complete',
        urls: [
          rendered,
          'http://cdn.imgnai.com/bad.png',
          'https://unsafe.example/p.png',
          'https://user@cdn.imgnai.com/path',
        ],
        credits: 2,
      }
    },
  }
  mountImgn(app, provider)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const api = async (path: string, body?: unknown, status = 200) => {
    if ((path === 'settings' || path === 'generate') && body)
      body = { revision: studioConfig().revision, ...Object(body) }
    const r = await fetch(
      'http://127.0.0.1:' + address.port + '/api/imgn/' + path,
      body
        ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
        : {},
    )
    assert.equal(r.status, status)
    const text = await r.text()
    assert(!text.includes(auth.key) && !text.includes(auth.secret), 'Credentials leaked')
    return JSON.parse(text)
  }
  try {
    assert.equal((await api('settings')).enabled, false)
    await api('models', undefined, 403)
    assert.equal(catalogs, 0)
    const limits = settings()
    const initial = studioConfig()
    const local = { ...studioDefaults, image: 'local', video: 'ask', seconds: 10 }
    const changed = await api('preferences', { revision: initial.revision, values: local })
    assert.deepEqual(studioConfig().values, local)
    assert.equal(changed.studio.revision, initial.revision + 1)
    await api('preferences', { revision: initial.revision, values: studioDefaults }, 409)
    await api('preferences', { revision: changed.studio.revision, values: { ...local, seconds: 30 } }, 400)
    await api('preferences', { revision: changed.studio.revision, values: { ...local, video: 'imgn' } }, 400)
    assert.deepEqual(settings(), limits)
    assert.equal(catalogs, 0)
    await api('settings', { enabled: true, key: auth.key }, 400)
    await api('settings', { enabled: true })
    assert.equal((await api('models')).length, 1)
    const task = {
      id: randomUUID(),
      model: 'example',
      kind: 'image',
      paid: true,
      prompt: 'A synthetic landscape',
    }
    await api('generate', task, 403)
    const saved = await api('settings', { enabled: true, ...auth })
    assert.equal(saved.storage, 'session')
    await api('settings', { enabled: false, forget: true, revision: saved.revision - 1 }, 409)
    await api('settings', { enabled: true, creditLimit: null, revision: undefined }, 409)
    assert.deepEqual(await api('settings'), saved)
    await api('generate', { ...task, revision: saved.revision - 1 }, 409)
    await api('generate', { ...task, revision: undefined }, 409)
    assert.equal(submits, 0)
    const request = { revision: studioConfig().revision, values: { ...local, image: 'imgn' } }
    await api('preferences', { ...request, models: { video: 'example' } }, 400)
    await api('preferences', { ...request, models: { image: 'missing' } }, 400)
    await api('preferences', { ...request, key: 'not allowed' }, 400)
    assert.equal(studioConfig().revision, request.revision)
    const result = await api('preferences', { ...request, models: { image: 'example' } })
    assert.equal(result.imgn.storage, 'session')
    assert.equal(result.imgn.creditLimit, saved.creditLimit)
    assert.deepEqual(result.imgn.defaults, { ...saved.defaults, image: 'example' })
    assert.equal(submits, 0)
    const persisted = JSON.stringify(db.prepare('SELECT * FROM imgn_settings').all())
    assert(!persisted.includes(auth.key) && !persisted.includes(auth.secret))
    await api('generate', { ...task, paid: false }, 400)
    await api('generate', { ...task, prompt: auth.secret }, 400)
    await api('generate', { ...task, reference: 'https://cdn.imgnai.com/not-a-result.png' }, 400)
    assert.equal(submits, 0)
    const first = await Promise.all([api('generate', task), api('generate', task)])
    assert.equal(first[0].status, 'pending')
    assert.equal(submits, 1)
    const path = 'jobs/' + task.id
    await api(path)
    assert.equal(polls, 0)
    await wait(3050)
    const [image] = await Promise.all([api(path), api(path)])
    assert.equal(polls, 1)
    assert.deepEqual(image.urls, [rendered])
    assert.equal(image.credits, 2)
    const video = await api('generate', { ...task, kind: 'video', id: randomUUID(), reference: rendered })
    assert.equal(video.status, 'complete')
    const v2v = { ...task, kind: 'video', model: 'gemini-omni-v2v', id: randomUUID() }
    for (const reference of [
      'https://cdn.imgnai.com.invalid/film.mp4',
      'https://cdn.imgnai.com:8443/film.mp4',
      'data:video/mp4;base64,AAAA',
      'https://someone@imgnai.com/film.mp4',
    ])
      await api('generate', { ...v2v, reference }, 400)
    assert.equal((await api('generate', { ...v2v, reference: video.urls[0] })).status, 'complete')
    const chat = { ...task, kind: 'text', id: randomUUID(), history: [{ role: 'user', content: 'Hello' }] }
    assert.equal((await api('generate', chat)).text, 'OK')
    for (const prompt of ['throw', 'echo']) {
      const failed = { ...chat, id: randomUUID(), prompt }
      assert.equal((await api('generate', failed)).status, 'failed')
      const previous: number = submits
      await api('generate', failed)
      assert.equal(submits, previous)
    }
    const slow = api('generate', { ...chat, id: randomUUID(), prompt: 'slow' }, 409)
    await started
    await api('settings', { enabled: false, forget: true })
    unblock()
    await slow
    await api(path, undefined, 403)
    await api('settings', { enabled: true, ...auth })
    await api(path, undefined, 404)
    await api('generate', task, 409)
    assert.equal(submits, 7)
  } finally {
    unblock()
    server.close()
    server.closeAllConnections()
  }
})

test('app requires authentication and a loopback origin before parsing Katana images', async () => {
  const { createApp, pass } = await import('../server/app')
  const server = createApp().listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const headers = { origin, 'Content-Type': 'application/json' }
    const base = origin + '/api/imgn'
    assert.equal((await fetch(base + '/settings')).status, 401)
    const auth = await fetch(origin + '/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({ key: pass() }),
    })
    const cookie = auth.headers.get('set-cookie')!.split(';')[0]
    const post = (route: string, data: unknown, from = origin) =>
      fetch(base + route, {
        method: 'POST',
        headers: { ...headers, cookie, origin: from },
        body: JSON.stringify(data),
      })
    assert.equal((await post('/settings', { enabled: true }, 'https://example.invalid')).status, 403)
    assert.equal((await post('/settings', { enabled: false, revision: studioConfig().revision })).status, 200)
    const payload = { reference: 'data:image/png;base64,' + 'A'.repeat(3 * 1024 * 1024) }
    assert.equal((await post('/generate', payload)).status, 403)
  } finally {
    server.close()
    server.closeAllConnections()
  }
})
