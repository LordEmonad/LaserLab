import { testWorkspace } from './testWorkspace'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { availableBudget } from '../shared'

test('workspace-only budgets account for reservations and keep lower in-flight limits', () => {
  const config = { budget: 200, perRun: null, timeout: 60, maxRequests: 300, maxMB: 512 }
  const unlimited = { ...config, budget: null }
  assert.equal(availableBudget(unlimited, 345, 82), Infinity)
  assert.equal(availableBudget(unlimited, 199, 1, config), 0)
  assert.equal(availableBudget(config, 197, 1, unlimited), 2)
  assert.equal(availableBudget({ ...unlimited, perRun: 3 }, 400, 1, unlimited, 1, 0.5), 1.5)
  assert.equal(availableBudget(config, 1.5, 0.25), 198.25)
  assert.equal(availableBudget(config, 1.5, 0.25, config, 0.5, 0.1), 198.25)
  assert.equal(availableBudget(config, 199, 1), 0)
  assert.equal(availableBudget({ ...config, budget: 0 }, 0, 0), 0)
  assert.equal(availableBudget({ ...config, perRun: 0 }, 0, 0), 0)
  assert.equal(availableBudget(config, 0, 0, { ...config, perRun: 0.5 }, 0.25), 0.25)
  assert.equal(availableBudget({ ...config, budget: 50 }, 10, 1, config), 39)
})

test(
  'an Edge launch with a draft only prepares settings, including on small screens',
  { timeout: 90000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'mock-configuration-without-service-access'
    const store = await import('../server/store')
    const workspace = testWorkspace(store.data)
    const { createApp, pass } = await import('../server/app')
    const project = {
      id: randomUUID(),
      name: 'Pinball test fixture',
      target: resolve('tests/fixtures/pinball-controls'),
      environment: 'Staged build',
      adapter: 'game' as const,
      goals: 'Test controls',
    }
    store.saveProject(project)
    store.saveProject({ ...project, id: randomUUID(), name: 'Another fixture' })
    store.configure({ ...store.settings(), budget: 200, perRun: null })
    const server = createApp().listen(0, '127.0.0.1')
    t.after(async () => {
      server.closeAllConnections()
      server.close()
      store.close()
      await rm(workspace, { recursive: true, force: true })
    })
    await once(server, 'listening')
    const a = server.address()
    assert(a && typeof a !== 'string')
    const url = 'http://127.0.0.1:' + a.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
    page.setDefaultTimeout(8000)
    let requests = 0
    await page.route('**/api/run', async (route) => {
      requests++
      await route.abort()
    })
    await page.goto(url + '/lab?project=' + project.id + '&audit=deep#access=' + pass())
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('heading', { name: project.name }).waitFor()
    const advanced = dialog.locator('summary')
    const start = dialog.getByRole('button', { name: 'Start audit' })
    const preset = (name: string) => dialog.getByRole('radio', { name })
    assert.equal(page.url(), url + '/lab')
    assert(await preset('Deep audit').isChecked())
    assert(await start.isEnabled())
    assert.equal(await dialog.locator('details').getAttribute('open'), null)
    assert.match(await dialog.innerText(), /9 samples · high reasoning/)
    assert.doesNotMatch(await dialog.innerText(), /per audit limit/)
    assert.match(await dialog.innerText(), /\$200\.00 left in workspace/)
    if (process.env.LASERLAB_CAPTURE_PRESET) await page.screenshot({ path: '.data/qa/deep-desktop.png' })
    await page.setViewportSize({ width: 390, height: 844 })
    if (process.env.LASERLAB_CAPTURE_PRESET) await page.screenshot({ path: '.data/qa/deep-mobile.png' })
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await advanced.click()
    assert.equal(await dialog.locator('.choices [aria-pressed="true"]').count(), 3)
    assert.equal(await dialog.getByLabel('Samples per viewport').inputValue(), '3')
    assert.equal(await dialog.getByLabel('Reasoning effort').inputValue(), 'high')
    assert.equal(await dialog.locator('input[type=checkbox]:checked').count(), 3)
    await preset('Benchmark').check()
    assert.equal(await dialog.getByLabel(/Compare with/).count(), 2)
    await dialog.getByLabel(/Compare with DeepSeek/).uncheck()
    await dialog.getByLabel(/Compare with Qwen/).uncheck()
    assert(await start.isDisabled())
    await dialog.getByRole('button', { name: 'Restore preset' }).click()
    assert(await start.isEnabled())
    await preset('Quick scan').check()
    assert.equal(await dialog.getByLabel('Samples per viewport').inputValue(), '1')
    assert.equal(await dialog.getByLabel('Reasoning effort').count(), 0)
    assert.equal(await dialog.locator('input[type=checkbox]:checked').count(), 0)
    await preset('Deep audit').check()
    await page.keyboard.press('Enter')
    assert.equal(requests, 0)
    assert.deepEqual(store.history(), [])
    assert.equal(store.spending().spent, 0)
  },
)
