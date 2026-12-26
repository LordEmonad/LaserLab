import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { PNG } from 'pngjs'
import type { ChatTurn } from '../chat'
import type { Routine } from '../work'
import { testWorkspace } from './testWorkspace'

const local = 'ollama/local'
const studio = 'lmstudio/local'
const gpt = 'openai/gpt-4.1-mini'
const claude = 'anthropic/claude-haiku-4-5'
const blue = 'fortytwo/laser-blue'
const codex = 'codex/chatgpt'
const oKey = 'openai-fixture-credential'
const aKey = 'anthropic-fixture-credential'
const fKey = 'fortytwo-fixture-credential'
const brief =
  'At dawn, frame a cobalt sailboat from sea level against a pearl sky. Amber side lighting reveals wet wood grain.'
const target = { kind: 'image', via: 'local', count: 1, montage: false, consistency: false }

type Call = {
  url: string
  headers: Headers
  body: {
    model: string
    max_tokens?: number
    tools?: { function?: { name: string } }[]
    messages: { role: string; content: unknown }[]
  }
}
const sse = (s: string) => new Response(s, { headers: { 'content-type': 'text/event-stream' } })
const frame = (data: unknown) => 'data: ' + JSON.stringify(data) + '\n\n'
const packet = (delta: object, finish_reason?: string) => frame({ choices: [{ delta, finish_reason }] })
const done = frame({ usage: { prompt_tokens: 200, completion_tokens: 40 } }) + 'data: [DONE]\n\n'
const reply = (text: string) => sse(packet({ content: text }, 'stop') + done)
const tool = (name: string, data: object) =>
  sse(
    packet(
      {
        tool_calls: [
          { type: 'function', id: 'fixture', index: 0, function: { name, arguments: JSON.stringify(data) } },
        ],
      },
      'tool_calls',
    ) + done,
  )
