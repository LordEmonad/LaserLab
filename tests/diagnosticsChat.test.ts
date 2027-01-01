import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test(
  'the diagnose_project tool reports TypeScript errors from inside the chat loop',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'diagnosticschat-'))
    await mkdir(fixture + '/src', { recursive: true })
    await writeFile(fixture + '/src/good.ts', 'export const n: number = 1\n')
    await writeFile(fixture + '/src/bug.ts', 'export const broken: number = "not a number"\n')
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
        name: 'Diagnostics fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const chat: Conversation = await api('chat/send', {
        prompt: 'Check this project for TypeScript errors',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const id = chat.id
      const first = await next()
      const tool = first.body.tools!.find((t: any) => t.function?.name === 'diagnose_project')
      assert(tool, 'expected the diagnose_project function tool to be offered')
      first.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_diag',
              type: 'function',
              function: { name: 'diagnose_project', arguments: '{}' },
            },
          ],
        },
        'tool_calls',
      )
      first.end()
      const second = await next()
      const result = second.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_diag')
      assert(result, 'expected the diagnostics tool result in the next request')
      const report = JSON.parse(result.content)
      assert(Array.isArray(report.errors), 'expected an errors array: ' + result.content.slice(0, 200))
      const error = report.errors.find((e: { file?: string }) => e.file === 'src/bug.ts')
      assert(error, 'expected a diagnostic for src/bug.ts: ' + result.content.slice(0, 300))
      assert.match(error.code, /^TS\d+$/)
      assert.equal(error.severity, 'error')
      assert.equal(error.line, 1)
      assert(report.errorsCount >= 1)
      assert(!report.errors.some((e: { file?: string }) => e.file === 'src/good.ts'))
      second.send({ content: 'There is one type error in src/bug.ts.' }, 'stop')
      second.end()
      let live: ChatTurn = await api('chat/' + id + '/live')
      for (let i = 0; i < 300 && live.end === undefined; i++) {
        await wait(10)
        live = await api('chat/' + id + '/live')
      }
      assert.equal(live.error, undefined)
      assert.equal(live.answer, 'There is one type error in src/bug.ts.')
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
