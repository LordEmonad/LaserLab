import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, webkit } from 'playwright'
import { testWorkspace } from './testWorkspace'
import { mediaTarget } from '../mediaPlan'

// The signed-in CLI is exercised separately in live QA. Use no provider or GPU here.
test(
  'ChatGPT stills · device preference, old local cards, one approval, fresh retry',
  {
    skip: !existsSync('dist/index.html'),
    timeout: 75_000,
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    for (const name of [
      'FORTYTWO_API_KEY',
      'IMGN_API_KEY',
      'IMGN_API_SECRET',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'LASERLAB_H3_HOME',
      'LASERLAB_MUSIC_HOME',
    ])
      delete process.env[name]
    const store = await import('../server/store')
    const dir = join(testWorkspace(store.data), 'providers')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'connections.json'),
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
    const prefs = { ...store.studioConfig().values, chat: 'codex/chatgpt' as const, image: 'local' as const }
    store.saveStudioConfig(prefs)
    const id = randomUUID(),
      turnId = randomUUID(),
      stamp = Date.now()
    const prompt = 'hi make me an image of a cat with gpt'
    const brief =
      'A quiet gray kitten on a blue knitted blanket, soft window light and gentle shadows. Pale rain on the glass.'
    const target = mediaTarget('image', 'local', prompt, prefs)
    const model = 'gpt-6.3-astra'
    store.writeChat({
      id,
      title: 'Kitten',
      updated: stamp,
      turns: [
        {
          id: turnId,
          prompt,
          model: 'codex/chatgpt',
          reportedModel: model,
          answer: brief,
          mediaTarget: target,
          mediaPlan: { ...target, brief },
          attachments: [],
          effort: 'medium',
          start: stamp - 500,
          end: stamp,
          status: 'Brief ready',
          web: false,
          actions: [],
          sources: [],
          omitted: 0,
          usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 1 },
        },
      ],
    })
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
    for (const engine of [chromium, webkit]) {
      await t.test(engine.name(), async (sub) => {
        const browser = await engine.launch({
          channel: engine === chromium && process.platform === 'win32' ? 'msedge' : undefined,
        })
        sub.after(() => browser.close())
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
        })
        page.setDefaultTimeout(8000)
        const problems: string[] = []
        page.on('pageerror', (e) => problems.push(e.message))
        const approvals: Record<string, unknown>[] = []
        await page.route('**/*', (r) => {
          const req = r.request(),
            url = new URL(req.url())
          if (url.origin === origin) {
            if (req.method() === 'GET' || url.pathname === '/session') return r.continue()
            if (url.pathname === '/api/local-media/start') {
              const data = req.postDataJSON()
              approvals.push(data)
              return r.fulfill({
                json: {
                  ...data,
                  status: 'cancelled',
                  progress: 'Cancelled',
                  created: stamp + approvals.length,
                  updated: stamp + approvals.length,
                },
              })
            }
          }
          problems.push('Unexpected request ' + url.pathname)
          return r.abort()
        })
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        const message = page.getByRole('textbox', { name: 'Message', exact: true })
        const pref = page.getByRole('checkbox', { name: /Prefer ChatGPT Images/ })
        await page.goto(origin + '/lab#access=' + pass())
        await message.fill('Make me a picture of a cat')
        await page
          .locator('.lcNote')
          .getByText(/ChatGPT Images/)
          .waitFor()
        await message.fill('Make an image of a cat locally')
        await page
          .locator('.lcNote')
          .getByText(/H3 Image/)
          .waitFor()
        await message.fill('')
        await button('Choose model').tap()
        assert(await pref.isChecked())
        await pref.uncheck()
        await page.reload()
        await button('Choose model').tap()
        assert(!(await pref.isChecked()))
        await page
          .getByRole('dialog', { name: 'Choose a model' })
          .getByRole('button', { name: 'Close', exact: true })
          .tap()
        await message.fill('Make me an image of a cat')
        await page
          .locator('.lcNote')
          .getByText(/H3 Image/)
          .waitFor()
        await message.fill(prompt)
        await page
          .locator('.lcNote')
          .getByText(/ChatGPT Images/)
          .waitFor()
        await page.evaluate((id) => sessionStorage.setItem('laserlab.conversation', id), id)
        await page.reload()
        const card = page.getByRole('region', { name: 'Creative brief' })
        await card.getByText(/ChatGPT Images/).waitFor()
        await button('Review image').tap()
        const review = page.getByRole('dialog', { name: 'ChatGPT Images' })
        const edit = review.getByRole('textbox', { name: 'Image brief' })
        assert.equal(await edit.inputValue(), brief)
        assert(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
        await edit.fill(brief + ' Warm light.')
        assert.equal(approvals.length, 0)
        await button('Generate with ChatGPT').tap()
        await button('Review and retry').tap()
        assert.equal(await edit.inputValue(), brief + ' Warm light.')
        assert.deepEqual(
          [...approvals],
          [
            {
              kind: 'image',
              provider: 'codex',
              chatId: id,
              id: turnId,
              prompt: brief + ' Warm light.',
              codexModel: model,
            },
          ],
        )
        await button('Generate with ChatGPT').tap()
        await button('Review and retry').waitFor()
        assert.equal(approvals.length, 2)
        assert.equal(approvals[1].retryAt, stamp + 1)
        assert.equal(store.readChat(id)!.turns[0].mediaPlan?.via, 'local')
        assert.deepEqual(problems, [])
      })
    }
  },
)