function claudeReply(model: string) {
  return sse(
    [
      { type: 'message_start', message: { model, usage: { input_tokens: 100 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Claude fixture' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } },
      { type: 'message_stop' },
    ]
      .map(frame)
      .join(''),
  )
}

test(
  'provider integration through authenticated LaserLab chat, teams and routines',
  { timeout: 45000 },
  async (suite) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = fKey
    for (const name of [
      'IMGN_API_KEY',
      'IMGN_API_SECRET',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'CODEX_API_KEY',
    ])
      delete process.env[name]
    const native = globalThis.fetch
    const calls: Call[] = []
    let localImages = false
    const shows: string[] = []
    let respond: (call: Call) => Response | Promise<Response> = () => reply('Finished')
    suite.mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit) => {
      const url = String(input)
      if (url === 'http://127.0.0.1:11434/api/tags') return Response.json({ models: [{ name: 'lab:1' }] })
      if (url === 'http://127.0.0.1:11434/api/show') {
        shows.push(String(init.body))
        return Response.json({ capabilities: localImages ? ['vision', 'tools'] : ['tools'] })
      }
      if (url === 'http://127.0.0.1:1234/v1/models') return Response.json({ data: [{ id: 'studio-chat' }] })
      const call = { url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) }
      calls.push(call)
      return respond(call)
    })
    const { createApp, pass } = await import('../server/app')
    const { scheduledPrompt } = await import('../server/chat')
    const store = await import('../server/store')
    const workspace = testWorkspace(store.data)
    const app = createApp().listen(0, '127.0.0.1')
    suite.after(() => {
      app.closeAllConnections()
      app.close()
      store.close()
      rmSync(workspace, { recursive: true, force: true, maxRetries: 4 })
    })
    await once(app, 'listening')
    const address = app.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const headers = { origin, 'content-type': 'application/json' }
    const login = await native(origin + '/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({ key: pass() }),
    })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    async function api(path: string, body?: object, status = 200) {
      const response = await native(origin + '/api/' + path, {
        headers: { ...headers, cookie },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
      const result = await response.json()
      assert.equal(response.status, status, JSON.stringify(result))
      return result
    }
    const settings = store.settings()
    const limits = (usd: number) => store.configure({ ...settings, budget: usd, perRun: usd })
    const privacy = (localOnly: boolean) => api('providers', { action: 'privacy', localOnly })
    async function finished(id: string, attempts = 300): Promise<ChatTurn> {
      for (let i = 0; i < attempts; i++) {
        const turn = await api('chat/' + id + '/live')
        if (turn.end) return turn
        await delay(20)
      }
      throw Error('Test reply did not finish')
    }
    const send = (model: string, extra: object = {}, status = 200) =>
      api(
        'chat/send',
        {
          model,
          prompt: 'Write a heading',
          effort: 'medium',
          web: false,
          attachments: [],
          ...extra,
        },
        status,
      )
    const team = (model: string) => ({
      model,
      size: 2,
      effort: 'medium',
      includeContext: true,
      request: randomUUID(),
      prompt: 'Review this heading',
    })
    const routine = (model: string, budget = 0): Routine => ({
      id: randomUUID(),
      title: 'Fixture',
      mode: 'prompt',
      model,
      prompt: 'Describe one cloud',
      budget,
      rate: 'once',
      next: Date.now(),
      enabled: false,
      remaining: 1,
      missed: 0,
      tz: 'UTC',
    })
    for (const entry of [
      { kind: 'ollama', model: 'lab:1' },
      { kind: 'lmstudio', model: 'studio-chat' },
      { kind: 'openai', key: oKey },
      { kind: 'anthropic', key: aKey },
    ])
      await api('providers', { action: 'save', enabled: true, ...entry })
    limits(0)
    await suite.test(
      'reject unsupported options, key disclosures and unfunded hosted work before dispatch',
      async () => {
        for (const model of [local, studio, gpt, claude, codex])
          assert.match((await send(model, { web: true }, 400)).error, /Web/)
        await send(local, { attachments: [{ name: 'image.png', image: 'not-a-data-url' }] }, 400)
        await send(codex, { mediaTarget: target }, 400)
        await send(codex, { project: randomUUID() }, 400)
        for (const model of [blue, gpt, claude]) assert.match((await send(model, {}, 400)).error, /budget/)
        for (const key of [oKey, aKey, fKey]) {
          await send(local, { prompt: key }, 400)
          await send(studio, { attachments: [{ name: 'note.txt', text: key }] }, 400)
          await api('team/start', { ...team(local), prompt: key }, 400)
          await api(
            'chat/local-draft',
            { prompt: 'Make a video prompt for ' + key + ' locally', consistency: false, montage: false },
            400,
          )
        }
        const draft = await api('chat/local-draft', {
          prompt: 'Make a video prompt for a sunset locally',
          consistency: false,
          montage: false,
        })
        assert.equal(draft.turns[0].localDraft.kind, 'video')
        assert.equal(draft.turns[0].usage.calls, 0)
        assert.equal(calls.length, 0)
      },
    )

    await suite.test('retry one pre-stream local server failure only, never a hosted failure', async () => {
      let attempts = 0
      respond = () => (++attempts === 1 ? new Response(null, { status: 500 }) : reply('Loaded'))
      const turn = await finished((await send(local)).id)
      assert.equal(attempts, 2)
      assert.equal(turn.answer, 'Loaded')
      assert.equal(turn.usage.cost, 0)
      assert(turn.activity?.some((a) => a.label === 'Retrying local connection'))
      assert.deepEqual(calls.at(-1)?.body, calls.at(-2)?.body)
      for (const [model, status, expected] of [
        [local, 502, 2],
        [local, 503, 2],
        [studio, 504, 2],
        [local, 400, 1],
        [gpt, 500, 1],
      ] as const) {
        limits(20)
        attempts = 0
        respond = () => {
          attempts++
          return new Response(null, { status })
        }
        const failed = await finished((await send(model)).id)
        assert.equal(attempts, expected)
        assert.match(failed.error ?? '', new RegExp(String(status)))
      }
      limits(0)
      for (const action of ['stop', 'steer'] as const) {
        const before = calls.length
        respond = () => new Response(null, { status: 503 })
        const pending = await send(local)
        const turn = pending.turns[0].id
        await api(
          'chat/' + pending.id + '/' + action,
          action === 'stop' ? { turn } : { turn, text: 'Use a different heading.' },
        )
        const stopped = await finished(pending.id)
        assert.equal(calls.length - before, 1)
        if (action === 'stop') assert.equal(stopped.status, 'Stopped')
        else {
          assert.equal(stopped.steering?.[0]?.text, 'Use a different heading.')
          assert(!stopped.steering?.[0]?.picked)
        }
      }
      const before = calls.length
      respond = () => sse(packet({ content: 'Partial' }))
      const incomplete = await finished((await send(local)).id)
      assert.equal(incomplete.status, 'Failed')
      assert.equal(calls.length - before, 1)
    })
    await suite.test('local models handle media tools, team and scheduled work at a zero cap', async () => {
      await privacy(true)
      respond = () => tool('prepare_media', { kind: 'image', brief })
      const image = await finished(
        (await send(local, { prompt: 'Create a photo of a sailboat', mediaTarget: target })).id,
      )
      assert.equal(image.mediaPlan?.brief, brief, image.error)
      assert.equal(image.usage.hold, 0)
      assert.equal(image.usage.cost, 0)
      const first = calls.at(-1)!
      assert.equal(first.url, 'http://127.0.0.1:11434/v1/chat/completions')
      assert.equal(first.body.model, 'lab:1')
      assert.equal(first.headers.has('authorization'), false)
      assert(Number.isInteger(first.body.max_tokens) && first.body.max_tokens! > 0)
      assert.equal(first.body.tools?.[0].function?.name, 'prepare_media')
      respond = () => reply('An independent view')
      const quote = await api('team/quote', { model: studio, size: 2 })
      assert.equal(quote.total, 0)
      assert.equal(quote.problem, undefined)
      const result = await finished((await api('team/start', team(studio))).id)
      assert.equal(result.status, 'Complete', result.error)
      assert.equal(result.usage.calls, 3)
      assert.equal(result.usage.cost, 0)
      assert(calls.slice(-3).every((c) => c.body.model === 'studio-chat' && !c.body.tools))
      const scheduled = await scheduledPrompt(routine(local), AbortSignal.timeout(5000), () => {})
      assert.equal(scheduled.status, 'Complete', scheduled.error)
      assert.equal(scheduled.usage.cost, 0)
      const count = calls.length
      limits(20)
      for (const model of [gpt, blue, claude, codex]) {
        await send(model, {}, 400)
        await api('team/start', team(model), 400)
        await assert.rejects(scheduledPrompt(routine(model, 10), AbortSignal.timeout(5000), () => {}))
      }
      assert.equal(calls.length, count)
      await privacy(false)
    })

    await suite.test(
      'local images require current Ollama vision metadata and never go to LM Studio',
      async () => {
        assert.deepEqual(shows, [JSON.stringify({ model: 'lab:1' })])
        const image =
          'data:image/png;base64,' + PNG.sync.write(new PNG({ width: 2, height: 2 })).toString('base64')
        const extra = { attachments: [{ name: 'photo.png', image }] }
        await send(local, extra, 400)
        const count = calls.length
        localImages = true
        await api('providers', { action: 'test', kind: 'ollama' })
        assert.equal(
          (await api('state')).chatCatalog.find((m: { id: string }) => m.id === local).vision,
          true,
        )
        await send(studio, extra, 400)
        respond = () => reply('Viewed locally')
        const result = await finished((await send(local, extra)).id)
        assert.equal(result.answer, 'Viewed locally', result.error)
        assert.equal(calls.length, count + 1)
        assert.equal(calls.at(-1)!.body.model, 'lab:1')
        assert.ok(JSON.stringify(calls.at(-1)!.body.messages).includes(image))
        localImages = false
        await api('providers', { action: 'test', kind: 'ollama' })
        await send(local, extra, 400)
        assert.equal(calls.length, count + 1)
      },
    )
    await suite.test(
      'local history stays on the PC after switching to OpenAI, Claude or Fortytwo',
      async () => {
        respond = () => reply('Local only fixture')
        const chat = await send(local, { prompt: 'Cobalt meadow' })
        const first = await finished(chat.id)
        const ref = { id: chat.id, parent: first.id }
        const before = calls.length
        await send(gpt, { prompt: 'Keep this local. Summarize my notes.' }, 400)
        await assert.rejects(
          scheduledPrompt(
            { ...routine(gpt, 5), prompt: 'Keep this local. Summarize my notes.' },
            AbortSignal.timeout(5000),
            () => {},
          ),
          /local model/,
        )
        await send(blue, { ...ref, comparison: true }, 400)
        await send(blue, { prompt: 'Keep this local', comparison: true }, 400)
        await send(studio, { comparison: true }, 400)
        assert.equal(calls.length, before)
        const hosted = await api('team/quote', { ...ref, model: gpt, size: 2 })
        assert.deepEqual(hosted.context, [])
        const onPC = await api('team/quote', { ...ref, model: studio, size: 2 })
        assert.equal(onPC.context.length, 1)
        respond = () => reply('A hosted response')
        const second = await finished((await send(gpt, ref)).id)
        assert.equal(second.omitted, 1)
        assert.equal(second.usage.cost, 0.000144)
        assert.equal(second.usage.hold, 0)
        const openAI = calls.at(-1)!
        assert.equal(openAI.headers.get('authorization'), 'Bearer ' + oKey)
        assert.equal(openAI.body.model, 'gpt-4.1-mini')
        respond = (c) => claudeReply(c.body.model)
        const third = await finished((await send(claude, { id: chat.id, parent: second.id })).id)
        assert.equal(third.answer, 'Claude fixture', third.error)
        assert.equal(third.usage.cost, 0.00015)
        const anthropic = calls.at(-1)!
        assert.equal(anthropic.headers.get('x-api-key'), aKey)
        assert.equal(anthropic.headers.get('authorization'), null)
        respond = () => reply('Blue fixture')
        const last = await finished((await send(blue, { id: chat.id, parent: third.id })).id)
        assert.equal(last.answer, 'Blue fixture')
        assert.doesNotMatch(
          JSON.stringify(calls.slice(-3).map((c) => c.body)),
          /Cobalt meadow|Local only fixture/,
        )
      },
    )

    await suite.test(
      'switching from Codex with a screenshot keeps the image out of later provider requests',
      async () => {
        const { CHAT_CATALOG } = await import('../server/model')
        assert.equal(CHAT_CATALOG.find((m) => m.id === codex)?.vision, true)
        const image =
          'data:image/png;base64,' + PNG.sync.write(new PNG({ width: 2, height: 2 })).toString('base64')
        respond = () => reply('Screenshot received')
        const { id } = await send(gpt, { attachments: [{ name: 'marker.png', image }] })
        const first = await finished(id)
        assert.ok(JSON.stringify(calls.at(-1)!.body.messages).includes(image))
        // Seed completed Codex history without invoking the installed CLI.
        const history = store.readChat(id)!
        history.turns[0].model = codex
        store.writeChat(history)
        respond = () => reply('Another provider')
        const next = await finished((await send(gpt, { id, parent: first.id })).id)
        assert.equal(next.answer, 'Another provider', next.error)
        assert.equal(next.omitted, 1)
        assert.doesNotMatch(JSON.stringify(calls.at(-1)!.body.messages), /data:image|Screenshot received/)
        assert.equal(store.readChat(id)!.turns[0].attachments[0].image, image)
      },
    )

    await suite.test('a hosted song revision cannot stitch in lyrics from a local chat', async () => {
      respond = () => reply('[Verse]\nCobalt meadow, gliding under the dark')
      const thread = await send(studio, { prompt: 'Write a verse' })
      const song = await finished(thread.id)
      const caption =
        'A reflective indie pop ballad at 92 BPM, slow electric piano arpeggios and a gently pulsing bass.'
      respond = () => tool('prepare_media', { kind: 'music', brief: caption })
      const revision = await finished(
        (
          await send(gpt, {
            id: thread.id,
            parent: song.id,
            prompt: 'Make a song with those lyrics',
            mediaTarget: { ...target, kind: 'music' },
          })
        ).id,
      )
      assert.equal(revision.status, 'Brief ready', revision.error)
      assert(!revision.mediaPlan!.brief.includes('Cobalt meadow'))
      assert(!JSON.stringify(calls.at(-1)!.body).includes('Cobalt meadow'))
    })

    await suite.test(
      'steering adds a second local call and blocks hosted continuations after the privacy switch',
      async () => {
        for (const model of [local, gpt]) {
          let release!: (r: Response) => void
          const pending = new Promise<Response>((done) => {
            release = done
          })
          const before = calls.length
          respond = () => (calls.length === before + 1 ? pending : reply('Updated'))
          const chat = await send(model)
          const path = 'chat/' + chat.id + '/steer'
          const turn = chat.turns[0].id
          await api(path, { turn, text: oKey }, 400)
          if (model === gpt) await api(path, { turn, text: 'Keep this local' }, 400)
          await api(path, { turn, text: 'Use one line' })
          await privacy(true)
          release(reply('First draft'))
          const result = await finished(chat.id)
          assert.equal(calls.length - before, model === local ? 2 : 1)
          assert.equal(result.usage.hold, 0)
          if (model === local) {
            assert.equal(result.answer, 'Updated')
            assert(JSON.stringify(calls.at(-1)?.body).includes('Use one line'))
          } else {
            assert.equal(result.status, 'Failed')
            assert(!result.steering?.[0].picked)
          }
          await privacy(false)
        }
      },
    )

    await suite.test('changing privacy during a team stops dispatch before editor synthesis', async () => {
      let release!: () => void
      const pending = new Promise<void>((done) => {
        release = done
      })
      respond = async () => {
        await pending
        return reply('Note')
      }
      const count = calls.length
      const { id } = await api('team/start', team(gpt))
      await privacy(true)
      release()
      const result = await finished(id)
      assert.equal(calls.length - count, 2)
      assert.equal(result.usage.calls, 2)
      assert.equal(result.usage.hold, 0)
      assert.equal(result.status, 'Failed')
      await privacy(false)
    })

    await suite.test(
      'reject credential fragments in streaming answers and media calls and still settle usage',
      async () => {
        respond = () =>
          sse(
            packet({ content: 'Before ' + oKey.slice(0, 10) }) +
              packet({ content: oKey.slice(10) }, 'stop') +
              done,
          )
        const result = await finished((await send(blue)).id)
        assert.equal(result.status, 'Failed')
        assert(!JSON.stringify(result).includes(oKey.slice(0, 10)))
        assert(result.usage.cost > 0 && result.usage.hold === 0)
        const specialists = await finished((await api('team/start', team(studio))).id)
        assert.equal(specialists.usage.calls, 2)
        assert(!JSON.stringify(specialists).includes(oKey.slice(0, 10)))
        respond = () => tool('prepare_media', { kind: 'image', brief: brief + aKey })
        const unsafe = await finished(
          (await send(local, { prompt: 'Create a photo of a sailboat', mediaTarget: target })).id,
        )
        assert.equal(unsafe.status, 'Failed')
        assert(!unsafe.mediaPlan)
        assert(!JSON.stringify(unsafe).includes(aKey))
      },
    )

    await suite.test(
      'project frames require an opted-in turn and a vision-confirmed local model',
      async (t) => {
        const root = mkdtempSync(resolve('tests/fixtures/provider-'))
        t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
        writeFileSync(
          resolve(root, 'index.html'),
          '<!doctype html><meta name="viewport" content="width=device-width"><button onclick="this.textContent=\'Running\'">Start</button>',
        )
        const project = randomUUID()
        store.saveProject({
          id: project,
          kind: 'repository',
          name: 'Fixture',
          goals: '',
          adapter: 'web',
          environment: 'test',
          target: root,
        })
        const request = {
          project,
          prompt: 'Play this project. Click Start and confirm Running appears.',
          playMode: 'visual',
        }
        await send(local, request, 400)
        localImages = true
        await api('providers', { action: 'test', kind: 'ollama' })
        await send(studio, request, 400)
        respond = ({ body }) =>
          body.messages.some((m) => m.role === 'tool')
            ? reply('Check complete')
            : tool('play_draft', { steps: 'button Start\nexpect Running' })
        for (const playMode of ['measure', 'visual']) {
          const result = await finished((await send(local, { ...request, playMode })).id, 1000)
          const report = result.playtests?.at(-1)
          assert.ok(report, result.error)
          assert.equal(report.views.length, 2, report.problem)
          assert.ok(report.views.every((v) => v.captured && v.actions.length === 2))
          assert.equal(!!report.shared, playMode === 'visual')
          assert.equal(!!report.compact, playMode === 'visual')
          const seen = JSON.stringify(calls.at(-1)!.body.messages)
          assert.equal((seen.match(/data:image\/jpeg/g) ?? []).length, playMode === 'visual' ? 1 : 0)
          assert.equal(
            JSON.stringify(calls.at(-1)!.body.messages).includes('data:image/jpeg'),
            playMode === 'visual',
          )
        }
        localImages = false
        await api('providers', { action: 'test', kind: 'ollama' })
      },
    )

    await suite.test(
      'an Ollama project proposal remains a draft until apply and can be undone',
      async (t) => {
        const root = mkdtempSync(resolve('tests/fixtures/provider-'))
        t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
        const file = resolve(root, 'sum.ts')
        const original = 'export const sum = (a:number,b:number) => a-b\n'
        writeFileSync(file, original)
        const project = randomUUID()
        store.saveProject({
          id: project,
          kind: 'repository',
          name: 'Fixture',
          goals: '',
          adapter: 'web',
          environment: 'test',
          target: root,
        })
        respond = ({ body }) => {
          const step = body.messages.filter((m) => m.role === 'tool').length
          if (!step) return tool('read_source', { file: 'sum.ts', line: 1 })
          if (step === 1)
            return tool('propose_edits', { edits: [{ file: 'sum.ts', before: 'a-b', after: 'a+b' }] })
          return reply('Draft ready')
        }
        const chat = await send(local, { project, prompt: 'Fix the addition function' })
        const turn = await finished(chat.id)
        assert.equal(turn.status, 'Draft ready', turn.error)
        assert.equal(readFileSync(file, 'utf8'), original)
        const path = 'chat/' + chat.id + '/review'
        await api(path, { turn: turn.id, action: 'apply' })
        assert.equal(readFileSync(file, 'utf8'), original.replace('a-b', 'a+b'))
        await api(path, { turn: turn.id, action: 'undo' })
        assert.equal(readFileSync(file, 'utf8'), original)
      },
    )
  },
)
