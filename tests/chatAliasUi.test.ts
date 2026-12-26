import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import express from 'express'
import { chromium } from 'playwright'
import { testWorkspace } from './testWorkspace'

const ui = resolve(process.env.LASERLAB_ALIAS_UI ?? 'dist')
test(
  'Edge · local, subscribed and API chat settings and prompt approvals survive reload',
  { timeout: 55000, skip: !existsSync(resolve(ui, 'index.html')) },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    for (const key of [
      'FORTYTWO_API_KEY',
      'IMGN_API_KEY',
      'IMGN_API_SECRET',
      'LASERLAB_H3_HOME',
      'LASERLAB_MUSIC_HOME',
    ])
      delete process.env[key]
    process.env.OPENAI_API_KEY = 'fixture-openai-key'
    process.env.ANTHROPIC_API_KEY = 'fixture-claude-key'
    const external = t.mock.method(globalThis, 'fetch', async () => assert.fail('External request blocked'))
    const store = await import('../server/store')
    const folder = resolve(testWorkspace(store.data), 'providers')
    mkdirSync(folder, { recursive: true })
    writeFileSync(
      resolve(folder, 'connections.json'),
      JSON.stringify({
        localOnly: false,
        ollama: { enabled: true, model: 'llama-qa' },
        lmstudio: { enabled: true, model: 'studio-qa' },
        openai: { enabled: true },
        anthropic: { enabled: true },
        codex: { enabled: true },
      }),
    )
    const { createApp, pass } = await import('../server/app')
    const { rows } = await import('../server/desk')
    const created = Date.now()
    const title = 'Daily checklist'
    const project = randomUUID()
    store.saveProject({
      id: project,
      name: 'Release checks',
      kind: 'repository',
      adapter: 'web',
      target: 'fixture-release-folder',
      environment: 'test',
      goals: '',
    })
    store.writeChat({
      id: randomUUID(),
      title,
      updated: created,
      turns: [
        {
          id: randomUUID(),
          prompt: 'Suggest three quick checks for a mobile release.',
          model: 'ollama/local',
          answer: 'Review the touch targets, contrast and keyboard navigation.',
          attachments: [],
          effort: 'medium',
          start: created - 1300,
          end: created,
          status: 'Complete',
          web: false,
          actions: [],
          sources: [],
          omitted: 0,
          usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 1 },
        },
      ],
    })
    const app = express()
    app.use(express.static(ui))
    app.get('/lab', (_req, res) => res.sendFile('index.html', { root: ui }))
    app.use(createApp())
    const server = app.listen(0, '127.0.0.1')
    t.after(() => {
      server.closeAllConnections()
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
      viewport: { width: 1440, height: 1080 },
      hasTouch: true,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(6500)
    await page.route('**/*', (r) => {
      const req = r.request(),
        url = new URL(req.url())
      if (
        url.origin !== origin ||
        (req.method() === 'POST' &&
          !['/session', '/api/imgn/preferences', '/api/work/routine', '/api/providers'].includes(
            url.pathname,
          ))
      ) {
        errors.push('Blocked ' + url.pathname)
        return r.abort()
      }
      if (url.pathname === '/api/local-media/status')
        return r.fulfill({ json: { image: false, music: false, video: false } })
      return r.continue()
    })
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const shot = async (name: string) => {
      if (process.env.LASERLAB_ALIAS_SHOTS === '1')
        await page.screenshot({ path: '.data/qa/pilot/aliases/' + name + '.png', animations: 'disabled' })
    }
    try {
      await page.goto(origin + '/lab#access=' + pass())
      await btn(title).click()
      await page
        .locator('.turnTools')
        .getByText(/Local ·/)
        .waitFor()
      await btn('Make routine').click()
      const model = page.locator('select[name=model]')
      const projectPicker = page.locator('select[name=project]')
      const approval = page.locator('.lrConsent input')
      const usd = page.getByLabel('USD per run')
      const save = btn('Save and enable')
      assert.equal(await model.inputValue(), 'ollama/local')
      await page.getByLabel('Routine name').fill('Review release quality')
      await approval.check()
      assert.equal(await usd.count(), 0)
      await model.selectOption('openai/gpt-4.1')
      assert(!(await approval.isChecked()))
      assert.match(await page.locator('.lrConsent').innerText(), /No folder access/)
      assert(await save.isDisabled())
      await page.getByText(/This cap is too low/).waitFor()
      await usd.fill('3.50')
      await approval.check()
      await shot('routine-api')
      assert.equal(await projectPicker.inputValue(), '')
      await projectPicker.selectOption(project)
      assert(!(await approval.isChecked()))
      await approval.check()
      await model.selectOption('codex/chatgpt')
      assert(!(await approval.isChecked()))
      assert.equal(await usd.count(), 0)
      assert.equal(await projectPicker.inputValue(), project)
      assert(await save.isDisabled())
      assert.match(
        await page.locator('.lrConsent').innerText(),
        /Codex.*eligible source.*Drafts require review/,
      )
      await page.getByText(/ChatGPT account limits apply/).waitFor()
      await approval.check()
      await shot('routine-subscription')
      await save.click()
      await page
        .locator('.lrSaved')
        .getByText(/ChatGPT account limits apply/)
        .waitFor()
      const [subscription] = rows('routine')
      assert.equal(subscription.model, 'codex/chatgpt')
      assert.equal(subscription.project, project)
      assert.equal(subscription.target, 'fixture-release-folder')
      assert.equal(subscription.budget, 0)
      await btn('Edit').click()
      assert.equal(await model.inputValue(), 'codex/chatgpt')
      assert.equal(await projectPicker.inputValue(), project)
      assert(!(await approval.isChecked()))
      await approval.check()
      await projectPicker.selectOption('')
      assert(!(await approval.isChecked()))
      assert.match(await page.locator('.lrConsent').innerText(), /No folder access/)
      await approval.check()
      await model.selectOption('lmstudio/local')
      assert(!(await approval.isChecked()))
      await approval.check()
      await shot('routine-local')
      await save.click()
      await page
        .locator('.lrSaved')
        .getByText(/Local, no API charge/)
        .waitFor()
      const [saved] = rows('routine')
      assert.equal(saved.model, 'lmstudio/local')
      assert.equal(saved.project, undefined)
      assert.equal(saved.target, undefined)
      assert.equal(saved.budget, 0)
      await btn('Edit').click()
      assert.equal(await model.inputValue(), 'lmstudio/local')
      assert(!(await approval.isChecked()))
      await btn('Cancel').click()
      await page.reload()
      if (await btn('Back to chat').isVisible()) await btn('Back to chat').click()
      const settings = page.locator('aside button').filter({ hasText: 'Settings' }).first()
      await settings.click()
      const starting = page.getByLabel('Starting model')
      await starting.selectOption('ollama/local')
      await btn('Save defaults').click()
      await page.getByText('Defaults saved on this workspace.').waitFor()
      assert.equal(store.studioConfig().values.chat, 'ollama/local')
      await page.reload()
      await settings.click()
      assert.equal(await starting.inputValue(), 'ollama/local')
      await starting.scrollIntoViewIfNeeded()
      await shot('settings')
      assert.equal(rows('routine')[0].model, 'lmstudio/local')
      const update = page.waitForResponse(
        (r) => r.url().endsWith('/api/imgn/preferences') && r.status() === 200,
      )
      await starting.selectOption('anthropic/claude-sonnet-4-6')
      await btn('Save defaults').click()
      await update
      assert.equal(store.studioConfig().values.chat, 'anthropic/claude-sonnet-4-6')
      const privacy = await page.evaluate(async () => {
        const response = await fetch('/api/providers', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'privacy', localOnly: true }),
        })
        return response.status
      })
      assert.equal(privacy, 200)
      await page.reload()
      await settings.click()
      await page.getByText(/Saved model unavailable/).waitFor()
      assert.equal(await starting.inputValue(), 'anthropic/claude-sonnet-4-6')
      assert.deepEqual(
        await starting
          .locator('option:enabled')
          .evaluateAll((options) => options.map((option) => option.getAttribute('value'))),
        ['last', 'ollama/local', 'lmstudio/local'],
      )
      await starting.scrollIntoViewIfNeeded()
      await shot('settings-local-only')
      await starting.selectOption('lmstudio/local')
      await btn('Save defaults').click()
      await page.getByText('Defaults saved on this workspace.').waitFor()
      assert.equal(store.studioConfig().values.chat, 'lmstudio/local')
      assert.deepEqual(errors, [])
      assert.equal(external.mock.callCount(), 0)
      assert.deepEqual(store.spending(), { spent: 0, reserved: 0 })
    } catch (e) {
      console.error(errors)
      await shot('edge-error')
      throw e
    }
  },
)
