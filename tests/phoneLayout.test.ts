import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve, relative } from 'node:path'
import { chromium } from 'playwright'
import type { ChatTurn } from '../chat'

test(
  'phone · chat, uploads, project map, review and keyboard-height changes',
  {
    skip: !existsSync('dist/index.html'),
    timeout: 60000,
  },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'mock-mobile-layout'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const base = resolve('tests/fixtures')
    const target = await mkdtemp(join(base, 'localqa-'))
    const project = randomUUID()
    await writeFile(join(target, 'flight.js'), 'function drawFlight(){ return "Orbit" }')
    store.configure({ ...store.settings(), budget: 1 })
    store.saveProject({
      id: project,
      name: 'Orbit',
      target,
      kind: 'repository',
      environment: 'Test',
      adapter: 'game',
      goals: '',
    })
    const now = Date.now()
    const title = 'Tune the flight controls'
    const turn: ChatTurn = {
      id: randomUUID(),
      project,
      model: 'fortytwo/laser-blue',
      effort: 'medium',
      attachments: [],
      prompt: 'Make the ship respond faster when I tap.',
      start: now - 12700,
      end: now,
      status: 'Draft ready',
      web: false,
      actions: [],
      omitted: 0,
      sources: [],
      usage: { input: 1800, output: 700, cached: 0, searches: 0, hold: 0, calls: 2, cost: 0.0004 },
      answer: [
        'The new handler responds on **the first touch**. Keyboard controls stay the same.',
        '',
        '~~~js',
        'ship.addEventListener("pointerdown", launchShip, { passive: true })',
        '~~~',
        '',
        '| Input | Trigger |',
        '| --- | --- |',
        '| Touch | First contact |',
        '| Keyboard | Space |',
      ].join('\n'),
      activity: [
        { at: now - 12000, label: 'Read flight.js' },
        { at: now - 3900, label: 'Checking original and draft' },
        { at: now, label: 'Draft ready' },
      ],
      steering: [
        { id: randomUUID(), at: now - 7300, text: 'Keep the space bar too.', picked: now - 6500, call: 2 },
      ],
      patch: {
        state: 'pending',
        paths: ['flight.js'],
        checks: [
          { name: 'JavaScript syntax', before: 'passed', after: 'passed', detail: 'No diagnostics.' },
          { name: 'Unit tests', before: 'skipped', after: 'skipped', detail: 'No matching test files.' },
        ],
        baseline: 0,
        candidate: 0,
        notes: [],
        previewable: true,
        diff: '--- a/flight.js\n+++ b/flight.js\n@@ -2 +2 @@\n-ship.onclick = launchShip\n+ship.onpointerdown = launchShip',
      },
    }
    store.writeChat({ id: randomUUID(), title, updated: now, turns: [turn] })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    assert(addr && typeof addr !== 'string')
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: 'reduce',
    })
    page.setDefaultTimeout(6000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({ path: '.data/qa/phone-' + name + '.png', animations: 'disabled' })
    }
    const fit = async (...selectors: string[]) => {
      const over = await page.evaluate((selectors) => {
        return selectors
          .flatMap((s) =>
            Array.from(document.querySelectorAll<HTMLElement>(s)).map((e) => ({
              selector: s,
              width: e.clientWidth,
              content: e.scrollWidth,
            })),
          )
          .filter((r) => r.content > r.width + 1)
      }, selectors)
      assert.deepEqual(over, [])
    }
    const sizes = [
      [390, 844],
      [320, 568],
      [360, 780],
      [430, 932],
    ]
    const resize = async (width: number, height: number) => {
      await page.setViewportSize({ width, height })
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      )
    }
    const keyboard = async (height: number) => {
      await page.evaluate((h) => {
        if (h) document.documentElement.style.setProperty('--ll-height', h + 'px')
        else document.documentElement.style.removeProperty('--ll-height')
      }, height)
    }
    try {
      await page.goto('http://127.0.0.1:' + addr.port + '/lab#access=' + pass())
      const input = page.getByRole('textbox', { name: 'Message' })
      await input.waitFor()
      await page.evaluate(() => document.fonts.ready)
      for (const [width, height] of sizes) {
        await resize(width, height)
        await shot(width === 390 ? 'home' : 'home-' + width)
        await fit('body', '.chatHead', '.composerTools', '.starterRow', '.starterRow button')
        assert(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 16))
        const send = await btn('Send message').boundingBox()
        assert(send && send.x >= 0 && send.x + send.width <= width && send.y + send.height <= height)
      }
      await resize(390, 844)
      const inspection =
        'Start the built-in preview, inspect the game at desktop and mobile sizes, and report usability issues.'
      await input.fill(inspection)
      await btn('Choose a project to preview from message').tap()
      await page.getByRole('dialog', { name: 'Work in a folder' }).waitFor()
      await btn('Close').tap()
      assert.equal(await input.inputValue(), inspection)
      await btn('Use chat').tap()
      assert.equal(await btn('Send message').count(), 1)
      await input.fill('Preview this game and fix its controls.')
      assert.equal(await btn('Send message').count(), 1)
      await input.clear()
      await btn('Choose model').tap()
      await page.getByRole('dialog').waitFor()
      await shot('models')
      await fit('.chatSheet', '.pickLine')
      await btn('Close').tap()
      const file = page.waitForEvent('filechooser')
      await btn('Attach files').tap()
      await (
        await file
      ).setFiles({ name: 'controls.md', mimeType: 'text/plain', buffer: Buffer.from('Flight controls') })
      await btn('Remove controls.md').tap()
      await btn('Open navigation').tap()
      await btn(title).waitFor()
      await shot('nav')
      await btn(title).tap()
      await btn('Play draft').waitFor()
      await input.fill(inspection)
      await btn('Inspect with Browser & computer').waitFor()
      await fit('.previewShortcut', '.composerTools')
      await input.fill('Start preview')
      await btn('Open project preview').waitFor()
      await input.clear()
      await page.locator('.finishChanges summary').tap()
      await shot('chat')
      await page.locator('.finishChanges summary').tap()
      for (const [width, height] of sizes) {
        await resize(width, height)
        await fit(
          'body',
          '.chatHead',
          '.transcript',
          '.finishReport',
          '.reviewActions',
          '.composerTools',
          '.sendNote',
        )
        await input.tap()
        await input.fill('Keep the controls.\n'.repeat(7))
        await keyboard(354)
        const box = await input.boundingBox()
        assert(box && box.y >= 0 && box.y + box.height <= 354)
        const send = await btn('Send message').boundingBox()
        assert(send && send.y + send.height <= 354 && send.x + send.width <= width)
        if (width === 320) await shot('keyboard')
        await keyboard(0)
        await input.clear()
      }
      await resize(390, 844)
      await btn('Project files & notes').tap()
      await page.getByRole('searchbox', { name: 'Search project map' }).fill('drawFlight')
      await shot('map')
      await fit('.chatSheet', '.projectMap', '.mapSymbols')
      await page.getByRole('button', { name: /Add drawFlight from/ }).tap()
      assert.match(await input.inputValue(), /flight\.js:1/)
      await page.locator('.trace summary').tap()
      await page.locator('.traceBody').waitFor()
      await fit('.transcript', '.trace')
      assert.deepEqual(errors, [])
    } catch (e) {
      await shot('error')
      throw e
    } finally {
      await browser.close()
      server.closeAllConnections()
      server.close()
      store.close()
      assert.match(relative(base, target), /^localqa-[\w-]+$/)
      await rm(target, { recursive: true, force: true })
    }
  },
)
