import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { insertTranscript, nextPhrase, spokenText, speechChunk, transcript } from '../src/voice'

test('voice · merge alternatives, replace selections and skip incomplete code', () => {
  assert.equal(
    transcript([
      { isFinal: true, 0: { transcript: ' Hello ' } },
      { isFinal: false, 0: { transcript: ' , world' } },
    ]),
    'Hello, world',
  )
  assert.deepEqual(insertTranscript('Fix the color.', [8, 13], 'size'), {
    value: 'Fix the size.',
    cursor: 12,
  })
  assert.deepEqual(insertTranscript('ab', [1, 1], ' middle '), { value: 'a middle b', cursor: 8 })
  assert.deepEqual(insertTranscript('Fix the color.', [8, 13], 'size.'), {
    value: 'Fix the size.',
    cursor: 12,
  })
  assert.equal(insertTranscript('When?', [0, 4], 'How soon?').value, 'How soon?')
  assert.equal(insertTranscript('Hello.', [5, 5], '.').value, 'Hello.')
  assert.equal(insertTranscript('', [0, 0], 'A complete sentence.').value, 'A complete sentence.')
  assert.equal(spokenText('**Hi** [there](https://example.com). ~~~js\nsay("secret")'), 'Hi there.')
  assert.equal(speechChunk('Wait for the full sentence', false), 0)
  assert.equal(speechChunk('~~~js\nHidden content.', false), 0)
  assert.equal(speechChunk('Hello. More', false), 6)
  const text = 'Hello. ~~~js\nprivateData();\n~~~ **Welcome** back. Last sentence'
  const next = nextPhrase(text, 6, false)!
  assert.equal(next.text, 'Welcome back.')
  assert.equal(nextPhrase(text, next.offset, false), undefined)
  assert.equal(nextPhrase(text, next.offset, true)?.text, 'Last sentence')
  assert.equal(nextPhrase('Hello. ~~~js\nprivateData();', 6, false), undefined)
})

type SpeechLog = {
  languages: string[]
  stopped: number
  aborted: number
  cancelled: number
  read: { text: string; lang: string; name: string }[]
}
type EventData = {
  op: 'interim' | 'final' | 'end' | 'denied' | 'network' | 'complete' | 'silent' | 'hide' | 'show'
  text?: string
}
type FakeWindow = Window & { voiceTest: { log: SpeechLog; emit: (event: EventData) => void } }

// Synthetic callbacks only. Install before any app scripts and override both
// recognition constructors so no real capture or playback can occur.
function installFakeDevice() {
  const log: SpeechLog = { languages: [], stopped: 0, aborted: 0, cancelled: 0, read: [] }
  let mic: Recognizer, utterance: Reading
  class Recognizer {
    lang = ''
    onstart!: () => void
    onend!: () => void
    onerror!: (e: { error: string }) => void
    onresult!: (e: unknown) => void
    start() {
      mic = this
      log.languages.push(this.lang)
      queueMicrotask(() => this.onstart())
    }
    stop() {
      log.stopped++
      queueMicrotask(() => this.onend())
    }
    abort() {
      log.aborted++
    }
  }
  class Reading {
    lang = ''
    voice?: { name: string }
    text: string
    onend!: (event?: { elapsedTime: number }) => void
    constructor(text: string) {
      this.text = text
    }
  }
  const synth = {
    getVoices: () => [
      { voiceURI: 'fake-fr', name: 'Test française', lang: 'fr-FR', localService: true },
      { voiceURI: 'fake-en', name: 'Test voice', lang: 'en-US', localService: true },
    ],
    speak(r: Reading) {
      utterance = r
      log.read.push({ text: r.text, lang: r.lang, name: r.voice?.name || '' })
    },
    cancel() {
      log.cancelled++
    },
  }
  Object.defineProperties(window, {
    SpeechRecognition: { value: Recognizer },
    webkitSpeechRecognition: { value: Recognizer },
    speechSynthesis: { value: synth },
    SpeechSynthesisUtterance: { value: Reading },
    voiceTest: {
      value: {
        log,
        emit: ({ op, text }: EventData) => {
          if (op === 'hide' || op === 'show') {
            Object.defineProperty(document, 'hidden', { value: op === 'hide', configurable: true })
            document.dispatchEvent(new Event('visibilitychange'))
          } else if (op === 'denied') mic.onerror({ error: 'not-allowed' })
          else if (op === 'network') mic.onerror({ error: 'network' })
          else if (op === 'complete') utterance.onend()
          else if (op === 'silent') utterance.onend({ elapsedTime: 0 })
          else if (op === 'end') mic.onend()
          else mic.onresult({ results: [{ 0: { transcript: text }, isFinal: op === 'final' }] })
        },
      },
    },
  })
}

