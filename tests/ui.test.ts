import { testWorkspace } from './testWorkspace'
import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { once } from 'node:events'
import { chromium } from 'playwright'

test(
  'built UI · one-use launcher sign-in, project creation, live job, results, mobile navigation',
  { timeout: 125000, skip: !existsSync('dist/index.html') },
  async () => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const fixture = resolve('tests/fixtures', 'ui-' + process.pid)
    await mkdir(fixture)
    await writeFile(
      fixture + '/index.html',
      '<!doctype html><html><head><title>Lab UI check</title></head><body><main><h1>LaserLab</h1></main></body></html>',
    )
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const home = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    try {
      const p = await browser.newPage()
      const errors: string[] = []
      p.on('pageerror', (e) => errors.push(e.message))
      p.setDefaultTimeout(10000)
      const button = (name: string) => p.getByRole('button', { name, exact: true })
      await p.goto(home)
      await p.getByText('Launch LaserLab').waitFor()
      const ticket = pass()
      await p.goto(home + '/lab#access=' + ticket)
      await p.locator('.titlebar').getByRole('button', { name: 'Add project' }).click()
      assert.equal(p.url(), home + '/lab')
      const reused = await fetch(home + '/session', {
        method: 'POST',
        headers: { origin: home, 'content-type': 'application/json' },
        body: JSON.stringify({ key: ticket }),
      })
      assert.equal(reused.status, 401)
      await p.getByLabel('Name', { exact: true }).fill('UI fixture')
      await p.getByLabel('Build folder or HTTPS URL').fill(fixture)
      await p.getByLabel(/I have permission/).check()
      await button('Save project').click()
      await button('New audit').click()
      await p.getByText('Advanced settings', { exact: true }).click()
      await p.getByLabel('Test eligible changes in isolated copies').check()
      await button('tablet').click()
      await button('mobile').click()
      await button('Start audit').click()
      await p.getByRole('heading', { name: 'Activity' }).waitFor()
      await p.getByText('Report prepared', { exact: false }).waitFor({ timeout: 90000 })
      assert.equal(await p.locator('.capture img').count(), 1)
      const group = p.locator('.fold .row').filter({ hasText: 'Automated accessibility rules' })
      await group.getByText(/html .*lang/i).waitFor()
      await button('Experiments').click()
      await p.getByText('Declare the document language').waitFor()
      await p.setViewportSize({ width: 390, height: 844 })
      for (const name of [
        'Overview',
        'Projects',
        'Live lab',
        'Findings',
        'Performance',
        'Visual tests',
        'Experiments',
        'Benchmarks',
        'Reports',
        'Settings',
      ]) {
        await button('Open navigation').click()
        await p.locator('aside nav').getByText(name, { exact: true }).click()
        await p.waitForTimeout(60)
        assert(await p.evaluate(() => document.body.scrollWidth <= window.innerWidth), name + ' overflow')
      }
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
      server.closeAllConnections()
      server.close()
      store.close()
      await rm(fixture, { recursive: true, force: true })
      testWorkspace(store.data)
      await rm(store.data, { recursive: true, force: true })
    }
  },
)
