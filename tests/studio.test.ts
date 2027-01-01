import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { existsSync } from 'node:fs'
import { join, resolve, relative } from 'node:path'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
test(
  'studio · copy, preview, notes, replay, history and mobile',
  { timeout: 85000, skip: !existsSync('dist/index.html') },
  async () => {
    process.env.LASERLAB_TEST = '1'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const { rows, item } = await import('../server/desk')
    const base = resolve('tests/fixtures')
    const target = await mkdtemp(join(base, 'localqa-'))
    await writeFile(
      join(target, 'index.html'),
      '<h1>Ready</h1><script>localStorage.test="ok";document.querySelector("h1").textContent="Playing"</script>',
    )
    await writeFile(join(target, 'style.css'), 'body{color:red}')
    const pixel = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    for (const file of ['first.png', 'second.png']) await writeFile(join(target, file), pixel)
    await writeFile(join(target, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }))
    store.saveProject({
      id: randomUUID(),
      name: 'Demo game',
      target,
      kind: 'repository',
      environment: 'Test',
      adapter: 'game',
      goals: '',
    })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    assert(addr && typeof addr !== 'string')
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1') await page.screenshot({ path: '.data/qa/' + name + '.png' })
    }
    try {
      page.setDefaultTimeout(8500)
      await page.goto('http://127.0.0.1:' + addr.port + '/lab#access=' + pass())
      await btn('Open folder').click()
      await page.locator('dialog .pickLine').filter({ hasText: 'Demo game' }).click()
      await btn('Project files & notes').click()
      await page.getByText('Preview or attach a project image').click()
      const picker = page.getByLabel('Project image', { exact: true })
      let release!: () => void
      const waitForFirst = new Promise<void>((resolve) => {
        release = resolve
      })
      const first = page.waitForRequest('**/images?file=first.png')
      const finished = page.waitForResponse('**/images?file=first.png')
      await page.route('**/images?file=first.png', async (route) => {
        await waitForFirst
        await route.continue()
      })
      await picker.selectOption('first.png')
      await first
      await picker.selectOption('second.png')
      await page.getByAltText('second.png').waitFor()
      release()
      await (await finished).finished()
      await page.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      )
      assert.equal(await page.locator('.fileInspector img').getAttribute('alt'), 'second.png')
      await page.getByText('Preview or attach a project image').click()
      await page.getByLabel('Note', { exact: true }).fill('Use existing colors.')
      await btn('Save locally').click()
      await page.getByText(/Use existing colors/).click()
      await page.getByLabel('New test folder').fill('test jump')
      await btn('Create test copy').click()
      await btn('Confirm test copy').waitFor()
      await shot('files')
      await btn('Confirm test copy').click()
      await btn('Start 15 min preview').click()
      const link = page.getByRole('link', { name: /Open preview/ })
      const url = await link.getAttribute('href')
      assert(url)
      const second = await browser.newPage()
      await second.goto(url)
      await second.getByText('Playing').waitFor()
      await second.close()
      await btn('Chat in copy').click()
      await page.locator('.folderName').filter({ hasText: 'test jump' }).waitFor()
      await btn('Task studio').click()
      await btn('Checks').click()
      await page.getByLabel('Source folder').selectOption({ label: 'Demo game' })
      await btn('Find available checks').click()
      await btn('Approve & run').click()
      await page
        .locator('.studioCard')
        .getByText(/inconclusive|passed|failed/)
        .first()
        .waitFor({ timeout: 18000 })
      assert((await page.locator('.studioCard').innerText()).includes('QuickJS'))
      await btn('Routines').click()
      await page.getByLabel('Routine name').fill('Morning review')
      await btn('Save and enable').click()
      await btn('Pause').click()
      await btn('Resume').click()
      await btn('Pause').waitFor()
      await shot('routines')
      await btn('Run now').click()
      await page
        .locator('.studioCard')
        .filter({ hasText: 'Morning review' })
        .getByText(/inconclusive|passed|failed/)
        .first()
        .waitFor({ timeout: 18000 })
      await btn('Routines').click()
      await page.getByText(/7 left/).waitFor()
      await btn('Replay').click()
      await btn('Load flight demo').click()
      await btn('Run replay').click()
      await page.getByText('Fix reproduced twice', { exact: true }).last().waitFor({ timeout: 35000 })
      // The verdict is visible before the replay browser closes and the worker saves its final state.
      const replay = rows('job').find((job) => job.scenario)
      assert(replay)
      for (let i = 0; i < 200 && !item('job', replay.id).end; i++) await wait(50)
      const finishedReplay = item('job', replay.id)
      assert.ok(finishedReplay.end, 'Replay must finish before the test closes the database')
      assert.equal(finishedReplay.status, 'passed')
      await page.locator('.takePair img').first().waitFor()
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll<HTMLImageElement>('.takePair img')).every(
          (i) => i.naturalWidth > 0,
        ),
      )
      await shot('replay')
      await btn('View pass 2').click()
      await page.setViewportSize({ width: 360, height: 820 })
      await shot('replay-mobile')
      assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
      await btn('Back to chat').click()
      await page.getByRole('textbox', { name: 'Message' }).waitFor()
      assert.deepEqual(errors, [])
    } catch (e) {
      console.log(errors)
      await shot('studio-error')
      throw e
    } finally {
      await browser.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      store.close()
      assert.match(relative(base, target), /^localqa-[\w-]+$/)
      await rm(target, { recursive: true, force: true })
    }
  },
)
