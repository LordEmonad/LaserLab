import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test('chat can list and create paused routines through routine tools', { timeout: 60000 }, async () => {
  process.env.LASERLAB_TEST = '1'
  process.env.FORTYTWO_API_KEY = 'test-only-never-send'
  const { createApp, pass } = await import('../server/app')
  const store = await import('../server/store')
  store.configure({ ...store.settings(), budget: 10 })
  const { routineListTool } = await import('../server/routineTools')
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
            pack({ choices: [], usage: { prompt_tokens: 60, completion_tokens: 14 } })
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
  const toolCall = (id: string, name: string, args: object) => ({
    tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  })
  try {
    const chat: Conversation = await api('chat/send', {
      prompt: 'Create a routine to check the deploy every morning',
      model: 'fortytwo/laser-blue',
      effort: 'medium',
      web: false,
      attachments: [],
    })
    const id = chat.id
    const first = await next()
    const names = first.body.tools!.map((t: any) => t.function?.name).filter(Boolean) as string[]
    assert(names.includes('list_routines'))
    assert(names.includes('create_routine'))
    first.send(toolCall('c_list', 'list_routines', {}), 'tool_calls')
    first.end()

    const second = await next()
    const listResult = second.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c_list')
    assert.deepEqual(JSON.parse(listResult.content), { routines: [], total: 0 })
    second.send(
      toolCall('c_create', 'create_routine', {
        title: 'Morning check',
        prompt: 'Check the deploy status and summarize',
        schedule: { frequency: 'daily', time: '09:30' },
      }),
      'tool_calls',
    )
    second.end()

    const third = await next()
    const createResult = third.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c_create')
    const created = JSON.parse(createResult.content)
    assert.equal(created.ok, true)
    assert.equal(created.routine.title, 'Morning check')
    assert.equal(created.routine.paused, true)
    assert.match(created.note, /paused/i)
    third.send({ content: 'Created the routine paused for review.' }, 'stop')
    third.end()

    let live: ChatTurn = await api('chat/' + id + '/live')
    for (let i = 0; i < 300 && live.end === undefined; i++) {
      await wait(10)
      live = await api('chat/' + id + '/live')
    }
    assert.equal(live.error, undefined)
    assert.equal(live.answer, 'Created the routine paused for review.')
    assert.match(JSON.stringify(live.activity), /Tool · create_routine/)

    const stored = JSON.parse(await routineListTool({}))
    assert.equal(stored.total, 1)
    assert.equal(stored.routines[0].title, 'Morning check')
    assert.equal(stored.routines[0].paused, true)
    assert.equal(stored.routines[0].enabled, false)
  } finally {
    global.fetch = real
    server.close()
  }
})
