import { testWorkspace } from './testWorkspace'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium, type Page } from 'playwright'
import type { ChatTurn } from '../chat'
import type { Generate, ImgnSettings } from '../imgn'

const image = 'https://cdn.imgnai.com/fixture.png'
const video = 'https://cdn.imgnai.com/fixture.webm'
const defaults = { image: 'prism', video: 'motion', text: 'scribe' }
const models = {
  images: [
    {
      model_key: 'prism',
      display_name: 'Prism Studio',
      supported_aspect_ratios: ['1:1', '16:9'],
      cost_credits: '4',
      supports_reference_images: true,
    },
  ],
  videos: [
    {
      model_key: 'motion',
      display_name: 'Motion HD',
      supported_aspects: ['16:9'],
      supports_first_frame: true,
      minimum_time_s: 4,
      maximum_time_s: 6,
      modes: { 'hd/720p': { mode_name: 'HD', credit_cost_per_second: '5' } },
    },
  ],
  text: [
    {
      model_key: 'scribe',
      display_name: 'Scribe',
      supported_parameters: ['max_completion_tokens'],
      max_output_tokens: 2048,
      context_length: 32768,
      pricing: { prompt_credits_per_million_tokens: '100', completion_credits_per_million_tokens: '200' },
    },
  ],
}

// A short, silent WebM of the app's own static optics asset. No camera, mic,
// extra binaries, network media or paid service is involved in testing playback.
async function clip(page: Page) {
  const bytes = await page.evaluate(async () => {
    const img = new Image()
    img.src = '/optics.png'
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 320
    const stream = canvas.captureStream(10)
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
    const chunks: Blob[] = []
    recorder.ondataavailable = (e) => chunks.push(e.data)
    const done = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve()
    })
    recorder.start()
    for (let i = 0; i < 4; i++) {
      canvas.getContext('2d')!.drawImage(img, 0, 0, 480, 320)
      await new Promise((resolve) => setTimeout(resolve, 90))
    }
    recorder.stop()
    await done
    stream.getTracks().forEach((track) => track.stop())
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()))
  })
  return Buffer.from(bytes)
}

