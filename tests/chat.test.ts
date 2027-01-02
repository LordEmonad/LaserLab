import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import { setTimeout as wait } from 'node:timers/promises'
import { preparePatch } from '../server/chatCode'

test(
  'chat, files, models, project checks, apply, undo, stop and usage',
  { timeout: 100000, skip: !existsSync('dist/index.html') },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'mock-session-for-integration-test-only'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const parent = resolve('tests/fixtures')
    const fixture = await mkdtemp(resolve(parent, 'chat-'))
    const js = fixture + '/math.ts'
    const before = 'export const add = (a:number,b:number) => a-b\n'
    await writeFile(js, before)
    const map = new Map([['math.ts', before]])
    for (const file of ['../bad.ts', '.env', 'nope.ts', 'C:/bad.ts', 'secrets.ts', 'nested/../../bad.ts'])
      await assert.rejects(
        preparePatch(
          fixture,
          map,
          { edits: [{ file, before: 'a-b', after: 'a+b' }] },
          new AbortController().signal,
        ),
      )
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const home = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    const real = global.fetch
    const calls: any[] = []
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const req = JSON.parse(String(init?.body))
      calls.push(req)
      assert.equal(req.store, false)
      assert.equal(req.stream, true)
      const pack = (chunk: any) => 'data: ' + JSON.stringify({ model: req.model, ...chunk }) + '\n\n'
      const say = (delta: object, finish_reason?: string) => pack({ choices: [{ delta, finish_reason }] })
      const tool = (name: string, args: unknown) =>
        say(
          {
            tool_calls: [
              {
                index: 0,
                type: 'function',
                id: 'call1',
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
          'tool_calls',
        )
      const tools = req.messages.filter((m: any) => m.role === 'tool')
      const web = req.tools?.some((t: any) => t.type === 'fortytwo:web_search')
      const msg = req.messages.at(-1)
      const result =
        msg.role === 'user' && msg.content[0]?.text === 'hold'
          ? ''
          : msg.content[0]?.text === 'Take me to the renders from this PC'
            ? tool('open_workspace_tool', { action: 'library' })
            : req.tools?.some((t: any) => t.function?.name === 'read_source')
              ? tools.length === 0
                ? tool('read_source', { file: 'math.ts', line: 1 })
                : tool('propose_edits', {
                    edits: [
                      { file: 'math.ts', before: 'a-b', after: 'a+b' },
                      { file: 'extra.ts', before: '', after: 'export const extra = 1\n' },
                    ],
                  })
              : say(
                  {
                    content: tools.length
                      ? 'The original function subtracts. I prepared a change to **add** the two values.'
                      : '## Review\n\nThe label should describe the action.\n\n~~~js\nbutton.focus()\n~~~',
                    annotations: web
                      ? [
                          {
                            type: 'url_citation',
                            url_citation: { url: 'https://example.com/', title: 'Example' },
                          },
                        ]
                      : [],
                  },
                  'stop',
                )
      const usage = pack({
        usage: {
          prompt_tokens: 1450,
          completion_tokens: 212,
          prompt_tokens_details: { cached_tokens: 38 },
          server_tool_use: {
            web_search_requests: web ? (msg.content[0]?.text === 'Long research' ? 56 : 1) : 0,
          },
        },
        choices: [],
      })
      return new Response(
        new ReadableStream({
          start(controller) {
            const push = (s: string) => controller.enqueue(new TextEncoder().encode(s))
            push(say({ reasoning: 'HIDDEN_TRACE' }))
            if (result) {
              push(result + usage + 'data: [DONE]\n\n')
              controller.close()
            }
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    // This provider fixture implements native read_source and propose_edits.
    // Installed CLI routing has its own UI and real session coverage.
    await p.route('**/api/chat/opencode**', (route) => route.fulfill({ json: { available: false } }))
    const errors: string[] = []
    p.on('pageerror', (e) => errors.push(e.message))
    const snap = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1') {
        await wait(650)
        await p.screenshot({ path: '.data/qa/' + name + '.png' })
      }
    }
    try {
      assert.equal((await real(home + '/api/chat')).status, 401)
      p.setDefaultTimeout(9500)
      const btn = (name: string) => p.getByRole('button', { name, exact: true })
      const txt = p.getByRole('textbox', { name: 'Message' })
      await p.goto(home + '/lab#access=' + pass())
      await txt.waitFor()
      assert.equal(
        await p.getByRole('link', { name: /The Emonad Foundation/ }).getAttribute('href'),
        'https://x.com/emonadmeme',
      )
      await snap('first-run')
      await txt.fill('Keep the unsent prompt')
      await btn('Set a spending limit to start chatting').click()
      await btn('Open spending settings').click()
      await btn('Chat').click()
      await txt.waitFor()
      assert.equal(await txt.inputValue(), 'Keep the unsent prompt')
      await txt.fill('')
      store.configure({ ...store.settings(), budget: 1, perRun: 0 })
      await btn('Raise your per-turn limit to start chatting').click()
      await p.getByText(/Your per-turn limit is \$0/).waitFor()
      await btn('Close').click()
      store.configure({ ...store.settings(), perRun: null })
      store.configure({ ...store.settings(), budget: 5 })
      await p.locator('.setupHint').waitFor({ state: 'hidden' })
      await snap('ready')
      store.configure({ ...store.settings(), perRun: 0.01 })
      const check = await p.request.post(home + '/api/chat/send', {
        headers: { origin: home },
        data: {
          prompt: 'Look up the launch date',
          model: 'fortytwo/laser-blue',
          effort: 'medium',
          web: true,
          attachments: [],
        },
      })
      assert(!check.ok())
      assert.match(
        await check.text(),
        /needs at least \$0\.24416 including the web search allowance\. \$0\.01 available/,
      )
      assert.equal(calls.length, 0)
      store.configure({ ...store.settings(), perRun: null })
      for (const width of [390, 320, 768, 1150]) {
        await p.setViewportSize({ width, height: 820 })
        assert(await p.evaluate(() => document.body.scrollWidth <= window.innerWidth))
        if (width === 390) await snap('mobile')
      }
      await p.setViewportSize({ width: 1350, height: 900 })
      await btn('Choose model').click()
      await p.locator('dialog .pickLine').filter({ hasText: 'Qwen4-35B-A3B' }).click()
      await p.locator('input[type=file]').setInputFiles([
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('label guidelines') },
        {
          name: 'example.png',
          mimeType: 'image/png',
          buffer: PNG.sync.write(new PNG({ width: 150, height: 130 })),
        },
      ])
      await btn('Remove notes.txt').waitFor()
      await txt.fill('Review this layout')
      await p.getByRole('button', { name: /^Settings/ }).click()
      await btn('Chat').click()
      await btn('Remove notes.txt').waitFor()
      await btn('Remove example.png').waitFor()
      assert.equal(await txt.inputValue(), 'Review this layout')
      await btn('Send message').click()
      await btn('Copy code').waitFor()
      assert(
        await p.locator('.fileRow').evaluate((row) => {
          const chip = row.querySelector('span')!
          const image = row.querySelector('img')!
          return chip.offsetHeight > 0 && chip.offsetHeight < image.offsetHeight / 2
        }),
        'Text files keep their compact height beside image attachments',
      )
      await p.locator('.trace summary').first().click()
      await p.locator('.trace[open]').getByText('Usage for request 1').waitFor()
      assert(!(await p.locator('.trace').first().textContent())?.includes('HIDDEN_TRACE'))
      await snap('activity')
      assert.equal(calls[0].model, 'qwen/qwen4-35b-a3b')
      assert.equal(calls[0].messages[1].content[2].type, 'image_url')
      await btn('Reasoning effort').click()
      await p.locator('dialog .pickLine').filter({ hasText: 'Deep' }).click()
      await txt.fill('Tell me more')
      await txt.press('Enter')
      await btn('Copy reply').nth(1).waitFor()
      assert.equal(calls[1].messages.length, 4)
      assert.equal(calls[1].reasoning_effort, 'high')
      await p.reload()
      await btn('Copy reply').nth(1).waitFor()
      assert(!(await p.locator('body').innerText()).includes('HIDDEN_TRACE'))
      await btn('New conversation').click()
      // Web search is on by default in eligible text chats; the composer chip opts out per reply.
      await btn('Turn off Web').waitFor()
      await txt.fill('Check sources')
      await btn('Send message').click()
      await p.getByRole('link', { name: 'Example' }).waitFor()
      await p.locator('.response .turnTools summary').click()
      await p.getByText(/1 call · .* · 1 search$/).waitFor()
      assert.equal(calls.at(-1).tools[0].parameters.max_uses, 56)
      assert.equal(await btn('Web search').getAttribute('aria-pressed'), 'true')
      await p.getByRole('button', { name: /^Settings/ }).click()
      const always = p.getByRole('switch', { name: 'Always enable Web' })
      assert.equal(await always.getAttribute('aria-checked'), 'true')
      await btn('Chat').click()
      await btn('Turn off Web').waitFor()
      await btn('New conversation').click()
      await txt.fill('Long research')
      await txt.press('Enter')
      await btn('Copy reply').waitFor()
      assert.equal(calls.at(-1).tools[0].parameters.max_uses, 56)
      await p.locator('.trace summary').first().click()
      await p
        .locator('.trace[open]')
        .getByText(/56 of 56 web searches/)
        .waitFor()
      await btn('Turn off Web').click()
      await txt.fill('One reply without research')
      await txt.press('Enter')
      await btn('Copy reply').nth(1).waitFor()
      assert(!calls.at(-1).tools?.some((t: any) => t.type === 'fortytwo:web_search'))
      await btn('Turn off Web').waitFor()
      await p.reload()
      await btn('Turn off Web').waitFor()
      await p.getByRole('button', { name: /^Settings/ }).click()
      await p.getByLabel('Maximum searches per reply').selectOption('16')
      await btn('Save defaults').click()
      await p.getByText('Defaults saved on this workspace.').waitFor()
      await btn('Chat').click()
      await p.reload()
      await p.getByText('Web · up to 16 searches', { exact: true }).waitFor()
      await btn('New conversation').click()
      await txt.fill('Find original documentation')
      await txt.press('Enter')
      await btn('Copy reply').waitFor()
      assert.equal(calls.at(-1).tools[0].parameters.max_uses, 16)
      store.configure({ ...store.settings(), perRun: 0.1 })
      await txt.fill('Follow up on the documentation')
      await txt.press('Enter')
      await btn('Copy reply').nth(1).waitFor()
      assert.ok(
        calls.at(-1).tools[0].parameters.max_uses > 0 && calls.at(-1).tools[0].parameters.max_uses < 16,
      )
      store.configure({ ...store.settings(), perRun: null })
      await btn('New conversation').click()
      await btn('Choose model').click()
      await p.locator('dialog .pickLine').filter({ hasText: 'Laser Blue' }).click()
      await btn('Open folder').click()
      await btn('Connect a folder').click()
      await p.getByLabel('Local repository path').fill(fixture)
      await p.getByRole('checkbox').check()
      await btn('Connect folder').click()
      await btn('Detach folder').waitFor()
      // Web search now works beside project tools and is on by default.
      assert.equal(await btn('Web search').getAttribute('aria-pressed'), 'true')
      await p.getByRole('button', { name: /^Settings/ }).click()
      await always.click()
      await btn('Save defaults').click()
      await p.getByText('Defaults saved on this workspace.').waitFor()
      await btn('Chat').click()
      await btn('Detach folder').waitFor()
      await txt.fill('Fix the add function and check the change')
      await btn('Send message').click()
      await btn('Apply changes').waitFor({ timeout: 25000 })
      await snap('review')
      const feed = p.locator('.transcript')
      await feed.evaluate((el) => (el.scrollTop = el.scrollHeight))
      await p.waitForFunction(() => !document.querySelector('.jumpDown'))
      // Reproduce late image decoding between setting scrollTop and delivery
      // of its scroll event. The user has not scrolled up.
      await feed.evaluate((el) => {
        const content = el.firstElementChild as HTMLElement
        const photo = document.createElement('img')
        photo.id = 'delayed-still'
        photo.width = 240
        photo.height = 730
        content.append(photo)
        el.dispatchEvent(new Event('scroll'))
      })
      await p.waitForFunction(() => {
        const el = document.querySelector('.transcript')!
        return el.scrollHeight - el.scrollTop - el.clientHeight < 3
      })
      // If the still collapses and the keyboard opens before the browser
      // delivers its scroll event, the clamped offset is not a scroll up.
      const clamped = await feed.evaluate((el) => {
        const top = el.scrollTop
        el.querySelector('#delayed-still')?.remove()
        const offset = el.scrollTop
        el.style.maxHeight = Math.max(100, el.clientHeight - 180) + 'px'
        el.dispatchEvent(new Event('scroll'))
        return offset < top
      })
      assert(clamped)
      await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      assert(
        await feed.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 3),
        'follow the keyboard resize',
      )
      await feed.evaluate((el) => el.style.removeProperty('max-height'))
      await p.setViewportSize({ width: 320, height: 568 })
      await p.waitForFunction(() => {
        const el = document.querySelector('.transcript')!
        return el.clientWidth <= 320 && el.scrollHeight - el.scrollTop - el.clientHeight < 3
      })
      await feed.evaluate((el) => (el.scrollTop = 0))
      await btn('Scroll to latest').waitFor()
      await p.setViewportSize({ width: 390, height: 620 })
      await p.waitForFunction(() => document.querySelector('.transcript')!.clientWidth > 320)
      await p.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      assert.equal(await feed.evaluate((el) => el.scrollTop), 0)
      await btn('Scroll to latest').click()
      await p.setViewportSize({ width: 1440, height: 900 })
      assert.equal(await readFile(js, 'utf8'), before)
      assert(!existsSync(fixture + '/extra.ts'))
      assert(!JSON.stringify(calls).includes('HIDDEN_TRACE'))
      assert(!JSON.stringify(calls).includes(fixture.replaceAll('\\', '\\\\')))
      await writeFile(js, before + '// updated\n')
      await btn('Apply changes').click()
      await btn('Confirm apply').click()
      await p.getByText(/folder or file changed/).click()
      assert.equal(await readFile(js, 'utf8'), before + '// updated\n')
      await writeFile(js, before)
      await btn('Apply changes').click()
      await btn('Confirm apply').click()
      await btn('Undo changes').waitFor()
      assert.equal(await readFile(js, 'utf8'), before.replace('a-b', 'a+b'))
      assert(existsSync(fixture + '/extra.ts'))
      await btn('Undo changes').click()
      await btn('Confirm undo').click()
      await p.getByText('Undone', { exact: true }).waitFor()
      assert(!existsSync(fixture + '/extra.ts'))
      assert.equal(await readFile(js, 'utf8'), before)
      assert(!calls.at(-1).tools?.some((t: any) => t.function?.name === 'open_workspace_tool'))
      await txt.fill('Take me to the renders from this PC')
      await btn('Send message').click()
      const projectLibrary = p.getByRole('dialog', { name: 'Local library' })
      await projectLibrary.waitFor()
      const offered = calls.at(-1).tools
      assert(offered.some((t: any) => t.function?.name === 'open_workspace_tool'))
      assert(offered.some((t: any) => t.function?.name === 'read_source'))
      await p.keyboard.press('Escape')
      await projectLibrary.waitFor({ state: 'hidden' })
      assert.equal(await readFile(js, 'utf8'), before)
      await btn('New conversation').click()
      await btn('Choose model').click()
      await p.locator('dialog .pickLine').filter({ hasText: 'DeepSeek V4.1 Flash 1214' }).click()
      await txt.fill('hold')
      await btn('Send message').click()
      await btn('Stop reply').waitFor()
      await btn('New conversation').click()
      await btn('hold').click()
      await btn('Stop reply').click()
      await p
        .locator('p.amber')
        .getByText('Generation stopped.')
        .or(p.locator('p.amber').filter({ hasText: 'Generation stopped.' }))
        .first()
        .waitFor()
      assert.equal(calls.at(-1).model, 'deepseek/deepseek-v4.1-flash-1214')
      await p.locator('.response .turnTools summary').filter({ hasText: 'Cost unknown' }).click()
      await p.getByText(/No final usage received/).waitFor()
      await txt.fill('Resume after stopping')
      await btn('Send message').click()
      await btn('Copy reply').waitFor()
      await p.getByText('1 earlier or unfinished turn').waitFor()
      assert.equal(calls.at(-1).messages.length, 2)
      const totals = store.spending()
      assert(totals.spent > 0.008 && totals.reserved > 0)
      await btn('Conversation options').click()
      await btn('Delete chat').click()
      await btn('Delete permanently').click()
      await p.locator('.introChat').waitFor()
      assert.deepEqual(store.spending(), totals)
      await p.reload()
      await txt.waitFor()
      const page = await browser.newPage()
      await page.setContent('<p>synthetic PDF evidence</p>')
      const pdf = await page.pdf()
      await page.close()
      await p
        .locator('input[type=file]')
        .setInputFiles([{ name: 'document.pdf', mimeType: 'application/pdf', buffer: pdf }])
      await btn('Remove document.pdf').waitFor()
      await txt.fill('Summarize the attached page')
      await btn('Compare models').click()
      const beforeCompare = calls.length
      const dropped = new Set<string>()
      await p.route('**/api/chat/*/live', (route) => {
        const url = route.request().url()
        if (dropped.has(url)) return route.continue()
        dropped.add(url)
        return route.abort('internetdisconnected')
      })
      await btn('Ask all three models').click()
      await btn('Continue').nth(2).waitFor()
      await p.locator('.answerGrid').getByText('Reconnecting…').first().waitFor()
      await p.locator('.answerGrid .markdown').nth(2).waitFor()
      await p.unroute('**/api/chat/*/live')
      assert.equal(dropped.size, 3)
      assert.equal(calls.length, beforeCompare + 3)
      await snap('compare')
      assert.equal(new Set(calls.slice(-3).map((x) => x.model)).size, 3)
      assert(calls.slice(-3).every((x) => x.messages[1].content[1].text.includes('synthetic PDF evidence')))
      await btn('Continue').first().click()
      await btn('Copy reply').waitFor()
      await btn('New conversation').click()
      const beforeDraft = calls.length
      await txt.fill('Make me a prompt for a blue heron in the marsh locally')
      await btn('Send message').click()
      await p.getByRole('region', { name: 'Local prompt draft' }).waitFor()
      assert.equal(calls.length, beforeDraft)
      await txt.fill('What else can you do')
      await btn('Send message').click()
      await btn('Copy reply').waitFor()
      assert.equal(calls.length, beforeDraft + 1)
      assert.match(calls.at(-1).messages[0].content, /AI workspace.*code, chat and media/)
      assert.doesNotMatch(JSON.stringify(calls.at(-1).messages), /blue heron|marsh|subject_definitions/)
      await btn('New conversation').click()
      await p.getByRole('region', { name: 'Local prompt draft' }).waitFor({ state: 'hidden' })
      await txt.fill('Take me to the renders from this PC')
      await btn('Send message').click()
      const library = p.getByRole('dialog', { name: 'Local library' })
      await library.waitFor()
      assert(calls.at(-1).tools.some((t: any) => t.function?.name === 'open_workspace_tool'))
      assert(!calls.at(-1).tools.some((t: any) => t.function?.name === 'read_source'))
      await p.keyboard.press('Escape')
      const count = calls.length
      await p.reload()
      await p.getByLabel('Selected tool').waitFor()
      assert.equal(await library.count(), 0)
      assert.equal(calls.length, count)
      await btn('Open Local library').click()
      await library.waitFor()
      assert.equal(calls.length, count)
      assert.deepEqual(errors, [])
    } catch (e) {
      await snap('failed')
      console.error(errors)
      throw e
    } finally {
      global.fetch = real
      await browser.close()
      server.close()
      store.close()
      if (fixture.startsWith(resolve(parent, 'chat-'))) await rm(fixture, { recursive: true, force: true })
    }
  },
)
