import { testWorkspace } from './testWorkspace'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, statSync } from 'node:fs'
import express from 'express'
import { chromium, type Route } from 'playwright'
import type { LocalJob, LocalStatus, LocalKind } from '../localMedia'
import type { ChatTurn } from '../chat'
import type { MediaPlan } from '../mediaPlan'
import { formatH3 } from '../h3Prompt'

// All local generation traffic ends in this fixture. Image output uses a
// bundled asset. Video jobs use a silent 48x80 FFmpeg test pattern. Audio is unavailable.
function fakeLibrary() {
  const availability: LocalStatus = {
    image: true,
    video: true,
    music: false,
    musicReason: 'Music is offline on this test device.',
  }
  const queue = new Map<string, LocalJob>()
  const starts: { chatId?: string; seconds?: 5 | 10; kind: LocalKind; prompt: string; id: string }[] = []
  const cancelled: string[] = []
  const deleted: string[] = []
  const unexpected: string[] = []
  let complete = false
  const serve = async (route: Route, url: URL) => {
    const req = route.request()
    const path = url.pathname.slice('/api/local-media/'.length)
    const json = (data: unknown) => route.fulfill({ json: data })
    if (req.method() === 'GET') {
      if (path === 'status') return json(availability)
      if (path === 'history') return json([...queue.values()].reverse())
      const [op, id] = path.split('/')
      const job = queue.get(id)
      if (op === 'inspect' && job?.status === 'complete')
        return json({ unavailable: 'This fixture has no media decoder.' })
      if (op === 'jobs' && job) {
        if (job.status === 'queued' || job.status === 'running') {
          job.status = 'running'
          job.progress = 'Rendering locally'
          job.updated = Date.now()
          if (job.kind === 'image' && complete) {
            const url = '/api/local-media/download/' + job.id
            job.status = 'complete'
            job.progress = 'Ready'
            job.result = {
              id: job.id,
              kind: 'image',
              url,
              download: url + '?download=1',
              mime: 'image/png',
              bytes: statSync('public/optics.png').size,
            }
          }
        }
        return json(job)
      }
      if (op === 'download' && job?.result?.kind === 'video')
        return route.fulfill({ path: 'tests/fixtures/inline-player.mp4', contentType: 'video/mp4' })
      if (op === 'download' && job?.result)
        return route.fulfill({
          path: 'public/optics.png',
          contentType: 'image/png',
          headers: {
            'Content-Disposition':
              (url.searchParams.has('download') ? 'attachment' : 'inline') + '; filename="optics.png"',
          },
        })
    }
    if (req.method() === 'POST') {
      const body = req.postDataJSON()
      if (path === 'images')
        return json(
          body.items.map((x: { id: string; title: string; prompt: string }) => {
            const job: LocalJob = {
              id: x.id,
              chatId: body.chatId,
              kind: 'image',
              prompt: x.prompt,
              imageTitle: x.title,
              status: 'queued',
              progress: 'Waiting',
              created: Date.now(),
              updated: Date.now(),
            }
            queue.set(x.id, job)
            starts.push({ ...job, chatId: job.chatId ?? undefined })
            return job
          }),
        )
      if (path === 'progress')
        return json(
          body.ids.map((id: string) => {
            const job = queue.get(id)!
            const url = '/api/local-media/download/' + id
            job.status = 'complete'
            job.result = {
              id,
              kind: 'image',
              url,
              download: url + '?download=1',
              mime: 'image/png',
              bytes: statSync('public/optics.png').size,
            }
            return job
          }),
        )
      const job = queue.get(body.id)
      if (path === 'start' && !job && (body.kind === 'image' || body.kind === 'video')) {
        starts.push(body)
        const created = Date.now()
        const first: LocalJob = {
          id: body.id,
          prompt: body.prompt,
          kind: body.kind,
          status: 'queued',
          progress: 'Waiting for device',
          created,
          updated: created,
        }
        queue.set(body.id, first)
        return json(first)
      }
      if (path === 'favorite' && job) {
        job.favorite = body.favorite
        return json(job)
      }
      if (path === 'cancel' && job) {
        cancelled.push(job.id)
        job.status = 'cancelled'
        job.progress = 'Cancelled'
        job.updated = Date.now()
        return json(job)
      }
      if (path === 'delete' && job) {
        deleted.push(job.id)
        queue.delete(job.id)
        return json({ ok: true })
      }
    }
    unexpected.push(req.method() + ' ' + path)
    return route.fulfill({ status: 400, json: { error: 'Unexpected local media operation.' } })
  }
  return {
    availability,
    queue,
    starts,
    cancelled,
    deleted,
    unexpected,
    serve,
    finishImage: () => {
      complete = true
    },
  }
}