test(
  'media chat · natural image and video requests, credit cap, private cross-provider context',
  { timeout: 60000, skip: !existsSync('dist/index.html') },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    const errors: string[] = []
    const media: Record<string, unknown>[] = []
    const text: Record<string, unknown>[] = []
    let polls = 0
    const authorization = { key: randomUUID(), secret: randomUUID() }
    const replies = ['**Electric Apex**', 'Midnight Circuit']
    const usage = (credits: number) => ({ imgnai: { credits_charged: String(credits) } })
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const endpoint = String(url).replace(/^https:\/\/kat\.imgnai\.com\/v1\//, '')
      if (endpoint === 'models' && init.method === 'GET') return Response.json(models)
      const auth = new Headers(init.headers).get('authorization')
      if (auth !== 'Bearer ' + authorization.key + ':' + authorization.secret) {
        errors.push('Mock provider received invalid credentials')
        throw new Error('Invalid mock credentials')
      }
      if (endpoint === 'me/balance' && init.method === 'GET') return Response.json({ credits: '120' })
      if (endpoint === 'generation-requests?wait=false' && init.method === 'POST') {
        const { requests } = JSON.parse(String(init.body))
        media.push(...requests)
        if (requests[0].type === 'image')
          return Response.json({ status: 'queued', request_id: 'photo-1', poll_after_seconds: 3 })
        return Response.json({
          status: 'completed',
          usage: usage(20),
          responses: [{ output_assets: [{ url: video }] }],
        })
      }
      if (endpoint === 'generation-requests/photo-1' && init.method === 'GET') {
        polls++
        return Response.json({
          status: 'completed',
          usage: usage(4),
          responses: [{ output_assets: [{ url: image }] }],
        })
      }
      if (endpoint === 'chat/completions?wait=false' && init.method === 'POST') {
        text.push(JSON.parse(String(init.body)))
        return Response.json({
          usage: usage(1),
          choices: [{ message: { content: replies[text.length - 1] } }],
        })
      }
      errors.push('Unexpected provider request')
      throw Error('External requests disabled')
    })
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    const chatId = randomUUID()
    const title = 'Neon Circuit'
    const now = Date.now()
    const prior: ChatTurn = {
      id: randomUUID(),
      prompt: 'Review the private launch brief.',
      answer: 'The launch is scheduled for midnight.',
      attachments: [{ name: 'brief.txt', text: 'Local launch code 45849' }],
      model: 'fortytwo/laser-blue',
      effort: 'medium',
      start: now - 1200,
      end: now,
      status: 'Complete',
      web: false,
      omitted: 0,
      sources: [],
      actions: [],
      usage: { input: 20, cached: 0, output: 10, cost: 0, hold: 0, calls: 1, searches: 0 },
    }
    store.writeChat({ id: chatId, title, turns: [prior], updated: now })
    const server = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      server.close()
      store.close()
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : undefined,
      // Hardware encoders can emit a WebM header without frames on headless Windows.
      args: ['--disable-accelerated-video-encode'],
    })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
      permissions: [],
      hasTouch: true,
    })
    page.setDefaultTimeout(7500)
    page.on('pageerror', (e) => errors.push(e.message))
    let fixture: Buffer | undefined
    const approvals: Generate[] = []
    await page.route('**/*', (route) => {
      const req = route.request()
      const url = req.url()
      if (url.startsWith(origin + '/')) {
        if (url === origin + '/api/imgn/generate') approvals.push(req.postDataJSON())
        if (url === origin + '/api/chat/send') errors.push('Routed an imgnAI request to Fortytwo')
        return route.continue()
      }
      if (url === image) return route.fulfill({ path: 'public/optics.png', contentType: 'image/png' })
      if (url === video && fixture) return route.fulfill({ body: fixture, contentType: 'video/webm' })
      errors.push('Unexpected external browser request')
      return route.abort()
    })
    const post = (path: string, data: unknown) =>
      page.request.post(origin + path, { headers: { origin }, data, maxRedirects: 0 })
    const settings = async (data: Record<string, unknown>) => {
      const r = await post('/api/imgn/settings', {
        revision: store.studioConfig().revision,
        enabled: true,
        defaults,
        ...data,
      })
      assert.equal(r.status(), 200)
      const value: ImgnSettings = await r.json()
      assert(!('key' in value || 'secret' in value))
      return value
    }
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({ path: '.data/qa/media-chat-' + name + '.png', animations: 'disabled' })
    }
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const input = page.getByRole('textbox', { name: 'Message', exact: true })
    const review = page.getByRole('region', { name: 'Review imgnAI request' })
    const confirm = review.getByRole('button', { name: 'Use credits', exact: true })
    const ask = async (prompt: string, model: string) => {
      await input.fill(prompt)
      await btn('Send message').click()
      await review.waitFor()
      assert.equal(await review.getByRole('combobox', { name: 'imgnAI model' }).inputValue(), model)
      await review.getByText(prompt, { exact: true }).waitFor()
    }
    const request = 'Make an image of a neon racer'
    const submit = () =>
      post('/api/imgn/generate', {
        revision: store.studioConfig().revision,
        id: randomUUID(),
        kind: 'image',
        model: defaults.image,
        prompt: request,
        paid: true,
      })
    try {
      assert.equal((await submit()).status(), 401)
      assert((await post('/session', { key: pass() })).ok())
      assert.equal((await settings({})).configured, false)
      assert.equal((await submit()).status(), 403)
      const limited = await settings({ ...authorization, creditLimit: 1 })
      assert.equal(limited.storage, 'session')
      assert.equal(limited.creditLimit, 1)
      const refused = await submit()
      assert.equal(refused.status(), 409)
      assert.match((await refused.json()).error, /credit|limit/i)
      assert.equal(media.length, 0)
      const catalogLoaded = page.waitForResponse((r) => r.url() === origin + '/api/imgn/models' && r.ok())
      await page.goto(origin + '/lab')
      await catalogLoaded
      await ask(request, defaults.image)
      assert(await confirm.isDisabled())
      await review.getByRole('alert').waitFor()
      await shot('limit')
      await page.keyboard.press('Escape')
      assert.equal(await input.inputValue(), request)
      assert.equal(approvals.length, 0)
      assert.equal((await settings({ creditLimit: 100 })).creditLimit, 100)
      await page.reload()
      await btn(title).click()
      await page.getByText(prior.prompt, { exact: true }).waitFor()
      fixture = await clip(page)
      await ask(request, defaults.image)
      assert.match(await review.getByRole('status').innerText(), /4 credits/)
      assert.equal(approvals.length, 0)
      await shot('image-review')
      await confirm.click()
      await page.getByRole('progressbar', { name: 'Generation in progress' }).waitFor()
      const held: ImgnSettings = await (await page.request.get(origin + '/api/imgn/settings')).json()
      assert.equal(held.reserved, 4)
      assert.equal(held.spent, 0)
      await shot('pending')
      const picture = page.locator('.turn').getByAltText('Generated image 1')
      await picture.evaluate((el) => (el as HTMLImageElement).decode())
      assert.equal(await picture.getAttribute('src'), image)
      assert.equal(polls, 1)
      assert.equal(approvals.length, 1)
      assert.equal(media.length, 1)
      assert.equal(media[0].model, defaults.image)
      assert.equal(media[0].prompt, request)
      assert.equal(media[0].image_urls, undefined)
      await page.getByRole('link', { name: 'Download image 1' }).scrollIntoViewIfNeeded()
      await shot('image')
      await btn('Expand image 1').click()
      await page.getByRole('dialog', { name: 'Media viewer' }).waitFor()
      await shot('image-viewer')
      await btn('Close media viewer').click()

      await ask('Animate that', defaults.video)
      await review.getByText('4 spent', { exact: true }).waitFor()
      const reference = review.getByRole('checkbox', { name: 'Include reference image' })
      assert(await reference.isChecked())
      assert.equal(await review.getByRole('link', { name: 'Open image' }).getAttribute('href'), image)
      assert.match(await review.getByRole('status').innerText(), /20 credits/)
      assert.equal(approvals.length, 1)
      await shot('video-review')
      await confirm.click()
      const movie = page.locator('.turn video[aria-label="Generated video 1"]')
      await movie.waitFor()
      assert.equal(await movie.getAttribute('src'), video)
      await movie.evaluate(async (el) => {
        const v = el as HTMLVideoElement
        v.muted = true
        await v.play()
        v.pause()
      })
      assert.equal(approvals.length, 2)
      assert.equal(media.length, 2)
      assert.equal(media[1].model, defaults.video)
      assert.deepEqual(media[1].video_image_data, { first_frame_image_url: image })
      await page.getByRole('link', { name: 'Download video 1' }).scrollIntoViewIfNeeded()
      await shot('video')
      await btn('Expand video 1').click()
      await page.getByRole('dialog', { name: 'Media viewer' }).locator('video').waitFor()
      await btn('Close media viewer').click()
      await btn('Choose model').click()
      const picker = page.getByRole('region', { name: 'imgnAI models' })
      await picker.waitFor()
      await picker.getByRole('button', { name: 'All', exact: true }).click()
      assert.equal(await picker.locator('.imcChoice').count(), 3)
      await shot('models')
      for (const [label, name] of [
        ['Image', 'Prism Studio'],
        ['Video', 'Motion HD'],
        ['Chat', 'Scribe'],
      ]) {
        await picker.getByRole('button', { name: label, exact: true }).click()
        assert.equal(await picker.locator('.imcChoice').count(), 1)
        assert((await picker.locator('.imcChoice').innerText()).includes(name))
      }
      await picker.getByRole('searchbox').fill('scribe')
      await picker.getByRole('button', { name: /Scribe/ }).click()
      const first = 'Give me a racing title.'
      const second = 'One more title, please.'
      await ask(first, defaults.text)
      await review.getByText('24 spent', { exact: true }).waitFor()
      assert.equal(text.length, 0)
      await confirm.click()
      await page.locator('.turn').getByText('Electric Apex', { exact: true }).waitFor()
      assert.deepEqual(text[0].messages, [{ role: 'user', content: first }])
      await page.setViewportSize({ width: 390, height: 844 })
      await ask(second, defaults.text)
      await review.getByText('25 spent', { exact: true }).waitFor()
      assert.equal(text.length, 1)
      assert(!(await review.innerText()).includes(prior.prompt))
      await shot('phone-review')
      await confirm.tap()
      await page.locator('.turn').getByText(replies[1], { exact: true }).waitFor()
      assert.equal(text.length, 2)
      assert.deepEqual(text[1].messages, [
        { role: 'user', content: first },
        { role: 'assistant', content: replies[0] },
        { role: 'user', content: second },
      ])
      assert.equal(approvals.length, 4)
      assert.equal(new Set(approvals.map((a) => a.id)).size, 4)
      assert(approvals.every((a) => a.paid && a.chat?.id === chatId))
      assert.equal(store.chatList().length, 1)
      const turns = store.readChat(chatId)!.turns
      assert.deepEqual(
        turns.slice(1).map((t) => t.imgn?.kind),
        ['image', 'video', 'text', 'text'],
      )
      const meter: ImgnSettings = await (await page.request.get(origin + '/api/imgn/settings')).json()
      assert.equal(meter.spent, 26)
      assert.equal(meter.reserved, 0)
      assert.equal(meter.creditLimit, 100)
      assert.equal(store.settings().budget, 0)
      for (const marker of [prior.prompt, prior.answer, prior.attachments[0].text!]) {
        assert(!JSON.stringify({ approvals, media, text }).includes(marker))
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
      await shot('phone')
      await btn('Choose model').tap()
      await picker.getByRole('button', { name: 'All', exact: true }).tap()
      await picker.locator('.imcChoice').last().scrollIntoViewIfNeeded()
      await shot('phone-models')
      await btn('Close').tap()
      await page.reload()
      await page.locator('.turn').getByText(replies[1], { exact: true }).waitFor()
      assert.equal(await page.locator('.turn').count(), 5)
      assert.equal(media.length, 2)
      assert.equal(text.length, 2)
      assert.deepEqual(errors, [])
    } catch (e) {
      await shot('error')
      console.error(errors)
      throw e
    }
  },
)
