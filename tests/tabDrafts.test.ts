import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { testWorkspace } from './testWorkspace'

test(
  'phone · optional same-tab drafts restore only plain text in the same workspace and chat',
  {
    skip: !existsSync('dist/index.html'),
    timeout: 90000,
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    const { createApp, pass } = await import('../server/app')
    const db = await import('../server/store')
    testWorkspace(db.data)
    const first = { id: randomUUID(), title: 'Test pier', turns: [], updated: Date.now() }
    const second = { ...first, id: randomUUID(), title: 'Test lighthouse' }
    db.writeChat(first)
    db.writeChat(second)
    process.env.FORTYTWO_API_KEY = 'ui-only-no-provider'
    db.configure({ ...db.settings(), budget: 1 })
    db.saveStudioConfig({ ...db.studioConfig().values, image: 'local', video: 'local' })
    const app = createApp().listen(0, '127.0.0.1')
    await once(app, 'listening')
    const address = app.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : undefined,
      args: ['--disable-gpu'],
    })
    t.after(async () => {
      await browser.close()
      app.closeAllConnections()
      app.close()
      db.close()
    })
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: 'reduce',
    })
    const p = await context.newPage()
    p.setDefaultTimeout(10000)
    const button = (name: string) => p.getByRole('button', { name, exact: true })
    const input = p.getByRole('textbox', { name: 'Message', exact: true })
    const setting = p.getByRole('switch', { name: 'Recover chat drafts' })
    const observed: string[] = []
    let submissions = 0
    p.on('pageerror', (e) => observed.push(e.message))
    await p.route('**/api/chat/send', (route) => {
      submissions++
      return route.fulfill({ json: first })
    })
    await p.route('**/api/imgn/generate', (route) => {
      observed.push('unexpected generation')
      return route.abort()
    })
    await p.goto(origin + '/lab#access=' + pass())
    await input.waitFor({ timeout: 25000 })
    const draftKey = 'laserlab.tabDrafts.' + db.workspaceId()
    const stored = () => p.evaluate((k) => sessionStorage.getItem(k), draftKey)
    const settings = async () => {
      await button('Open navigation').tap()
      await p.locator('.chatFoot button').filter({ hasText: 'Settings' }).first().tap()
      await setting.waitFor()
    }
    const thread = async (title: string) => {
      await button('Open navigation').tap()
      await p.locator('.threads button').filter({ hasText: title }).tap()
      await p.locator('.threads button.selected').filter({ hasText: title }).waitFor({ state: 'attached' })
      await input.waitFor()
    }
    const restored = p.getByText(/Unsent draft restored from this tab/)
    const reload = async () => {
      await p.reload()
      await input.waitFor()
    }
    const shot = async (label: string) => {
      if (process.env.TAB_DRAFT_SHOTS === '1') await p.screenshot({ path: 'recover-' + label + '.png' })
    }
    await input.fill('A temporary sentence.')
    assert.equal(await stored(), null)
    await reload()
    assert.equal(await input.inputValue(), '')
    await settings()
    assert.equal(await setting.getAttribute('aria-checked'), 'false')
    await setting.tap()
    await p.locator('.draftSettings').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot('setting')
    assert.equal(await setting.getAttribute('aria-checked'), 'true')
    await button('Back to chat').tap()
    const draft = 'The amber light belongs above the cabin door.\nKeep the sea dark teal.'
    await input.fill(draft)
    const other = await context.newPage()
    await other.goto(origin + '/lab')
    assert.equal(await other.evaluate((k) => sessionStorage.getItem(k), draftKey), null)
    await other.close()
    await reload()
    await restored.waitFor()
    assert.equal(await input.inputValue(), draft)
    assert.equal(submissions, 0)
    await shot('new')
    await input.clear()
    await restored.waitFor({ state: 'hidden' })
    assert.equal(await stored(), '[]')
    for (const text of [
      'Keep this private on my device.',
      'My password is just a placeholder.',
      'X'.repeat(8001),
      'Make a video of the ferry.',
    ]) {
      await input.fill(text)
      assert.equal(await stored(), '[]')
    }
    await input.fill('A note with a file.')
    const picker = p.waitForEvent('filechooser')
    await button('Attach files').tap()
    await (
      await picker
    ).setFiles({ name: 'fog.txt', mimeType: 'text/plain', buffer: Buffer.from('Confidential file text') })
    await button('Remove fog.txt').waitFor()
    assert.equal(await stored(), '[]')
    await reload()
    assert.equal(await input.inputValue(), '')
    await thread(first.title)
    await input.fill('The pier is dark.')
    await thread(second.title)
    await input.fill('The beacon is warm.')
    await reload()
    await restored.waitFor()
    assert.equal(await input.inputValue(), 'The beacon is warm.')
    await thread(first.title)
    assert.equal(await input.inputValue(), 'The pier is dark.')
    await shot('chat')
    // A crowded header still needs the model name and every chat action.
    for (const width of [320, 390]) {
      await p.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await button('Permissions').waitFor()
      await p.waitForFunction(() => {
        const label = document.querySelector('.chatHead .modelButton span')!
        return (
          label.clientWidth > 0 &&
          label.clientWidth >= label.scrollWidth &&
          Array.from(document.querySelectorAll('.chatHead button')).every((b) => {
            const r = b.getBoundingClientRect()
            return !r.width || (r.left >= 0 && r.right <= innerWidth && r.width >= 38 && r.height >= 38)
          })
        )
      })
      await button('Permissions').tap()
      await p.getByRole('dialog').waitFor()
      await p.keyboard.press('Escape')
      await p.getByRole('dialog').waitFor({ state: 'hidden' })
      assert.equal(await input.inputValue(), 'The pier is dark.')
    }
    await button('Conversation options').tap()
    await button('Delete chat').tap()
    await button('Delete permanently').tap()
    await button('Conversation options').waitFor({ state: 'hidden' })
    assert(!(await stored())?.includes('The pier is dark.'))
    await thread(second.title)
    assert.equal(await input.inputValue(), 'The beacon is warm.')
    // Simulate another workspace listening on the same origin.
    await p.route('**/api/state', async (r) => {
      const state = await (await r.fetch()).json()
      await r.fulfill({ json: { ...state, workspaceId: 'other' } })
    })
    await reload()
    assert.equal(await input.inputValue(), '')
    await p.unroute('**/api/state')
    await reload()
    await restored.waitFor()
    for (const field of ['model', 'turn', 'expires']) {
      await input.fill('Must match latest ' + field)
      await p.evaluate(
        ({ draftKey, field }) => {
          const rows = JSON.parse(sessionStorage.getItem(draftKey)!)
          rows[0][field] = field === 'expires' ? 1 : 'different'
          sessionStorage.setItem(draftKey, JSON.stringify(rows))
        },
        { draftKey, field },
      )
      await reload()
      assert.equal(await input.inputValue(), '')
      assert.equal(await stored(), '[]')
    }
    await button('New conversation').tap()
    await button('Conversation options').waitFor({ state: 'hidden' })
    await input.fill('An explicitly submitted test.')
    await button('Send message').tap()
    await button('Conversation options').waitFor()
    assert.equal(submissions, 1)
    assert.equal(await stored(), '[]')
    await input.fill('Erase this copy on opt-out.')
    await settings()
    await setting.tap()
    assert.equal(await stored(), null)
    await reload()
    assert.equal(await input.inputValue(), '')
    // Mobile keyboard leaves all entry controls and the privacy decision in view.
    await button('New conversation').tap()
    await input.fill('Please make a five second video of the dark ferry.')
    await input.focus()
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } })
    await p.setViewportSize({ width: 390, height: 525 })
    const keep = p.locator('.lcNote button').filter({ hasText: 'Keep private' })
    await keep.waitFor()
    await p.waitForFunction(
      () => document.querySelector('.lcNote button')!.getBoundingClientRect().bottom <= innerHeight - 34,
    )
    await keep.tap()
    await p.locator('.lcNote button').filter({ hasText: 'Open library' }).waitFor()
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
    await p.setViewportSize({ width: 768, height: 685 })
    await input.fill('Water and haze. '.repeat(60))
    await p.waitForFunction(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>('.chatHead button,.composerTools button,.starterRow button'),
      )
        .filter((el) => el.offsetWidth)
        .every((el) => {
          const box = el.getBoundingClientRect()
          return box.width >= 43 && box.height >= 43 && box.bottom <= innerHeight
        }),
    )
    assert.equal(submissions, 1)
    assert.deepEqual(observed, [])
  },
)
