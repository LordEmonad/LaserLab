import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test(
  'open_workspace_tool is offered without keyword matching and prepares voice/control surfaces',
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
              pack({ choices: [], usage: { prompt_tokens: 70, completion_tokens: 14 } })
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
    const ended = async (id: string): Promise<ChatTurn> => {
      for (let i = 0; i < 300; i++) {
        const live: ChatTurn = await api('chat/' + id + '/live')
        if (live.end) return live
        await wait(10)
      }
      assert.fail('Turn did not finish')
    }
    try {
      const first: Conversation = await api('chat/send', {
        prompt: 'Help me decide what to do next',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        allowWorkspace: true,
      })
      const call1 = await next()
      const tool = call1.body.tools?.find((t: any) => t.function?.name === 'open_workspace_tool')
      assert(tool, 'expected open_workspace_tool without keyword matching')
      const allowed = tool.function.parameters.properties.action.enum as string[]
      for (const name of [
        'voice',
        'computer',
        'browser',
        'routines',
        'library',
        'gallery',
        'recent',
        'files',
      ])
        assert(allowed.includes(name), 'expected action ' + name)
      call1.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'c_voice',
              type: 'function',
              function: { name: 'open_workspace_tool', arguments: '{"action":"voice"}' },
            },
          ],
        },
        'tool_calls',
      )
      call1.end()
      const live1 = await ended(first.id)
      assert.equal(live1.workspaceTool, 'voice')
      assert.equal(live1.status, 'Tool ready')
      assert.match(live1.answer, /Voice is ready to open/)
      assert.equal(calls.length, 0)

      const second: Conversation = await api('chat/send', {
        prompt: 'Plain question without workspace permission',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
      })
      const call2 = await next()
      assert(!call2.body.tools?.some((t: any) => t.function?.name === 'open_workspace_tool'))
      call2.send({ content: 'Answer.' }, 'stop')
      call2.end()
      const live2 = await ended(second.id)
      assert.equal(live2.error, undefined)
    } finally {
      global.fetch = real
      server.close()
    }
  },
)
