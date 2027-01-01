import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import type { Conversation } from '../chat'

test(
  'fork branches a conversation from a completed reply without touching the original',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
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
      send: (delta: object, finish_reason?: string | null) => void
      end: () => void
    }
    const calls: Call[] = []
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const body = JSON.parse(String(init?.body))
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          const pack = (value: unknown) =>
            controller.enqueue(
              encoder.encode('data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n'),
            )
          calls.push({
            body,
            send: (delta, finish_reason = null) => pack({ choices: [{ delta, finish_reason }] }),
            end: () => {
              pack({ choices: [], usage: { prompt_tokens: 60, completion_tokens: 12 } })
              pack('[DONE]')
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
    const finishTurn = async (id: string, turn: string, call: Call, reply: string) => {
      call.send({ content: reply }, 'stop')
      call.end()
      for (let i = 0; i < 400; i++) {
        const live = await api('chat/' + id + '/live')
        if (live.end && live.id === turn) return live
        await wait(10)
      }
      assert.fail('Reply did not finish')
    }
    try {
      const base = { model: 'fortytwo/laser-blue', effort: 'medium', web: false, attachments: [] }
      const first: Conversation = await api('chat/send', { ...base, prompt: 'First question' })
      const id = first.id
      const turn1 = first.turns[0].id
      await finishTurn(id, turn1, await next(), 'First answer.')
      const second: Conversation = await api('chat/send', {
        ...base,
        id,
        parent: turn1,
        prompt: 'Second question',
      })
      const turn2 = second.turns.at(-1)!.id
      await finishTurn(id, turn2, await next(), 'Second answer.')

      const fork: Conversation = await api('chat/' + id + '/fork', { turn: turn1 })
      assert.notEqual(fork.id, id)
      assert.match(fork.title, / \(branch\)$/)
      assert.equal(fork.turns.length, 1)
      assert.equal(fork.turns[0].id, turn1)
      assert.equal(fork.turns[0].answer, 'First answer.')
      const original: Conversation = await api('chat/' + id)
      assert.equal(original.turns.length, 2)
      const list = await api('chat')
      assert(list.some((item: { id: string }) => item.id === fork.id))

      // Follow-ups in the branch keep only the branched history.
      const follow: Conversation = await api('chat/send', {
        ...base,
        id: fork.id,
        parent: turn1,
        prompt: 'Fork follow-up',
      })
      const forkTurn = follow.turns.at(-1)!.id
      const call = await next()
      const context = JSON.stringify(call.body.messages)
      assert.match(context, /First question/)
      assert.match(context, /First answer\./)
      assert.doesNotMatch(context, /Second question/)
      await finishTurn(fork.id, forkTurn, call, 'Fork answer.')
      assert.equal((await api('chat/' + fork.id)).turns.length, 2)
      assert.equal((await api('chat/' + id)).turns.length, 2)

      // Invalid targets and active replies are rejected.
      await api('chat/' + id + '/fork', { turn: randomUUID() }, 400)
      const third: Conversation = await api('chat/send', {
        ...base,
        id,
        parent: turn2,
        prompt: 'Third question',
      })
      const turn3 = third.turns.at(-1)!.id
      const held = await next()
      const refused = await api('chat/' + id + '/fork', { turn: turn3 }, 400)
      assert.match(refused.error, /Stop the active reply/)
      await finishTurn(id, turn3, held, 'Third answer.')
    } finally {
      global.fetch = real
      server.close()
    }
  },
)
