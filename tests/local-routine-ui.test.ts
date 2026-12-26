import { testWorkspace } from './testWorkspace'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import express from 'express'
import { chromium } from 'playwright'
import type { LocalJob, LocalResult } from '../localMedia'
import type { Job, Routine } from '../work'
import { primeRoutine, takeRoutineDraft } from '../src/routineDraft'
import { formatH3 } from '../h3Prompt'

test('routine handoff copies only editable inputs and is consumed once', () => {
  const source = {
    mode: 'prompt' as const,
    prompt: 'Ready?',
    model: 'fortytwo/laser-blue',
    attachments: ['private'],
    paid: true,
    project: 'private',
  }
  primeRoutine(source)
  source.prompt = 'Edited after copy'
  assert.deepEqual(takeRoutineDraft(), { mode: 'prompt', prompt: 'Ready?', model: source.model })
  assert.equal(takeRoutineDraft(), undefined)
})

test(
  'routine UI · editable chat and library drafts, GPU consent, saved schedule and run history',
  { timeout: 60000, skip: !existsSync('dist/index.html') },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    delete process.env.LASERLAB_H3_HOME
    delete process.env.LASERLAB_MUSIC_HOME
    const errors: string[] = []
    t.mock.method(globalThis, 'fetch', async () => {
      errors.push('Unexpected outbound request')
      throw Error('No providers in this test')
    })
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    const created = Date.now()
    const model = 'fortytwo/laser-blue'
    const prompt = 'Write a quick checklist for testing a new level.'
    const title = 'Level review'
    store.writeChat({
      id: randomUUID(),
      title,
      updated: created,
      turns: [
        {
          id: randomUUID(),
          prompt,
          model,
          attachments: [],
          answer: 'Check movement, collisions and the win condition.',
          effort: 'medium',
          start: created - 1200,
          end: created,
          status: 'Complete',
          web: false,
          actions: [],
          sources: [],
          omitted: 0,
          usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 0 },
        },
      ],
    })
    const app = express()
    const routines: Routine[] = []
    const jobs: Job[] = []
    const saved: Record<string, unknown>[] = []
    const url = '/api/local-media/download/' + randomUUID()
    const media: LocalResult = {
      id: url.split('/').at(-1)!,
      kind: 'image',
      url,
      download: url + '?download=1',
      mime: 'image/png',
      bytes: statSync('public/optics.png').size,
    }
    const sample: LocalJob = {
      id: media.id,
      kind: 'image',
      status: 'complete',
      progress: 'Ready',
      prompt: 'A radiant blue lens suspended in a dark studio.',
      created,
      updated: created,
      result: media,
    }
    const available = {
      image: true,
      video: true,
      music: false,
      musicReason: 'Music offline on this test device.',
    }
    // Terminate all work and graphics requests in memory. No queue, model or GPU is started.
    app.get('/api/work', (_req, res) => {
      res.json({ routines, jobs, tasks: [], sample: { before: '', after: '' } })
    })
    app.post('/api/work/routine', express.json(), (req, res) => {
      saved.push(req.body)
      const routine: Routine = {
        ...req.body,
        id: req.body.id ?? randomUUID(),
        enabled: true,
        missed: 0,
        tz: 'UTC',
      }
      const existing = routines.findIndex((r) => r.id === routine.id)
      if (existing >= 0) routines[existing] = routine
      else routines.push(routine)
      if (routine.mediaKind === 'image')
        jobs.push({
          id: randomUUID(),
          routine: routine.id,
          title: routine.title,
          created,
          attempt: 1,
          status: 'passed',
          media,
          mediaKind: 'image',
          log: 'Saved in the local library.',
        })
      res.json(routine)
    })
    const actions: unknown[] = []
    app.post('/api/work/routine-action', express.json(), (req, res) => {
      actions.push(req.body)
      const row = routines[0]
      if (req.body.action === 'pause' || req.body.action === 'resume')
        row.enabled = req.body.action === 'resume'
      res.json(row)
    })
    app.get('/api/local-media/status', (_req, res) => {
      res.json(available)
    })
    app.get('/api/local-media/history', (_req, res) => {
      res.json([sample])
    })
    app.get('/api/local-media/jobs/' + media.id, (_req, res) => {
      res.json(sample)
    })
    app.get('/api/local-media/inspect/' + media.id, (_req, res) => {
      res.json({ unavailable: 'This fixture has no media decoder.' })
    })
    app.get(url, (_req, res) => res.sendFile('optics.png', { root: resolve('public') }))
    app.use(['/api/work', '/api/local-media', '/api/chat/send', '/api/imgn/generate'], (req, res) => {
      errors.push('Unexpected operation ' + req.originalUrl)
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
    const browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : undefined,
      args: ['--mute-audio'],
    })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 1380, height: 1080 },
      hasTouch: true,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    })
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(7500)
    await page.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === origin) return route.continue()
      errors.push('External browser request blocked')
      return route.abort()
    })
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const promptInput = page.getByRole('textbox', { name: 'Prompt', exact: true })
    const consent = page.getByRole('checkbox', { name: /I allow / })
    const save = btn('Save and enable')
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({
          path: '.data/qa/routine-' + name + '.png',
          fullPage: true,
          animations: 'disabled',
        })
    }
    try {
      await page.goto(origin + '/lab#access=' + pass())
      await btn(title).click()
      await btn('Make routine').click()
      await page.getByText('Review your routine draft').waitFor()
      assert.equal(await promptInput.inputValue(), prompt)
      assert.equal(await page.locator('select[name=model]').inputValue(), model)
      assert.equal(await page.locator('select[name=project]').inputValue(), '')
      assert.equal(await page.getByRole('combobox', { name: 'Repeat', exact: true }).inputValue(), 'once')
      assert(!(await page.getByRole('checkbox').isChecked()))
      const paid = page.getByRole('checkbox', { name: /I approve paid/ })
      await paid.check()
      await promptInput.fill('An editable new prompt')
      assert(!(await paid.isChecked()))
      assert(await save.isDisabled())
      await paid.check()
      await page.getByLabel('USD per run').fill('0.75')
      assert(!(await paid.isChecked()))
      await paid.check()
      await page.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('daily')
      assert(!(await paid.isChecked()))
      assert(await save.isDisabled())
      await shot('chat-draft')
      await btn('Cancel').click()
      await btn('History').click()
      await btn('Routines').click()
      await page.getByLabel('Routine name').waitFor()
      assert.equal(await promptInput.count(), 0)
      await page.getByRole('combobox', { name: 'Action', exact: true }).selectOption('local-media')
      await btn('Music 3').click()
      await page.getByText(available.musicReason).waitFor()
      assert(await consent.isDisabled())
      available.music = true
      await btn('Check local model again').click()
      await consent.check()
      await btn('H3 video').click()
      await page.getByText(/H3 video is available/).waitFor()
      assert(!(await consent.isChecked()))
      assert(await save.isDisabled())
      await btn('H3 image').click()
      await page.getByLabel('Routine name').fill('Daily lens study')
      await promptInput.fill(sample.prompt)
      await page.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('weekdays')
      const runs = page.locator('input[name=remaining]')
      assert.equal(await runs.getAttribute('max'), '30')
      await runs.fill('5')
      assert.equal(saved.length, 0)
      assert(await save.isDisabled())
      await consent.check()
      await shot('local')
      await save.click()
      await btn('Pause').waitFor()
      assert.equal(saved.length, 1)
      assert.deepEqual(saved[0], {
        mode: 'local-media',
        mediaKind: 'image',
        prompt: sample.prompt,
        title: 'Daily lens study',
        remaining: 5,
        rate: 'weekdays',
        next: saved[0].next,
        allowGpu: true,
      })
      assert(Number(saved[0].next) > created)
      await btn('Pause').click()
      await btn('Resume').waitFor()
      page.once('dialog', (d) => d.dismiss())
      await btn('Run now').click()
      page.once('dialog', (d) => d.dismiss())
      await btn('Resume').click()
      assert.deepEqual(actions, [{ id: routines[0].id, action: 'pause' }])
      page.once('dialog', (d) => d.accept())
      await btn('Resume').click()
      await btn('Pause').waitFor()
      assert.deepEqual(actions[1], { id: routines[0].id, action: 'resume', allowGpu: true })
      await page.getByRole('button', { name: /Latest · passed/ }).click()
      await page.getByAltText('Scheduled image result').evaluate((img) => (img as HTMLImageElement).decode())
      assert.equal(
        await page.getByRole('link', { name: 'Download image' }).getAttribute('href'),
        media.download,
      )
      await shot('result')
      await btn('Open in library').click()
      await page
        .getByRole('dialog', { name: 'Local library' })
        .getByRole('button', { name: 'Make routine' })
        .click()
      await page.getByText('Review your routine draft').waitFor()
      assert.equal(await promptInput.inputValue(), sample.prompt)
      assert.equal(await btn('H3 image').getAttribute('aria-pressed'), 'true')
      assert.equal(await page.getByRole('combobox', { name: 'Repeat', exact: true }).inputValue(), 'once')
      assert(await save.isDisabled())
      assert(!(await consent.isChecked()))
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 })
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await shot('mobile-' + width)
      }
      assert.equal(saved.length, 1)

      // The scheduled prompt must match the preview and stay intact across edits.
      await page.getByLabel('Routine name').fill('Morning flight')
      await btn('H3 video').click()
      const consistency = page.getByRole('switch', { name: 'Consistency' })
      const montage = page.getByRole('switch', { name: 'Montage' })
      await consistency.waitFor()
      await consent.check()
      await btn('10 seconds').click()
      assert(!(await consent.isChecked()))
      await consent.check()
      await consistency.click()
      assert(!(await consent.isChecked()))
      if (!(await consistency.isChecked())) await consistency.click()
      if (!(await montage.isChecked())) await montage.click()
      await promptInput.fill('A bird passes over the bay. '.repeat(145).slice(0, 3990))
      assert(await consent.isDisabled())
      assert(await save.isDisabled())
      const idea = 'Sol follows a blue bird and climbs aboard a little white sailboat.'
      const script = formatH3(
        idea,
        { consistency: true, montage: true },
        { local: true, seconds: 10, reference: true },
      )
      assert.notEqual(script, idea)
      await promptInput.fill(idea)
      await page.getByLabel('Compiled prompt', { exact: true }).click()
      assert.equal(await page.getByLabel('Compiled H3 prompt', { exact: true }).textContent(), script)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      await shot('h3-mobile')
      await page.setViewportSize({ width: 1380, height: 1080 })
      await shot('h3-direction')
      await consent.check()
      await save.click()
      const card = page.locator('.studioCard').filter({ hasText: 'Morning flight' })
      await card.getByText('Review inputs').click()
      assert.equal(saved[1].prompt, script)
      assert.equal(saved[1].mediaKind, 'video')
      assert.equal((saved[1] as { seconds?: number }).seconds, 10)
      assert.equal(saved[1].remaining, 1)
      assert.equal(await card.locator('pre').textContent(), script)
      await card.getByRole('button', { name: 'Edit' }).click()
      assert.equal(await promptInput.inputValue(), script)
      assert(await consistency.isDisabled())
      assert(await montage.isDisabled())
      assert(!(await consent.isChecked()))
      await consent.check()
      await save.click()
      await card.waitFor()
      assert.equal(saved[2].prompt, script)
      assert.equal((saved[2] as { seconds?: number }).seconds, 10)
      await btn('New routine').click()
      await page.getByRole('combobox', { name: 'Action', exact: true }).selectOption('local-media')
      await btn('H3 video').click()
      assert.equal(await btn('5 seconds').getAttribute('aria-pressed'), 'true')
      await btn('10 seconds').click()
      const raw = page.getByRole('switch', { name: 'Use as written' })
      assert(!(await raw.isChecked()))
      await promptInput.fill(idea)
      await consent.check()
      await btn('Edit script').click()
      assert(await raw.isChecked())
      assert.equal(await promptInput.inputValue(), script)
      assert(!(await consent.isChecked()))
      assert.equal(saved.length, 3)
      routines.push({
        id: randomUUID(),
        title: 'Finished check',
        mode: 'verify',
        rate: 'once',
        next: Date.now() - 60000,
        enabled: false,
        missed: 0,
        remaining: 0,
        tz: 'UTC',
        reason: 'Finished',
      })
      const missedAt = Date.now() - 3600000
      routines.push({
        id: randomUUID(),
        title: 'Late review',
        mode: 'verify',
        model,
        budget: 0.4,
        failureReview: true,
        rate: 'once',
        next: missedAt,
        enabled: false,
        missed: 1,
        missedAt,
        remaining: 1,
        tz: 'UTC',
        reason: 'Skipped a run more than five minutes late.',
      })
      await page.reload()
      await btn('Routines').click()
      const finished = page.locator('.studioCard').filter({ hasText: 'Finished check' })
      await finished.getByText('Finished', { exact: true }).waitFor()
      assert(await finished.getByRole('button', { name: 'Resume' }).isDisabled())
      assert(await finished.getByRole('button', { name: 'Run now' }).isEnabled())
      await btn('History').click()
      await btn('Review routines').click()
      await page.getByText(/No automatic retry/).waitFor()
      await shot('missed')
      await btn('Set a new time').click()
      assert.equal(await page.getByLabel('Routine name').inputValue(), 'Late review')
      assert(new Date(await page.getByLabel('First run').inputValue()).getTime() > Date.now())
      assert(!(await paid.isChecked()))
      assert(await save.isDisabled())
      await btn('Cancel').click()
      await btn('New routine').click()
      const extra = page.getByRole('checkbox', { name: /Add an AI review/ })
      assert(!(await extra.isChecked()))
      await extra.check()
      assert.equal(await promptInput.count(), 0)
      assert(!(await paid.isChecked()))
      assert(await save.isDisabled())
      await paid.check()
      await page.getByLabel('USD per run').fill('0.01')
      await page.getByText(/This cap is too low/).waitFor()
      assert(!(await paid.isChecked()))
      await paid.check()
      await page.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('once')
      assert(!(await paid.isChecked()))
      await extra.uncheck()
      assert.equal(await paid.count(), 0)
      await btn('Cancel').click()
      assert.equal(saved.length, 3)
      assert.deepEqual(errors, [])
    } catch (e) {
      console.error(errors)
      await shot('error')
      throw e
    }
  },
)
