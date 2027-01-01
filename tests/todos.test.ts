import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test(
  'todo_write updates the visible task list and is offered beside webfetch',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'todos-'))
    await writeFile(resolve(fixture, 'app.ts'), 'export const ready = true\n')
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
    const api = async (path: string, body?: object) => {
      const r = await real(origin + '/api/' + path, {
        headers: { ...headers, cookie },
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
      })
      const data = await r.json()
      assert.equal(r.status, 200, data.error)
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
    const toolNames = (call: Call) =>
      call.body.tools?.map((t: any) => t.function?.name).filter(Boolean) as string[]
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Todos fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const chat: Conversation = await api('chat/send', {
        prompt: 'Plan the work and use the task list',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const id = chat.id
      const first = await next()
      assert(toolNames(first).includes('todo_write'))
      assert(toolNames(first).includes('webfetch'))
      first.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_todo',
              type: 'function',
              function: {
                name: 'todo_write',
                arguments: JSON.stringify({
                  todos: [
                    { content: 'Read the code', status: 'completed' },
                    { content: 'Make the fix', status: 'in_progress' },
                    { content: 'Run checks', status: 'pending' },
                  ],
                }),
              },
            },
          ],
        },
        'tool_calls',
      )
      first.end()
      const second = await next()
      const todoResult = second.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_todo')
      assert(todoResult)
      assert.deepEqual(JSON.parse(todoResult.content), { ok: true, count: 3 })
      let live: ChatTurn = await api('chat/' + id + '/live')
      assert.equal(live.todos?.length, 3)
      assert.equal(live.todos?.[1].status, 'in_progress')

      // Invalid statuses are refused without replacing the saved list.
      second.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_bad',
              type: 'function',
              function: { name: 'todo_write', arguments: '{"todos":[{"content":"x","status":"done"}]}' },
            },
          ],
        },
        'tool_calls',
      )
      second.end()
      const third = await next()
      const badResult = third.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_bad')
      assert.match(badResult.content, /Provide a list of todos/)
      live = await api('chat/' + id + '/live')
      assert.equal(live.todos?.length, 3)
      third.send({ content: 'Tasks recorded.' }, 'stop')
      third.end()
      for (let i = 0; i < 400; i++) {
        live = await api('chat/' + id + '/live')
        if (live.end) break
        await wait(10)
      }
      const stored: Conversation = await api('chat/' + id)
      assert.equal(stored.turns.at(-1)!.todos?.length, 3)
      assert.equal(stored.turns.at(-1)!.todos?.[1].content, 'Make the fix')

      // Plain Fortytwo chats also get the native extras.
      const plain: Conversation = await api('chat/send', {
        prompt: 'Say hello',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
      })
      const plainCall = await next()
      assert(toolNames(plainCall).includes('todo_write'))
      assert(toolNames(plainCall).includes('webfetch'))
      plainCall.send({ content: 'Hello.' }, 'stop')
      plainCall.end()
      for (let i = 0; i < 400; i++) {
        const p = await api('chat/' + plain.id + '/live')
        if (p.end) break
        await wait(10)
      }
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
