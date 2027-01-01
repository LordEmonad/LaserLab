import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test(
  'external web search provider is offered as a function tool and called in the loop',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const savedEnv = {
      TAVILY_API_KEY: process.env.TAVILY_API_KEY,
      EXA_API_KEY: process.env.EXA_API_KEY,
      BRAVE_API_KEY: process.env.BRAVE_API_KEY,
      BRAVE_SEARCH_API_KEY: process.env.BRAVE_SEARCH_API_KEY,
    }
    delete process.env.EXA_API_KEY
    delete process.env.BRAVE_API_KEY
    delete process.env.BRAVE_SEARCH_API_KEY
    process.env.TAVILY_API_KEY = 'test-tavily-key'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'websearchchat-'))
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
    let tavilyRequests = 0
    global.fetch = async (url, init) => {
      if (String(url) === 'https://api.tavily.com/search') {
        tavilyRequests++
        const body = JSON.parse(String(init?.body))
        assert.equal(body.api_key, 'test-tavily-key')
        assert.equal(body.query, 'kestrel radio')
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Kestrel docs',
                url: 'https://example.com/kestrel',
                content: 'Kestrel <b>radio</b> guide &amp; wiring',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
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
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Web search fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const chat: Conversation = await api('chat/send', {
        prompt: 'Find the Kestrel guide online',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const id = chat.id
      const first = await next()
      const searchTool = first.body.tools!.find((t: any) => t.function?.name === 'web_search')
      assert(searchTool, 'expected the web_search function tool to be offered')
      assert.equal(searchTool.function.parameters.properties.query.type, 'string')
      first.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_search',
              type: 'function',
              function: { name: 'web_search', arguments: '{"query":"kestrel radio"}' },
            },
          ],
        },
        'tool_calls',
      )
      first.end()
      const second = await next()
      const result = second.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_search')
      assert(result, 'expected the search tool result in the next request')
      assert.match(result.content, /Kestrel docs/)
      assert.match(result.content, /https:\/\/example\.com\/kestrel/)
      assert.match(result.content, /Kestrel radio guide & wiring/)
      assert.match(result.content, /"provider":"tavily"/)
      assert.equal(tavilyRequests, 1)
      second.send({ content: 'Found it.' }, 'stop')
      second.end()
      let live: ChatTurn = await api('chat/' + id + '/live')
      for (let i = 0; i < 300 && live.end === undefined; i++) {
        await wait(10)
        live = await api('chat/' + id + '/live')
      }
      assert.equal(live.answer, 'Found it.')
      assert.equal(live.error, undefined)

      // Without a provider key the function tool is no longer offered.
      delete process.env.TAVILY_API_KEY
      await api('chat/send', {
        prompt: 'Plain follow-up',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
      })
      const plain = await next()
      assert(!plain.body.tools?.some((t: any) => t.function?.name === 'web_search'))
      plain.send({ content: 'Okay.' }, 'stop')
      plain.end()
      await wait(100)
    } finally {
      global.fetch = real
      server.close()
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
