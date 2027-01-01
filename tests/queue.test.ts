import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { chromium } from 'playwright'

test(
  'chat · Queue sends the queued message after the current reply finishes',
  { timeout: 60000, skip: !existsSync('dist/index.html') },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 1 })
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    assert(addr && typeof addr !== 'string')
    const origin = 'http://127.0.0.1:' + addr.port
    const real = global.fetch
    const prompts: string[] = []
    let releaseFirst!: () => void
    const firstHeld = new Promise<void>((done) => (releaseFirst = done))
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const req = JSON.parse(String(init?.body))
      const lastMsg = req.messages[req.messages.length - 1]
      const text =
        typeof lastMsg.content === 'string'
          ? lastMsg.content
          : (lastMsg.content as { type: string; text?: string }[])
              .filter((part) => part.type === 'text')
              .map((part) => part.text ?? '')
              .join(' ')
      const n = prompts.push(text)
      const packet = (data: object) => new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n')
      return new Response(
        new ReadableStream({
          async start(controller) {
            if (n === 1) {
              controller.enqueue(packet({ choices: [{ delta: { content: 'First reply streaming.' } }] }))
              await firstHeld
            }
            controller.enqueue(
              packet({
                choices: [
                  {
                    delta: { content: n === 1 ? ' First reply done.' : 'Second reply done.' },
                    finish_reason: 'stop',
                  },
                ],
              }),
            )
            controller.enqueue(packet({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 12 } }))
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
            controller.close()
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
    page.setDefaultTimeout(12000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    try {
      await page.goto(origin + '/lab#access=' + pass())
      const message = page.getByRole('textbox', { name: 'Message' })
      await message.waitFor()
      await message.fill('first message')
      await btn('Send message').click()
      await page.getByText('First reply streaming.').waitFor()
      await message.fill('second message queued')
      await btn('Queue message').click()
      assert.equal(await message.inputValue(), '')
      await page.getByText(/Queued · second message queued/).waitFor()
      assert.equal(prompts.length, 1)
      releaseFirst()
      await page.getByText('Second reply done.').waitFor({ timeout: 15000 })
      assert.equal(prompts.length, 2)
      assert.match(prompts[1], /second message queued/)
      assert.equal(await page.getByText(/Queued · second message/).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      global.fetch = real
      await browser.close()
      server.closeAllConnections()
      server.close()
    }
  },
)
