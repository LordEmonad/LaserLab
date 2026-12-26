import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium, webkit } from 'playwright'
import { testWorkspace } from './testWorkspace'

// Serve the built chat UI and a disposable project. No provider runs in this test.
test(
  'Codex progress · asking for status leaves the project and the running instruction alone',
  {
    skip: !existsSync('dist/index.html'),
    timeout: 75000,
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    for (const name of [
      'FORTYTWO_API_KEY',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'CODEX_API_KEY',
      'IMGN_API_KEY',
      'IMGN_API_SECRET',
      'LASERLAB_H3_HOME',
      'LASERLAB_MUSIC_HOME',
    ])
      delete process.env[name]
    const network = t.mock.method(globalThis, 'fetch', async () => {
      throw Error('Provider access is disabled in this test.')
    })
    const store = await import('../server/store')
    const root = testWorkspace(store.data)
    mkdirSync(join(root, 'providers'), { recursive: true })
    writeFileSync(
      join(root, 'providers', 'connections.json'),
      JSON.stringify({
        localOnly: false,
        ollama: { enabled: false, model: '' },
        lmstudio: { enabled: false, model: '' },
        openai: { enabled: false },
        anthropic: { enabled: false },
        codex: { enabled: true },
      }),
    )
    const { createApp, pass } = await import('../server/app')
    const { chatWorkers } = await import('../server/chat')
    store.saveStudioConfig({ ...store.studioConfig().values, chat: 'codex/chatgpt' })
    const project = randomUUID()
    const target = join(root, 'tower')
    const source = '<h1>Lookout tower</h1>'
    const file = join(target, 'index.html')
    mkdirSync(target)
    writeFileSync(file, source)
    store.saveProject({
      id: project,
      name: 'Tower',
      target,
      adapter: 'web',
      kind: 'repository',
      goals: '',
      environment: 'test',
    })
    const now = Date.now()
    const model = 'gpt-6.3-astra'
    const turn = {
      id: randomUUID(),
      model: 'codex/chatgpt',
      codexModel: model,
      reportedModel: model,
      project,
      prompt: 'Build a lookout tower',
      answer: '',
      status: 'Preparing response',
      responseBytes: 15360,
      lastOutput: now,
      lastPacket: now,
      start: now - 25000,
      activity: [
        { at: now - 24000, label: 'Codex request 1' },
        { at: now - 21000, label: 'Codex model', detail: model },
        { at: now, label: 'Preparing response', detail: '84 Codex updates' },
      ],
      web: false,
      attachments: [],
      actions: [],
      sources: [],
      effort: 'medium',
      omitted: 0,
      usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 1 },
    }
    const chat = { id: randomUUID(), title: 'Tower status', updated: now, turns: [turn] }
    store.writeChat(chat)
    // Opening a stored turn without an active worker would correctly mark it interrupted.
    chatWorkers.set(chat.id, { chat, controller: new AbortController() })
    const server = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      chatWorkers.delete(chat.id)
      server.closeAllConnections()
      server.close()
      store.close()
      rmSync(testWorkspace(root), { recursive: true, force: true, maxRetries: 4 })
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const path = '/api/chat/' + chat.id
    for (const engine of [chromium, webkit]) {
      const mobile = engine === webkit
      await t.test(
        mobile ? 'WebKit touch' : 'Desktop keyboard',
        {
          skip: mobile && !existsSync(webkit.executablePath()),
        },
        async (sub) => {
          const browser = await engine.launch({
            channel: !mobile && process.platform === 'win32' ? 'msedge' : undefined,
          })
          sub.after(() => browser.close())
          const page = await browser.newPage({
            viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
            hasTouch: mobile,
            isMobile: mobile,
            serviceWorkers: 'block',
            reducedMotion: 'reduce',
          })
          page.setDefaultTimeout(10000)
          const problems: string[] = []
          const steers: unknown[] = []
          let responseBytes = turn.responseBytes
          page.on('pageerror', (error) => problems.push(error.message))
          await page.route('**/*', (route) => {
            const req = route.request()
            const url = new URL(req.url())
            if (url.origin === origin) {
              if (url.pathname === path + '/live' && req.method() === 'GET')
                return route.fulfill({
                  json: {
                    ...turn,
                    attachments: undefined,
                    lastPacket: Date.now(),
                    lastOutput: Date.now(),
                    responseBytes,
                  },
                })
              if (url.pathname === path + '/steer' && req.method() === 'POST') {
                const data = req.postDataJSON()
                steers.push(data)
                return route.fulfill({ json: { id: randomUUID(), text: data.text, at: Date.now() } })
              }
              if (req.method() === 'GET' || url.pathname === '/session') return route.continue()
            }
            problems.push('Unexpected ' + req.method() + ' ' + url.pathname)
            return route.abort()
          })
          await page.addInitScript((id) => sessionStorage.setItem('laserlab.conversation', id), chat.id)
          const message = page.getByRole('textbox', { name: 'Message', exact: true })
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          const progress = page.getByRole('region', { name: 'Live progress', exact: true })
          const notice = page.getByRole('status').filter({ hasText: /Live status/i })
          await page.goto(origin + '/lab#access=' + pass())
          await progress.filter({ hasText: /15\s*KiB/ }).waitFor()
          assert.match(await progress.innerText(), /15\s*KiB/)
          await message.fill('keep this unsent')
          const toggle = button('Status')
          if (mobile) await toggle.tap()
          else await toggle.click()
          await notice.filter({ hasText: /15\s*KiB/ }).waitFor()
          assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
          assert.equal(await message.inputValue(), 'keep this unsent')
          if (mobile) await toggle.tap()
          else await toggle.click()
          await notice.waitFor({ state: 'hidden' })
          assert.equal(await message.inputValue(), 'keep this unsent')
          assert.deepEqual(steers, [])
          await message.fill('status?')
          await button('Status').waitFor()
          // Touch keyboards use Enter for a newline. The desktop shortcut submits.
          if (mobile) await button('Status').tap()
          else await message.press('Enter')
          await notice.filter({ hasText: /15\s*KiB/ }).waitFor()
          assert.equal(await message.inputValue(), '')
          if (mobile && process.env.STATUS_SHOTS === '1')
            await page.screenshot({ path: '.data/qa/newfolder/status-simulated.png', animations: 'disabled' })
          responseBytes += 1024
          await progress.filter({ hasText: /16\s*KiB/ }).waitFor()
          await notice.filter({ hasText: /16\s*KiB/ }).waitFor()
          assert.deepEqual(steers, [])
          assert.deepEqual(problems, [])
          assert.equal(network.mock.callCount(), 0)
          assert.equal(readFileSync(file, 'utf8'), source)
          assert.deepEqual(store.readChat(chat.id), chat)

          const text = 'make the tower blue'
          await message.fill(text)
          const steer = button('Steer')
          await steer.waitFor()
          assert(await steer.isEnabled())
          await Promise.all([
            page.waitForResponse(origin + path + '/steer'),
            mobile ? steer.tap() : steer.click(),
          ])
          assert.deepEqual(steers, [{ turn: turn.id, text }])
          assert.deepEqual(problems, [])
          assert.equal(network.mock.callCount(), 0)
          assert.equal(readFileSync(file, 'utf8'), source)
          assert.deepEqual(store.readChat(chat.id), chat)
        },
      )
    }
  },
)
