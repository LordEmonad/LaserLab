import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Conversation } from '../chat'

const fakeServer = `let buffer = ''
process.stdin.setEncoding('utf8')
function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
}
process.stdin.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    if (msg.method === 'initialize')
      reply(msg.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } })
    else if (msg.method === 'tools/list')
      reply(msg.id, {
        tools: [
          {
            name: 'echo',
            description: 'Echo text back',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
          },
        ],
      })
    else if (msg.method === 'tools/call')
      reply(msg.id, { content: [{ type: 'text', text: 'echo:' + String(msg.params.arguments.text) }] })
  }
})
`

test(
  'MCP servers from project opencode.json are offered as tools and called in the loop',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'mcpchat-'))
    const script = resolve(fixture, 'fake-mcp.mjs')
    await writeFile(script, fakeServer)
    await writeFile(resolve(fixture, 'app.ts'), 'export const ready = true\n')
    await writeFile(
      resolve(fixture, 'opencode.json'),
      JSON.stringify(
        {
          mcp: {
            servers: {
              fake: { type: 'local', command: [process.execPath, script] },
            },
          },
        },
        null,
        2,
      ),
    )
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
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'MCP fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const chat: Conversation = await api('chat/send', {
        prompt: 'Say hello through the echo server',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const id = chat.id
      const first = await next()
      const mcpTool = first.body.tools!.find((t: any) => t.function?.name === 'mcp_fake_echo')
      assert(mcpTool, 'expected the MCP echo tool to be offered')
      assert.equal(mcpTool.function.parameters.properties.text.type, 'string')
      assert.match(mcpTool.function.description, /Echo text back/)
      first.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_echo',
              type: 'function',
              function: { name: 'mcp_fake_echo', arguments: '{"text":"hello"}' },
            },
          ],
        },
        'tool_calls',
      )
      first.end()

      const second = await next()
      const result = second.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_echo')
      assert(result, 'expected the MCP tool result in the next request')
      assert.match(result.content, /echo:hello/)
      second.send({ content: 'Echoed.' }, 'stop')
      second.end()
      let live = await api('chat/' + id + '/live')
      for (let i = 0; i < 300 && live.end === undefined; i++) {
        await wait(10)
        live = await api('chat/' + id + '/live')
      }
      assert.equal(live.end !== undefined, true)
      assert.equal(live.answer, 'Echoed.')
      assert.equal(live.error, undefined)
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
