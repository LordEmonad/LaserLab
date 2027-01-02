import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { chromium, webkit } from 'playwright'
import { testWorkspace } from './testWorkspace'

test(
  'Fortytwo setup · private session, connection, replacement and removal',
  { skip: !existsSync('dist/index.html'), timeout: 90000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    const { createApp, pass } = await import('../server/app')
    const { providerKey } = await import('../server/credential')
    const db = await import('../server/store')
    testWorkspace(db.data)
    const server = createApp().listen(0, '127.0.0.1')
    const old = global.fetch
    t.after(() => {
      global.fetch = old
      server.closeAllConnections()
      server.close()
      db.close()
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    assert.equal((await old(origin + '/api/fortytwo')).status, 401)
    const fixture = 'sample-only-' + 'a'.repeat(24)
    const budget = db.settings().budget
    let calls = 0
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/models')
      assert.equal(init?.redirect, 'error')
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + fixture)
      calls++
      if (calls === 1) return new Response(fixture, { status: 401 })
      return Response.json({ data: [{ id: 'test-model' }] })
    }
    const engine = process.platform === 'darwin' || process.env.PROVIDERS_WEBKIT === '1' ? webkit : chromium
    const browser = await engine.launch(
      engine === chromium && process.platform === 'win32' ? { channel: 'msedge' } : {},
    )
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 1220, height: 820 }, reducedMotion: 'reduce' })
    p.setDefaultTimeout(9000)
    await p.goto(origin + '/lab#access=' + pass())
    await p.locator('.chatFoot button').filter({ hasText: 'Settings' }).first().click()
    const card = p.locator('.fortytwoKey')
    const input = card.locator('input[type=password]')
    const button = (name: string) => card.getByRole('button', { name, exact: true })
    await input.waitFor()
    if (process.env.FORTYTWO_SHOTS === '1') await p.screenshot({ path: 'tmp/fortytwo-settings.png' })
    await input.fill('short')
    await button('Save key').click()
    await card.getByRole('alert').waitFor()
    assert.equal(providerKey(), '')
    await input.fill(fixture)
    await button('Save key').click()
    await button('Test connection').waitFor()
    assert.equal(providerKey(), fixture)
    assert.equal(calls, 0)
    assert.equal(db.settings().budget, budget)
    await button('Test connection').click()
    await card.getByText(/Fortytwo rejected/).waitFor()
    assert(!(await p.content()).includes(fixture))
    await button('Test connection').click()
    await card.getByText(/Connected to Fortytwo/).waitFor()
    assert.equal(calls, 2)
    await button('Replace key').click()
    assert.equal(await input.inputValue(), '')
    await input.fill(fixture + '2')
    await button('Save key').click()
    await button('Remove key').waitFor()
    assert.equal(providerKey(), fixture + '2')
    await p.getByRole('button', { name: 'Manage providers', exact: true }).click()
    await button('Remove key').click()
    await button('Confirm removal').click()
    await input.waitFor()
    assert.equal(providerKey(), '')
    await p.setViewportSize({ width: 360, height: 760 })
    assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    const lock = p.getByRole('switch', { name: 'Local models only' })
    await lock.click()
    await p.locator('[aria-checked=true][aria-label="Local models only"]').waitFor()
    const post = async (body: unknown) =>
      p.evaluate(async (data) => {
        const response = await fetch('/api/fortytwo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
        return { status: response.status, body: await response.text() }
      }, body)
    const active = await post({ action: 'save', key: fixture, remember: false })
    assert.equal(active.status, 200)
    assert(!active.body.includes(fixture))
    assert.equal((await post({ action: 'test' })).status, 403)
    assert.equal(calls, 2)
    process.env.FORTYTWO_API_KEY = fixture + '3'
    assert.equal((await post({ action: 'remove' })).status, 409)
    delete process.env.FORTYTWO_API_KEY
    assert.equal((await post({ action: 'remove' })).status, 200)
    assert.equal(providerKey(), '')
  },
)
