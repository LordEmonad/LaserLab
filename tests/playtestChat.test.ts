import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import type { ChatTurn, Conversation } from '../chat'
import { playIntent, type PlayReport } from '../playtest'
import { claimsSaved } from '../chat'
import { testWorkspace } from './testWorkspace'

test('browser intent distinguishes a request from a quote, question or restriction', () => {
  for (const s of [
    'Make this game and play it yourself.',
    'Test mobile dimensions too',
    'Open a live preview and inspect screenshots',
    'Check the draft on my phone',
  ])
    assert(playIntent(s), s)
  for (const s of [
    'Tell me why "test it on mobile" is a useful prompt',
    'Write a label called "play it"',
    'Do not run the game. Test mobile later.',
    'How do I playtest it?',
    'Make a game without testing it.',
    'Never play it',
    'Document this: \x60playtest\x60',
  ])
    assert(!playIntent(s), s)
})
test('flag common write claims without hiding pending or negative summaries', () => {
  for (const s of [
    'The proposed edit has been applied successfully.',
    'I applied the fix.',
    'Changes have been saved.',
    'I’ve written a draft. The file was saved.',
  ])
    assert(claimsSaved(s), s)
  for (const s of [
    'No files have been saved yet.',
    'This has not been applied.',
    'I proposed a change.',
    'Ready for approval.',
    'I have not applied changes.',
  ])
    assert(!claimsSaved(s), s)
})
const original = '#stage { width:240px; height:80px; background:#bce; }\n'
const pageSource =
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Beacon</title>' +
  '<link rel="stylesheet" href="theme.css"><style>body{margin:0}button{width:100px;height:48px}' +
  'input{position:absolute;left:20px;top:140px;background:#ff0000;width:170px;height:50px}</style></head>' +
  '<body><div id="stage"><button>Start</button></div>' +
  '<input aria-label="Field" value="LOCAL_FIELD_CONTENT">' +
  '<script>document.querySelector("button").addEventListener("click",function(){' +
  'this.textContent="Running"; console.log("LOCAL_BROWSER_LOG")})</script></body></html>'

type Call = {
  reasoning_effort: string
  messages: { role: string; content: unknown }[]
  tools?: { function: { name: string } }[]
}
const capturedImages = (body: Call): string[] =>
  body.messages.flatMap((m) =>
    Array.isArray(m.content)
      ? m.content.filter((part) => part.type === 'image_url').map((part) => part.image_url.url)
      : [],
  )
function reportFor(body: Call): PlayReport {
  const tool = body.messages.findLast((m) => m.role === 'tool')
  assert(tool && typeof tool.content === 'string', 'Expected playback evidence as a tool result')
  const result = JSON.parse(tool.content)
  const report = result.playback?.report ?? result.report
  assert(report, 'Expected a browser report')
  return report
}
const tool = (name: string, args: object) => ({
  delta: {
    tool_calls: [
      { index: 0, type: 'function', id: randomUUID(), function: { name, arguments: JSON.stringify(args) } },
    ],
  },
  finish_reason: 'tool_calls',
})
const change = (after: string) =>
  tool('propose_edits', { edits: [{ file: 'theme.css', before: 'width:240px', after }] })
const truncated = {
  delta: {
    tool_calls: [
      {
        index: 0,
        type: 'function',
        id: randomUUID(),
        function: { name: 'propose_edits', arguments: '{"edits":[{"file":"partial.js"' },
      },
    ],
  },
  finish_reason: 'length',
}
const done = { delta: { content: 'I tested the draft on desktop and phone.' }, finish_reason: 'stop' }

