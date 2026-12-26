import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import express from 'express'
import { chromium } from 'playwright'
import type { LocalJob } from '../localMedia'
import { canReference, isStill, versions, type Still } from '../src/stillVersions'
import { testWorkspace } from './testWorkspace'

function still(created: number, chatId?: string): Still {
  const id = randomUUID()
  const url = '/api/local-media/download/' + id
  return {
    id,
    chatId,
    created,
    updated: created,
    status: 'complete',
    kind: 'image',
    progress: 'Saved',
    prompt: 'A radio in a red desert',
    result: { id, kind: 'image', url, download: url + '?download=1', mime: 'image/png', bytes: 3200 },
  }
}
test('compare only two distinct original local images and order them independently of gallery sort', () => {
  const before = still(1),
    after = still(2)
  assert.deepEqual(versions([after, before]), [before, after])
  assert.deepEqual(versions([before, after]), [before, after])
  assert.equal(versions([before]), undefined)
  assert.equal(versions([before, after, before]), undefined)
  assert.equal(versions([before, before]), undefined)
  const tied = { ...after, created: 1, referenceId: before.id }
  assert.deepEqual(versions([tied, before]), [before, tied])
  for (const candidate of [
    { ...after, status: 'queued' },
    { ...after, status: 'failed' },
    { ...after, kind: 'video' },
    { ...after, result: { ...after.result, mime: 'text/plain' } },
    { ...after, result: { ...after.result, url: 'https://example.invalid/other' } },
    { ...after, result: { ...after.result, id: before.id } },
  ] satisfies LocalJob[]) {
    assert.equal(isStill(candidate), false)
    assert.equal(versions([before, candidate]), undefined)
    assert.equal(canReference(candidate), false)
  }
  assert.equal(canReference(before), false)
  const linked = { ...after, chatId: randomUUID() }
  assert.equal(canReference(linked), true)
  assert.equal(canReference({ ...linked, result: { ...linked.result, bytes: 16 * 1024 * 1024 + 1 } }), false)
})

const qa = process.env.LASERLAB_COMPARE_QA === '1'
const isolated = qa || process.env.LASERLAB_COMPARE_QA === 'bundled'
const evidence = resolve('.data/qa/pilot/creative')
const ui = isolated ? join(evidence, 'ui') : resolve('dist')

