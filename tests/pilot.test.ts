import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'

test(
  'chat · map a symbol, steer an in-flight draft, compare, play and annotate before applying',
  { timeout: 90000, skip: !existsSync('dist/index.html') },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'mock-browser-session-only'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 1 })
    const base = resolve('tests/fixtures')
    const target = await mkdtemp(join(base, 'localqa-'))
    const index = join(target, 'index.html')
    const original = [
      '<!DOCTYPE html><html lang="en"><head><title>Orbit</title><style>',
      'body{margin:0;height:100vh;display:grid;place-items:center;background:#17202b;color:white;font:16px system-ui}',
      'main{text-align:center}h1{font-size:3rem}button{padding:12px 40px;border:0;border-radius:24px}',
      '</style></head><body><main><small>ORBIT  /  01</small><h1>Launch</h1>',
      '<button>Play</button></main><script src="game.js"></script></body></html>',
    ].join('\n')
    await writeFile(index, original)
    await writeFile(
      join(target, 'game.js'),
      [
        'function drawGame() {',
        '  document.querySelector("h1").textContent = "Playing"',
        '  console.error("Missing orbit texture")',
        '}',
        'document.querySelector("button").onclick = drawGame',
      ].join('\n'),
    )
    store.saveProject({
      id: randomUUID(),
      name: 'Orbit',
      target,
      kind: 'repository',
      environment: 'Test',
      adapter: 'game',
      goals: '',
    })
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    assert(addr && typeof addr !== 'string')
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    page.setDefaultTimeout(9500)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const message = page.getByRole('textbox', { name: 'Message' })
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({ animations: 'disabled', path: '.data/qa/pilot-' + name + '.png' })
    }
    const steer = 'Keep the controls. Use a blue sky instead of red.'
    const real = global.fetch
    const calls: string[] = []
    // Keep the first stream open until the interface acknowledges a queued instruction.
    let release!: () => void
    const queued = new Promise<void>((done) => (release = done))
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const req = JSON.parse(String(init?.body))
      const n = calls.push(JSON.stringify(req.messages))
      assert(n <= 3)
      const packet = (data: object) => new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n')
      const args = {
        name: '',
        css:
          n === 1
            ? 'body{background:#ab2517}'
            : [
                'body{background:radial-gradient(ellipse at 50% 82%,#2c79d6,#111e47 60%,#080d20)}',
                'main:before{content:"";display:block;width:12rem;height:12rem;border-radius:50%;margin:auto;',
                'background:radial-gradient(at 36% 22%,#efffff,#52d4fe 29%,#2736aa 65%,#090c2f);box-shadow:0 0 90px #568aff}',
                'small{display:block;margin-top:3rem;letter-spacing:0.4em}button{background:#9df2ff;font-weight:700}',
              ].join('\n'),
        javascript:
          'document.querySelector("h1").textContent = "' + (n === 1 ? 'Sunset' : 'Blue orbit') + '"',
      }
      const tool = {
        id: 'draft' + n,
        index: 0,
        type: 'function',
        function: { name: 'propose_visual_upgrade', arguments: JSON.stringify(args) },
      }
      return new Response(
        new ReadableStream({
          async start(controller) {
            if (n === 1) {
              controller.enqueue(
                packet({ choices: [{ delta: { content: 'I am adjusting the launch screen.' } }] }),
              )
              await queued
            }
            const answer =
              n < 3
                ? { delta: { tool_calls: [tool] }, finish_reason: 'tool_calls' }
                : {
                    delta: { content: 'The draft keeps the controls and adds a blue sky.' },
                    finish_reason: 'stop',
                  }
            controller.enqueue(packet({ choices: [answer] }))
            controller.enqueue(
              packet({ usage: { prompt_tokens: 1450, completion_tokens: 380 }, choices: [] }),
            )
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
            controller.close()
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    try {
      await page.goto('http://127.0.0.1:' + addr.port + '/lab#access=' + pass())
      await btn('Open folder').click()
      await page.locator('dialog .pickLine').filter({ hasText: 'Orbit' }).click()
      await message.fill('Improve the launch screen with a sunset.')
      await btn('Project files & notes').click()
      await page.getByRole('searchbox', { name: 'Search project map' }).fill('drawGame')
      const symbol = page.getByRole('button', { name: /Add drawGame from game\.js line 1/ })
      await symbol.waitFor()
      await shot('map')
      await symbol.click()
      assert.match(await message.inputValue(), /sunset\.[\s\S]*game\.js:1 \(drawGame\)/)
      await btn('Send message').click()
      await page.getByText('I am adjusting the launch screen.').first().waitFor()
      await message.fill(steer)
      await btn('Steer').click()
      const status = page.locator('.steerUpdate')
      await status.getByText('Queued', { exact: true }).waitFor()
      assert.equal(calls.length, 1)
      await shot('steer')
      release()
      await status.getByText('Picked up', { exact: true }).waitFor({ timeout: 25000 })
      await btn('Play draft').waitFor({ timeout: 25000 })
      assert.equal(calls.length, 3)
      assert.match(calls[0], /drawGame:1/)
      assert(!calls[0].includes(steer))
      assert(calls[1].includes(steer))
      const report = page.locator('.finishReport')
      assert.match(await report.innerText(), /Proposed changes/)
      assert.match(await report.innerText(), /No files written/i)
      await page.locator('.priorDrafts summary').first().click()
      await page.getByRole('region', { name: 'Earlier diff' }).filter({ hasText: 'Sunset' }).waitFor()
      await shot('compare')
      await page.locator('.priorDrafts summary').first().click()
      await shot('report')
      await btn('Play draft').click()
      const frame = page.frameLocator('iframe[title="Project preview"]')
      const heading = (name: string) => frame.getByRole('heading', { name, exact: true })
      await heading('Blue orbit').waitFor()
      await btn('Original').click()
      await heading('Launch').waitFor()
      await btn('Draft').click()
      await heading('Blue orbit').waitFor()
      await shot('preview')
      await btn('Phone').click()
      await frame.getByRole('button', { name: 'Play' }).click()
      await heading('Playing').waitFor()
      await btn('Reload preview').click()
      await heading('Blue orbit').waitFor()
      await frame.getByRole('button', { name: 'Play' }).click()
      await heading('Playing').waitFor()
      await btn('Browser errors').waitFor()
      await btn('Point out an issue').click()
      await btn('Pick a spot in the preview').click()
      const screenshot = page.getByRole('checkbox', { name: /Include screenshot/i })
      const diagnostics = page.getByRole('checkbox', { name: /Include browser errors/i })
      await screenshot.waitFor()
      assert(await screenshot.isChecked())
      assert(await diagnostics.isChecked())
      await shot('annotate')
      await btn('Add to chat').click()
      await btn('Remove preview-draft.png').waitFor()
      assert.match(await message.inputValue(), /Draft preview.*390 × 844/i)
      assert.match(await message.inputValue(), /LaserLab added the blue circle/)
      assert.match(await message.inputValue(), /Missing orbit texture/)
      assert(
        (await page.locator('.attached img').evaluate(async (el) => {
          const image = el as HTMLImageElement
          await image.decode()
          return image.naturalWidth
        })) > 0,
      )
      assert.equal(await readFile(index, 'utf8'), original)
      assert(!existsSync(join(target, 'laserlab-visual.css')))
      assert.equal(calls.length, 3)
      await page.setViewportSize({ width: 390, height: 840 })
      await btn('Close preview').waitFor()
      await shot('phone')
      await btn('Back to chat').click()
      await btn('Show preview').click()
      assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
      await btn('Close preview').click()
      await page.setViewportSize({ width: 1440, height: 960 })
      await btn('Apply changes').click()
      await btn('Confirm apply').click()
      await btn('Undo changes').waitFor()
      assert.match(await report.innerText(), /Applied/i)
      assert.match(await readFile(join(target, 'laserlab-visual.js'), 'utf8'), /Blue orbit/)
      await btn('Undo changes').click()
      await btn('Confirm undo').click()
      await report.getByText('Undone', { exact: true }).waitFor()
      assert.equal(await readFile(index, 'utf8'), original)
      assert(!existsSync(join(target, 'laserlab-visual.js')))
      assert.deepEqual(errors, [])
    } catch (e) {
      if (await btn('Stop reply').isVisible()) {
        await btn('Stop reply').click()
        await btn('Stop reply').waitFor({ state: 'hidden' })
      }
      await shot('error')
      console.error(errors)
      throw e
    } finally {
      release()
      await browser.close()
      server.close()
      store.close()
      global.fetch = real
      assert.match(relative(base, target), /^localqa-[\w-]+$/)
      await rm(target, { recursive: true, force: true })
    }
  },
)
