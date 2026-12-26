import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { testWorkspace } from './testWorkspace'

test(
  'chat sheets dismiss by the handle, retain unsaved edits and accept the next tap',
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
    const requests: string[] = []
    p.on('request', (r) => {
      if (r.method() === 'POST' && /\/(?:chat\/send|local-media\/start|imgn\/generate)$/.test(r.url()))
        requests.push(r.url())
    })
    await p.goto('http://127.0.0.1:' + address.port + '/lab#access=' + pass())
    const input = p.getByRole('textbox', { name: 'Message', exact: true })
    await input.waitFor({ timeout: 30000 })
    const panel = p.locator('dialog[open]')
    const pull = async (amount: number, cancel = false) => {
      const box = await panel.locator('[data-sheet-handle]').boundingBox()
      assert(box)
      await swipe(box.x + box.width * 0.45, box.y + box.height * 0.5, 0, amount, cancel)
    }
    await input.fill('hey open tools')
    await button('Use chat').tap()
    assert.equal(await button('Use chat').count(), 0)
    await input.fill('could you open tools')
    await button('Send message').tap()
    const filter = p.getByLabel('Filter tools')
    await filter.waitFor()
    await pull(155, true)
    await pull(18)
    assert(await panel.isVisible())
    await filter.fill('gallery')
    await button('imgnAI gallery').tap()
    await p.locator('.katanaSheet[open]').waitFor()
    await pull(150)
    await panel.waitFor({ state: 'hidden' })
    await button('Choose model').tap()
    await panel.waitFor({ state: 'visible' })
    await pull(161)
    await panel.waitFor({ state: 'hidden' })
    await input.fill('make me an image of a radio, keep it private')
    await button('Send message').tap()
    await button('Edit prompt').tap()
    const edit = panel.locator('textarea').first()
    await edit.fill('keep my edits')
    let prompted = false
    p.once('dialog', async (d) => {
      prompted = true
      await d.dismiss()
    })
    await pull(142)
    assert(prompted)
    assert.equal(await edit.inputValue(), 'keep my edits')
    await p.keyboard.press('Escape')
    assert.deepEqual(requests, [])
  },
)