test(
  'local comparison · native divider, metadata, recovery and private iteration',
  {
    skip: !isolated && !existsSync(join(ui, 'index.html')),
    timeout: 65000,
  },
  async (t) => {
    assert.ok(existsSync(join(ui, 'index.html')))
    process.env.LASERLAB_TEST = '1'
    for (const variable of [
      'LASERLAB_H3_HOME',
      'LASERLAB_MUSIC_HOME',
      'IMGN_API_KEY',
      'IMGN_API_SECRET',
      'FORTYTWO_API_KEY',
    ])
      delete process.env[variable]
    const errors: string[] = []
    t.mock.method(globalThis, 'fetch', async () => {
      errors.push('External request blocked')
      throw Error('No external calls allowed')
    })
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    t.after(() => store.close())
    const app = express()
    if (isolated) {
      app.use(express.static(ui))
      app.get('/lab', (_, res) => res.sendFile('index.html', { root: ui }))
    }
    // Exercise the real authenticated history and original-file routes. Stop all
    // render requests before dispatch and inspect the explicit approval body.
    const starts: Record<string, unknown>[] = []
    app.get('/api/local-media/status', (_, res) => res.json({ image: true, video: true, music: false }))
    app.post('/api/local-media/start', express.json(), (req, res) => {
      starts.push(req.body)
      res.status(409).json({ error: 'Test renderer stopped before dispatch.' })
    })
    app.post(['/api/local-media/*path', '/api/chat/send', '/api/imgn/*path'], (req, res) => {
      errors.push('Unexpected write to ' + req.path)
      res.sendStatus(403)
    })
    app.use(createApp())
    const chatId = randomUUID()
    store.writeChat({ id: chatId, title: 'Desert radio', turns: [], updated: Date.now() })
    const records = ['desert', 'darker'].map((name, index) => {
      const prompt = qa
        ? JSON.parse(readFileSync(join(evidence, '../../conductor/' + name + '.json'), 'utf8'))
        : undefined
      const bytes = readFileSync(qa ? join(evidence, name + '-original.png') : 'public/optics.png')
      const job = still(prompt?.start ?? 1000 + index * 60000, chatId)
      job.prompt = prompt?.answer ?? 'A white radio at ' + (index ? 'dusk' : 'sunrise')
      job.imageTitle = index ? 'Desert radio · Dusk' : 'Desert radio · Golden hour'
      job.result.bytes = bytes.length
      return { job, bytes }
    })
    const [{ job: before }, { job: after }] = records
    after.referenceId = before.id
    for (const { job, bytes } of records) {
      store.db
        .prepare('INSERT INTO local_media_jobs VALUES(?,?,?)')
        .run(job.id, job.status, JSON.stringify(job))
      const write = store.db.prepare('INSERT INTO local_media_chunks VALUES(?,?,?)')
      const size = 1024 * 1024
      for (let i = 0; i < bytes.length; i += size) write.run(job.id, i / size, bytes.subarray(i, i + size))
    }
    const server = app.listen(0, '127.0.0.1')
    t.after(() => {
      server.closeAllConnections()
      server.close()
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
    const context = await browser.newContext({
      hasTouch: true,
      viewport: { width: 1440, height: 960 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    const page = await context.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(6500)
    let failOnce = false
    let missingSource = false
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) {
        errors.push('External browser request')
        return route.abort()
      }
      if (failOnce && url.pathname === before.result.url && !url.search) {
        failOnce = false
        return route.fulfill({ status: 404 })
      }
      if (!qa && url.pathname.startsWith('/api/local-media/download/') && url.search === '?view=thumb')
        return route.fulfill({ path: 'public/optics.png' })
      if (missingSource && url.pathname === '/api/local-media/history')
        return route.fulfill({ json: [before] })
      return route.continue()
    })
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const library = page.getByRole('dialog', { name: 'Local library' })
    const action = (name: string) => library.getByRole('button', { name, exact: true })
    const slider = page.getByRole('slider', { name: 'Image comparison divider' })
    const input = library.getByRole('textbox', { name: 'Local prompt' })
    const tile = (i: number) => library.locator('.lmOpenTile').nth(i)
    const card = (side: string) => library.getByRole('article', { name: side + ' version' })
    const open = async () => {
      if ((await btn('Open navigation').isVisible()) && !(await btn('Local library').isVisible()))
        await btn('Open navigation').click()
      await btn('Local library').click()
      await tile(0).waitFor()
    }
    const shot = async (name: string) => {
      if (!qa) return
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
    }
    const audit = async (name: string) => {
      if (!qa) return
      const { AxeBuilder } = await import('@axe-core/playwright')
      const { violations } = await new AxeBuilder({ page })
        .include('.lvCompare')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      writeFileSync(join(evidence, 'axe-' + name + '.json'), JSON.stringify(violations, null, 2))
      t.diagnostic(name + ' WCAG automated findings ' + violations.length)
    }
    const fit = async () => {
      const overflow = await library
        .locator(
          'header:visible,.lvPair:visible,.lvControls:visible,.lvVersion:visible,.lvInfo:visible,.lmBulk:visible,.lvReference:visible',
        )
        .evaluateAll((els) =>
          els
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => [e.className, e.scrollWidth, e.clientWidth]),
        )
      assert.deepEqual(overflow, [])
      assert.ok(await library.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    }
    try {
      await page.goto(origin + '/lab#access=' + pass())
      await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
      await open()
      await action('Select').click()
      await tile(0).click()
      assert.equal(await action('Compare').count(), 0)
      await tile(1).click()
      failOnce = true
      await action('Compare').click()
      await action('Retry comparison').waitFor()
      await shot('compare-failure')
      await action('Retry comparison').click()
      await slider.waitFor()
      assert.equal(await slider.inputValue(), '50')
      assert.equal(await library.getByAltText('Before image').getAttribute('src'), before.result.url)
      assert.equal(await library.getByAltText('After image').getAttribute('src'), after.result.url)
      assert.equal(await card('Before').locator('p').textContent(), before.prompt)
      const original = records[0].bytes
      assert.ok(
        (await card('Before').innerText()).includes(
          original.readUInt32BE(16) + ' × ' + original.readUInt32BE(20),
        ),
      )
      await fit()
      await shot('compare-desktop')
      await audit('desktop')
      await slider.press('ArrowRight')
      assert.equal(await slider.inputValue(), '51')
      await slider.press('Home')
      assert.equal(await action('After').getAttribute('aria-pressed'), 'true')
      await slider.press('End')
      assert.equal(await action('Before').getAttribute('aria-pressed'), 'true')
      await action('Split').click()
      const bounds = (await slider.boundingBox())!
      await page.mouse.move(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.5)
      await page.mouse.down()
      await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + bounds.height * 0.4, { steps: 6 })
      await page.mouse.up()
      assert.ok(Math.abs(Number(await slider.inputValue()) - 70) < 3)
      await action('Swap sides').click()
      assert.equal(await library.locator('.lvLeft').getAttribute('src'), after.result.url)
      assert.ok(Math.abs(Number(await slider.inputValue()) - 30) < 3)
      await action('Prompt changes').click()
      await library.locator('.lvChanges p ins').first().waitFor()
      assert.ok(await library.locator('.lvChanges p del').count())
      await shot('compare-prompts')
      await action('Versions').click()
      await action('Expand output').click()
      await page.keyboard.press('Escape')
      await action('Expand output').waitFor()
      await page.keyboard.press('Escape')
      await action('Compare').waitFor()
      assert.equal(await library.locator('.lmOpenTile[aria-pressed="true"]').count(), 2)
      await page.setViewportSize({ width: 390, height: 844 })
      await fit()
      await shot('compare-selection')
      await action('Compare').tap()
      await slider.waitFor()
      await shot('compare-phone')
      await audit('phone')
      const cdp = await page.context().newCDPSession(page)
      const box = (await slider.boundingBox())!
      for (let i = 0; i <= 6; i++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: i ? 'touchMove' : 'touchStart',
          touchPoints: [{ x: box.x + box.width * (0.5 - i * 0.04), y: box.y + box.height * 0.5 }],
        })
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      assert.ok(
        Math.abs(Number(await slider.inputValue()) - 26) < 4,
        'Touch drag ended at ' + (await slider.inputValue()),
      )
      await action('Expand output').tap()
      await fit()
      await shot('compare-expanded-phone')
      await action('Exit expanded view').tap()
      await action('Split').tap()
      for (const viewport of [
        { width: 320, height: 568 },
        { width: 740, height: 375 },
        { width: 810, height: 1080 },
      ]) {
        await page.setViewportSize(viewport)
        await fit()
        await shot('compare-' + viewport.width)
      }
      await page.setViewportSize({ width: 390, height: 844 })
      await action('Before info').tap()
      await card('Before').getByRole('button', { name: 'Reuse prompt' }).tap()
      assert.equal(await input.inputValue(), before.prompt)
      assert.equal(await action('Remove reference').count(), 0)
      await action('Back to gallery').tap()
      await tile(0).tap()
      await action('Compare with source').waitFor()
      await shot('compare-linked')
      await action('Compare with source').tap()
      await slider.waitFor()
      await action('Back to preview').tap()
      await action('Compare with source').tap()
      await card('After').getByRole('button', { name: 'Use as reference' }).tap()
      assert.equal(await input.inputValue(), after.prompt)
      await input.fill('Keep the radio in place. Add a pale moon above the horizon.')
      await action('Video').tap()
      assert.equal(await action('Remove reference').count(), 0)
      await action('Image').tap()
      await action('Remove reference').waitFor()
      await fit()
      await shot('compare-reference')
      assert.equal(starts.length, 0)
      missingSource = true
      await action('Generate locally').tap()
      await library.getByText('Test renderer stopped before dispatch.', { exact: false }).waitFor()
      assert.equal(starts.length, 1)
      assert.deepEqual(starts[0], {
        id: starts[0].id,
        kind: 'image',
        prompt: await input.inputValue(),
        chatId,
        referenceId: after.id,
      })
      await library.getByText('This still is unavailable.', { exact: false }).waitFor()
      assert.ok(await action('Generate locally').isDisabled())
      await shot('compare-missing-source')
      missingSource = false
      await action('Remove reference').tap()
      const plain = page.waitForResponse((r) => r.url().endsWith('/local-media/start'))
      await action('Generate locally').tap()
      await plain
      assert.equal(starts.length, 2)
      assert.deepEqual(starts[1], { id: starts[1].id, kind: 'image', prompt: await input.inputValue() })
      await page.reload()
      await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
      await open()
      await tile(1).tap()
      await action('Compare').tap()
      assert.equal(await tile(1).getAttribute('aria-pressed'), 'true')
      await tile(0).tap()
      await action('Compare').tap()
      await slider.waitFor()
      await action('Close local library').tap()
      assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM local_media_jobs').get()?.n, 2)
      assert.deepEqual(errors, [])
    } catch (e) {
      await shot('compare-test-error')
      t.diagnostic((await page.locator('body').innerText()).slice(0, 900))
      t.diagnostic(errors.join('; '))
      throw e
    }
  },
)
