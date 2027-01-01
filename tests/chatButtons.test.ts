import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { chromium, webkit, type Locator, type Page } from 'playwright'
import { testWorkspace } from './testWorkspace'

async function round(button: Locator, diameter = 44) {
  await button.waitFor()
  const info = await button.evaluate((button) => {
    const rect = button.getBoundingClientRect()
    const icon = button.querySelector('svg')!.getBoundingClientRect()
    return {
      name: button.getAttribute('aria-label'),
      size: [rect.width, rect.height],
      radius: getComputedStyle(button).borderRadius,
      dx: (rect.left + rect.right - icon.left - icon.right) / 2,
      dy: (rect.top + rect.bottom - icon.top - icon.bottom) / 2,
    }
  })
  assert.deepEqual(info.size, [diameter, diameter], JSON.stringify(info))
  assert.equal(info.radius, '50%')
  assert(Math.abs(info.dx) < 1 && Math.abs(info.dy) < 1, JSON.stringify(info))
}

async function checkRow(p: Page, width: number, height: number) {
  await p.setViewportSize({ width, height })
  await p.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
  const tools = p.locator('.composerTools')
  await round(tools.locator('.voiceLaunch'))
  await round(tools.locator('.sendChat'))
  const geometry = await tools.evaluate((el) => ({
    bounds: el.getBoundingClientRect().toJSON(),
    visible: [...el.querySelectorAll('button')]
      .map((b) => b.getBoundingClientRect().toJSON())
      .filter((r) => r.width),
  }))
  const { bounds, visible } = geometry
  let previous = bounds.left
  for (const r of visible) {
    assert(r.left >= previous - 0.5 && r.right <= bounds.right + 0.5)
    assert(r.width >= 38 && r.height >= 44 && r.bottom <= height)
    assert.equal(r.top, bounds.top)
    previous = r.right
  }
  return visible.length
}

