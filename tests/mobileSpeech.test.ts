import test from 'node:test'
import assert from 'node:assert/strict'
import { recordingActivity } from '../src/nativeMic'
import { voiceInput } from '../server/localSpeech'
import { pcm16, micError, captureSpeech } from '../src/pcMicrophone'

test('phone input resamples to bounded mono 16 kHz and rejects oversized or malformed audio', () => {
  for (const sr of [44100, 48000]) {
    const audio = new Float32Array(sr).fill(0.5)
    const pcm = pcm16(audio, sr)
    assert.equal(voiceInput.safeParse({ pcm }).success, true)
    assert.equal(Buffer.from(pcm, 'base64').length, 32000)
    assert.equal(Buffer.from(pcm, 'base64').readInt16LE(0), 16384)
    assert.equal(voiceInput.safeParse({ pcm, path: 'input.wav' }).success, false)
    assert.equal(voiceInput.safeParse({ pcm: pcm.slice(0, -2) + '--' }).success, false)
  }
  assert.equal(voiceInput.safeParse({ pcm: Buffer.alloc(1280000).toString('base64') }).success, true)
  assert.equal(voiceInput.safeParse({ pcm: Buffer.alloc(1280002).toString('base64') }).success, false)
  assert.match(micError('NotAllowedError'), /Allow the microphone/)
})

test('closing while permission is pending releases the late mic without submitting', async (t) => {
  let grant!: (stream: MediaStream) => void
  const permission = new Promise<MediaStream>((resolve) => {
    grant = resolve
  })
  const old = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const media = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  const restore = (target: object, key: string, d?: PropertyDescriptor) =>
    d ? Object.defineProperty(target, key, d) : Reflect.deleteProperty(target, key)
  t.after(() => {
    restore(globalThis, 'window', old)
    restore(navigator, 'mediaDevices', media)
  })
  Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true })
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: () => permission },
    configurable: true,
  })
  let stopped = 0
  const call = captureSpeech({ resume: async () => {} } as unknown as AudioContext, {
    listening: assert.fail,
    level: () => assert.fail(),
    finishing: assert.fail,
    result: assert.fail,
    fail: assert.fail,
  })
  call.release()
  grant({
    getTracks: () => [
      {
        stop() {
          stopped++
        },
      },
    ],
  } as unknown as MediaStream)
  await permission
  assert.equal(stopped, 1)
})

test('recorder detects a real pause and ignores silence and brief transients', () => {
  const pcm = new Float32Array(32000)
  assert.equal(recordingActivity(pcm).speech, false)
  pcm.fill(0.25, 0, 1600)
  assert.equal(recordingActivity(pcm).speech, false)
  pcm.fill(0.25, 0, 6400)
  assert.equal(recordingActivity(pcm).complete, true)
  pcm.fill(0.25, 24000)
  assert.equal(recordingActivity(pcm).complete, false)
})

