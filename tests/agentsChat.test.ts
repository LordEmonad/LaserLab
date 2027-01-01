import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Conversation } from '../chat'

test(
  'custom project agents inject instructions and restrict tools by permissions',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'agentschat-'))
    await mkdir(fixture + '/src', { recursive: true })
    await mkdir(fixture + '/.opencode/agents', { recursive: true })
    await writeFile(fixture + '/src/app.ts', 'export const value = 1\n')
    await writeFile(
      fixture + '/.opencode/agents/reviewer.md',
      '---\ndescription: Reviews code carefully\nmode: primary\n---\nReview carefully and mention PINEAPPLE in the final answer.\n',
    )
    await writeFile(
      fixture + '/opencode.json',
      JSON.stringify({
        agents: {
          locked: {
            description: 'Read-only inspector',
            system: 'Inspect only and mention LOCKEDAGENT.',
            permissions: [
              { action: 'edit', resource: '*', effect: 'deny' },
              { action: 'shell', resource: '*', effect: 'deny' },
            ],
          },
        },
      }),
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
    const api = async (path: string, body?: object, code = 200) => {
      const r = await real(origin + '/api/' + path, {
        headers: { ...headers, cookie },
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
      })
      const data = await r.json()
      assert.equal(r.status, code, data.error)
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
              pack({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 16 } })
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
      call.body.tools!.map((t: any) => t.function?.name).filter(Boolean) as string[]
    const finishTurn = async (id: string, turn: string, call: Call, reply: string) => {
      call.send({ content: reply }, 'stop')
      call.end()
      for (let i = 0; i < 400; i++) {
        const live = await api('chat/' + id + '/live')
        if (live.end && live.id === turn) return live
        await wait(10)
      }
      assert.fail('Reply did not finish')
    }
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Agents fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const rules = await api('chat/project-rules/' + project.id)
      assert.deepEqual(
        rules.agents.map((a: { name: string }) => a.name),
        ['explainer', 'locked', 'reviewer'],
      )
      const reviewer = rules.agents.find((a: { name: string }) => a.name === 'reviewer')
      assert.equal(reviewer.description, 'Reviews code carefully')
      assert.equal(reviewer.mode, 'primary')
      const lockedAgent = rules.agents.find((a: { name: string }) => a.name === 'locked')
      assert.equal(lockedAgent.permissions.length, 2)

      // A markdown agent keeps edit tools (no deny rules) and injects its prompt.
      const first: Conversation = await api('chat/send', {
        prompt: 'Review the code',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
        agent: 'reviewer',
      })
      const id = first.id
      const turn1 = first.turns[0].id
      const call1 = await next()
      const system1 = String(call1.body.messages[0].content)
      assert.match(system1, /Custom agent "reviewer"/)
      assert.match(system1, /PINEAPPLE/)
      assert(toolNames(call1).includes('propose_edits'))
      assert(toolNames(call1).includes('read_file'))
      assert(!toolNames(call1).includes('run_shell'))
      const live1 = await finishTurn(id, turn1, call1, 'Looks good. PINEAPPLE.')
      assert.equal(live1.answer, 'Looks good. PINEAPPLE.')
      assert.match(JSON.stringify(live1.activity), /Agent · reviewer/)

      // Deny rules remove edit and shell tools even when the shell grant is present.
      const second: Conversation = await api('chat/send', {
        id,
        parent: turn1,
        prompt: 'Inspect the code',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
        agent: 'locked',
        allowShell: true,
      })
      const turn2 = second.turns.at(-1)!.id
      const call2 = await next()
      const system2 = String(call2.body.messages[0].content)
      assert.match(system2, /Custom agent "locked"/)
      assert.match(system2, /LOCKEDAGENT/)
      const names2 = toolNames(call2)
      assert(names2.includes('read_file'))
      assert(names2.includes('read_source'))
      assert(!names2.includes('propose_edits'))
      assert(!names2.includes('propose_visual_upgrade'))
      assert(!names2.includes('run_shell'))
      const live2 = await finishTurn(id, turn2, call2, 'Inspected.')
      assert.equal(live2.answer, 'Inspected.')

      // Unknown agent names are rejected before any model request.
      const unknown = await api(
        'chat/send',
        {
          id,
          parent: turn2,
          prompt: 'Try a missing agent',
          model: 'fortytwo/laser-blue',
          effort: 'medium',
          web: false,
          attachments: [],
          project: project.id,
          agent: 'ghost',
        },
        400,
      )
      assert.match(unknown.error, /not available/)
      assert.equal(calls.length, 0)

      // Without an agent the default tool set (including edit and granted shell) is offered.
      const third: Conversation = await api('chat/send', {
        id,
        parent: turn2,
        prompt: 'Continue normally',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
        allowShell: true,
      })
      const turn3 = third.turns.at(-1)!.id
      const call3 = await next()
      const names3 = toolNames(call3)
      assert(names3.includes('propose_edits'))
      assert(names3.includes('run_shell'))
      assert(!String(call3.body.messages[0].content).includes('Custom agent'))
      const live3 = await finishTurn(id, turn3, call3, 'Normal reply.')
      assert.equal(live3.answer, 'Normal reply.')
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