test(
  'composer controls stay round and the voice sheet fits touch devices',
  {
    skip: !existsSync('dist/index.html'),
    timeout: 90000,
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    process.env.FORTYTWO_API_KEY = 'no-provider-controls-fixture'
    const { createApp, pass } = await import('../server/app')
    const db = await import('../server/store')
    testWorkspace(db.data)
    db.configure({ ...db.settings(), budget: 1 })
    db.saveStudioConfig({ ...db.studioConfig().values, video: 'local' })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.closeAllConnections()
      server.close()
      db.close()
    })
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    for (const engine of [chromium, webkit]) {
      await t.test(
        engine.name(),
        { skip: engine === webkit && !existsSync(webkit.executablePath()) },
        async (ctx) => {
          const browser = await engine.launch({
            channel: engine === chromium && process.platform === 'win32' ? 'msedge' : undefined,
          })
          ctx.after(() => browser.close())
          const p = await browser.newPage({
            hasTouch: true,
            isMobile: true,
            reducedMotion: 'reduce',
            viewport: { width: 390, height: 844 },
          })
          p.setDefaultTimeout(10000)
          const button = (name: string) => p.getByRole('button', { name, exact: true })
          const input = p.getByRole('textbox', { name: 'Message', exact: true })
          // Use synthetic speech and an intercepted response to exercise in-call and
          // steering controls without capturing audio or contacting a provider.
          await p.route('**/api/voice/status', (r) =>
            r.fulfill({ json: { english: false, playback: false } }),
          )
          await p.addInitScript({
            content: `
            class Mic {
              start() { this.onstart?.() }
              abort() {}
              stop() {}
            }
            Object.defineProperties(window, {
              SpeechRecognition: { value: Mic },
              webkitSpeechRecognition: { value: Mic },
              speechSynthesis: { value: { getVoices: () => [], cancel() {}, speak() {} } },
              SpeechSynthesisUtterance: { value: class {} },
            })
          `,
          })
          await p.goto(origin + '/lab#access=' + pass())
          await input.waitFor()
          assert.equal(await p.evaluate(() => Reflect.get(window, 'SpeechRecognition')?.name), 'Mic')
          await p.evaluate(() => document.fonts.ready)
          for (const width of [320, 329, 359, 360, 375, 390, 412, 430, 640, 641, 768, 1024]) {
            assert.equal(await checkRow(p, width, width === 320 ? 568 : 844), 7)
          }
          await input.fill('Make a five second video of the ferry.')
          await p.locator('.lcNote button').filter({ hasText: 'Keep private' }).tap()
          assert.equal(await checkRow(p, 320, 270), 5)
          assert.equal(await checkRow(p, 844, 245), 5)
          await input.clear()
          await p.setViewportSize({ width: 320, height: 568 })
          await button('Voice').tap()
          await button('Live').tap()
          await button('Start with device voice').waitFor()
          for (const width of [320, 390, 768]) {
            await p.setViewportSize({ width, height: width === 320 ? 568 : 844 })
            await p.waitForFunction(() =>
              Array.from(document.querySelectorAll('dialog[open] button,dialog[open] select')).every((el) => {
                const r = el.getBoundingClientRect()
                return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth
              }),
            )
          }
          await button('Start with device voice').tap()
          await p.locator('.voicePanel.listening').waitFor()
          await round(button('Pause live voice'))
          await round(button('End live voice'))
          const end = await button('End live voice').boundingBox()
          assert(end)
          await p.touchscreen.tap(end.x + end.width / 2, end.y + end.height / 2)
          await p.locator('.voicePanel').waitFor({ state: 'hidden' })
          const id = randomUUID()
          const turn = {
            id: randomUUID(),
            model: 'fortytwo/laser-blue',
            effort: 'medium',
            prompt: 'Hello',
            answer: '',
            start: Date.now() - 180000,
            status: 'Waiting for output',
            activity: [{ at: Date.now() - 75000, label: 'Stream connected' }],
            lastPacket: Date.now(),
            lastOutput: undefined as number | undefined,
            attachments: [],
            web: false,
            actions: [],
            sources: [],
            omitted: 0,
            usage: { input: 0, output: 0, cached: 0, searches: 0, hold: 0, calls: 0, cost: 0 },
          }
          await p.route('**/api/chat/send', (r) =>
            r.fulfill({ json: { id, title: 'Test', turns: [turn], updated: turn.start } }),
          )
          await p.route('**/api/chat/' + id + '/live', (r) => r.fulfill({ json: turn }))
          await input.fill('Hello')
          await button('Send message').tap()
          await button('Steer').waitFor()
          const trace = p.locator('.trace summary')
          await trace.getByText(/No new output for 1m/).waitFor()
          assert.match(await trace.innerText(), /Packets only/)
          for (const width of [320, 359, 360, 375, 390, 768]) {
            assert.equal(await checkRow(p, width, 568), 4)
            assert(await button('Status').locator('span').isVisible())
            assert(await trace.evaluate((el) => el.scrollWidth <= el.clientWidth))
          }
          await trace.tap()
          await p
            .locator('.traceWait')
            .filter({ hasText: /no new model updates/ })
            .waitFor()
          turn.lastPacket = Date.now() - 60000
          await trace.getByText('Stream quiet').waitFor()
          turn.status = 'Receiving tool call'
          turn.lastOutput = turn.lastPacket = Date.now()
          const progress = p.getByRole('region', { name: 'Live progress' })
          await progress.getByText('Receiving tool call').waitFor()
          assert.match(await progress.innerText(), /Updated just now|Last update/)
          assert.match(await trace.innerText(), /Activity/)
          assert.equal(await p.locator('.traceWait').count(), 0)
          assert.doesNotMatch(await p.locator('.traceBody').innerText(), /Waiting for another update/)
          assert.match(await trace.innerText(), /events/)
          assert.match(await progress.locator('time').innerText(), /^3m/)
          const desktop = await browser.newPage({
            viewport: { width: 1320, height: 835 },
            reducedMotion: 'reduce',
          })
          await desktop.goto(origin + '/lab#access=' + pass())
          await round(desktop.locator('.voiceLaunch'), 38)
          await desktop.getByRole('button', { name: 'Hide sidebar' }).click()
          await round(desktop.locator('.voiceLaunch'), 38)
          await round(desktop.locator('.sendChat'), 38)
        },
      )
    }
  },
)
