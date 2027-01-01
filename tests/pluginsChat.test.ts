import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

const helloPlugin = `var plugin = {
  name: 'hello',
  description: 'Greeting helpers',
  tools: [
    {
      name: 'shout',
      description: 'Uppercase text with excitement',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      run: function (args) { return String(args.text).toUpperCase() + '!' }
    }
  ]
}
`

test(
  'sandboxed plugin tools are offered in project chats and called in the loop',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'pluginchat-'))
    await mkdir(fixture + '/src', { recursive: true })
    await mkdir(fixture + '/.laserlab/plugins', { recursive: true })
    await writeFile(fixture + '/src/app.ts', 'export const ready = true\n')
    await writeFile(fixture + '/.laserlab/plugins/hello.js', helloPlugin)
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
    const ended = async (id: string): Promise<ChatTurn> => {
      for (let i = 0; i < 300; i++) {
        const live: ChatTurn = await api('chat/' + id + '/live')
        if (live.end) return live
        await wait(10)
      }
      assert.fail('Turn did not finish')
    }
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Plugin fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const base = { model: 'fortytwo/laser-blue', effort: 'medium', web: false, attachments: [] }
      const chat: Conversation = await api('chat/send', {
        ...base,
        prompt: 'Say hello through the plugin',
        project: project.id,
      })
      const first = await next()
      const tool = first.body.tools!.find((t: any) => t.function?.name === 'plugin_hello_shout')
      assert(tool, 'expected the plugin tool to be offered')
      assert.match(tool.function.description, /Uppercase text with excitement/)
      assert.equal(tool.function.parameters.properties.text.type, 'string')
      first.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'c_plugin',
              type: 'function',
              function: { name: 'plugin_hello_shout', arguments: '{"text":"laser"}' },
            },
          ],
        },
        'tool_calls',
      )
      first.end()
      const second = await next()
      const result = second.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c_plugin')
      assert(result)
      assert.equal(result.content, 'LASER!')
      second.send({ content: 'Plugin said LASER!.' }, 'stop')
      second.end()
      const live = await ended(chat.id)
      assert.equal(live.error, undefined)
      assert.equal(live.answer, 'Plugin said LASER!.')
      assert.match(JSON.stringify(live.activity), /Tool · plugin_hello_shout/)

      // Plugins are project-scoped: plain chats do not offer them.
      const plain: Conversation = await api('chat/send', { ...base, prompt: 'Plain hello' })
      const plainCall = await next()
      assert(!plainCall.body.tools?.some((t: any) => t.function?.name === 'plugin_hello_shout'))
      plainCall.send({ content: 'Hi.' }, 'stop')
      plainCall.end()
      const plainLive = await ended(plain.id)
      assert.equal(plainLive.error, undefined)
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
