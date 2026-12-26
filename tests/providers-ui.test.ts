import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { chromium, webkit } from 'playwright'
import { testWorkspace } from './testWorkspace'

test(
  'providers · local detection, private chat lock, credential lifecycle and Codex device link',
  {
    skip: !existsSync('dist/index.html'),
    timeout: 90000,
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    for (const name of [
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'IMGN_API_KEY',
      'IMGN_API_SECRET',
      'FORTYTWO_API_KEY',
    ])
      delete process.env[name]
    const { createApp, pass } = await import('../server/app')
    const db = await import('../server/store')
    testWorkspace(db.data)
    const old = global.fetch
    const external: string[] = []
    const key = 'ui-only-placeholder-key'
    const model = 'demo-model:8b'
    global.fetch = async (url, init) => {
      const target = String(url)
      if (target === 'http://127.0.0.1:11434/api/tags')
        return Response.json({ models: [{ name: model }, { name: 'cloud-model', cloud: true }] })
      if (target === 'http://127.0.0.1:11434/api/show')
        return Response.json({ capabilities: ['completion', 'tools'] })
      if (target === 'http://127.0.0.1:1234/v1/models') return Response.json({ data: [{ id: 'local-demo' }] })
      if (
        target === 'https://api.openai.com/v1/models' &&
        new Headers(init?.headers).get('Authorization') === 'Bearer ' + key
      )
        return Response.json({ data: [] })
      external.push('Unexpected provider call')
      throw Error('Network disabled in provider UI checks.')
    }
    process.env.FORTYTWO_API_KEY = 'ui-only-no-provider'
    db.configure({ ...db.settings(), budget: 1 })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const safari = process.env.PROVIDERS_WEBKIT === '1'
    const browser = safari
      ? await webkit.launch()
      : await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(async () => {
      await browser.close()
      server.closeAllConnections()
      server.close()
      db.close()
      global.fetch = old
    })
    const p = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: 'reduce',
    })
    p.setDefaultTimeout(10000)
    const errors: string[] = []
    p.on('pageerror', (e) => errors.push(e.message))
    const btn = (name: string) => p.getByRole('button', { name, exact: true })
    const input = p.getByRole('textbox', { name: 'Message', exact: true })
    const sheet = p.getByRole('dialog', { name: 'Model providers' })
    const lock = sheet.getByRole('switch', { name: 'Local models only' })
    const picker = sheet.getByRole('combobox', { name: 'Model' })
    const shot = async (name: string) => {
      assert(
        await sheet.evaluate((el) =>
          [el, ...el.querySelectorAll('.pvBody,.pvFields')].every((e) => e.scrollWidth <= e.clientWidth + 1),
        ),
      )
      if (process.env.PROVIDERS_SHOTS === '1')
        await p.screenshot({
          path: (safari ? 'webkit' : 'edge') + '-app-' + name + '.png',
          animations: 'disabled',
        })
    }
    const choose = async () => {
      await btn('Choose model').tap()
      await btn('Manage providers').tap()
      await lock.waitFor()
    }
    await p.goto(origin + '/lab#access=' + pass())
    await input.fill('A draft to keep.')
    await choose()
    await shot('overview')
    await btn('Ollama').tap()
    await btn('Detect models').tap()
    await picker.selectOption(model)
    assert.equal(await picker.locator('option').count(), 2)
    await shot('detected')
    await btn('Use model').tap()
    await sheet.getByText(/Enabled\. Choose/).waitFor()
    await btn('LM Studio').tap()
    await btn('Detect models').tap()
    await picker.selectOption('local-demo')
    await btn('Use model').tap()
    await sheet.getByText(/Enabled\. Choose/).waitFor()
    await p.setViewportSize({ width: 320, height: 568 })
    await btn('OpenAI API').tap()
    const password = sheet.locator('input[type=password]')
    await p.setViewportSize({ width: 320, height: 308 })
    await password.fill('demo')
    await btn('Save and enable').tap()
    await sheet.getByRole('alert').waitFor()
    assert.equal(await password.inputValue(), '')
    await p.setViewportSize({ width: 320, height: 568 })
    await password.fill(key)
    const remember = sheet.getByRole('checkbox')
    if (await remember.count()) assert.equal(await remember.isChecked(), false)
    await btn('Save and enable').tap()
    await btn('Test connection').tap()
    await sheet.getByText(/Provider accepted/).waitFor()
    assert(
      !(await p.evaluate(
        (key) =>
          [document.body.textContent, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(
            (s) => s?.includes(key),
          ),
        key,
      )),
    )
    await shot('connected')
    await btn('Replace key').tap()
    assert.equal(await password.inputValue(), '')
    await btn('Cancel').tap()
    await btn('Disable').tap()
    await btn('Enable').tap()
    await sheet.getByText(/Enabled\. Choose/).waitFor()
    await lock.tap()
    await p.locator('.pvPrivacy[data-locked="true"]').waitFor()
    await btn('OpenAI API').tap()
    assert.equal(await btn('Test connection').count(), 0)
    assert.equal(await password.count(), 0)
    await btn('Remove key').tap()
    await shot('remove')
    await btn('Confirm removal').tap()
    await sheet.getByText('Key removed.').waitFor()
    await btn('Codex').tap()
    assert.equal(await btn('Sign in with ChatGPT').count(), 0)
    await p.keyboard.press('Escape')
    await sheet.waitFor({ state: 'hidden' })
    assert.equal(await input.inputValue(), 'A draft to keep.')
    await p.reload()
    await choose()
    assert.equal(await lock.getAttribute('aria-checked'), 'true')
    await lock.tap()
    await p.locator('.pvPrivacy[data-locked="false"]').waitFor()
    // No CLI or external sign-in. Intercept the device flow and flag unsafe links.
    let trusted = false
    let alreadySignedIn = false
    const code = 'DEMO-ONLY'
    const addressPage = 'https://auth.openai.com/codex/device'
    await p.route('**/api/providers/codex/login', (r) =>
      r.fulfill({
        json: alreadySignedIn
          ? { signedIn: true }
          : { url: trusted ? addressPage : 'https://example.invalid', code },
      }),
    )
    await p.route('**/api/providers', async (r) => {
      const response = await r.fetch()
      const snapshot = await response.json()
      const codex = snapshot.providers.find((row: { kind: string }) => row.kind === 'codex')
      if (alreadySignedIn)
        Object.assign(codex, {
          ready: true,
          configured: true,
          enabled: false,
          message: 'Signed in with ChatGPT.',
        })
      else if (trusted) codex.enabled = true
      await r.fulfill({ response, json: snapshot })
    })
    await btn('Codex').tap()
    await btn('Sign in with ChatGPT').tap()
    await sheet.getByRole('alert').waitFor()
    assert.equal(await sheet.getByRole('link').count(), 0)
    trusted = true
    await btn('Sign in with ChatGPT').tap()
    await sheet.getByText(code).waitFor()
    assert.equal(await sheet.getByRole('link').getAttribute('href'), addressPage)
    await shot('login')
    alreadySignedIn = true
    await btn('Refresh sign-in').tap()
    await btn('Enable').waitFor()
    await sheet.getByText(/Signed in with ChatGPT\. Select Enable/).waitFor()
    assert.equal(await sheet.getByRole('alert').count(), 0)
    assert.equal(await sheet.getByRole('link').count(), 0)
    assert.equal(await sheet.getByText(code).count(), 0)
    assert.equal(await btn('Sign in with ChatGPT').count(), 0)
    await sheet.getByRole('button', { name: 'Close' }).tap()
    await btn('Open navigation').tap()
    await p.locator('.chatFoot button').filter({ hasText: 'Settings' }).first().tap()
    await btn('Manage providers').tap()
    await lock.waitFor()
    await p.setViewportSize({ width: 1280, height: 810 })
    await shot('settings')
    await btn('Claude API').tap()
    await password.waitFor()
    await shot('claude')
    await p.setViewportSize({ width: 844, height: 390 })
    await password.focus()
    await p.waitForFunction(() => {
      const field = document.querySelector('.pvFields input[type=password]')!.getBoundingClientRect()
      const body = document.querySelector('.pvBody')!.getBoundingClientRect()
      return field.top >= body.top + 8 && field.bottom <= Math.min(body.bottom, innerHeight) - 8
    })
    await shot('landscape')
    await p.keyboard.press('Escape')
    await sheet.waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
    assert.deepEqual(external, [])
  },
)
