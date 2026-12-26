import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import type { Generate, KatanaAuth, Model, Output } from '../imgn'

process.env.LASERLAB_TEST = '1'
const credentials = { key: randomUUID(), secret: randomUUID() }
process.env.IMGN_API_KEY = credentials.key
process.env.IMGN_API_SECRET = credentials.secret
delete process.env.FORTYTWO_API_KEY
const { mountImgn } = await import('../server/imgn')
const { db, studioConfig } = await import('../server/store')
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSzsAAAAASUVORK5CYII='
const tier = 'Enhanced 768p+ · 40 cr/5s'
const h3: Model = {
  id: 'imgn-h3',
  name: 'H3',
  kind: 'video',
  reference: true,
  options: [
    { key: 'mode', label: 'Resolution', choices: [tier], default: tier },
    { key: 'duration_seconds', label: 'Seconds', choices: ['15'], default: '15' },
    { key: 'aspect_ratio', label: 'Aspect', choices: ['9:16'], default: '9:16' },
  ],
  estimates: [{ tier, seconds: 15, credits: 120, extension: 12 }],
}
const video = 'https://cdn.imgnai.com/generated/example.mp4?sig=synthetic'
const image = 'https://cdn.imgnai.com/generated/still.png?sig=synthetic'
const sent: { id: string; cap?: number }[] = []
const provider = {
  async catalog(): Promise<Model[]> {
    return [h3, { id: 'art', name: 'Art', kind: 'image', estimates: [{ tier: '', credits: 1 }] }]
  },
  async generate(_auth: KatanaAuth, task: Generate, _active?: () => boolean, cap?: number): Promise<Output> {
    sent.push({ id: task.id, cap })
    if (task.kind === 'image') return { status: 'complete', urls: [image], credits: 1 }
    if (task.prompt.startsWith('Delayed'))
      return { status: 'pending', requestId: 'synthetic', pollAfterSeconds: 3 }
    return { status: 'complete', urls: [video], credits: 120 }
  },
  async poll(): Promise<Output> {
    return { status: 'complete', urls: [video], credits: 120 }
  },
}
async function start() {
  const app = express()
  mountImgn(app, provider)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  const origin = 'http://127.0.0.1:' + addr.port + '/api/imgn/'
  async function api(path: string, body?: unknown, status = 200) {
    if ((path === 'settings' || path === 'generate') && body)
      body = { revision: studioConfig().revision, ...Object(body) }
    const res = await fetch(
      origin + path,
      body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {},
    )
    const result = await res.json()
    assert.equal(res.status, status, JSON.stringify(result))
    return result
  }
  return {
    api,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
function task(): Generate {
  return { id: randomUUID(), kind: 'video', prompt: 'A mountain', model: h3.id, paid: true }
}
test('H3 verifies source ownership, reserves extension ceiling, and persists only fingerprints and safe metadata', async () => {
  let host = await start()
  try {
    await host.api('settings', { enabled: true, creditLimit: 252 })
    const face = { source: png, name: 'Nova', role: 'Face · front view' }
    const profile = { source: image, name: 'Nova', role: 'Profile' }
    const draft = { ...task(), prompt: 'Delayed @Image1 and @Image2', h3References: [face, profile] }
    for (const rejected of [
      { ...draft, h3Continuation: video },
      draft,
      { ...draft, h3References: [{ ...face, role: credentials.secret }, profile] },
      { ...draft, h3References: [{ ...face, name: 'C:\\private\\example.png' }, profile] },
      { ...draft, reference: png },
      { ...task(), h3Continuation: video },
      { ...draft, h3References: [face, { ...profile, source: 'https://outside.example/file.png' }] },
      { ...draft, prompt: '@Image3 and @Image1' },
      { ...draft, h3References: [face, { ...profile, role: '@Image2' }] },
      { ...draft, options: { use_video_extension_mode: 'true' } },
    ])
      await host.api('generate', rejected, 400)
    assert.equal(sent.length, 0)
    await host.api('generate', { ...task(), model: 'art', kind: 'image' })
    const result = await host.api('generate', { ...draft, chat: {} }, 400)
    assert.match(result.error, /generated image/)
    await host.api('generate', draft)
    const stored = await host.api('jobs/' + draft.id + '/h3')
    assert.deepEqual(stored.options, { mode: tier, aspect_ratio: '9:16', duration_seconds: '15' })
    assert.equal(stored.references[0].slot, '@Image1')
    assert.equal(stored.references[1].role, profile.role)
    assert.equal(
      stored.references[0].hash,
      createHash('sha256')
        .update(Buffer.from(png.split(',')[1], 'base64'))
        .digest('hex'),
    )
    assert.doesNotMatch(JSON.stringify(stored), /data:image|https:|synthetic|sig=/)
    // Simulate the polling interval using a clock stub just for this request.
    const now = Date.now
    try {
      Date.now = () => now() + 5000
      const complete = await host.api('jobs/' + draft.id)
      assert.deepEqual(complete.h3, stored)
      assert.equal(complete.status, 'complete')
    } finally {
      Date.now = now
    }
    host.close()
    host = await start()
    assert.deepEqual(await host.api('jobs/' + draft.id + '/h3'), stored)
    const extension = { ...task(), h3Continuation: video }
    await host.api('generate', extension, 409)
    assert.equal(sent.length, 2)
    await host.api('settings', { enabled: true, creditLimit: 253 })
    const done = await host.api('generate', extension)
    assert.equal(done.status, 'complete')
    assert.equal(done.h3.continuation.length, 64)
    assert.equal(sent.at(-1)?.cap, 132)
    const state = await host.api('settings')
    assert.equal(state.spent, 241)
    assert.equal(state.reserved, 0)
    assert.doesNotMatch(
      JSON.stringify(db.prepare('SELECT * FROM imgn_videos').all()),
      /https:|data:image|synthetic/,
    )
    await host.api('gallery/' + draft.id + '/delete', {})
    await host.api('jobs/' + draft.id + '/h3', undefined, 404)
    host.close()
    process.env.IMGN_API_SECRET = randomUUID()
    host = await start()
    await host.api('settings', { enabled: true, creditLimit: null })
    await host.api('generate', { ...task(), h3Continuation: video }, 400)
    assert.equal(sent.length, 3)
  } finally {
    host.close()
  }
})
