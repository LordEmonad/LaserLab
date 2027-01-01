import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Conversation } from '../chat'

test(
  'prepare_media is offered beside project code tools only when media briefs are allowed',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'prepareproject-'))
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
    const toolNames = (call: Call) =>
      call.body.tools?.map((t: any) => t.function?.name).filter(Boolean) as string[]
    const endTurn = async (id: string, call: Call, reply: string) => {
      call.send({ content: reply }, 'stop')
      call.end()
      for (let i = 0; i < 400; i++) {
        const live = await api('chat/' + id + '/live')
        if (live.end) return live
        await wait(10)
      }
      assert.fail('Reply did not finish')
    }
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Prepare media fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const base = { model: 'fortytwo/laser-blue', effort: 'medium', web: false, attachments: [] }

      // With allowBrief the media brief tool rides beside the project's code tools.
      const first: Conversation = await api('chat/send', {
        ...base,
        prompt: 'Make a poster image of this project',
        project: project.id,
        allowBrief: true,
      })
      const firstCall = await next()
      const names1 = toolNames(firstCall)
      assert(names1.includes('prepare_media'))
      assert(names1.includes('read_source'))
      assert(names1.includes('propose_edits'))
      assert.match(String(firstCall.body.messages[0].content), /media production tool/)
      assert.match(String(firstCall.body.messages[0].content), /app\.ts/)
      const live1 = await endTurn(first.id, firstCall, 'Understood.')
      assert.equal(live1.error, undefined)

      // Without allowBrief the tool is not offered.
      const second: Conversation = await api('chat/send', {
        ...base,
        prompt: 'Explain this project',
        project: project.id,
      })
      const secondCall = await next()
      const names2 = toolNames(secondCall)
      assert(!names2.includes('prepare_media'))
      assert(names2.includes('read_source'))
      const live2 = await endTurn(second.id, secondCall, 'Explained.')
      assert.equal(live2.error, undefined)
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
