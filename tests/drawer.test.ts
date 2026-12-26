import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { testWorkspace } from './testWorkspace'

test(
  'chat and workspace drawers follow touch, preserve hidden desktop state and contain keyboard focus',
  { skip: !existsSync('dist/index.html'), timeout: 100000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    const { createApp, pass } = await import('../server/app')
    const db = await import('../server/store')
    testWorkspace(db.data)
    const app = createApp().listen(0, '127.0.0.1')
    await once(app, 'listening')
    const address = app.address()
    assert(address && typeof address !== 'string')
    const browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : undefined,
      args: ['--disable-gpu'],
    })
    t.after(async () => {
      await browser.close()
      app.closeAllConnections()
      app.close()
      db.close()
    })
    const p = await browser.newPage({
      isMobile: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    })
    p.setDefaultTimeout(10000)
    const cdp = await p.context().newCDPSession(p)
    const button = (name: string) => p.getByRole('button', { name, exact: true })
    const swipe = async (x: number, y: number, dx: number, dy = 0, cancel = false) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let i = 1; i <= 8; i++)
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }],
        })
      await cdp.send('Input.dispatchTouchEvent', {
        type: cancel ? 'touchCancel' : 'touchEnd',
        touchPoints: [],
      })
      await p.waitForTimeout(95)
    }
    const shot = async (label: string) => {
      if (process.env.DRAWER_SHOTS === '1') await p.screenshot({ path: 'drawer-' + label + '.png' })
    }
    const errors: string[] = []
    p.on('pageerror', (e) => errors.push(e.message))
    await p.goto('http://127.0.0.1:' + address.port + '/lab#access=' + pass())
    const trigger = button('Open navigation')
    const input = p.getByRole('textbox', { name: 'Message', exact: true })
    const isHidden = async () =>
      assert.equal(await p.locator('.showSide, .crumb .hamb').getAttribute('aria-expanded'), 'false')
    const activeIn = (s: string) => p.evaluate((s) => !!document.activeElement?.closest(s), s)
    await input.waitFor({ timeout: 25000 })
    await p.evaluate(() => document.fonts.ready)
    await input.fill('Keep my draft.')
    // The empty chat rearranges once the draft has content. Target the live field.
    await input.tap()
    const area = await input.boundingBox()
    assert(area)
    const y = area.y + area.height / 2
    assert(await input.evaluate((el, y) => document.elementFromPoint(45, y) === el, y))
    await swipe(45, y, 200)
    assert.equal(new URL(p.url()).pathname, '/lab')
    await isHidden()
    await input.blur()
    await swipe(44, 172, 17, 160)
    await isHidden()
    await swipe(44, 172, 26)
    await isHidden()
    await swipe(44, 172, 215, 4, true)
    await isHidden()
    await swipe(44, 172, 210, 8)
    const chat = p.locator('#chatDrawer')
    await chat.waitFor({ state: 'visible' })
    assert(await activeIn('#chatDrawer'))
    assert(await p.locator('.studioMain').evaluate((e) => e.hasAttribute('inert')))
    for (let i = 0; i < 18; i++) {
      await p.keyboard.press(i % 3 === 0 ? 'Shift+Tab' : 'Tab')
      assert(await activeIn('#chatDrawer'))
    }
    await shot('chat')
    await p.locator('.chatShortcuts button').filter({ hasText: 'Search chats' }).first().tap()
    await p.locator('dialog[open]').waitFor()
    await p.keyboard.press('Escape')
    await p.locator('dialog[open]').waitFor({ state: 'hidden' })
    assert(await chat.isVisible())
    await p.keyboard.press('Tab')
    assert(await activeIn('#chatDrawer'))
    await p.keyboard.press('Escape')
    await trigger.waitFor()
    assert(await activeIn('.showSide'))
    assert.equal(await p.locator('[role="dialog"]').count(), 0)
    await trigger.tap()
    await swipe(230, 32, -182)
    await isHidden()
    assert.equal(await input.inputValue(), 'Keep my draft.')
    await button('Choose model').tap()
    await swipe(44, 172, 192)
    assert(await p.locator('dialog[open]').isVisible())
    await p.keyboard.press('Escape')
    await isHidden()
    await trigger.tap()
    await p.locator('.chatFoot button').filter({ hasText: 'Settings' }).first().tap()
    await button('Save defaults').waitFor()
    await swipe(44, 167, 192)
    const work = p.locator('#workspaceDrawer')
    await work.waitFor({ state: 'visible' })
    assert(await activeIn('#workspaceDrawer'))
    await shot('workspace')
    await p.keyboard.press('Escape')
    assert(await activeIn('.hamb'))
    await trigger.tap()
    await swipe(220, 33, -175)
    await isHidden()
    await button('Back to chat').tap()
    await input.waitFor()
    assert.equal(await input.inputValue(), 'Keep my draft.')
    await p.setViewportSize({ width: 1200, height: 760 })
    await button('Hide sidebar').click()
    await trigger.waitFor()
    assert(await activeIn('.showSide'))
    await p.keyboard.press('Tab')
    assert(!(await activeIn('#chatDrawer')))
    await p.keyboard.press('Escape')
    await isHidden()
    await p.setViewportSize({ width: 390, height: 844 })
    await trigger.waitFor()
    await isHidden()
    await trigger.tap()
    await chat.waitFor({ state: 'visible' })
    await p.setViewportSize({ width: 1200, height: 760 })
    await trigger.waitFor()
    // CSS can expose the trigger one frame before the matchMedia callback
    // commits the desktop drawer state. Assert the resulting inert sidebar.
    await p.locator('#chatDrawer[inert]').waitFor({ state: 'attached' })
    await trigger.click()
    await button('Hide sidebar').waitFor()
    assert(await activeIn('#chatDrawer'))
    assert.deepEqual(errors, [])
  },
)
