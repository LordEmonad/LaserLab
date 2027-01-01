import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test(
  'webfetch reads a public page and blocks local addresses inside the chat loop',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'webfetchchat-'))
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
    let pageFetches = 0
    global.fetch = async (url, init) => {
      if (String(url) === 'https://example.com/page') {
        pageFetches++
        assert.equal(init?.method, 'GET')
        assert.equal(init?.redirect, 'error')
        return new Response(
          '<html><head><title>Example Page</title></head><body><script>bad()</script><p>Hello &amp; welcome</p></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        )
      }
      if (String(url) === 'http://127.0.0.1/admin') assert.fail('local addresses must never be fetched')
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
        name: 'Webfetch fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const chat: Conversation = await api('chat/send', {
        prompt: 'Read the example page',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const id = chat.id
      const first = await next()
      assert(first.body.tools!.some((t: any) => t.function?.name === 'webfetch'))
      first.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_fetch',
              type: 'function',
              function: { name: 'webfetch', arguments: '{"url":"https://example.com/page"}' },
            },
          ],
        },
        'tool_calls',
      )
      first.end()
      const second = await next()
      const result = second.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_fetch')
      assert(result)
      const page = JSON.parse(result.content)
      assert.equal(page.title, 'Example Page')
      assert.match(page.text, /Hello & welcome/)
      assert.doesNotMatch(page.text, /bad\(\)/)
      assert.equal(page.url, 'https://example.com/page')
      assert.equal(pageFetches, 1)

      // Local addresses are refused by the tool without a network call.
      second.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_local',
              type: 'function',
              function: { name: 'webfetch', arguments: '{"url":"http://127.0.0.1/admin"}' },
            },
          ],
        },
        'tool_calls',
      )
      second.end()
      const third = await next()
      const refused = third.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_local')
      assert.match(refused.content, /Private or local network addresses are blocked/)
      third.send({ content: 'Read the page.' }, 'stop')
      third.end()
      let live: ChatTurn = await api('chat/' + id + '/live')
      for (let i = 0; i < 300 && live.end === undefined; i++) {
        await wait(10)
        live = await api('chat/' + id + '/live')
      }
      assert.equal(live.error, undefined)
      assert.equal(live.answer, 'Read the page.')
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
