import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { testWorkspace } from './testWorkspace'

test(
  'hands-free browser honors consent, per-run cap, stop, manual recovery and revocation',
  { timeout: 75000, skip: !existsSync('dist/index.html') },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = randomUUID()
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    store.configure({ ...store.settings(), budget: 1, perRun: 0.01 })
    const server = createApp().listen(0, '127.0.0.1')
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
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
    page.setDefaultTimeout(12000)
    const actions: string[] = []
    const errors: string[] = []
    let active: { id: string; revision: number } | undefined
    page.on('response', async (r) => {
      if (r.url() === origin + '/api/control/open' && r.ok()) {
        const opened = await r.json().catch(() => undefined)
        if (opened) active = { id: opened.id, revision: opened.revision }
      }
      if (r.url() === origin + '/api/control/close' && r.ok()) active = undefined
    })
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin || url.pathname === '/api/chat/send') {
        errors.push(url.pathname)
        return route.abort()
      }
      if (url.pathname.startsWith('/api/control/')) {
        actions.push(url.pathname.split('/').at(-1)!)
        if (actions.at(-1) === 'open' && route.request().postDataJSON().target.kind !== 'demo')
          return route.abort()
      }
      return route.continue()
    })
    // Use real practice sessions and the actual app ledger. Simulate only
    // Fortytwo so a late answer and a fallback proposal are deterministic.
    let plans = 0
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const content = JSON.parse(String(init.body)).messages.at(-1).content
      assert.equal(content.length, 2)
      const goal = JSON.parse(content[0].text)
      assert.equal(goal.target, 'demo')
      assert.equal(goal.goal, 'click Europa.')
      assert.equal(goal.nextNamedStep.type, 'click')
      const call = ++plans
      if (call === 2) await held
      const proposal = {
        done: false,
        summary: 'Choose Europa.',
        action: call >= 3 ? null : goal.nextNamedStep,
      }
      const event = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n'
      return new Response(
        event({ choices: [{ delta: { content: JSON.stringify(proposal) }, finish_reason: 'stop' }] }) +
          event({ choices: [], usage: { prompt_tokens: 128, completion_tokens: 32 } }) +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    })
    const panel = page.locator('.ctlPanel')
    const draft = page.getByRole('textbox', { name: 'Message', exact: true })
    const button = (name: string) => panel.getByRole('button', { name, exact: true })
    const permissions = page.getByRole('button', { name: 'Permissions', exact: true })
    async function send(text = 'Use the practice browser to click Europa.') {
      await draft.fill(text)
      await page.locator('.previewShortcut').waitFor()
      await page.locator('.sendChat').click()
      await panel.waitFor()
    }
    async function close(active = false) {
      const closed = active ? page.waitForResponse((r) => r.url().endsWith('/control/close')) : undefined
      await button('Close control panel').click()
      if (closed) assert((await closed).ok())
      await panel.waitFor({ state: 'hidden' })
    }
    try {
      await page.goto(origin + '/lab#access=' + pass())
      await permissions.click()
      await page.getByLabel(/Run isolated browser tasks/).check()
      await page.getByRole('button', { name: 'Enable hands-free' }).click()
      await page.reload()
      await permissions.waitFor()
      assert.equal(await permissions.getAttribute('aria-pressed'), 'true')
      for (const request of [
        'Use the computer practice window to type Hello into Message.',
        'Open https://example.org and check the heading.',
        'Use the browser on my project and click Play.',
      ]) {
        await send(request)
        await panel.getByLabel('Goal from chat').waitFor()
        await close()
        assert.deepEqual(actions, [])
      }
      await send()
      await panel.getByText(/Step limit reached.*1 action applied.*\$0\.01 cap/).waitFor()
      assert.deepEqual(actions, ['open', 'plan', 'approve'])
      assert.equal(await panel.getByLabel('Include screenshot').isChecked(), false)
      assert.equal(await button('Run test').count(), 0)
      await close(true)
      const planning = page.waitForRequest((r) => r.url().endsWith('/control/plan'))
      await send()
      await planning
      await button('Stop').click()
      release()
      await panel.getByText(/Hands-free task stopped.*0 actions applied/).waitFor()
      assert.equal(await button('Approve step').count(), 0)
      assert.equal(actions.at(-1), 'plan')
      await button('Suggest next step').click()
      await panel.getByText(/From your request · Review needed/).waitFor()
      assert.equal(actions.at(-1), 'plan')
      await button('Approve step').click()
      await button('Change target').click()
      await close()
      assert.deepEqual(actions.slice(4), ['open', 'plan', 'plan', 'approve', 'close'])
      await send()
      await panel.getByText(/Hands-free task paused.*Review the exact step/).waitFor()
      assert.equal(await button('Approve step').count(), 1)
      await close(true)
      assert.deepEqual(actions.slice(9), ['open', 'plan', 'close'])
      await permissions.click()
      await page.getByRole('button', { name: /Review first/ }).click()
      await send()
      await button('Open browser').waitFor()
      await close()
      assert.equal(actions.length, 12)
      assert.equal(plans, 4)
      assert.equal(store.spending().reserved, 0)
      assert.deepEqual(errors, [])
    } finally {
      // The app owns a separate practice browser. Close its lease even when
      // a UI assertion fails before the control panel can be dismissed.
      release()
      if (active)
        await page.request
          .post(origin + '/api/control/close', {
            headers: { origin },
            data: active,
            timeout: 5000,
            maxRedirects: 0,
          })
          .catch(() => {})
    }
  },
)
