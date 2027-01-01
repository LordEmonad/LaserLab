import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test(
  'rewind removes replies and later turns and undoes their applied edits',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'rewind-'))
    const file = fixture + '/math.ts'
    const before = 'export const add = (a: number, b: number) => a - b\n'
    await writeFile(file, before)
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const real = global.fetch
    const headers = { origin, 'Content-Type': 'application/json' }
    const login = await real(origin + '/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({ key: pass() }),
    })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const api = async (path: string, body?: object, code = 200) => {
      const r = await real(origin + '/api/' + path, {
        headers: { ...headers, cookie },
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
      })
      const data = await r.json()
      assert.equal(r.status, code, data.error)
      return data
    }
    type Call = {
      body: { messages: any[]; tools?: any[] }
      finish: (output: string | object, toolName?: string) => void
    }
    const calls: Call[] = []
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const body = JSON.parse(String(init?.body))
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          const send = (value: unknown) =>
            controller.enqueue(
              encoder.encode('data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n'),
            )
          send({ choices: [{ delta: { reasoning: 'private trace' } }] })
          calls.push({
            body,
            finish(output, toolName = 'propose_edits') {
              const text = typeof output === 'string'
              const delta = text
                ? { content: output }
                : {
                    tool_calls: [
                      {
                        index: 0,
                        id: randomUUID(),
                        type: 'function',
                        function: { name: toolName, arguments: JSON.stringify(output) },
                      },
                    ],
                  }
              send({
                choices: [{ delta, finish_reason: text ? 'stop' : 'tool_calls' }],
              })
              send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })
              send('[DONE]')
              controller.close()
            },
          })
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    const next = async () => {
      for (let i = 0; i < 900 && !calls.length; i++) await wait(10)
      const call = calls.shift()
      assert(call, 'Expected another provider request')
      return call
    }
    const ended = async (id: string, turn: string): Promise<ChatTurn> => {
      for (let i = 0; i < 400; i++) {
        const live: ChatTurn = await api('chat/' + id + '/live')
        if (live.end && live.id === turn) return live
        await wait(10)
      }
      assert.fail('Reply did not finish')
    }
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Rewind fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const edit = { edits: [{ file: 'math.ts', before: 'a - b', after: 'a + b' }] }

      // Turn 1: a pending (unapplied) draft is reverted with the turn.
      const first: Conversation = await api('chat/send', {
        prompt: 'Fix the add function',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const id = first.id
      const turn1 = first.turns[0].id
      ;(await next()).finish(edit)
      ;(await next()).finish('Draft ready for review.')
      let live = await ended(id, turn1)
      assert.equal(live.patch?.state, 'pending')
      assert.equal(await readFile(file, 'utf8'), before)
      const rewound = await api('chat/' + id + '/rewind', { turn: turn1 })
      assert.equal(rewound.chat.turns.length, 0)
      assert.equal(rewound.prompt, 'Fix the add function')
      assert.equal(await readFile(file, 'utf8'), before)

      // Turn 2: apply a draft, add a follow-up turn, then rewind to the applied turn.
      const second: Conversation = await api('chat/send', {
        id,
        prompt: 'Fix the add function',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const turnA = second.turns[0].id
      ;(await next()).finish(edit)
      ;(await next()).finish('Draft ready for review.')
      live = await ended(id, turnA)
      assert.equal(live.patch?.state, 'pending')
      await api('chat/' + id + '/review', { turn: turnA, action: 'apply' })
      assert.equal(await readFile(file, 'utf8'), before.replace('a - b', 'a + b'))
      const third: Conversation = await api('chat/send', {
        id,
        parent: turnA,
        prompt: 'Thanks, anything else?',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const turnB = third.turns.at(-1)!.id
      ;(await next()).finish('Nothing else.')
      live = await ended(id, turnB)
      assert.equal(live.answer, 'Nothing else.')
      const back = await api('chat/' + id + '/rewind', { turn: turnA })
      assert.equal(back.chat.turns.length, 0)
      assert.equal(back.prompt, 'Fix the add function')
      assert.equal(await readFile(file, 'utf8'), before)
      assert.equal(store.readChat(id)!.turns.length, 0)

      // An active reply blocks rewind.
      const fourth: Conversation = await api('chat/send', {
        id,
        prompt: 'Fix the add function',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const turnC = fourth.turns.at(-1)!.id
      const held = await next()
      const refused = await api('chat/' + id + '/rewind', { turn: turnC }, 400)
      assert.match(refused.error, /Stop the active reply/)
      held.finish('Done.')
      live = await ended(id, turnC)
      assert.equal(live.answer, 'Done.')
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
