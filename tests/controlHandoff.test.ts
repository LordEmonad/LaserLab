import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'

test(
  'chat hands the current request to a reviewed target without opening or billing',
  {
    timeout: 45000,
    skip: !existsSync('dist/index.html'),
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const server = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      server.close()
      store.close()
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      permissions: [],
    })
    page.setDefaultTimeout(8000)
    const unexpected: string[] = []
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin !== origin || u.pathname.startsWith('/api/control/') || u.pathname === '/api/chat/send') {
        unexpected.push(u.pathname)
        return route.abort()
      }
      return route.continue()
    })
    await page.goto(origin + '/lab#access=' + pass())
    const draft = page.getByRole('textbox', { name: 'Message', exact: true })
    const panel = page.locator('.ctlPanel')
    const button = (name: string) => panel.getByRole('button', { name, exact: true })
    for (const [request, target, goal] of [
      ['Use the practice browser to click Europa.', 'Practice', 'click Europa.'],
      [
        'Use the computer practice window to type Hello into Message.',
        'Practice',
        'type Hello into Message.',
      ],
      ['Open https://example.org and check the heading.', 'Web', 'check the heading.'],
      ['Click Play in the project browser.', 'Project', 'Click Play.'],
      ['Use my computer to check Calculator.', 'Open windows', 'check Calculator.'],
    ]) {
      await draft.fill(request)
      await page.locator('.previewShortcut').waitFor()
      await page.locator('.sendChat').click()
      await panel.waitFor()
      assert.equal(await button(target).getAttribute('aria-pressed'), 'true')
      assert.equal(await panel.getByLabel('Goal from chat').inputValue(), goal)
      if (target === 'Web')
        assert.equal(await panel.getByLabel('Public HTTPS address').inputValue(), 'https://example.org')
      if (target === 'Project') assert(await button('Open browser').isDisabled())
      if (target === 'Open windows') assert(await button('Connect window').isDisabled())
      await button('Close control panel').click()
      await panel.waitFor({ state: 'hidden' })
      assert.equal(await draft.inputValue(), request)
    }
    await page.getByRole('button', { name: 'Use chat', exact: true }).click()
    await page.locator('.previewShortcut').waitFor({ state: 'hidden' })
    assert.deepEqual(unexpected, [])
    assert.deepEqual(store.spending(), { spent: 0, reserved: 0 })
  },
)
