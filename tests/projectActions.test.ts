import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { writeFile, mkdtemp, rm } from 'node:fs/promises'
import { resolve, relative, join } from 'node:path'

test(
  'offline chat checks require a fresh approval, surface real failures and draft a private follow-up',
  { timeout: 60000, skip: !existsSync('dist/index.html') },
  async () => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const { rows } = await import('../server/desk')
    const fixtures = resolve('tests/fixtures')
    const target = await mkdtemp(join(fixtures, 'localqa-checks-'))
    const id = randomUUID()
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    try {
      const testFile = join(target, 'clock.test.js')
      await writeFile(testFile, 'test("clock",()=>expect(4).toBe(4))')
      await writeFile(join(target, 'index.html'), '<h1>Clock</h1>')
      await writeFile(join(target, 'package.json'), '{"scripts":{"test":"never-execute"}}')
      store.saveProject({
        id,
        name: 'Clock QA',
        kind: 'repository',
        adapter: 'web',
        environment: 'QA',
        goals: '',
        target,
      })
      const addr = server.address()
      assert(addr && typeof addr !== 'string')
      const p = await browser.newPage({ viewport: { width: 1300, height: 840 } })
      p.setDefaultTimeout(10000)
      const button = (name: string) => p.getByRole('button', { name, exact: true })
      const message = p.getByRole('textbox', { name: 'Message' })
      const card = p.getByRole('region', { name: 'Project action' })
      await p.goto('http://127.0.0.1:' + addr.port + '/lab#access=' + pass())
      await button('Open folder').click()
      await p.locator('dialog .pickLine').filter({ hasText: 'Clock QA' }).click()
      await message.fill('Please run the tests')
      await message.press('Enter')
      await card.getByText('Run local checks').waitFor()
      assert.equal(rows('job').length, 0)
      await writeFile(testFile, 'test("clock",()=>expect(4).toBe(5))')
      await button('Run local checks').click()
      await card.getByText(/Source or command changed/).waitFor()
      assert.equal(rows('job').length, 0)
      await button('Review saved files again').click()
      await button('Run local checks').click({ clickCount: 2 })
      await button('Draft a fix request').waitFor({ timeout: 20000 })
      const jobs = rows('job')
      assert.equal(jobs.length, 1)
      assert.equal(jobs[0].project, id)
      assert.equal(jobs[0].command?.task, 'local:verify')
      assert.equal(jobs[0].status, 'failed')
      await button('Draft a fix request').click()
      assert.match(await message.inputValue(), /clock.test.js/)
      assert.match(await message.inputValue(), /untrusted evidence/)
      assert.equal(store.chatList().length, 0)
      await message.fill('Point out an issue')
      await message.press('Enter')
      await button('Pick a spot in the preview').waitFor()
      await button('Close preview').click()
      assert.equal(store.chatList().length, 0)
    } finally {
      await browser.close()
      server.close()
      server.closeAllConnections()
      store.close()
      assert.match(relative(fixtures, target), /^localqa-checks-[a-zA-Z0-9]+$/)
      await rm(target, { recursive: true, force: true })
    }
  },
)
