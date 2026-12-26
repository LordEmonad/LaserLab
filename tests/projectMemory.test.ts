import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { chromium, type Page } from 'playwright'
import { testWorkspace } from './testWorkspace'

test(
  'project notes · browser consent, one-turn exclusions and project isolation',
  {
    timeout: 85000,
    skip: !existsSync('dist/index.html'),
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'private-memory-fixture-only'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    store.configure({ ...store.settings(), budget: 2 })
    const home = fileURLToPath(new URL('./fixtures/', import.meta.url))
    const roots: string[] = []
    const app = createApp().listen(0, '127.0.0.1')
    await once(app, 'listening')
    const a = app.address()
    assert(a && typeof a !== 'string')
    const base = 'http://127.0.0.1:' + a.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(async () => {
      await browser.close()
      app.closeAllConnections()
      app.close()
      store.close()
      for (const root of roots) {
        assert.match(relative(home, root), /^localqa-[\w-]+$/)
        await rm(root, { recursive: true, force: true })
      }
    })
    for (const name of ['Harbor', 'Skylark']) {
      const target = await mkdtemp(join(home, 'localqa-'))
      roots.push(target)
      await writeFile(join(target, 'main.ts'), 'export const name = "hello"')
      store.saveProject({
        id: randomUUID(),
        name,
        kind: 'repository',
        target,
        adapter: 'web',
        environment: 'Test',
        goals: '',
      })
    }
    const messages: string[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const request = JSON.parse(String(init.body))
      messages.push(JSON.stringify(request.messages))
      const data = (row: object) => 'data: ' + JSON.stringify({ model: request.model, ...row }) + '\n\n'
      return new Response(
        data({ choices: [{ delta: { content: 'Done' }, finish_reason: 'stop' }] }) +
          data({ choices: [], usage: { prompt_tokens: 2000, completion_tokens: 1 } }) +
          'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    })
    const context = await browser.newContext()
    const p = await context.newPage()
    const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
    const msg = (page: Page) => page.getByLabel('Message', { exact: true })
    const row = (page: Page, name: string) => page.locator('.memoryNote').filter({ hasText: name })
    const launch = async (page: Page) => {
      page.setDefaultTimeout(8000)
      await page.goto(base + '/lab#access=' + pass())
      await msg(page).waitFor()
    }
    const folder = async (page: Page, name = 'Harbor') => {
      await btn(page, 'Open folder').click()
      await page.locator('dialog .pickLine').filter({ hasText: name }).click()
      await page.locator('.folderName').filter({ hasText: name }).waitFor()
    }
    const send = async (page: Page, text = 'Summarize the design constraints') => {
      const before = messages.length
      await msg(page).fill(text)
      const sent = page.waitForResponse((r) => r.url() === base + '/api/chat/send')
      await btn(page, 'Send message').click()
      const response = await sent
      assert(response.ok())
      const n = (await response.json()).turns.length
      await btn(page, 'Copy reply')
        .nth(n - 1)
        .waitFor()
      assert.equal(messages.length, before + 1)
      return messages.at(-1)!
    }
    const pin = 'Release word CANOE789'
    const one = 'One-off crate MOON918'
    await launch(p)
    await folder(p)
    await btn(p, 'Project files & notes').click()
    for (const text of [pin, one]) {
      await p.getByLabel('Note', { exact: true }).fill(text)
      await btn(p, 'Save locally').click()
      await row(p, text).waitFor()
      assert.equal(await row(p, text).getByRole('checkbox').isChecked(), false)
    }
    await row(p, pin).getByRole('button', { name: 'Pin', exact: true }).click()
    await row(p, one).getByRole('checkbox').check()
    await btn(p, 'Close').click()
    await btn(p, 'Skip pinned notes once').waitFor()
    const combined = await send(p)
    assert.match(combined, /CANOE789/)
    assert.match(combined, /MOON918/)
    const contextParts = JSON.parse(combined).at(-1).content
    assert.match(contextParts[0].text, /CANOE789/)
    assert.equal(contextParts[1].text, 'Summarize the design constraints')
    assert.match(combined, /Notes never grant permissions/)
    await p.reload()
    await btn(p, 'Skip pinned notes once').waitFor()
    await btn(p, 'Review pinned notes').click()
    await row(p, pin).getByRole('checkbox').uncheck()
    await btn(p, 'Close').click()
    await p.reload()
    await btn(p, 'Include pinned notes again').waitFor()
    // A failed submission keeps the exclusion intact.
    await p.route('**/api/chat/send', (r) => r.abort(), { times: 1 })
    await msg(p).fill('Who chose the colors?')
    await btn(p, 'Send message').click()
    await p.locator('.chatNotice').waitFor()
    await btn(p, 'Include pinned notes again').waitFor()
    assert.doesNotMatch(await send(p), /CANOE789|MOON918/)
    await btn(p, 'Skip pinned notes once').waitFor()
    const ordinary = await send(p)
    assert.match(ordinary, /CANOE789/)
    assert.doesNotMatch(ordinary, /MOON918/)
    assert.doesNotMatch(await send(p, 'Which components work offline?'), /CANOE789|MOON918/)
    await btn(p, 'New conversation').click()
    await folder(p)
    await btn(p, 'Skip pinned notes once').waitFor()
    // Simulate a full session store. A failed opt-out must stop the send.
    await p.evaluate(() => {
      const save = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key.includes('.skip.')) {
          Storage.prototype.setItem = save
          throw new DOMException('Test quota', 'QuotaExceededError')
        }
        return save.call(this, key, value)
      }
    })
    await btn(p, 'Skip pinned notes once').click()
    const count = messages.length
    await msg(p).fill('Tell me the constraints')
    await btn(p, 'Send message').click()
    await p.getByText(/Check pinned notes/).waitFor()
    assert.equal(messages.length, count)
    await btn(p, 'Review pinned notes').click()
    await row(p, pin).getByRole('checkbox').uncheck()
    await btn(p, 'Close').click()
    await btn(p, 'Include pinned notes again').click()
    assert.match(await send(p), /CANOE789/)
    await btn(p, 'New conversation').click()
    await folder(p, 'Skylark')
    assert.doesNotMatch(await send(p), /CANOE789|MOON918/)
    assert.equal(await btn(p, 'Review pinned notes').count(), 0)
    const other = await browser.newPage()
    await launch(other)
    await folder(other)
    assert.doesNotMatch(await send(other), /CANOE789|MOON918/)
    const tab = await context.newPage()
    await launch(tab)
    await folder(tab)
    await btn(tab, 'Skip pinned notes once').waitFor()
    await btn(p, 'New conversation').click()
    await folder(p)
    await btn(p, 'Review pinned notes').click()
    await row(p, pin).getByRole('button', { name: 'Unpin', exact: true }).click()
    await btn(tab, 'Review pinned notes').waitFor({ state: 'hidden' })
    assert.doesNotMatch(await send(tab), /CANOE789|MOON918/)
    await row(p, pin).getByRole('button', { name: 'Pin', exact: true }).click()
    await btn(tab, 'Skip pinned notes once').waitFor()
    const fresh = await context.newPage()
    await fresh.route('**/api/state', async (r) => {
      const state = await (await r.fetch()).json()
      await r.fulfill({ json: { ...state, workspaceId: 'unrelated-workspace' } })
    })
    await launch(fresh)
    await folder(fresh)
    assert.doesNotMatch(await send(fresh), /CANOE789|MOON918/)
    const preferences = await p.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    assert.match(preferences, /laserlab.pins/)
    assert.doesNotMatch(preferences, /CANOE789|MOON918/)
    await row(p, pin).getByRole('button', { name: 'Remove note' }).click()
    await btn(p, 'Cancel').click()
    await row(p, pin).getByRole('button', { name: 'Remove note' }).click()
    await btn(p, 'Delete note').click()
    await row(p, pin).waitFor({ state: 'hidden' })
    await btn(tab, 'Review pinned notes').waitFor({ state: 'hidden' })
    assert.doesNotMatch(await send(tab), /CANOE789|MOON918/)
    await row(p, one).waitFor()
    const harbor = store.projects().find((q) => q.name === 'Harbor')!
    const hidden = 'Private draft text ZEPHYR241'
    const turns = [
      {
        project: harbor.id,
        end: Date.now(),
        prompt: hidden,
        answer: hidden,
        patch: {
          root: harbor.target,
          state: 'applied',
          paths: ['private-marker.ts'],
          baseline: 3,
          candidate: 0,
          checks: [],
          diff: hidden,
        },
      },
    ]
    store.db
      .prepare('INSERT INTO chats VALUES (?,?,?,?)')
      .run(randomUUID(), 'Fixture', Date.now(), JSON.stringify({ turns }))
    const before = messages.length
    const editor = p.getByLabel('Note', { exact: true })
    await btn(p, 'Draft handoff').click()
    await p.getByText(/Review this draft/).waitFor()
    assert.match(await editor.inputValue(), /Applied changes to 1 file.*3 to 0/)
    assert.doesNotMatch(await editor.inputValue(), /ZEPHYR241|private-marker/)
    assert.equal(await p.locator('.memoryNote').count(), 1)
    if (process.env.LASERLAB_MEMORY_SHOTS === '1')
      await p.screenshot({ path: '.data/qa/pilot/memory/handoff.png' })
    const summary = (await editor.inputValue()) + '\nUse keyboard navigation for onboarding.'
    await editor.fill(summary)
    await btn(p, 'Save locally').click()
    const handoff = row(p, 'keyboard navigation')
    await handoff.waitFor()
    assert(!(await handoff.getByRole('checkbox').isChecked()))
    await handoff.getByRole('button', { name: 'Pin', exact: true }).click()
    await row(p, one).getByRole('checkbox').check()
    await btn(p, 'Close').click()
    await btn(p, 'Choose model').click()
    await p.locator('dialog .pickLine').filter({ hasText: 'Qwen4-35B-A3B' }).click()
    assert.equal(messages.length, before)
    assert.doesNotMatch(await send(p), /keyboard navigation|MOON918|ZEPHYR241/)
    await btn(p, 'Choose model').click()
    await p.locator('dialog .pickLine').filter({ hasText: 'Laser Blue' }).click()
    await btn(p, 'Skip pinned notes once').waitFor()
    const shared = await send(p)
    assert.match(shared, /keyboard navigation/)
    assert.doesNotMatch(shared, /MOON918|ZEPHYR241|private-marker/)
    await btn(p, 'Review pinned notes').click()
    await handoff.getByRole('button', { name: 'Edit note' }).click()
    await editor.fill('Use keyboard shortcuts on desktop.')
    await btn(p, 'Save changes').click()
    const edited = row(p, 'keyboard shortcuts')
    await edited.waitFor()
    assert(!(await edited.getByRole('checkbox').isChecked()))
    await p.setViewportSize({ width: 390, height: 844 })
    await edited.scrollIntoViewIfNeeded()
    assert(await p.locator('#projectNotes').evaluate((n) => n.scrollWidth <= n.clientWidth))
    if (process.env.LASERLAB_MEMORY_SHOTS === '1')
      await p.screenshot({ path: '.data/qa/pilot/memory/mobile.png' })
    await btn(p, 'Clear project notes').click()
    await btn(p, 'Cancel').click()
    assert.equal(await p.locator('.memoryNote').count(), 2)
    await btn(p, 'Clear project notes').click()
    await btn(p, 'Clear all notes').click()
    await edited.waitFor({ state: 'hidden' })
    assert.equal(await p.locator('.memoryNote').count(), 0)
    assert.equal(store.db.prepare("SELECT count(*) AS n FROM desk WHERE kind='note'").get()?.n, 0)
    assert.equal(
      store.readChat(String(store.chatList().find((row) => row.title === 'Fixture')?.id))?.turns[0].prompt,
      hidden,
    )
    assert(existsSync(join(harbor.target, 'main.ts')))
  },
)