for (const input of ['interrupted', 'zero-filled'])
  test(
    'phone input recovers from ' + input + ' Web Audio and submits mono PCM once',
    { timeout: 5500 },
    async (t) => {
      const install = (target: object, key: string, value: unknown) => {
        const previous = Object.getOwnPropertyDescriptor(target, key)
        Object.defineProperty(target, key, { value, configurable: true })
        t.after(() => {
          if (previous) Object.defineProperty(target, key, previous)
          else Reflect.deleteProperty(target, key)
        })
      }
      let stopped = 0,
        sent = 0,
        recovered = 0
      const track = { stop: () => stopped++, onended: null }
      const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
      install(globalThis, 'window', globalThis)
      install(navigator, 'mediaDevices', { getUserMedia: async () => stream })
      install(
        globalThis,
        'MediaRecorder',
        class {
          ondataavailable!: (e: { data: Blob }) => void
          onstop!: () => void
          state = 'inactive'
          start() {
            this.state = 'recording'
            this.ondataavailable({ data: new Blob(['encoded']) })
          }
          stop() {
            this.state = 'inactive'
            queueMicrotask(() => this.onstop())
          }
        },
      )
      install(
        globalThis,
        'OfflineAudioContext',
        class {
          async decodeAudioData() {
            return {
              sampleRate: 16000,
              numberOfChannels: 1,
              getChannelData: () => new Float32Array(32000).fill(0.2, 0, 6400),
            }
          }
        },
      )
      install(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        sent++
        assert.equal(url, '/api/voice/transcribe')
        const body = voiceInput.parse(JSON.parse(String(init.body)))
        assert.equal(Buffer.from(body.pcm, 'base64').length, 64000)
        return Response.json({ text: 'Hello' })
      })
      const pipe = {
        connect() {},
        disconnect() {},
        onaudioprocess: null as null | ((e: unknown) => void),
      }
      const context = {
        state: input === 'interrupted' ? 'interrupted' : 'running',
        sampleRate: 16000,
        resume: async () => {},
        createScriptProcessor() {
          return pipe
        },
        createMediaStreamSource() {
          if (input === 'interrupted') throw Error('Audio context interrupted')
          return { connect() {}, disconnect() {} }
        },
      } as unknown as AudioContext
      const text = await new Promise<string>((resolve, reject) => {
        const capture = captureSpeech(context, {
          listening() {
            if (input === 'zero-filled') {
              const frame = () =>
                pipe.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(2048) } })
              const timer = setInterval(frame, 80)
              t.after(() => clearInterval(timer))
            }
          },
          manual() {
            recovered++
          },
          level() {},
          finishing() {
            capture.stop()
          },
          result: resolve,
          fail: (reason) => reject(Error(reason)),
        })
        t.after(capture.release)
      })
      assert.equal(text, 'Hello')
      assert.equal(recovered, 1)
      assert.equal(stopped, 1)
      assert.equal(sent, 1)
    },
  )

test('a transient mic interruption retries once, never after denial, pause or a second failure', async (t) => {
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
  const errors: string[] = []
  let attempts = 0,
    stopped = 0
  const create = (mode: string) => {
    attempts = 0
    const media = {
      getUserMedia: async () => {
        attempts++
        if (
          mode === 'NotAllowedError' ||
          mode === 'AbortError' ||
          (mode === 'NotReadableError' && attempts === 1)
        )
          throw new DOMException('Interrupted', mode)
        const track = {
          readyState: mode === 'ended' && attempts === 1 ? 'ended' : 'live',
          stop: () => stopped++,
        }
        return { getAudioTracks: () => [track], getTracks: () => [track] }
      },
    }
    Object.defineProperty(navigator, 'mediaDevices', { value: media, configurable: true })
    let listening = 0
    const context = {
      state: 'running',
      resume: async () => {},
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
      createScriptProcessor: () => ({ connect() {}, disconnect() {} }),
    } as unknown as AudioContext
    const capture = captureSpeech(context, {
      listening: () => listening++,
      level: () => assert.fail(),
      result: assert.fail,
      finishing: assert.fail,
      fail: (message) => errors.push(message),
    })
    t.after(capture.release)
    return { release: capture.release, listening: () => listening }
  }
  install(navigator, 'mediaDevices', {})
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  for (const mode of ['NotReadableError', 'ended']) {
    const call = create(mode)
    await wait(550)
    assert.equal(attempts, 2)
    assert.equal(call.listening(), 1)
    call.release()
  }
  assert.equal(stopped, 3)
  assert.deepEqual(errors, [])
  const denied = create('NotAllowedError')
  await wait(20)
  assert.equal(attempts, 1)
  assert.match(errors.pop()!, /Allow the microphone/)
  denied.release()
  const paused = create('AbortError')
  await wait(20)
  paused.release()
  await wait(550)
  assert.equal(attempts, 1)
  assert.deepEqual(errors, [])
  const failed = create('AbortError')
  await wait(550)
  assert.equal(attempts, 2)
  assert.match(errors.pop()!, /other call/)
  failed.release()
})