test(
  'voice · review dictation, talk across turns, interrupt and release on hide',
  {
    timeout: 85000,
    skip: !existsSync('dist/index.html'),
  },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'synthetic-voice-session'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : undefined,
      args: ['--mute-audio'],
    })
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      permissions: [],
      reducedMotion: 'reduce',
      locale: 'en-US',
    })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) =>
      route
        .request()
        .url()
        .startsWith(origin + '/')
        ? route.continue()
        : route.abort(),
    )
    // tsx wraps source class names with a helper outside this serialized function.
    await page.addInitScript({
      content: '(()=>{const __name = value => value; (' + installFakeDevice.toString() + ')()})()',
    })
    const calls: string[] = []
    const ferryBrief =
      'A cobalt blue ferry crosses a still harbor under silver dawn light. Wide frame, gentle ripples, low mist, crisp reflections, and a single amber deck light.'
    const real = global.fetch
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const body = JSON.parse(String(init?.body))
      assert.equal(body.stream, true)
      const n = calls.push(JSON.stringify(body.messages))
      const text = [
        '**Four** taps.\n~~~js\nhidden();\n~~~',
        'The ship docked.',
        'A sentence still streaming.',
        '~~~js\ncodeOnly();\n~~~',
        'Partial response without a final event',
        'Waiting for the next chunk',
        'A last reply.',
        'Welcome back. ~~~js\nprivateData();\n~~~ This is the next sentence.',
        JSON.stringify({ kind: 'image', brief: ferryBrief }),
      ][n - 1]
      assert(text)
      const packet = (v: unknown) => 'data: ' + JSON.stringify(v) + '\n\n'
      return new Response(
        new ReadableStream({
          start(c) {
            const push = (s: string) => c.enqueue(new TextEncoder().encode(s))
            push(
              packet({
                choices: [{ delta: { content: text }, finish_reason: [3, 5, 6].includes(n) ? null : 'stop' }],
              }),
            )
            if (n === 3 || n === 6) return
            if (n === 5) {
              c.close()
              return
            }
            push(
              packet({ choices: [], usage: { prompt_tokens: 180, completion_tokens: 50 } }) +
                'data: [DONE]\n\n',
            )
            c.close()
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
    page.setDefaultTimeout(6000)
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const input = page.getByRole('textbox', { name: 'Message', exact: true })
    const review = page.getByRole('textbox', { name: 'Voice transcript' })
    const state = (phase: string) => page.locator('.voicePanel.' + phase).waitFor()
    const emit = (op: EventData['op'], text?: string) =>
      page.evaluate((data) => (window as unknown as FakeWindow).voiceTest.emit(data), { op, text })
    const log = () => page.evaluate(() => (window as unknown as FakeWindow).voiceTest.log)
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({ path: '.data/qa/voice-' + name + '.png', animations: 'disabled' })
    }
    try {
      await page.goto(origin + '/lab#access=' + pass())
      await input.waitFor()
      // The phone proxy and worker each enforce a HEAD allowlist. Check the
      // real worker against the built audio, including WebKit's byte probe.
      const assets = readdirSync('dist/assets')
      const bundled = new Set<string>()
      for (const voice of ['af_heart', 'am_michael', 'bf_emma']) {
        if (!existsSync(new URL('../src/voiceSamples/' + voice + '.mp3', import.meta.url))) continue
        bundled.add(voice)
        const file = assets.find((f) => f.startsWith(voice + '-') && f.endsWith('.mp3'))
        assert(file)
        const probe = await page.request.head(origin + '/assets/' + file, {
          headers: { Range: 'bytes=0-1' },
        })
        assert.equal(probe.status(), 206)
        assert.equal(probe.headers()['content-type'], 'audio/mpeg')
        assert.match(probe.headers()['content-range'], /^bytes 0-1\/\d+$/)
      }
      assert.equal((await page.request.head(origin + '/assets/unknown-12345678.mp3')).status(), 403)
      assert.deepEqual(errors, [])
      assert.equal((await log()).languages.length, 0)
      await btn('Voice').click()
      await btn('Live').click()
      await page.getByText(/check your budget to talk live/i).waitFor()
      assert.equal(await btn('Start with device voice').count(), 0)
      await btn('Close').click()
      store.configure({ ...store.settings(), budget: 2 })
      await page.locator('.setupHint').waitFor({ state: 'hidden' })
      await input.fill('Fix the color.')
      await input.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(8, 13))
      await page.keyboard.press('Alt+v')
      await btn('Live').click()
      await page.getByText(/Send or clear this draft/).waitFor()
      await btn('Dictate').click()
      await page.getByLabel('Speech language').selectOption('fr-FR')
      await btn('Start dictation').click()
      await state('listening')
      await emit('interim', 'typo')
      assert.equal(await review.inputValue(), 'typo')
      assert.equal(await review.isEditable(), false)
      await emit('final', 'size')
      await btn('Finish dictation').click()
      await state('review')
      assert.equal((await log()).languages[0], 'fr-FR')
      assert.equal(await review.inputValue(), 'size')
      await review.fill('spacing')
      await emit('hide')
      await emit('show')
      await state('review')
      assert.equal(await review.inputValue(), 'spacing')
      await shot('dictation')
      await btn('Use text').click()
      await input.waitFor()
      assert.equal(await input.inputValue(), 'Fix the spacing.')
      await page.waitForFunction(
        () => document.querySelector<HTMLTextAreaElement>('[aria-label="Message"]')?.selectionStart === 15,
      )
      await btn('Voice').click()
      await btn('Start dictation').click()
      await state('listening')
      await emit('denied')
      await page.getByText(/Allow microphone/).waitFor()
      await btn('Start dictation').click()
      await state('listening')
      await emit('interim', 'do not submit')
      await page.keyboard.press('Escape')
      await input.waitFor()
      await emit('final', 'late result')
      await emit('end')
      assert.equal(await input.inputValue(), 'Fix the spacing.')
      assert.equal(calls.length, 0)
      assert.equal(store.chatList().length, 0)
      await input.clear()
      await btn('Voice').click()
      await btn('Live').click()
      await page.getByLabel('Device voice').selectOption('fake-en')
      assert.match(await page.getByLabel('Device voice').locator('option:checked').innerText(), /^Local/)
      const screen = page.viewportSize()!
      for (const [width, height] of [
        [568, 320],
        [844, 390],
        [320, 568],
        [390, 844],
      ]) {
        await page.setViewportSize({ width, height })
        await page.evaluate(
          () => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))),
        )
        const box = await btn('Start with device voice').boundingBox()
        assert(
          box &&
            box.y >= 0 &&
            box.y + box.height <= height + 1 &&
            box.x >= 0 &&
            box.x + box.width <= width + 1,
        )
      }
      await page.setViewportSize(screen)
      await shot('ready')
      await btn('Start with device voice').click()
      await state('listening')
      await emit('interim', 'do not send interim')
      await emit('end')
      await state('review')
      assert.equal(calls.length, 0)
      await btn('Discard').click()
      await btn('Start with device voice').click()
      await state('listening')
      await emit('final', 'How many taps?')
      await emit('end')
      await emit('end')
      await state('speaking')
      await shot('speaking')
      assert.deepEqual((await log()).read, [{ text: 'Four taps.', name: 'Test voice', lang: 'en-US' }])
      await emit('complete')
      await state('listening')
      await emit('final', 'What happened next?')
      const finishTap = await btn('Finish turn').elementHandle()
      await btn('Finish turn').click()
      await state('speaking')
      // The node touched to finish a recording must never become Interrupt.
      assert.equal(await finishTap!.evaluate((el) => el.isConnected), false)
      assert.equal(calls.length, 2)
      assert((await log()).stopped >= 2)
      assert.equal((await log()).read[1].text, 'The ship docked.')
      assert(calls[1].includes('How many taps?') && calls[1].includes('What happened next?'))
      await emit('complete')
      await state('listening')
      await emit('final', 'One more detail.')
      await emit('end')
      await state('speaking')
      const stop = page.waitForResponse((r) => r.url().endsWith('/stop'))
      await btn('Interrupt').click()
      assert((await stop).ok())
      await emit('complete')
      await state('listening')
      assert.equal((await log()).cancelled, 1)
      const before = (await log()).aborted
      await emit('hide')
      await state('paused')
      assert.equal((await log()).aborted, before + 1)
      await emit('final', 'Background transcript')
      await emit('end')
      await emit('show')
      await page.getByText(/Voice paused while LaserLab/).waitFor()
      assert.equal(calls.length, 3)
      await btn('Resume live voice').click()
      await state('listening')
      await emit('final', 'Show code only.')
      await emit('end')
      await state('paused')
      await page.getByText(/Code blocks are skipped/).waitFor()
      assert.equal((await log()).read.length, 3)
      // A truncated, unbilled answer must pause and leave the microphone closed.
      await btn('Resume live voice').click()
      await state('listening')
      await emit('final', 'Simulate a lost connection.')
      await btn('Finish turn').click()
      await state('paused')
      await page
        .locator('.voicePanel')
        .getByText(/disconnected before completion|final token usage/i)
        .waitFor()
      assert.equal((await log()).read.length, 3)
      // Interrupt during the gap before the first complete sentence.
      await btn('Resume live voice').click()
      await state('listening')
      await emit('final', 'Pause before completing your first sentence.')
      await btn('Finish turn').click()
      await state('waiting')
      await page.locator('.voiceCaption').filter({ hasText: 'Waiting for the next chunk' }).waitFor()
      const stopEarly = page.waitForResponse((r) => r.url().endsWith('/stop'))
      await btn('Interrupt').click()
      assert((await stopEarly).ok())
      await state('listening')
      assert.equal((await log()).cancelled, 1)
      await emit('final', 'A final sentence.')
      await btn('Finish turn').click()
      await state('speaking')
      await emit('hide')
      await state('paused')
      assert.equal((await log()).cancelled, 2)
      await emit('show')
      await emit('complete')
      await state('paused')
      const beforeClose = (await log()).aborted
      await btn('Resume live voice').click()
      await state('listening')
      await btn('End live voice').click()
      await page.locator('.voicePanel').waitFor({ state: 'detached' })
      await emit('end')
      assert.equal((await log()).aborted, beforeClose + 1)
      assert.equal(calls.length, 7)
      assert.equal(store.chatList().length, 1)
      // Partial recognition is never an instruction. A final request should
      // pass through the same tool selection and approval UI as typed chat.
      const request = 'Make an image of a blue ferry locally.'
      await btn('Voice').click()
      await btn('Live').click()
      await btn('Start with device voice').click()
      await state('listening')
      await emit('interim', request)
      await emit('end')
      await state('review')
      assert.equal(await review.inputValue(), request)
      await btn('Discard').click()
      assert.equal(await input.inputValue(), '')
      await btn('Start with device voice').click()
      await state('listening')
      await emit('interim', request)
      await emit('end')
      await state('review')
      await review.fill('Make an image of a teal ferry locally.')
      await btn('Use text').click()
      assert.equal(await input.inputValue(), 'Make an image of a teal ferry locally.')
      assert.equal(calls.length, 7)
      await input.clear()
      const command = async (text: string) => {
        await btn('Voice').click()
        await btn('Live').click()
        await btn('Start with device voice').click()
        await state('listening')
        await emit('final', text)
        await emit('end')
        await page.locator('.voicePanel').waitFor({ state: 'detached' })
      }
      await command('Hey, open tools.')
      await page.getByRole('dialog', { name: 'Tools', exact: true }).waitFor()
      await shot('tools')
      await btn('Close').click()
      assert.equal(await input.inputValue(), '')
      assert.equal(calls.length, 7)
      await command('Make an image of a red ferry locally. Keep it private.')
      const localReview = page.getByRole('dialog', { name: 'Review local generation', exact: true })
      await localReview.waitFor()
      assert.equal(calls.length, 7)
      await shot('private')
      await page.keyboard.press('Escape')
      await input.clear()
      // Simulate a phone on a slow link. The user must see the correct
      // recognizer before tapping Start. Browser failures offer a manual retry.
      await page.evaluate(() => Object.defineProperty(navigator, 'maxTouchPoints', { value: 1 }))
      let statusReady!: () => void
      const waiting = new Promise<void>((resolve) => (statusReady = resolve))
      await page.route(origin + '/api/voice/status', async (route) => {
        await waiting
        await route.fulfill({ json: { english: true } })
      })
      await btn('Voice').click()
      await page.getByText(/Checking PC transcription/).waitFor()
      assert.equal(await btn('Start dictation').count(), 0)
      statusReady()
      const source = page.getByLabel('Speech input')
      assert.equal(await source.inputValue(), 'pc')
      const count = (await log()).languages.length
      await source.selectOption('browser')
      await btn('Start dictation').click()
      await state('listening')
      await emit('network')
      await page.getByText(/Browser speech failed/).waitFor()
      assert.equal(await source.inputValue(), 'pc')
      assert.equal((await log()).languages.length, count + 1)
      await state('ready')
      await btn('Close').click()
      // A touch browser may expose speechSynthesis but never start an
      // utterance. Test the local audio path and the no-start fallback.
      await page.unroute(origin + '/api/voice/status')
      await page.route(origin + '/api/voice/status', (r) =>
        r.fulfill({ json: { english: true, playback: true } }),
      )
      // Keep playback visible long enough to exercise Stop test even when
      // the introduction comes from the local synthesis endpoint.
      const audio = Buffer.alloc(44 + 48000)
      audio.write('RIFF')
      audio.writeUInt32LE(audio.length - 8, 4)
      audio.write('WAVEfmt ', 8)
      audio.writeUInt32LE(16, 16)
      audio.writeUInt16LE(1, 20)
      audio.writeUInt16LE(1, 22)
      audio.writeUInt32LE(16000, 24)
      audio.writeUInt32LE(32000, 28)
      audio.writeUInt16LE(2, 32)
      audio.writeUInt16LE(16, 34)
      audio.write('data', 36)
      audio.writeUInt32LE(audio.length - 44, 40)
      let clips = 0
      await page.route(origin + '/api/voice/speak', async (r) => {
        assert.deepEqual(Object.keys(r.request().postDataJSON()), ['text'])
        clips++
        await r.fulfill({ contentType: 'audio/wav', body: audio })
      })
      await btn('Voice').click()
      await btn('Live').click()
      await btn('Start live voice').waitFor()
      const output = page.getByLabel('Device voice')
      assert.equal(await output.inputValue(), 'pc')
      const started = (await log()).languages.length
      await btn('Test speaker').click()
      await btn('Test speaker').waitFor()
      assert.equal(clips, 1)
      await output.selectOption('fake-en')
      await btn('Test speaker').click()
      await btn('Test speaker').waitFor({ timeout: 12000 })
      assert.equal(await output.inputValue(), 'pc')
      assert.equal(clips, 2)
      await output.selectOption('fake-en')
      await btn('Test speaker').click()
      await emit('silent')
      await btn('Test speaker').waitFor()
      assert.equal(await output.inputValue(), 'pc')
      assert.equal(clips, 3)
      assert.equal(calls.length, 7)
      assert.equal((await log()).languages.length, started)
      await btn('Close').click()
      await page.unroute(origin + '/api/voice/status')
      await page.unroute(origin + '/api/voice/speak')
      await page.route(origin + '/api/voice/status', (r) =>
        r.fulfill({ json: { english: true, playback: true, neural: true } }),
      )
      const heard: string[] = []
      const phrases: string[] = []
      const introductions: string[] = []
      await page.route(origin + '/api/voice/speak', async (r) => {
        const { voice, text } = r.request().postDataJSON()
        if (text === 'Hey, it’s Laser Lab. What would you like to work on today?') introductions.push(voice)
        else {
          heard.push(voice)
          phrases.push(text)
        }
        await r.fulfill({ contentType: 'audio/wav', body: audio })
      })
      await btn('Voice').click()
      await btn('Live').click()
      await btn('Start live voice').waitFor()
      assert.equal(await output.inputValue(), 'af_heart')
      for (const [choice, name] of [
        ['af_heart', 'Heart'],
        ['am_michael', 'Michael'],
        ['bf_emma', 'Emma'],
      ]) {
        await output.selectOption(choice)
        await btn('Test speaker').click()
        await page.getByText('Playing ' + name, { exact: true }).waitFor()
        await btn('Test speaker').waitFor()
        if (name === 'Michael') {
          await btn('No sound? Try alternate player').click()
          await page.getByText('Playing Michael', { exact: true }).waitFor()
          await btn('Stop test').click()
          const original = await page.evaluateHandle(() => HTMLMediaElement.prototype.play)
          await page.evaluate(() => {
            HTMLMediaElement.prototype.play = () => new Promise<void>(() => {})
          })
          await btn('Try standard player').click()
          await page.getByText('Starting Michael…', { exact: true }).waitFor()
          await page.getByText('Playing Michael', { exact: true }).waitFor({ timeout: 9000 })
          await btn('Stop test').click()
          await page.evaluate((play) => {
            HTMLMediaElement.prototype.play = play
          }, original)
        }
      }
      // A preview starts straight from the optional audio file when present.
      // Each missing preview uses one local render of the same fixed greeting.
      assert.deepEqual(
        introductions,
        ['af_heart', 'am_michael', 'am_michael', 'am_michael', 'bf_emma'].filter((v) => !bundled.has(v)),
      )
      assert.deepEqual(heard, [])
      await btn('Close').click()
      await btn('Voice').click()
      await btn('Live').click()
      await btn('Start live voice').waitFor()
      assert.equal(await output.inputValue(), 'bf_emma')
      await btn('Test speaker').click()
      await page.getByText('Playing Emma', { exact: true }).waitFor()
      await btn('Stop test').click()
      await btn('No sound? Try alternate player').click()
      await page.getByText('Playing Emma', { exact: true }).waitFor()
      await btn('Stop test').click()
      await page.reload()
      await input.waitFor()
      await btn('Voice').click()
      await btn('Live').click()
      await btn('Try standard player').waitFor()
      assert.equal(await output.inputValue(), 'bf_emma')
      await shot('persisted')
      const nativePlay = await page.evaluateHandle(() => HTMLMediaElement.prototype.play)
      await page.evaluate(() => {
        HTMLMediaElement.prototype.play = () => {
          document.body.dataset.standard = 'called'
          return Promise.reject(new DOMException('Blocked', 'NotAllowedError'))
        }
      })
      await btn('Test speaker').click()
      await page.getByText('Playing Emma', { exact: true }).waitFor()
      await btn('Stop test').click()
      assert.equal(await page.locator('body').getAttribute('data-standard'), null)
      // A new Live turn with browser recognition must still arm Web Audio
      // from the tap even though the recorder does not need a context.
      await source.selectOption('browser')
      await page.evaluate(() => {
        const start = AudioBufferSourceNode.prototype.start
        AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
          document.body.dataset.phrasePlaying = 'yes'
          this.addEventListener('ended', () => delete document.body.dataset.phrasePlaying)
          return start.apply(this, args)
        }
      })
      await btn('Start live voice').click()
      await state('listening')
      const lookahead = page.waitForRequest(
        (r) => r.url().endsWith('/voice/speak') && r.postDataJSON().text === 'This is the next sentence.',
      )
      await emit('final', 'Say welcome back.')
      await emit('end')
      await state('speaking')
      // The second phrase is synthesized before the first has finished.
      await lookahead
      assert.equal(await page.locator('body').getAttribute('data-phrase-playing'), 'yes')
      await state('listening')
      assert.deepEqual(heard, ['bf_emma', 'bf_emma'])
      assert.deepEqual(phrases, ['Welcome back.', 'This is the next sentence.'])
      assert.equal(await page.locator('body').getAttribute('data-standard'), null)
      const activeMic = (await log()).aborted
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
      await state('paused')
      assert.equal((await log()).aborted, activeMic + 1)
      await shot('paused')
      await btn('Live').click()
      // Web Audio decoding may be unavailable after an interruption. Retry
      // the same sample once through the standard player without changing
      // the user's preference.
      const decode = await page.evaluateHandle(() => AudioContext.prototype.decodeAudioData)
      await page.evaluate((play) => {
        HTMLMediaElement.prototype.play = function () {
          document.body.dataset.standard = 'called'
          return play.call(this)
        }
        AudioContext.prototype.decodeAudioData = () => Promise.reject(new Error('Decoder unavailable'))
      }, nativePlay)
      await btn('Test speaker').click()
      await page.getByText('Playing Emma', { exact: true }).waitFor()
      await btn('Stop test').click()
      assert.equal(await page.locator('body').getAttribute('data-standard'), 'called')
      await page.evaluate(
        ([play, decode]) => {
          HTMLMediaElement.prototype.play = play
          AudioContext.prototype.decodeAudioData = decode
        },
        [nativePlay, decode] as const,
      )
      await btn('Try standard player').click()
      await page.getByText('Playing Emma', { exact: true }).waitFor()
      await btn('Stop test').click()
      await btn('Close').click()
      await page.reload()
      await input.waitFor()
      await btn('Voice').click()
      await btn('Live').click()
      await btn('Test speaker').waitFor()
      assert.equal(await btn('Try standard player').count(), 0)
      await btn('Close').click()
      assert.equal(calls.length, 8)
      await page.unroute(origin + '/api/voice/status')
      await page.unroute(origin + '/api/voice/speak')
      await command(request)
      await btn('Review image').waitFor()
      assert.equal(calls.length, 9)
      assert(calls[8].includes(request))
      assert.equal(await input.inputValue(), '')
      await btn('Review image').click()
      await localReview.waitFor()
      assert((await localReview.innerText()).includes('cobalt blue ferry'))
      await shot('planned')
      assert.deepEqual(errors, [])
    } catch (e) {
      await shot('error')
      console.error(errors)
      throw e
    } finally {
      await browser.close()
      server.close()
      store.close()
      global.fetch = real
    }
  },
)
