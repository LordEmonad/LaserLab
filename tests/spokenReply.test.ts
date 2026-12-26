import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import { mountSpeech } from '../server/localSpeech'
import { ReplyAudio } from '../src/replyAudio'
import { neuralVoiceAvailable } from '../server/neuralVoice'
import { outputInput, phraseInput, speakOnPC } from '../server/spokenReply'

test('spoken replies take a single bounded plain phrase and stop before starting a cancelled request', () => {
  for (const data of [
    { text: '' },
    { text: ' '.repeat(16) },
    { text: 'x'.repeat(241) },
    { text: 'hello', path: 'out.wav' },
    { text: 'ok', voice: 'other' },
    { text: 'a\0b' },
  ]) {
    assert.equal(phraseInput.safeParse(data).success, false)
  }
  assert.deepEqual(phraseInput.parse({ text: '  Good evening.  ' }), { text: 'Good evening.' })
  for (const voice of ['af_heart', 'am_michael', 'bf_emma'])
    assert.equal(outputInput.safeParse({ text: 'Hello', voice }).success, true)
  for (const voice of ['other', '../af_heart', '', null])
    assert.equal(outputInput.safeParse({ text: 'Hello', voice }).success, false)
  assert.equal(outputInput.safeParse({ text: 'Hello', voice: 'af_heart', path: 'file' }).success, false)
  const stop = new AbortController()
  stop.abort()
  assert.throws(() => speakOnPC({ text: 'cancelled' }, stop.signal), { name: 'AbortError' })
})

test('warming a selected PC voice accepts no text or audio and reserves no speech slot', async (t) => {
  const app = express()
  app.use(express.json())
  mountSpeech(app)
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const post = (path: string, body: object) =>
    fetch('http://127.0.0.1:' + address.port + '/api/voice/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  for (const body of [
    {},
    { neural: false },
    { neural: true, text: 'no' },
    { transcription: true, pcm: 'no' },
  ])
    assert.equal((await post('warm', body)).status, 400)
  for (let i = 0; i < 2; i++)
    assert.equal((await post('warm', { neural: true })).status, neuralVoiceAvailable ? 202 : 503)
  if (neuralVoiceAvailable) {
    const first = await post('speak', { voice: 'af_heart', text: 'Test one.' })
    assert.equal(first.status, 200)
    assert.match(first.headers.get('cache-control')!, /no-store/)
    assert.equal(Buffer.from(await first.arrayBuffer()).toString('ascii', 0, 4), 'RIFF')
  }
})

test('Web Audio resumes a suspended phrase once and cancelling drops the queued sentence', async (t) => {
  const install = (target: object, key: string, value: unknown) => {
    const old = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(target, key, old)
      else Reflect.deleteProperty(target, key)
    })
  }
  install(globalThis, 'window', globalThis)
  install(globalThis, 'document', { hidden: false })
  const route = { type: 'auto' }
  install(navigator, 'audioSession', route)
  install(
    globalThis,
    'Audio',
    class {
      pause() {}
      hasAttribute() {
        return false
      }
    },
  )
  const requests: AbortSignal[] = []
  install(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(init.signal!)
    return new Response(new Uint8Array(512), { headers: { 'Content-Type': 'audio/wav' } })
  })
  let resumes = 0,
    sources = 0
  let started!: () => void
  const ready = new Promise<void>((resolve) => (started = resolve))
  const context = Object.assign(new EventTarget(), {
    state: 'running',
    currentTime: 0,
    resume: async () => {
      resumes++
    },
    decodeAudioData: async () => ({}),
    createBufferSource: () => ({
      start() {
        sources++
        started()
      },
      stop() {},
      connect() {},
      disconnect() {},
    }),
  })
  const player = new ReplyAudio(true)
  t.after(() => player.stop())
  const playback = player.play('First.', () => {}, 'bf_emma', context as unknown as AudioContext)
  await ready
  assert.equal(route.type, 'playback')
  context.state = 'interrupted'
  context.dispatchEvent(new Event('statechange'))
  context.dispatchEvent(new Event('statechange'))
  assert.equal(resumes, 1)
  player.prepare('Second.', 'bf_emma')
  player.prepare('Second.', 'bf_emma')
  assert.equal(requests.length, 2)
  player.prepare('Changed.', 'bf_emma')
  assert.equal(requests.length, 3)
  assert(requests[1].aborted)
  assert(!requests[2].aborted)
  player.stop()
  await assert.rejects(playback, { name: 'AbortError' })
  assert.equal(route.type, 'auto')
  assert(requests.every((signal) => signal.aborted))
  assert.equal(sources, 1)
})
