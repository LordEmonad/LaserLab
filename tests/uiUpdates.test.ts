import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright'

test(
  'phone · replace styles in place, keep drafts, upgrade an idle tab once',
  {
    skip: !existsSync('dist/index.html'),
    timeout: 55000,
  },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'mock-ui-update'
    const { createApp, pass } = await import('../server/app')
    const app = createApp().listen(0, '127.0.0.1')
    await once(app, 'listening')
    const addr = app.address()
    assert(addr && typeof addr !== 'string')
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        reducedMotion: 'reduce',
      })
      page.setDefaultTimeout(6000)
      await page.clock.install()
      const html = readFileSync('dist/index.html', 'utf8')
      const css = html.match(/href="(\/assets\/[\w-]+\.css)"/)?.[1]
      const js = html.match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1]
      assert(css && js)
      const updated = html.replace(css, '/assets/style-latest.css')
      let next = updated,
        navigations = 0
      await page.route('**/assets/style-latest.css', (r) =>
        r.fulfill({
          contentType: 'text/css',
          body: readFileSync('dist' + css, 'utf8') + '\n:root{--arrived:yes}',
        }),
      )
      await page.route('**/assets/bad.css', (r) => r.abort())
      await page.route('**/lab', (r) => {
        if (r.request().isNavigationRequest()) {
          navigations++
          // Deliberately serve the old version on reload to exercise loop protection.
          return r.continue()
        }
        return r.fulfill({ contentType: 'text/html', body: next })
      })
      await page.goto('http://127.0.0.1:' + addr.port + '/lab#access=' + pass())
      const input = page.getByRole('textbox', { name: 'Message' })
      await input.waitFor()
      await input.fill('Keep this draft on my phone')
      const check = async () => {
        const seen = page.waitForResponse(
          (r) => r.url().endsWith('/lab') && !r.request().isNavigationRequest(),
        )
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        await seen
      }
      await check()
      await page.waitForFunction(
        () => getComputedStyle(document.documentElement).getPropertyValue('--arrived') === 'yes',
      )
      assert.equal(await input.inputValue(), 'Keep this draft on my phone')
      assert.equal(navigations, 1)
      next = html.replace(css, '/assets/bad.css')
      const missed = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/bad.css'))
      await check()
      await missed
      await page.waitForFunction(() => document.querySelectorAll('link[rel=stylesheet]').length === 1)
      assert.equal(
        await page.locator('link[rel=stylesheet]').getAttribute('href'),
        '/assets/style-latest.css',
      )
      next = updated.replace(js, '/assets/index-next.js')
      await check()
      const update = page.locator('.uiUpdate')
      await update.waitFor({ state: 'attached' })
      await input.blur()
      assert.equal(await update.isDisabled(), true)
      await page.clock.fastForward(65000)
      assert.equal(await input.inputValue(), 'Keep this draft on my phone')
      assert.equal(navigations, 1)
      await page.getByRole('button', { name: 'Open navigation' }).click()
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({ path: '.data/qa/protected-update.png', animations: 'disabled' })
      await page.getByRole('button', { name: 'Hide sidebar' }).click()
      await input.fill('')
      await input.blur()
      await page.locator('[data-idle-reload]').waitFor()
      const reloaded = page.waitForEvent('framenavigated', (f) => f === page.mainFrame())
      await page.clock.fastForward(35000)
      await reloaded
      await input.waitFor()
      assert.equal(navigations, 2)
      await check()
      await update.waitFor({ state: 'attached' })
      const repeat = page.waitForResponse((r) => r.url().endsWith('/lab'))
      await page.clock.fastForward(65000)
      await repeat
      assert.equal(navigations, 2)
    } finally {
      await browser.close()
      app.closeAllConnections()
      app.close()
    }
  },
)
