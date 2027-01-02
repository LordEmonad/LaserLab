import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'

test(
  'phone · studio navigation, schedules and audit budgets remain reachable',
  { skip: !existsSync('dist/index.html'), timeout: 55000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    // Only show illustrative folder metadata. The test does not read the host project.
    store.saveProject({
      id: randomUUID(),
      name: 'Orbit playtest',
      kind: 'repository',
      target: 'Projects/Orbit/flight-demo',
      adapter: 'game',
      environment: 'Test',
      goals: '',
    })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    const page = await browser.newPage({
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
      viewport: { width: 390, height: 844 },
    })
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    page.setDefaultTimeout(6500)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const fit = async (selector: string) => {
      const issues = await page.evaluate((selector) => {
        const issues: string[] = []
        if (document.body.scrollWidth > innerWidth) issues.push('page overflow')
        for (const el of document.querySelectorAll<HTMLElement>(selector)) {
          if (!el.offsetHeight) continue
          const r = el.getBoundingClientRect()
          if (r.x < -1 || r.right > innerWidth + 1) issues.push(el.tagName + ' overflow')
          if (el.matches('button, select, textarea, input:not([type=checkbox])') && r.height < 43)
            issues.push(el.tagName + ' touch target')
          if (
            el.matches('select, textarea, input:not([type=checkbox])') &&
            parseFloat(getComputedStyle(el).fontSize) < 16
          )
            issues.push(el.tagName + ' text size')
        }
        return issues
      }, selector)
      assert.deepEqual(issues, [])
    }
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({ path: '.data/qa/phone-' + name + '.png', animations: 'disabled' })
    }
    try {
      await page.goto('http://127.0.0.1:' + address.port + '/lab#access=' + pass())
      await button('Open navigation').tap()
      if (process.env.PHONE_STYLE === '1') {
        const style = await page.addStyleTag({ path: 'src/phoneLab.css' })
        await style.evaluate((el) => document.head.prepend(el))
      }
      await button('Task studio').tap()
      await page.getByLabel('Source folder').waitFor()
      await page.evaluate(() => document.fonts.ready)
      await shot('studio')
      const sizes = [
        [360, 780],
        [390, 844],
        [430, 932],
      ]
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height })
        for (const tab of ['Branches', 'Checks', 'Replay', 'History', 'Routines']) {
          await button(tab).tap()
          await page.locator('.workbench nav button.on').filter({ hasText: tab }).waitFor()
          assert.equal(await page.locator('.workbench nav button').count(), 5)
          await fit('.workbench :is(button, input, select, textarea, .studioCard)')
        }
        const first = page.getByLabel('First run')
        const date = await first.boundingBox()
        assert(date && date.width >= 265, 'date and time need a full row')
        await page.locator('select:has(option[value="prompt"])').selectOption('prompt')
        await page.locator('input[name="budget"]').waitFor()
        await fit('.workbench :is(button, input, select, textarea)')
        await page.locator('select:has(option[value="prompt"])').selectOption('verify')
      }
      await button('Back to chat').tap()
      await button('Open navigation').tap()
      await page.locator('aside button').filter({ hasText: 'Settings' }).first().tap()
      await button('Save limits').waitFor()
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height })
        await fit('.main :is(button, input, select, table)')
        assert(
          await page
            .locator('.main table')
            .first()
            .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        )
        if (width === 390) await shot('settings')
      }
      await page.getByLabel('Workspace lifetime limit ($)').fill('1')
      await button('Save limits').tap()
      await page.getByText('Limits saved').waitFor()
      assert.equal(store.settings().budget, 1)
      const unlimited = page.getByRole('switch', { name: 'No spending limit' })
      assert.equal(await unlimited.getAttribute('aria-checked'), 'false')
      await page.getByLabel('Set a separate limit per audit or chat turn').check()
      await page.getByLabel('Limit per audit or chat turn ($)').fill('0.5')
      await unlimited.tap()
      assert.equal(await unlimited.getAttribute('aria-checked'), 'true')
      assert.equal(store.settings().budget, 1)
      await unlimited.tap()
      assert.equal(await page.getByLabel('Limit per audit or chat turn ($)').inputValue(), '0.5')
      await unlimited.tap()
      await button('Save limits').tap()
      await page.getByText('Limits saved').waitFor()
      assert.equal(store.settings().budget, null)
      assert.equal(store.settings().perRun, null)
      await unlimited.tap()
      assert.equal(await page.getByLabel('Workspace lifetime limit ($)').inputValue(), '0')
      await button('Save limits').tap()
      await page.getByText('Limits saved').waitFor()
      assert.equal(store.settings().budget, 0)
      await button('Open navigation').tap()
      await page.locator('aside.visible').waitFor()
      await fit('aside.visible button')
      await button('Projects').tap()
      await button('Add project').tap()
      await page.getByRole('dialog').waitFor()
      await fit('dialog :is(button, textarea, select, input)')
      await button('Close').tap()
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
      server.closeAllConnections()
      server.close()
      store.close()
    }
  },
)
