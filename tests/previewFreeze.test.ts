import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { test } from 'node:test'
import { chromium, webkit } from 'playwright'
import { PNG } from 'pngjs'
import { testWorkspace } from './testWorkspace'

test(
  'mark the playing frame before the preview loses focus',
  { skip: !existsSync('dist/index.html'), timeout: 90000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'mock-screenshot'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const base = testWorkspace(store.data)
    const target = await mkdtemp(resolve('tests/fixtures', 'pinpoint-play-'))
    await writeFile(
      join(target, 'index.html'),
      `<!doctype html>
    <style>body{margin:0}canvas{position:fixed;inset:0;width:100%;height:100%}
    input{position:fixed;left:10px;top:10px;width:80px;height:50px;background:red}</style>
    <canvas id="sea" width="390" height="844" tabindex="0"></canvas>
    <input type="password" value="private" id="secret">
    <script>
    const paint=color=>{const c=sea.getContext('2d');c.fillStyle=color;c.fillRect(0,0,390,844)}
    paint('black')
    sea.onclick=()=>{sea.focus();paint('#00ccff');document.title='Playing'}
    window.onblur=()=>{paint('red');document.title='Paused'}
    </script>`,
    )
    store.saveProject({
      id: randomUUID(),
      name: 'Playfield',
      target,
      kind: 'repository',
      environment: 'Test',
      adapter: 'game',
      goals: '',
    })
    store.configure({ ...store.settings(), budget: 1 })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(async () => {
      server.closeAllConnections()
      server.close()
      store.close()
      await rm(target, { recursive: true, force: true, maxRetries: 3 })
      await rm(base, { recursive: true, force: true, maxRetries: 3 })
    })
    const addr = server.address()
    assert(addr && typeof addr !== 'string')
    const origin = 'http://127.0.0.1:' + addr.port
    const verify = (url: string) => {
      const picture = PNG.sync.read(Buffer.from(url.split(',')[1], 'base64'))
      const at = (x: number, y: number) =>
        picture.data.subarray((picture.width * y + x) * 4, (picture.width * y + x) * 4 + 3).toString('hex')
      assert.equal(at(100, 150), '00ccff', 'paused red canvas or missing game')
      assert.equal(at(34, 25), '00ccff', 'private input must be omitted')
      return picture
    }
    for (const engine of [chromium, webkit]) {
      const mobile = engine === webkit
      await t.test(engine.name(), { skip: mobile && !existsSync(webkit.executablePath()) }, async (sub) => {
        const browser = await engine.launch({
          channel: !mobile && process.platform === 'win32' ? 'msedge' : undefined,
        })
        sub.after(() => browser.close())
        const page = await browser.newPage({
          viewport: mobile ? { width: 390, height: 844 } : { width: 1400, height: 940 },
          isMobile: mobile,
          hasTouch: mobile,
          serviceWorkers: 'block',
        })
        page.setDefaultTimeout(9000)
        const btn = (name: string) => page.getByRole('button', { name, exact: true })
        const fire = async (name: string) => (mobile ? btn(name).tap() : btn(name).click())
        let requests = 0
        page.on('request', (r) => {
          if (/\/api\/chat\/(send|[^/]+\/steer)$/.test(r.url())) requests++
        })
        await page.goto(origin + '/lab#access=' + pass())
        await fire('Choose project folder')
        await page.locator('dialog .pickLine').filter({ hasText: 'Playfield' }).click()
        await fire('Start preview')
        const frame = page.frameLocator('iframe[title="Project preview"]')
        const sea = frame.locator('#sea')
        await sea.waitFor()
        await fire('Phone')
        const enter = async () => {
          if (mobile) await sea.tap()
          else await sea.click()
          assert.equal(await sea.evaluate(() => document.title), 'Playing')
          await fire('Point out an issue')
          const image = page.getByRole('img', { name: 'Frozen preview for marking' })
          await image.waitFor()
          verify((await image.getAttribute('src'))!)
          return btn('Pick a spot in the preview')
        }
        const pick = await enter()
        await page.waitForTimeout(200)
        const rect = await pick.boundingBox()
        assert(rect)
        const position = { x: rect.width * 0.29, y: rect.height * 0.71 }
        if (mobile) await pick.tap({ position })
        else await pick.click({ position })
        const review = page.getByRole('group', { name: 'Review preview capture' })
        await review.waitFor()
        assert.match(await review.innerText(), /canvas#sea/)
        const marked = verify((await review.locator('img').getAttribute('src'))!)
        const x = Math.floor(marked.width * 0.29),
          y = Math.floor(marked.height * 0.71)
        const ring = Array.from({ length: 10 }, (_, i) => (y * marked.width + x + 7 + i) * 4)
        assert(
          ring.some((i) => marked.data[i + 1] < 160 && marked.data[i + 2] > 220),
          'missing marker at scaled coordinates',
        )
        await fire('Cancel selection')
        await page.locator('.previewStill').waitFor({ state: 'detached' })
        const next = await enter()
        await next.press('ArrowRight')
        await next.press('Enter')
        await review.waitFor()
        await fire('Add to chat')
        await btn('Remove preview-original.png').waitFor()
        assert.match(await page.getByRole('textbox', { name: 'Message' }).inputValue(), /390 × 844/)
        assert.equal(requests, 0)
      })
    }
  },
)
