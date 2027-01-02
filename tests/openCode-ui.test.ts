import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium, webkit } from 'playwright'
import { useOpenCode, type AgentRun, type ChatTurn, type Conversation } from '../chat'
import { testWorkspace } from './testWorkspace'

test('Project engine keeps general questions in chat while preserving coding follow-ups', () => {
  const route = (prompt: string) =>
    useOpenCode({
      model: 'fortytwo/laser-blue',
      project: randomUUID(),
      prompt,
      agentLimits: { depth: 2, total: 8, parallel: 3 },
      web: false,
      yolo: true,
    })
  for (const prompt of [
    'Tell me a joke.',
    'Please write a short poem about the moon.',
    'What is the capital of France?',
    'What time is it?',
    '2 + 2',
    'What is 8 / 2?',
    'hey, can you give me a recipe?',
    'keep this local only',
    'status?',
    'hi',
  ])
    assert.equal(route(prompt), false, prompt)
  for (const prompt of [
    'Fix the navigation links.',
    'What is the bug in app.ts?',
    'How many tests failed?',
    'What’s next?',
    'Try the other approach.',
    'Please write a joke in index.html.',
  ])
    assert.equal(route(prompt), true, prompt)
})

test(
  'Project coding engine · default routing, overrides, native fallback, grants, steer, stop and review',
  { skip: !existsSync('dist/index.html'), timeout: 90000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const network = t.mock.method(globalThis, 'fetch', async () => {
      throw Error('No provider calls permitted in this test')
    })
    const store = await import('../server/store')
    const { createApp, pass } = await import('../server/app')
    const root = testWorkspace(store.data)
    const project = randomUUID()
    const target = join(root, 'Example')
    mkdirSync(target)
    store.configure({ ...store.settings(), budget: 5 })
    store.saveProject({
      id: project,
      name: 'Example',
      target,
      kind: 'repository',
      adapter: 'web',
      environment: 'test',
      goals: '',
    })
    const model = 'fortytwo/laser-blue'
    const usage = { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 0 }
    const now = Date.now()
    const prior: ChatTurn = {
      id: randomUUID(),
      prompt: 'Earlier private text',
      answer: 'Stored answer',
      status: 'Complete',
      start: now - 100,
      end: now - 50,
      model,
      effort: 'medium',
      project,
      attachments: [],
      web: false,
      sources: [],
      activity: [],
      actions: [],
      omitted: 0,
      usage,
    }
    const server = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      server.closeAllConnections()
      server.close()
      store.close()
      rmSync(testWorkspace(root), { recursive: true, force: true, maxRetries: 4 })
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    for (const engine of [chromium, webkit]) {
      const mobile = engine === webkit
      await t.test(
        mobile ? 'WebKit touch' : 'Desktop',
        { skip: mobile && !existsSync(webkit.executablePath()) },
        async (sub) => {
          const browser = await engine.launch({
            channel: !mobile && process.platform === 'win32' ? 'msedge' : undefined,
          })
          sub.after(() => browser.close())
          const page = await browser.newPage({
            viewport: mobile ? { width: 375, height: 830 } : { width: 1280, height: 900 },
            isMobile: mobile,
            hasTouch: mobile,
            serviceWorkers: 'block',
            reducedMotion: 'reduce',
          })
          page.setDefaultTimeout(7000)
          const errors: string[] = []
          page.on('pageerror', (e) => errors.push(e.message))
          const source: Conversation = {
            id: randomUUID(),
            title: 'Draft tests',
            turns: [prior],
            updated: now,
          }
          store.saveStudioConfig({ ...store.studioConfig().values, webDefault: false })
          const prompt = 'Fix the navigation links in index.html.'
          const worker: AgentRun = {
            id: randomUUID(),
            description: 'Inspect navigation',
            agent: 'explore',
            depth: 1,
            prompt: 'Review the links',
            model,
            start: now,
            status: 'running',
            activity: [{ label: 'Read project source', tool: 'read', at: now, end: now + 1 }],
            changes: [
              {
                state: 'applied',
                paths: ['index.html'],
                diff: '-Old\n+New',
                notes: [],
                checks: [],
                baseline: 0,
                candidate: 0,
              },
            ],
            answer: '',
            usage,
          }
          const active: ChatTurn = {
            ...prior,
            id: randomUUID(),
            engine: 'opencode',
            job: { yolo: true, persistent: true, swarm: true, round: 1, state: 'working' },
            allowAgentEdits: true,
            allowAgentShell: true,
            prompt,
            status: 'Working',
            start: now,
            end: undefined,
            answer: '',
            activity: [{ label: 'OpenCode session started', at: now }],
            agents: [worker],
          }
          const ready: ChatTurn = {
            ...prior,
            id: randomUUID(),
            engine: 'opencode',
            prompt,
            answer: 'Navigation draft ready.',
            patch: {
              state: 'pending',
              diff: '--- a/index.html\n+++ b/index.html\n@@ -1 +1 @@\n-Old\n+New',
              paths: ['index.html'],
              notes: [],
              checks: [],
              baseline: 0,
              candidate: 0,
            },
          }
          const url = origin + '/api/chat/' + source.id
          const sent: Record<string, unknown>[] = []
          const writes: string[] = []
          const steering: unknown[] = []
          let available = false
          const probes: string[] = []
          store.writeChat(source)
          await page.route('**/*', (route) => {
            const request = route.request()
            if (!request.url().startsWith(origin + '/')) return route.abort()
            if (request.method() === 'POST' && request.url().includes('/api/chat/')) {
              writes.push(request.url())
              return route.fulfill({ status: 400, json: { error: 'Unexpected action' } })
            }
            return route.continue()
          })
          await page.route('**/api/chat/opencode**', (route) => {
            probes.push(route.request().url())
            return route.fulfill({ json: { available } })
          })
          await page.route(url + '/stream', (route) => route.fulfill({ status: 204 }))
          await page.route(url + '/live', (route) => route.fulfill({ json: active }))
          await page.route(url + '/steer', (route) => {
            steering.push(route.request().postDataJSON())
            return route.fulfill({ json: { ok: true } })
          })
          await page.route(url + '/stop', async (route) => {
            assert.equal(route.request().postDataJSON().turn, active.id)
            active.status = 'Stopped'
            active.job!.state = 'stopped'
            active.end = Date.now()
            worker.status = 'stopped'
            worker.end = active.end
            store.writeChat(source)
            await route.fulfill({ json: { ok: true } })
          })
          await page.route('**/api/chat/send', async (route) => {
            const body = route.request().postDataJSON()
            sent.push(body)
            if (
              !body.engine ||
              body.prompt !== prompt ||
              body.allowShell ||
              (body.allowAgentEdits && !body.yolo)
            )
              return route.fulfill({ status: 400, json: { error: 'Intercepted request ' + sent.length } })
            source.turns.push(body.yolo ? active : ready)
            store.writeChat(source)
            await route.fulfill({ json: source })
          })
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          const dialog = page.getByRole('dialog', { name: 'Agent access' })
          const message = page.getByRole('textbox', { name: 'Message', exact: true })

          const select = dialog.getByRole('combobox', { name: 'Coding engine' })
          const indicator = button('Coding engine settings')
          const close = () => dialog.getByRole('button', { name: 'Close', exact: true }).click()
          const open = () => button('Agent access').click()
          const load = async (id = source.id) => {
            await page.evaluate((id) => sessionStorage.setItem('laserlab.conversation', id), id)
            await page.reload()
            await page.getByText(prior.answer, { exact: true }).waitFor()
          }
          const send = async () => {
            const count = sent.length
            const pending = page.waitForResponse('**/api/chat/send')
            await button('Send message').click()
            const response = await pending
            assert.equal(sent.length, count + 1, 'one submit per click')
            if (response.status() === 400)
              await page.getByText('Intercepted request ' + sent.length, { exact: false }).waitFor()
            return sent.at(-1)!
          }
          const route = async (name: string) => {
            await indicator.filter({ hasText: name }).waitFor()
            assert(await indicator.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
          }
          await page.goto(origin + '/lab#access=' + pass())
          await message.waitFor()
          await open()
          assert.equal(await select.count(), 0)
          await close()
          await load()
          await message.fill(prompt)
          await route('not installed')
          assert.equal((await send()).engine, undefined)
          available = true
          await load()
          await message.fill(prompt)
          await route('Draft for review')
          await open()
          assert.equal(await select.inputValue(), 'opencode')
          assert.match(await dialog.locator('[data-option="allowAgentEdits"]').innerText(), /OpenCode lead/)
          assert.match(await dialog.locator('[data-option="allowAgentShell"]').innerText(), /OpenCode lead/)
          assert.doesNotMatch(await dialog.locator('[data-option="swarm"]').innerText(), /skips extended/)
          await select.selectOption('laserlab')
          assert.doesNotMatch(
            await dialog.locator('[data-option="allowAgentEdits"]').innerText(),
            /OpenCode lead/,
          )
          await close()
          await route('Selected for this chat')
          assert.equal((await send()).engine, undefined)
          await load()
          await message.fill(prompt)
          await route('Selected for this chat')
          const other = { ...source, id: randomUUID(), title: 'Other chat' }
          store.writeChat(other)
          await load(other.id)
          await message.fill(prompt)
          await route('Draft for review')
          await load()
          await message.fill(prompt)
          await open()
          await select.selectOption('opencode')
          await close()
          await route('Draft for review')
          await button('Plan mode').click()
          assert.equal((await send()).engine, undefined)
          await button('Plan mode').click()
          await message.fill('hello!')
          assert.equal((await send()).engine, undefined)
          await message.fill('What is the capital of France?')
          assert.equal((await send()).engine, undefined)
          await message.fill('Keep this local only')
          assert.equal(await indicator.count(), 0)
          await message.fill(prompt)
          await button('Background').click()
          const background = await send()
          assert.equal(background.background, true)
          assert.equal(background.engine, undefined)
          // A saved Web default has its own visible explanation and can be turned off here.
          store.saveStudioConfig({ ...store.studioConfig().values, webDefault: true })
          await load()
          await message.fill(prompt)
          await route('Turn off Web')
          assert.equal((await send()).engine, undefined)
          await button('Web search').click()
          await route('Draft for review')
          const payload = {
            engine: 'opencode',
            model,
            project,
            prompt,
            id: source.id,
            parent: prior.id,
            effort: 'medium',
            web: false,
            agentLimits: { depth: 2, total: 8, parallel: 3 },
            attachments: [],
            allowShell: false,
          }
          assert.deepEqual(await send(), payload)
          await page.locator('.draftPatch.finishReport').waitFor()
          assert(await button('Apply changes').isEnabled())
          assert.equal(await message.inputValue(), '')
          store.saveStudioConfig({ ...store.studioConfig().values, webDefault: false })
          const key = store.workspaceId()
          await page.evaluate(
            (key) =>
              localStorage.setItem(
                'laserlab.agentLimits.' + key,
                JSON.stringify({ depth: 0, total: 8, parallel: 3 }),
              ),
            key,
          )
          await load()
          await message.fill(prompt)
          assert.equal((await send()).engine, undefined)
          await page.evaluate((key) => {
            localStorage.removeItem('laserlab.agentLimits.' + key)
            localStorage.setItem(
              'laserlab.permissions.v1.' + key,
              JSON.stringify({
                checks: true,
                edits: '',
                renders: false,
                browser: false,
                web: false,
                shell: true,
                credits: 0,
              }),
            )
          }, key)
          await load()
          await message.fill(prompt)
          await route('Commands allowed')
          assert.deepEqual(await send(), { ...payload, parent: ready.id, allowShell: true })
          await message.fill('Only edit these three files. No shell commands.')
          await open()
          await dialog.getByRole('checkbox', { name: 'Edit files' }).check()
          await button('Apply to this message').click()
          const editsOnly = await send()
          assert.equal(editsOnly.engine, 'opencode')
          assert.equal(editsOnly.allowAgentEdits, true)
          assert.equal(editsOnly.allowShell, false)
          assert.equal(editsOnly.allowAgentShell, undefined)
          await page.evaluate(
            ({ key, project, target }) =>
              localStorage.setItem(
                'laserlab.agentDefaults.' + key,
                JSON.stringify({
                  persistent: true,
                  background: false,
                  trusted: [{ id: project, target }],
                }),
              ),
            { key, project, target },
          )
          await load()
          await message.fill(prompt)
          await route('Edits and commands allowed')
          await button('Swarm').click()
          const job = await send()
          assert.deepEqual(job, {
            ...payload,
            parent: ready.id,
            yolo: true,
            persistent: true,
            swarm: true,
            allowAgentEdits: true,
            allowAgentShell: true,
          })
          await button('Stop reply').waitFor()
          await page.locator('.agentRow').click()
          assert.match(await page.locator('.agentFacts').innerText(), /Usage shown for the whole turn/)
          assert.doesNotMatch(await page.locator('.agentFacts').innerText(), /\$0|0 tokens|0 calls/)
          assert.equal(await page.locator('.agentActions').count(), 0)
          assert.equal(await button('Interrupt and steer').count(), 0)
          const note = 'Also check the footer.'
          await message.fill(note)
          const steer = page.waitForResponse(url + '/steer')
          await button('Steer').click()
          await steer
          assert.deepEqual(steering, [{ turn: active.id, text: note }])
          await button('Stop reply').click()
          await button('Stop reply').waitFor({ state: 'hidden' })
          assert(active.end)
          const undo = page.locator('.agentChange').getByRole('button', { name: 'Undo', exact: true })
          await undo.click()
          await page.locator('.agentChange').getByRole('button', { name: 'Cancel' }).click()
          assert.equal(await page.locator('.openCodeBadge').count(), 2)
          assert(probes.length > 0)
          assert(probes.every((probe) => new URL(probe).searchParams.get('project') === project))
          assert.deepEqual(writes, [])
          assert.deepEqual(errors, [])
        },
      )
    }
    assert.equal(network.mock.callCount(), 0)
  },
)
