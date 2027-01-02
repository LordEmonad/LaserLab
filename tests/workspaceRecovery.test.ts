import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { chromium, type Page } from 'playwright'
import { testWorkspace } from './testWorkspace'

test(
  'phone keeps private drafts across a session expiry, reconnects and rejects stale budget editors',
  { skip: !existsSync('dist/index.html'), timeout: 60000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    const app = createApp().listen(0, '127.0.0.1')
    await once(app, 'listening')
    const address = app.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(async () => {
      await browser.close()
      app.closeAllConnections()
      app.close()
      store.close()
    })
    const phone = await browser.newPage({
      viewport: { width: 320, height: 568 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    })
    const desktop = await browser.newPage()
    const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
    const input = phone.getByRole('textbox', { name: 'Message', exact: true })
    phone.setDefaultTimeout(10000)
    desktop.setDefaultTimeout(10000)
    // A gateway that initially returns an HTTP error permanently closes native EventSource.
    await phone.route('**/api/events', (r) => r.fulfill({ status: 502 }), { times: 1 })
    const reopened = phone.waitForResponse((r) => r.url() === origin + '/api/events' && r.status() === 200)
    await phone.goto(origin + '/lab#access=' + pass())
    await input.fill('Keep this draft here')
    const chooser = phone.waitForEvent('filechooser')
    await button(phone, 'Attach files').tap()
    await (
      await chooser
    ).setFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Private notes'),
    })
    const attached = button(phone, 'Remove notes.txt')
    await attached.waitFor()
    await reopened
    await phone.route('**/api/chat', (r) => r.abort(), { times: 1 })
    const reconnect = () => phone.evaluate(() => window.dispatchEvent(new Event('online')))
    await reconnect()
    const warning = phone.getByText('Could not refresh history.', { exact: false })
    await warning.waitFor()
    await reconnect()
    await warning.waitFor({ state: 'hidden' })
    await phone.context().clearCookies()
    await reconnect()
    await phone.getByLabel('Workspace access code').fill(pass())
    await button(phone, 'Unlock lab').tap()
    await attached.waitFor()
    assert.equal(await input.inputValue(), 'Keep this draft here')
    assert.equal(store.chatList().length, 0)
    assert(!JSON.stringify(await phone.context().storageState()).includes('Keep this draft here'))
    // The same port can open a different workspace. Never restore that draft there.
    await phone.context().clearCookies()
    await reconnect()
    await phone.getByLabel('Workspace access code').waitFor()
    await phone.route('**/api/state', async (r) => {
      const state = await (await r.fetch()).json()
      await r.fulfill({ json: { ...state, workspaceId: 'different-workspace' } })
    })
    await phone.getByLabel('Workspace access code').fill(pass())
    await button(phone, 'Unlock lab').tap()
    await input.waitFor()
    assert.equal(await input.inputValue(), '')
    assert.equal(await attached.count(), 0)
    await phone.unroute('**/api/state')
    // Returning to the real workspace remounts the activity and chat UI.
    // Complete that transition before opening either device's settings.
    await phone.reload()
    await input.waitFor()
    assert.equal(await input.inputValue(), '')
    assert.equal(await attached.count(), 0)
    // A second device saves limits while this one is editing a different field.
    await desktop.goto(origin + '/lab#access=' + pass())
    for (const page of [phone, desktop]) {
      if (page === phone) await button(phone, 'Open navigation').tap()
      await page.locator('aside button').filter({ hasText: 'Settings' }).first().click()
      await button(page, 'Save limits').waitFor()
    }
    await phone.getByText('Browser audit resources', { exact: true }).tap()
    await phone.getByLabel('Seconds per sample').fill('75')
    await desktop.getByLabel('Workspace lifetime limit').fill('1.50')
    await button(desktop, 'Save limits').click()
    await button(phone, 'Reload limits').waitFor()
    assert(await button(phone, 'Save limits').isDisabled())
    await button(phone, 'Reload limits').tap()
    assert.equal(await phone.getByLabel('Workspace lifetime limit').inputValue(), '1.5')
    for (const page of [phone, desktop]) {
      await button(page, 'Configure imgnAI').click()
      await page.getByRole('switch', { name: /Enable imgnAI/ }).check()
    }
    // Disable after entering a zero cap. The cap is persisted without a catalog request.
    await desktop.getByLabel('imgnAI credit limit').fill('0')
    await desktop.getByRole('switch', { name: /Enable imgnAI/ }).uncheck()
    await button(desktop, 'Save settings').click()
    await button(phone, 'Reload settings').waitFor()
    assert(await button(phone, 'Save settings').isDisabled())
    await button(phone, 'Reload settings').tap()
    await phone.getByRole('switch', { name: /Enable imgnAI/ }).check()
    assert.equal(await phone.getByLabel('imgnAI credit limit').inputValue(), '0')
    await button(phone, 'Close imgnAI').tap()
    // The model catalog is simulated. No submissions to either provider are allowed.
    const outbound: string[] = []
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url !== 'https://kat.imgnai.com/v1/models') {
        outbound.push('unexpected provider call')
        throw Error('Unexpected external request')
      }
      return Response.json({
        text: [
          { model_key: 'scribe', display_name: 'Scribe', supported_parameters: ['max_completion_tokens'] },
        ],
      })
    })
    await phone.route(/\/api\/(chat\/send|imgn\/generate)$/, (r) => {
      outbound.push('unexpected submission')
      return r.abort()
    })
    await desktop.getByRole('switch', { name: /Enable imgnAI/ }).check()
    await desktop.getByLabel('API key', { exact: true }).fill('temporary-identifier')
    await desktop.getByLabel('API secret', { exact: true }).fill('temporary-secret')
    await desktop.getByLabel('imgnAI credit limit').fill('')
    await button(desktop, 'Save settings').click()
    await desktop.getByText(/Connected for this server session/).waitFor()
    await button(phone, 'Back to chat').tap()
    await button(phone, 'Choose model').tap()
    await phone.locator('.imcChoice').filter({ hasText: 'Scribe' }).tap()
    await input.fill('For my chosen text model')
    await button(phone, 'Send message').tap()
    const approve = button(phone, 'Use credits')
    await approve.waitFor()
    assert(await approve.isEnabled())
    await desktop.getByLabel('API key', { exact: true }).fill('replacement-identifier')
    await desktop.getByLabel('API secret', { exact: true }).fill('replacement-secret')
    await button(desktop, 'Save settings').click()
    await phone.getByText(/imgnAI settings changed/).waitFor()
    assert(await approve.isDisabled())
    await button(phone, 'Close').tap()
    const disabled = phone.waitForResponse(
      async (r) => r.url() === origin + '/api/imgn/settings' && r.ok() && !(await r.json()).enabled,
    )
    await desktop.getByRole('switch', { name: /Enable imgnAI/ }).uncheck()
    await button(desktop, 'Save settings').click()
    await disabled
    await button(phone, 'Send message').tap()
    await phone.getByText(/imgnAI chat model is unavailable/).waitFor()
    assert.equal(await input.inputValue(), 'For my chosen text model')
    assert.deepEqual(outbound, [])
  },
)