test(
  'local media · review in chat, open the library, cancel video and delete only after confirmation',
  {
    timeout: 60000,
    skip: !existsSync('dist/index.html'),
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.LASERLAB_H3_HOME
    delete process.env.LASERLAB_MUSIC_HOME
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    delete process.env.FORTYTWO_API_KEY
    const errors: string[] = []
    t.mock.method(globalThis, 'fetch', async () => {
      errors.push('Unexpected outbound request')
      throw new Error('No providers in this test')
    })
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    const app = express()
    // Fail closed even if a new client stops using Playwright-routed requests.
    app.use(['/api/local-media', '/api/chat/send', '/api/imgn/generate'], (_req, res) => {
      errors.push('Unmocked generation route reached the app')
      res.sendStatus(403)
    })
    app.use(createApp())
    const server = app.listen(0, '127.0.0.1')
    t.after(() => {
      server.close()
      store.close()
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const fake = fakeLibrary()
    const browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : undefined,
      args: ['--mute-audio'],
    })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      hasTouch: true,
      permissions: [],
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    })
    page.setDefaultTimeout(9000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) {
        errors.push('Blocked external browser request')
        return route.abort()
      }
      if (url.pathname.startsWith('/api/local-media/')) return fake.serve(route, url)
      return route.continue()
    })
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const library = page.getByRole('dialog', { name: 'Local library', exact: true })
    const review = page.getByRole('dialog', { name: 'Review local generation', exact: true })
    const control = (name: string) => library.getByRole('button', { name, exact: true })
    const generate = control('Generate locally')
    const input = page.getByRole('textbox', { name: 'Message', exact: true })
    const localPrompt = library.getByRole('textbox', { name: 'Local prompt', exact: true })
    const confirm = review.getByRole('button', { name: 'Generate locally', exact: true })
    const fit = async () => {
      assert(await library.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({ path: '.data/qa/local-media-' + name + '.png', animations: 'disabled' })
    }
    const prompt = 'make an image locally of a neon racer'
    try {
      const status = page.waitForResponse((r) => r.url() === origin + '/api/local-media/status')
      await page.goto(origin + '/lab#access=' + pass())
      await input.waitFor()
      await btn('Choose model').click()
      await status
      const picker = page.getByRole('dialog')
      for (const name of [/H3 Image/i, /H3 Video/i, /Music 3/i]) {
        await picker.getByRole('button', { name }).waitFor()
      }
      await shot('models')
      await btn('Close').click()
      const offline = 'generate music locally about rain'
      await input.fill(offline)
      await btn('Send message').click()
      await review.waitFor()
      assert(await confirm.isDisabled())
      await review.getByText(fake.availability.musicReason!, { exact: false }).waitFor()
      await shot('unavailable')
      await page.keyboard.press('Escape')
      assert.equal(await input.inputValue(), offline)
      await input.fill(prompt)
      await btn('Send message').click()
      await review.waitFor()
      assert.equal(fake.starts.length, 0)
      await review.locator('button.lcStart:enabled').waitFor()
      await shot('review')
      await confirm.click()
      const inline = page.getByRole('region', { name: 'Local image', exact: true })
      await inline.waitFor()
      assert.equal(fake.starts.length, 1)
      const job = fake.starts[0]
      assert.match(job.id, /^[0-9a-f-]{36}$/i)
      assert.deepEqual(job, { id: job.id, kind: 'image', prompt, newChat: true })
      await shot('pending')
      fake.finishImage()
      const preview = inline.getByAltText('Local generation')
      await preview.evaluate((el) => (el as HTMLImageElement).decode())
      assert.equal(await preview.getAttribute('src'), '/api/local-media/download/' + job.id)
      await shot('result')
      await inline.getByRole('button', { name: 'Open in library' }).click()
      const picture = library.getByAltText('Local image', { exact: true })
      await picture.evaluate((el) => (el as HTMLImageElement).decode())
      await fit()
      const download = library.getByRole('link', { name: 'Download', exact: true })
      assert.equal(await download.getAttribute('href'), '/api/local-media/download/' + job.id + '?download=1')
      await shot('library')
      await control('Expand output').click()
      await fit()
      await shot('expanded')
      await control('Exit expanded view').click()
      await control('Reuse prompt').click()
      assert.equal(await localPrompt.inputValue(), prompt)
      await control('Video').click()
      const move = 'Orbit slowly around the racer.'
      const context = { local: true, seconds: 5, reference: true }
      const defaults = { consistency: true, montage: false }
      await localPrompt.fill('A'.repeat(3990))
      await library.locator('.h3Limit').waitFor()
      assert(await generate.isDisabled())
      await localPrompt.fill(move)
      const previewText = library.locator('.h3Preview pre')
      await library.locator('summary[aria-label="Compiled prompt"]').click()
      const compiled = formatH3(move, defaults, context)
      assert.equal(await previewText.textContent(), compiled)
      assert(compiled.includes(move))
      assert.doesNotMatch(compiled, /\bsol\b|<Picture \d+>/i)
      assert.match(compiled, /5 seconds, 9:16/)
      assert.match(compiled, /\[Shot 1\] 0\.0–/)
      assert.match(compiled, /–5\.0s/)
      await control('10 seconds').click()
      assert.match((await previewText.textContent())!, /–10\.0s/)
      await control('5 seconds').click()
      assert.equal(await previewText.textContent(), compiled)
      await library.getByRole('switch', { name: 'Montage' }).click()
      const montage = formatH3(move, { ...defaults, montage: true }, context)
      assert.notEqual(montage, compiled)
      assert.equal(await previewText.textContent(), montage)
      assert.equal(await localPrompt.inputValue(), move)
      await fit()
      await shot('direction')
      assert.equal(fake.starts.length, 1)
      await generate.click()
      await control('Stop').waitFor()
      assert.equal(fake.starts.length, 2)
      assert.deepEqual(fake.starts[1], { id: fake.starts[1].id, kind: 'video', seconds: 5, prompt: montage })
      await library.locator('.lmHistory').getByText(move, { exact: true }).waitFor({ state: 'attached' })
      await control('Stop').click()
      await control('Stop').waitFor({ state: 'hidden' })
      assert.deepEqual(fake.cancelled, [fake.starts[1].id])
      await control('Back to gallery').click()
      await library.locator('.lmHistory .lmOpenTile').filter({ hasText: move }).waitFor()
      await control('Create').click()
      await control('Music').click()
      await localPrompt.fill(offline)
      assert(await generate.isDisabled())
      await control('Close local library').click()

      await page.setViewportSize({ width: 390, height: 844 })
      await btn('Open navigation').tap()
      await btn('Local library').tap()
      await library.waitFor()
      await control('Images').tap()
      const search = library.getByRole('searchbox', { name: 'Search local history' })
      await search.fill('neon racer')
      const tiles = library.locator('.lmHistory .lmOpenTile')
      assert.equal(await tiles.count(), 1)
      await control('Add to favorites').tap()
      await control('Remove from favorites').waitFor()
      await control('Favorites').tap()
      assert.equal(await tiles.count(), 1)
      await control('Select').tap()
      await control('Select all').tap()
      const downloadZip = page.waitForEvent('download')
      await control('Download ZIP').tap()
      const zip = await downloadZip
      assert.equal(zip.suggestedFilename(), 'LaserLab-1-originals.zip')
      const { unzipSync } = await import('fflate')
      const { readFileSync } = await import('node:fs')
      const archive = unzipSync(readFileSync((await zip.path())!))
      assert.equal(Object.keys(archive).length, 1)
      assert.deepEqual(Buffer.from(Object.values(archive)[0]), readFileSync('public/optics.png'))
      await control('Remove from favorites').tap()
      await library.getByText('No matching prompts').waitFor()
      await control('All').tap()
      await tiles.filter({ hasText: 'neon racer' }).tap()
      assert.equal(await tiles.count(), 1)
      await picture.waitFor()
      await fit()
      await shot('phone')
      await control('Delete').tap()
      await control('Delete permanently').waitFor()
      assert.equal(fake.deleted.length, 0)
      await shot('delete')
      await control('Cancel').tap()
      assert.equal(fake.deleted.length, 0)
      await control('Delete').tap()
      await control('Delete permanently').tap()
      await control('Delete permanently').waitFor({ state: 'hidden' })
      assert.deepEqual(fake.deleted, [job.id])
      assert.equal(fake.queue.size, 1)
      await control('Close local library').tap()
      assert.equal(fake.starts.length, 2)
      const message = 'Generate a video locally of Sol waving on a mountain.'
      await input.fill(message)
      await btn('Send message').tap()
      await review.waitFor()
      const script = review.locator('.h3Preview pre')
      await script.waitFor()
      assert.equal(await review.getByRole('switch', { name: 'Montage' }).getAttribute('aria-checked'), 'true')
      await review.getByRole('switch', { name: 'Montage' }).tap()
      const expected = formatH3(message, defaults, context)
      assert.equal(await script.textContent(), expected)
      assert.match(expected, /<Picture 1>/)
      const raw = review.getByRole('switch', { name: 'Use as written' })
      await raw.tap()
      assert.equal(await script.textContent(), message)
      await raw.tap()
      await review.getByRole('button', { name: 'Edit script' }).tap()
      const manual = review.getByRole('textbox', { name: 'Video script' })
      assert.equal(await manual.inputValue(), expected)
      await manual.fill('A'.repeat(4001))
      assert(await confirm.isDisabled())
      await review.getByRole('button', { name: 'Restore draft' }).tap()
      assert.equal(await script.textContent(), expected)
      assert.equal(fake.starts.length, 2)
      assert.equal(await page.locator('textarea[aria-label="Message"]').inputValue(), message)
      assert(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await shot('direction-phone')
      await confirm.tap()
      const clip = page.getByRole('region', { name: 'Local video', exact: true })
      await clip.waitFor()
      assert.equal(await clip.locator('.lcMessage').textContent(), message)
      assert.equal(fake.starts.length, 3)
      assert.equal(fake.starts[2].prompt, expected)
      assert.equal(store.chatList().length, 0)
      await btn('New conversation').tap()
      const opening = 'Make me a prompt for Sol and Pip on a balloon voyage locally and make it amazing'
      await input.fill(opening)
      await btn('Send message').tap()
      const draft = page.getByRole('region', { name: 'Local prompt draft' })
      await draft.waitFor()
      await draft.getByText('Sol · 5 refs').waitFor()
      assert.equal(fake.starts.length, 3)
      const draftText = await draft.locator('pre').textContent()
      assert.match(draftText!, /Pip/)
      await shot('draft-phone')
      await page.reload()
      await draft.waitFor()
      await input.fill('Make it')
      await btn('Send message').tap()
      await review.waitFor()
      assert.equal(await script.textContent(), draftText)
      assert.equal(fake.starts.length, 3)
      await review.getByRole('button', { name: '10 seconds', exact: true }).click()
      assert.match((await script.textContent())!, /–10\.0s/)
      await shot('review-ten')
      await review.getByRole('button', { name: '5 seconds', exact: true }).click()
      assert.equal(await script.textContent(), draftText)
      await shot('review-recovered')
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 1440, height: 980 })
      await input.fill('')
      await shot('draft-desktop')
      await btn('Review video').click()
      assert.equal(await script.textContent(), draftText)
      await page.keyboard.press('Escape')
      await input.fill('Okay use the prompt and make a video using our local minimax h3')
      await btn('Send message').click()
      await review.waitFor()
      assert.equal(await script.textContent(), draftText)
      assert.equal(fake.starts.length, 3)
      await review.getByRole('button', { name: '10 seconds', exact: true }).click()
      const longer = await script.textContent()
      assert.match(longer!, /–10\.0s/)
      await review.locator('button.lcStart:enabled').waitFor()
      await confirm.click()
      await review.waitFor({ state: 'hidden' })
      assert.equal(fake.starts.length, 4)
      assert.equal(fake.starts[3].prompt, longer)
      assert.equal(fake.starts[3].seconds, 10)
      assert.equal(fake.starts[3].chatId, store.chatList()[0].id)
      const rendered = fake.queue.get(fake.starts[3].id)!
      const url = '/api/local-media/download/' + rendered.id
      rendered.status = 'complete'
      rendered.result = {
        id: rendered.id,
        kind: 'video',
        url,
        download: url + '?download=1',
        mime: 'video/mp4',
        bytes: statSync('tests/fixtures/inline-player.mp4').size,
      }
      await page.setViewportSize({ width: 390, height: 844 })
      const result = page
        .getByRole('region', { name: 'Local video', exact: true })
        .filter({ has: page.locator('video') })
        .last()
      const video = result.locator('video')
      await video.waitFor()
      assert.equal(await video.getAttribute('src'), url + '?view=phone')
      assert.equal(
        await result.getByRole('link', { name: 'Open player' }).getAttribute('href'),
        '/lab?watch=' + rendered.id,
      )
      await result.getByRole('button', { name: 'Play video', exact: true }).tap()
      const el = await video.elementHandle()
      await page.waitForFunction(
        (v) => v instanceof HTMLVideoElement && !v.paused && v.currentTime > 0.05 && v.controls,
        el,
      )
      await result.getByRole('button', { name: 'Replay video' }).tap()
      await page.waitForFunction(
        (v) => v instanceof HTMLVideoElement && !v.paused && v.currentTime > 0.05,
        el,
      )
      await result.getByRole('button', { name: 'Open in library' }).tap()
      await control('Play video').tap()
      await page.waitForFunction(
        (v) => v instanceof HTMLVideoElement && !v.paused && v.currentTime > 0.05,
        await library.locator('video').elementHandle(),
      )
      assert.equal(fake.starts.length, 4)
      assert.equal(store.chatList().length, 1)
      await control('Close local library').tap()
      await page.setViewportSize({ width: 390, height: 844 })
      await btn('New conversation').tap()
      await input.fill(
        'You can make local images of Sol with Pip. So make 10 amazing prompts and then make 10 images that are amazing for sharing',
      )
      await btn('Send message').tap()
      await review.waitFor()
      const images = review.getByRole('checkbox')
      assert.equal(await images.count(), 10)
      assert.equal(fake.starts.length, 4)
      await shot('batch')
      await page.keyboard.press('Escape')
      await page.reload()
      await draft.waitFor()
      await input.fill('Make them all')
      await btn('Send message').tap()
      await review.waitFor()
      await images.nth(1).uncheck()
      await review.getByRole('button', { name: /Establishing frame/ }).tap()
      await review.getByRole('textbox', { name: 'Prompt 1', exact: true }).fill('Lamp on a desk, purple wall')
      await shot('batch-edit')
      assert(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await review.getByRole('button', { name: 'Generate 9 images locally' }).tap()
      const grid = page.getByRole('region', { name: 'Local images', exact: true })
      await grid.locator('img').first().waitFor()
      assert.equal(await grid.locator('img').count(), 9)
      assert.equal(fake.starts.length, 13)
      assert.equal(fake.starts[4].prompt, 'Lamp on a desk, purple wall')
      assert.equal(fake.starts[4].chatId, store.chatList()[0].id)
      await input.fill('We have minimax image you can make all of them')
      await btn('Send message').tap()
      await review.waitFor()
      assert.equal(await review.locator('input:checked').count(), 2)
      await page.keyboard.press('Escape')
      assert.equal(fake.starts.length, 13)

      // Simulate persisted model decisions. No provider or GPU runs in this fixture.
      const chatId = randomUUID()
      const planned = (mediaPlan: MediaPlan): ChatTurn => ({
        id: randomUUID(),
        mediaPlan,
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        prompt: 'Make a ' + mediaPlan.kind,
        answer: mediaPlan.brief,
        status: 'Brief ready',
        start: Date.now(),
        end: Date.now(),
        web: false,
        actions: [],
        attachments: [],
        sources: [],
        omitted: 0,
        usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 0 },
      })
      const base = { via: 'local', count: 1, montage: false, consistency: true } as const
      const take = planned({
        ...base,
        kind: 'video',
        seconds: 5,
        brief: 'At water level, follow the amber ferry. Only foam and engine sounds.',
      })
      const track = planned({
        ...base,
        kind: 'music',
        brief: '130 BPM techno anthem, deep synth bass, crisp snare and a final echo.',
      })
      const batch = Array.from({ length: 5 }, (_, i) => ({ title: 'Ferry ' + i, prompt: 'Angle ' + i }))
      const stills = planned({
        ...base,
        kind: 'image',
        count: batch.length,
        batch,
        brief: 'Ferry variations',
      })
      store.writeChat({
        id: chatId,
        updated: Date.now(),
        title: 'Prepared media',
        turns: [take, track, stills],
      })
      await page.evaluate((id) => sessionStorage.setItem('laserlab.conversation', id), chatId)
      await page.reload()
      await btn('Review music').click()
      assert.equal(await btn('Instrumental').getAttribute('aria-pressed'), 'true')
      await page.keyboard.press('Escape')
      const attempts: unknown[] = []
      await page.route('**/api/local-media/start', (route) => {
        attempts.push(route.request().postDataJSON())
        return route.fulfill({ status: 409, json: { error: 'Fixture declined submission' } })
      })
      for (let i = 0; i < 2; i++) {
        await btn('Review video').click()
        assert.equal(await script.textContent(), take.answer)
        assert.equal(await raw.getAttribute('aria-checked'), 'true')
        assert.equal(
          await review.getByRole('switch', { name: 'Montage' }).getAttribute('aria-checked'),
          'false',
        )
        await confirm.click()
        await review.getByText('Fixture declined submission').waitFor()
        assert.deepEqual(attempts[i], { id: take.id, chatId, kind: 'video', seconds: 5, prompt: take.answer })
        await page.reload()
      }
      await btn('Review image').click()
      await images.nth(1).uncheck()
      await review.getByRole('button', { name: 'Generate 4 images locally' }).click()
      await grid.locator('img').first().waitFor()
      const ids = fake.starts.slice(13).map((item) => item.id)
      assert.equal(new Set(ids).size, 4)
      assert.ok(
        ids.every((id) => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)),
      )
      await btn('Review image').click()
      assert(await images.first().isDisabled())
      assert(await images.nth(1).isChecked())
      assert.equal(await review.locator('input:checked').count(), 1)
      assert.deepEqual(fake.unexpected, [])
      assert.deepEqual(errors, [])
    } catch (e) {
      await shot('error')
      console.error(errors, fake.unexpected)
      throw e
    }
  },
)
