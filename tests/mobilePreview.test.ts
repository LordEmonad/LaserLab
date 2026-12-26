import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { testWorkspace } from './testWorkspace'

test(
  'mobile preview isolates focus, minimizes without losing the frame and leaves room for the keyboard',
  { skip: !existsSync('dist/index.html'), timeout: 90000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    store.saveProject({
      id: randomUUID(),
      name: 'Relay',
      target: resolve('tests/fixtures/orbit-after'),
      kind: 'repository',
      adapter: 'game',
      environment: 'Test',
      goals: '',
    })
    const app = createApp().listen(0, '127.0.0.1')
    await once(app, 'listening')
    const address = app.address()
    assert(address && typeof address !== 'string')
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(async () => {
      await browser.close()
      app.closeAllConnections()
      app.close()
      store.close()
    })
    const page = await browser.newPage({
      isMobile: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    })
    page.setDefaultTimeout(10000)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const chat = page.locator('.studioMain')
    await page.goto('http://127.0.0.1:' + address.port + '/lab#access=' + pass())
    await button('Choose project folder').tap()
    await page.locator('dialog .pickLine').filter({ hasText: 'Relay' }).tap()
    await button('Start preview').tap()
    const frame = page.frameLocator('iframe[title="Project preview"]').locator('#state')
    await frame.waitFor()
    await frame.evaluate((node) => node.setAttribute('data-still-open', 'yes'))
    assert(await chat.evaluate((e) => e.hasAttribute('inert')))
    assert(await button('Back to chat').evaluate((e) => document.activeElement === e))
    for (const width of [320, 950, 390]) {
      await page.setViewportSize({ width, height: 844 })
      const fit = await page.locator('.previewPane :is(button,a):visible').evaluateAll((items) =>
        items.every((el) => {
          const r = el.getBoundingClientRect()
          return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth
        }),
      )
      assert(fit, 'Every preview control fits at ' + width)
    }
    await page.keyboard.press('Escape')
    const restore = button('Show preview')
    await restore.waitFor()
    assert(await restore.evaluate((e) => !!e.closest('.chatHead') && document.activeElement === e))
    assert(!(await chat.evaluate((e) => e.hasAttribute('inert'))))
    await restore.tap()
    assert.equal(await frame.getAttribute('data-still-open'), 'yes')
    await button('Back to chat').tap()
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x ? [{ x, y: 172 }] : [] })
    await touch('touchStart', 44)
    for (let x = 68; x <= 260; x += 24) await touch('touchMove', x)
    await touch('touchEnd')
    await button('Local library').tap()
    const library = page.getByRole('dialog', { name: 'Local library' })
    await library.waitFor()
    // The iOS visual viewport shrinks and pans independently of the document.
    await page.evaluate(() => {
      Object.defineProperties(visualViewport!, { height: { value: 341 }, offsetTop: { value: 77 } })
      visualViewport!.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(
      () => document.documentElement.style.getPropertyValue('--ll-height') === '341px',
    )
    const box = await library.boundingBox()
    assert(box && box.y >= 77 && box.y + box.height <= 418)
  },
)
