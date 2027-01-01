import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Conversation } from '../chat'

test(
  'project rules, skills, on-demand file tools and granted shell run in one agent loop',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'agentloop-'))
    await mkdir(fixture + '/src', { recursive: true })
    await mkdir(fixture + '/.opencode/skills/pirate', { recursive: true })
    await writeFile(fixture + '/src/app.ts', 'export const answer = 42 // FINDME\n')
    await writeFile(fixture + '/AGENTS.md', 'Always mention ZEBRA in the final answer.\n')
    await writeFile(
      fixture + '/.opencode/skills/pirate/SKILL.md',
      '---\nname: pirate\ndescription: Speak like a pirate\n---\nUse short pirate phrases.\n',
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
              pack({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 20 } })
              pack('[DONE]')
              controller.close()
            },
          })
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    let currentId = ''
    const next = async () => {
      for (let i = 0; i < 900 && !calls.length; i++) await wait(10)
      const call = calls.shift()
      if (!call) {
        const live = currentId ? await api('chat/' + currentId + '/live').catch(() => null) : null
        assert.fail(
          'Expected another provider request: ' +
            JSON.stringify({ status: live?.status, error: live?.error, activity: live?.activity?.slice(-6) }),
        )
      }
      return call
    }
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Agent loop fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const rules = await api('chat/project-rules/' + project.id)
      assert.match(rules.instructions, /ZEBRA/)
      assert.deepEqual(
        rules.skills.map((s: { name: string }) => s.name),
        ['pirate'],
      )
      const chat: Conversation = await api('chat/send', {
        prompt: 'Use the pirate skill, inspect the code and run echo',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
        allowShell: true,
      })
      const id = chat.id
      currentId = id

      const first = await next()
      const system = first.body.messages[0].content as string
      assert.match(system, /ZEBRA/)
      assert.match(system, /pirate: Speak like a pirate/)
      const names = first.body.tools!.map((t: any) => t.function?.name).filter(Boolean)
      for (const name of ['use_skill', 'read_file', 'glob_files', 'grep_files', 'run_shell', 'read_source'])
        assert(names.includes(name), 'expected offered tool ' + name)
      first.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'c_skill',
              type: 'function',
              function: { name: 'use_skill', arguments: '{"name":"pirate"}' },
            },
            {
              index: 1,
              id: 'c_read',
              type: 'function',
              function: { name: 'read_file', arguments: '{"path":"src/app.ts"}' },
            },
            {
              index: 2,
              id: 'c_grep',
              type: 'function',
              function: { name: 'grep_files', arguments: '{"pattern":"FINDME"}' },
            },
            {
              index: 3,
              id: 'c_shell',
              type: 'function',
              function: { name: 'run_shell', arguments: '{"command":"echo shell-ok"}' },
            },
          ],
        },
        'tool_calls',
      )
      first.end()

      const second = await next()
      const results = new Map(
        second.body.messages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]),
      )
      assert.equal(results.size, 4)
      assert.match(results.get('c_skill')!, /Use short pirate phrases/)
      assert.match(results.get('c_read')!, /answer = 42/)
      assert.match(results.get('c_read')!, /1\| export const answer/)
      assert.match(results.get('c_grep')!, /"file":"src\/app\.ts"/)
      const shell = JSON.parse(results.get('c_shell')!)
      assert.equal(shell.exitCode, 0)
      assert.match(shell.stdout, /shell-ok/)
      second.send({ content: 'Done. ZEBRA.' }, 'stop')
      second.end()
      for (let i = 0; i < 200 && !calls.length && (await api('chat/' + id + '/live')).end === undefined; i++)
        await wait(10)
      const live = await api('chat/' + id + '/live')
      assert.equal(live.end !== undefined, true)
      assert.equal(live.answer, 'Done. ZEBRA.')
      assert.equal(live.error, undefined)

      // Without the shell grant the tool is not offered, and a forced call is refused by the loop.
      const again: Conversation = await api('chat/send', {
        id,
        parent: chat.turns.at(-1)!.id,
        prompt: 'Run echo anyway',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      assert(again.id === id)
      const third = await next()
      const offered = third.body.tools!.map((t: any) => t.function?.name).filter(Boolean)
      assert(offered.includes('read_file'))
      assert(!offered.includes('run_shell'))
      third.send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'c_denied',
              type: 'function',
              function: { name: 'run_shell', arguments: '{"command":"echo nope"}' },
            },
          ],
        },
        'tool_calls',
      )
      third.end()
      const fourth = await next()
      const denied = fourth.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c_denied')
      assert(denied, 'expected a tool result for the refused call')
      assert.match(denied.content, /not granted|not available/i)
      assert.doesNotMatch(denied.content, /nope\\r|nope\\n/)
      fourth.send({ content: 'No shell this time.' }, 'stop')
      fourth.end()
      await wait(100)
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
