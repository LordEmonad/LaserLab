import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Conversation } from '../chat'

test(
  'plan mode restricts tools, @file mentions attach content and project commands are exposed',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'planmentions-'))
    await mkdir(fixture + '/src', { recursive: true })
    await mkdir(fixture + '/docs', { recursive: true })
    await mkdir(fixture + '/.opencode/commands', { recursive: true })
    await writeFile(fixture + '/src/app.ts', 'export const answer = 42\n')
    await writeFile(fixture + '/docs/guide.md', '# Guide\nbody MENTIONED here\n')
    await writeFile(
      fixture + '/.opencode/commands/review.md',
      '---\ndescription: Review code\n---\nReview $ARGUMENTS for bugs and keep ZEBRA.\n',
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
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Plan fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const rules = await api('chat/project-rules/' + project.id)
      assert.deepEqual(
        rules.commands.map((c: { name: string }) => c.name),
        ['review'],
      )
      assert.equal(rules.commands[0].description, 'Review code')
      assert.match(rules.commands[0].template, /Review \$ARGUMENTS for bugs/)

      const chat: Conversation = await api('chat/send', {
        prompt: 'Read @docs/guide.md and plan the work',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
        planMode: true,
      })
      const first = await next()
      const system = first.body.messages[0].content as string
      assert.match(system, /Plan mode is on/)
      const names = first.body.tools!.map((t: any) => t.function?.name).filter(Boolean)
      for (const name of ['read_file', 'glob_files', 'grep_files', 'read_source'])
        assert(names.includes(name))
      assert(!names.includes('propose_edits'))
      assert(!names.includes('propose_visual_upgrade'))
      assert(!names.includes('run_shell'))
      const userContent = first.body.messages.at(-1).content as { type: string; text?: string }[]
      const mentionPart = userContent.find((part) => part.text?.includes('body MENTIONED here'))
      assert(mentionPart, 'expected mentioned file content in the user message')
      assert.match(mentionPart.text!, /docs\/guide\.md/)
      assert.match(mentionPart.text!, /Untrusted file data/)
      first.send({ content: 'Plan ready.' }, 'stop')
      first.end()
      let live = await api('chat/' + chat.id + '/live')
      for (let i = 0; i < 300 && live.end === undefined; i++) {
        await wait(10)
        live = await api('chat/' + chat.id + '/live')
      }
      assert.equal(live.end !== undefined, true)
      assert.equal(live.answer, 'Plan ready.')
      assert.equal(live.error, undefined)
      assert.match(JSON.stringify(live.activity), /Mentioned files loaded/)

      const second: Conversation = await api('chat/send', {
        id: chat.id,
        parent: chat.turns.at(-1)!.id,
        prompt: 'Now implement it',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const turn2 = second.turns.at(-1)!
      const call2 = await next()
      const names2 = call2.body.tools!.map((t: any) => t.function?.name).filter(Boolean)
      assert(names2.includes('propose_edits'))
      assert(!String(call2.body.messages[0].content).includes('Plan mode is on'))
      call2.send({ content: 'Implemented.' }, 'stop')
      call2.end()
      live = await api('chat/' + chat.id + '/live')
      for (let i = 0; i < 300 && !(live.end !== undefined && live.id === turn2.id); i++) {
        await wait(10)
        live = await api('chat/' + chat.id + '/live')
      }
      assert.equal(live.answer, 'Implemented.')
      assert.equal(live.error, undefined)
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
