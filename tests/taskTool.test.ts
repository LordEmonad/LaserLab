import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test(
  'the task tool runs a read-only subagent with a custom agent and folds usage into the turn',
  { timeout: 60000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    store.configure({ ...store.settings(), budget: 10 })
    const fixture = await mkdtemp(resolve('tests/fixtures', 'tasktool-'))
    await mkdir(fixture + '/src', { recursive: true })
    await mkdir(fixture + '/.opencode/agents', { recursive: true })
    await writeFile(fixture + '/src/app.ts', 'export const ready = true\n')
    await writeFile(
      fixture + '/.opencode/agents/researcher.md',
      '---\ndescription: Research helper\nmode: subagent\n---\nBe thorough and cite file paths.\n',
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
      finish: (output: string | object, toolName?: string) => void
    }
    const calls: Call[] = []
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const body = JSON.parse(String(init?.body))
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          const send = (value: unknown) =>
            controller.enqueue(
              encoder.encode('data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n'),
            )
          calls.push({
            body,
            finish(output, toolName = 'propose_edits') {
              const text = typeof output === 'string'
              const delta = text
                ? { content: output }
                : {
                    tool_calls: [
                      {
                        index: 0,
                        id: randomUUID(),
                        type: 'function',
                        function: { name: toolName, arguments: JSON.stringify(output) },
                      },
                    ],
                  }
              send({ choices: [{ delta, finish_reason: text ? 'stop' : 'tool_calls' }] })
              send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 25 } })
              send('[DONE]')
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
    try {
      const project = await api('project', {
        kind: 'repository',
        name: 'Task tool fixture',
        target: fixture,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
      const chat: Conversation = await api('chat/send', {
        prompt: 'Investigate the project with a subagent',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
      })
      const id = chat.id

      const main1 = await next()
      const taskTool = main1.body.tools!.find((t: any) => t.function?.name === 'task')
      assert(taskTool, 'expected the task tool to be offered')
      assert.deepEqual(taskTool.function.parameters.properties.agent.enum, [
        'explainer',
        'researcher',
        'reviewer',
      ])
      main1.finish(
        { description: 'Inspect app', prompt: 'What does app.ts export?', agent: 'researcher' },
        'task',
      )

      const sub1 = await next()
      const system = String(sub1.body.messages[0].content)
      assert.match(system, /read-only research subagent/)
      assert.match(system, /Be thorough and cite file paths\./)
      const subNames = toolNames(sub1)
      for (const name of [
        'read_file',
        'grep_files',
        'glob_files',
        'diagnose_project',
        'webfetch',
        'read_source',
      ])
        assert(subNames.includes(name), 'subagent should get ' + name)
      assert(!subNames.includes('propose_edits'))
      assert(!subNames.includes('submit_draft'))
      assert(!subNames.includes('combine_drafts'))
      assert(!subNames.includes('run_shell'))
      assert(subNames.includes('task'), 'the first level may delegate narrower research')
      sub1.finish({ path: 'src/app.ts' }, 'read_file')

      const sub2 = await next()
      const subTool = sub2.body.messages.find((m) => m.role === 'tool')
      assert.match(String(subTool.content), /ready = true/)
      sub2.finish('app.ts exports ready = true.')

      const main2 = await next()
      const taskResult = main2.body.messages.find(
        (m) => m.role === 'tool' && String(m.content).includes('app.ts exports ready'),
      )
      assert(taskResult, 'expected the subagent answer as a tool result')
      const parsed = JSON.parse(String(taskResult.content))
      assert.equal(parsed.agent, 'researcher')
      assert.equal(parsed.steps, 2)
      assert.match(parsed.answer, /exports ready = true/)
      main2.finish('It exports a ready constant.')

      let live: ChatTurn = await api('chat/' + id + '/live')
      for (let i = 0; i < 400 && live.end === undefined; i++) {
        await wait(10)
        live = await api('chat/' + id + '/live')
      }
      assert.equal(live.error, undefined)
      assert.equal(live.answer, 'It exports a ready constant.')
      assert.equal(live.usage.calls, 4)
      assert.equal(live.activity?.filter((e) => e.label === 'Subagent · Inspect app').length, 1)
      assert(!live.activity?.some((e) => e.tool === 'read_file'))
      assert.equal(live.agents?.length, 1)
      const run = live.agents![0]
      assert.equal(run.agent, 'researcher')
      assert.equal(run.status, 'done')
      assert.equal(run.usage.calls, 2)
      assert.match(run.answer, /exports ready = true/)
      const read = run.activity.find((e) => e.tool === 'read_file')
      assert(read?.end && read.end >= read.at)
      assert.match(read.args!, /src\/app\.ts/)
      assert.match(read.result!, /ready = true/)
      assert(!read.problem)
    } finally {
      global.fetch = real
      server.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
)
