import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test(
  'parallel tool calls run in one model step and the reply streams over SSE',
  { timeout: 40000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'parallel-'))
    await writeFile(fixture + '/math.ts', 'export const add = (a: number, b: number) => a - b\n')
    await writeFile(fixture + '/copy.ts', 'export const label = "sum"\n')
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
      body: { messages: any[]; parallel_tool_calls?: boolean; tools?: any[] }
      send: (delta: object, finish_reason?: string | null) => void
      end: () => void
    }
    // Drive the transport one response at a time. No real model endpoint is contacted.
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
              pack({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 16 } })
              pack('[DONE]')
              controller.close()
            },
          })
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    const next = async () => {
      for (let i = 0; i < 800 && !calls.length; i++) await wait(10)
      const call = calls.shift()
      assert(call, 'Expected another provider request')
      return call
    }
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Parallel fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const chat: Conversation = await api('chat/send', {
        prompt: 'Read both files and summarize them',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: true,
        attachments: [],
        project: project.id,
      })
      const id = chat.id
      const streamResponse = await real(origin + '/api/chat/' + id + '/stream', {
        headers: { ...headers, cookie },
      })
      assert.equal(streamResponse.status, 200)
      assert.match(streamResponse.headers.get('content-type') ?? '', /text\/event-stream/)
      let events = ''
      const pump = (async () => {
        const reader = streamResponse.body!.getReader()
        const decoder = new TextDecoder()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          events += decoder.decode(value, { stream: true })
        }
      })()

      const first = await next()
      assert.equal(first.body.parallel_tool_calls, true)
      // Hosted web search sits beside the project's function tools in the same request.
      assert(first.body.tools!.some((t: any) => t.type === 'fortytwo:web_search'))
      assert(first.body.tools!.some((t: any) => t.function?.name === 'read_source'))
      first.send({
        tool_calls: [
          {
            index: 0,
            id: 'call_math',
            type: 'function',
            function: { name: 'read_source', arguments: '{"file":' },
          },
          {
            index: 1,
            id: 'call_copy',
            type: 'function',
            function: { name: 'read_source', arguments: '{"file":' },
          },
        ],
      })
      first.send({ tool_calls: [{ index: 1, function: { arguments: '"copy.ts","line":1}' } }] })
      first.send({ tool_calls: [{ index: 0, function: { arguments: '"math.ts","line":1}' } }] }, 'tool_calls')
      first.end()

      const second = await next()
      const toolMessages = second.body.messages.filter((m) => m.role === 'tool')
      assert.deepEqual(
        toolMessages.map((m) => m.tool_call_id),
        ['call_math', 'call_copy'],
      )
      assert.match(toolMessages[0].content, /a - b/)
      assert.match(toolMessages[1].content, /label/)
      const assistant = second.body.messages.findLast((m) => m.role === 'assistant' && m.tool_calls?.length)
      assert.deepEqual(
        assistant.tool_calls.map((c: { id: string }) => c.id),
        ['call_math', 'call_copy'],
      )
      second.send({ content: 'Both files read. ' })
      await wait(50)
      second.send({ content: 'The helper subtracts.' }, 'stop')
      second.end()

      await pump
      assert.match(events, /event: delta\ndata: \{"turn":"[^"]+","text":"Both files read\. "\}/)
      assert.match(events, /event: delta\ndata: \{"turn":"[^"]+","text":"The helper subtracts\."\}/)
      assert.match(events, /event: update\n/)
      assert.match(events, /"answer":"Both files read\. The helper subtracts\."/)
      assert.match(events, /"end":\d+/)
      const live: ChatTurn = await api('chat/' + id + '/live')
      assert.equal(live.answer, 'Both files read. The helper subtracts.')
      assert.equal(live.status, 'Complete')
      assert.equal(live.error, undefined)
      assert.equal(live.usage.calls, 2)
      // A chat without an active model reply answers 204 so clients fall back to snapshot polling.
      const idle = await real(origin + '/api/chat/' + id + '/stream', { headers: { ...headers, cookie } })
      assert.equal(idle.status, 204)
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