// Only the provider is scripted. The app runs its real draft checks, preview
// isolation, browser interactions and frame capture on a disposable project.
test(
  'chat playtesting · review evidence, repair the draft and respect screenshot consent',
  {
    timeout: 180000,
  },
  async (suite) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'fixture-playback'
    for (const name of [
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'IMGN_API_KEY',
      'IMGN_API_SECRET',
      'CODEX_API_KEY',
    ])
      delete process.env[name]
    const native = globalThis.fetch
    const calls: Call[] = []
    const unexpected: string[] = []
    let script: object[] = []
    suite.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
      if (String(url) !== 'https://api.fortytwo.network/v1/chat/completions') {
        unexpected.push('Unexpected network access')
        throw Error('Only the offline fixture is available')
      }
      calls.push(JSON.parse(String(init.body)))
      const choice = script.shift()
      if (!choice) return new Response(null, { status: 429 })
      const chunk = (obj: object) => 'data: ' + JSON.stringify(obj) + '\n\n'
      return new Response(
        chunk({ choices: [choice] }) +
          chunk({ usage: { prompt_tokens: 2400, completion_tokens: 300 }, choices: [] }) +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    })
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const workspace = testWorkspace(store.data)
    const fixtures = resolve('tests/fixtures')
    const root = mkdtempSync(join(fixtures, 'chat-play-'))
    const project = randomUUID()
    const server = createApp().listen(0, '127.0.0.1')
    suite.after(() => {
      server.closeAllConnections()
      server.close()
      store.close()
      rmSync(testWorkspace(workspace), { recursive: true, force: true, maxRetries: 4 })
      assert.equal(dirname(root), fixtures)
      assert.match(basename(root), /^chat-play-[\w-]+$/)
      rmSync(root, { recursive: true, force: true, maxRetries: 4 })
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string', 'Expected a loopback test server')
    const origin = 'http://127.0.0.1:' + address.port
    const headers = { origin, 'Content-Type': 'application/json' }
    const session = await native(origin + '/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({ key: pass() }),
    })
    const cookie = session.headers.get('set-cookie')!.split(';')[0]
    async function api(path: string, body?: object, status = 200) {
      const response = await native(origin + '/api/chat/' + path, {
        headers: { ...headers, cookie },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
      const data = await response.json()
      assert.equal(response.status, status, data.error)
      if (path.includes('/plays/')) assert.match(response.headers.get('cache-control') ?? '', /no-store/)
      return data
    }
    for (const [name, content] of [
      ['index.html', pageSource],
      ['theme.css', original],
    ])
      writeFileSync(join(root, name), content)
    const stamp = () =>
      readdirSync(root)
        .sort()
        .map((name) => [name, statSync(join(root, name), { bigint: true }).mtimeNs])
    const initial = stamp()
    const unchanged = () => {
      assert.deepEqual(stamp(), initial)
      assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), pageSource)
      assert.equal(readFileSync(join(root, 'theme.css'), 'utf8'), original)
      assert.deepEqual(unexpected, [])
    }
    store.saveProject({
      id: project,
      kind: 'repository',
      adapter: 'web',
      name: 'Beacon',
      target: root,
      goals: '',
      environment: 'test',
    })
    store.configure({ ...store.settings(), budget: 5, perRun: 2 })
    const request = {
      model: 'fortytwo/laser-blue',
      project,
      prompt: 'Improve the beacon layout and test it on desktop and phone.',
      effort: 'high',
      web: false,
      attachments: [],
    }
    async function run(extra: object, ...responses: object[]) {
      script = responses
      const start = calls.length
      const chat: Conversation = await api('send', { ...request, ...extra })
      const stop = Date.now() + 80000
      do {
        const t: ChatTurn = await api(chat.id + '/live')
        assert.equal(t.playFrames, undefined)
        if (t.end) {
          const saved: Conversation = await api(chat.id)
          const persisted = saved.turns.at(-1)!
          assert.equal(persisted.playFrames, undefined)
          assert.equal(persisted.patch?.files, undefined)
          assert.deepEqual(persisted.playtests, t.playtests)
          assert.equal(t.usage.hold, 0)
          assert.equal(t.usage.calls, calls.length - start)
          assert.equal(script.length, 0, t.error ?? t.status)
          unchanged()
          return { t, id: chat.id, requests: calls.slice(start) }
        }
        await delay(70)
      } while (Date.now() < stop)
      assert.fail('Timed out waiting for the isolated chat turn')
    }
    async function frames(id: string, t: ChatTurn, report: PlayReport): Promise<string[]> {
      const path = id + '/plays/' + t.id + '/' + report.id
      assert.equal((await native(origin + '/api/chat/' + path)).status, 401)
      const data = await api(path)
      assert.equal(data.frames.length, 4)
      for (const frame of data.frames) assert.match(frame.slice(0, 40), /^data:image\/jpeg;base64,\/9j\//)
      assert(
        data.frames[0] !== data.frames[1] && data.frames[2] !== data.frames[3],
        'Start must change both device views',
      )
      return data.frames
    }

    await suite.test(
      'playback needs an eligible project and visual sharing respects private prompts',
      async () => {
        for (const extra of [
          { project: undefined },
          { voice: true },
          { web: true },
          { comparison: true },
          { prompt: 'Keep this private while checking the draft' },
        ])
          await api('send', { ...request, playMode: 'visual', ...extra }, 400)
        assert.equal(calls.length, 0)
        unchanged()
      },
    )

    await suite.test(
      'measure · truncated call is not executed, phone overflow is repaired and retested',
      async () => {
        const { t, id, requests } = await run(
          { playMode: 'measure' },
          truncated,
          change('width:900px'),
          tool('repair_edit', { index: 1, after: 'width:75vw' }),
          done,
        )
        assert.equal(t.status, 'Draft ready', t.error)
        assert.equal(requests.length, 4)
        assert.equal(requests[1].reasoning_effort, 'low')
        assert.doesNotMatch(JSON.stringify(requests.slice(1)), /partial\.js/)
        assert.equal(t.patch?.state, 'pending')
        assert.match(t.patch!.diff, /width:75vw/)
        assert.equal(t.priorDrafts?.length, 1)
        assert.match(t.priorDrafts![0].diff, /width:900px/)
        assert.equal(t.playtests?.length, 2)
        const [bad, fixed] = t.playtests!
        assert(!bad.problem, bad.problem)
        assert(!fixed.problem, fixed.problem)
        assert(
          bad.draft && fixed.draft && bad.superseded && !fixed.superseded,
          'Only the latest draft should be active',
        )
        assert.notEqual(bad.version, fixed.version)
        assert.equal(bad.views[0].overflow, 0)
        assert.equal(bad.views[1].overflow, 510, 'The 900px draft exceeded the 390px phone width')
        assert.match(bad.views[1].findings.join(' '), /overflow/i)
        assert.deepEqual(reportFor(requests[2]).views, bad.views)
        assert.deepEqual(reportFor(requests[3]).views, fixed.views)
        assert(
          requests[2].tools?.some((t) => t.function.name === 'repair_edit'),
          'Expected a repair tool',
        )
        assert(
          fixed.views.every((v) => v.captured && v.changed && !v.findings.length),
          JSON.stringify(fixed.views),
        )
        assert(!bad.shared && !fixed.shared, 'Measurement mode must keep all images local')
        assert.equal(requests.flatMap(capturedImages).length, 0)
        assert.equal(JSON.stringify(requests).includes('data:image/'), false)
        await frames(id, t, fixed)
        await api(id + '/plays/' + randomUUID() + '/' + fixed.id, undefined, 400)
        await api(id + '/plays/' + t.id + '/' + randomUUID(), undefined, 400)
      },
    )

    await suite.test('explicit stop after testing only requests a summary after the draft', async () => {
      const { t, requests } = await run(
        {
          playMode: 'measure',
          prompt:
            'Fix the layout. Test it on mobile. Stop after you receive the browser results and summarize.',
        },
        change('width:75vw'),
        done,
      )
      assert.equal(t.status, 'Draft ready', t.error)
      assert.equal(t.patch?.state, 'pending')
      assert.equal(t.playtests?.length, 1)
      assert.equal(requests.length, 2)
      assert.equal(requests[1].tools, undefined)
    })
    await suite.test(
      'visual · matching frames reach the authorized request only and mask private fields',
      async () => {
        const steps = 'button Start\nexpect Running'
        const { t, id, requests } = await run(
          { playMode: 'visual' },
          change('width:75vw'),
          tool('play_draft', { steps }),
          done,
        )
        assert.equal(t.status, 'Draft ready', t.error)
        assert.equal(t.playtests?.length, 2)
        assert.equal(requests.length, 3)
        assert.equal(capturedImages(requests[0]).length, 0)
        const [automatic, scenario] = t.playtests!
        assert.equal(scenario.steps, steps)
        assert.equal(scenario.version, automatic.version)
        assert.equal(scenario.views.length, 2)
        assert(
          scenario.views.every((v) => v.actions.join('\n') === steps && !v.findings.length),
          JSON.stringify(scenario.views),
        )
        assert(
          requests[1].tools?.some((t) => t.function.name === 'play_draft'),
          'Expected a scenario tool',
        )
        for (const [index, report] of t.playtests!.entries()) {
          assert.equal(report.shared, true)
          const urls = await frames(id, t, report)
          const body = requests[index + 1]
          const images = capturedImages(body)
          assert.equal(images.length, urls.length)
          assert(
            images.every((image, i) => image === urls[i]),
            'Only this pass should reach the provider',
          )
          assert.deepEqual(reportFor(body).views, report.views)
        }
        assert.doesNotMatch(JSON.stringify(requests), /LOCAL_FIELD_CONTENT|LOCAL_BROWSER_LOG/)
        const { edgeInstalled, browserArgs, browserEnvironment } = await import('../server/engine')
        const browser = await chromium.launch({
          channel: edgeInstalled ? 'msedge' : undefined,
          args: browserArgs,
          env: browserEnvironment(),
        })
        try {
          const page = await browser.newPage()
          const masks = await page.evaluate(
            async (urls) =>
              Promise.all(
                urls.map(async (url) => {
                  const image = new Image()
                  image.src = url
                  await image.decode()
                  const ctx = document.createElement('canvas').getContext('2d')!
                  ctx.drawImage(image, 40, 150, 1, 1, 0, 0, 1, 1)
                  return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))
                }),
              ),
            capturedImages(requests[2]),
          )
          for (const rgb of masks)
            assert(
              rgb.every((c, i) => Math.abs(c - [16, 21, 32][i]) < 10),
              'Input must be masked',
            )
        } finally {
          await browser.close()
        }
        const follow = await run({ id, parent: t.id, prompt: 'Summarize the result' }, done)
        assert.equal(follow.requests.length, 1)
        assert.equal(capturedImages(follow.requests[0]).length, 0)
        assert.equal(JSON.stringify(follow.requests[0]).includes('data:image/'), false)
      },
    )

    await suite.test(
      'a second output limit ends the turn without another automatic continuation',
      async () => {
        const { t, requests } = await run({ playMode: 'measure' }, truncated, truncated)
        assert.equal(requests.length, 2)
        assert.equal(t.status, 'Failed')
        assert.match(t.error ?? '', /output limit/i)
        assert(!t.patch && !t.playtests, 'A truncated action must not run')
        assert.equal(store.spending().reserved, 0)
      },
    )
  },
)
