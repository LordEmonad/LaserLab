import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'
import { testWorkspace } from './testWorkspace'

const binary = process.env.LASERLAB_TEST_OPENCODE === '1'
const model = 'fortytwo/laser-blue'
const key = 'test-only-fortytwo-opencode'
const before = 'export const enabled = false\n'
const after = 'export const enabled = true\n'
const final = 'Prepared the flag change for review.'

type Call = {
  model: string
  reasoning_effort: string
  store: boolean
  messages: { role: string; content: unknown }[]
  tools: { function: { name: string } }[]
}

type Script = (call: Call, index: number, signal: AbortSignal) => Response | Promise<Response>
type Tool = [string, object]
const tools = (call: Call) => call.tools.map((t) => t.function.name)
const outputs = (call: Call) => JSON.stringify(call.messages.filter((m) => m.role === 'tool'))
const edit = { edits: [{ file: 'app.ts', before: 'enabled = false', after: 'enabled = true' }] }
const reviewOnly = 'Review app.ts. Do not edit files or run commands.'

// Only the upstream provider is simulated. OpenCode and the LaserLab tools
// work against real files isolated in a fresh test project.
function completion(index: number, reply: string | Tool[]) {
  const delta =
    typeof reply === 'string'
      ? { content: reply }
      : {
          tool_calls: reply.map(([name, args], i) => ({
            index: i,
            type: 'function',
            id: 'call_' + index + '_' + i,
            function: { name, arguments: JSON.stringify(args) },
          })),
        }
  const frames = [
    {
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', ...delta },
          finish_reason: typeof reply === 'string' ? 'stop' : 'tool_calls',
        },
      ],
    },
    { choices: [], usage: { prompt_tokens: 200, completion_tokens: 50, total_tokens: 250 } },
  ]
  const stream = frames.map(
    (frame) =>
      'data: ' +
      JSON.stringify({
        id: 'chatcmpl-' + index,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model,
        ...frame,
      }) +
      '\n\n',
  )
  return new Response(stream.join('') + 'data: [DONE]\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

test('OpenCode engine through authenticated chat', { timeout: 210000 }, async (t) => {
  process.env.LASERLAB_TEST = '1'
  process.env.FORTYTWO_API_KEY = key
  const native = globalThis.fetch
  const calls: Call[] = []
  let respond: Script = () => assert.fail('Unexpected provider call')
  let providerError: unknown
  const unexpected: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1')
      return native(input, { ...init, redirect: 'error' })
    if (url.href !== 'https://api.fortytwo.network/v1/chat/completions') {
      unexpected.push(url.origin)
      throw Error('Unexpected test network request')
    }
    const call: Call = JSON.parse(String(init?.body))
    calls.push(call)
    const signal = init?.signal
    assert(signal)
    try {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + key)
      assert.equal(call.model, model)
      assert(calls.length <= 20, 'Unexpected repeated requests')
      assert(!JSON.stringify(call).includes('__ll_call'), 'Internal tool token reached the provider')
      return await respond(call, calls.length, signal)
    } catch (error) {
      if (!signal.aborted) providerError ??= error
      throw error
    }
  })
  const { createApp, pass } = await import('../server/app')
  const { chatWorkers } = await import('../server/chat')
  const store = await import('../server/store')
  const workspace = testWorkspace(store.data)
  store.configure({ ...store.settings(), budget: 10, perRun: null })
  const folder = await mkdtemp(resolve('tests/fixtures', 'opencode-chat-'))
  const file = resolve(folder, 'app.ts')
  const contents = () => readFile(file, 'utf8')
  const server = createApp().listen(0, '127.0.0.1')
  t.afterEach(async () => {
    for (const worker of chatWorkers.values()) worker.controller.abort()
    for (let i = 0; chatWorkers.size && i < 200; i++) await wait(25)
    assert.equal(chatWorkers.size, 0)
    // A failed assertion between writing and Undo must not affect a later scenario.
    await writeFile(file, before)
  })
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    store.close()
    await rm(folder, { recursive: true, force: true, maxRetries: 4 })
    await rm(workspace, { recursive: true, force: true, maxRetries: 4 })
    assert.deepEqual(unexpected, [])
  })
  await once(server, 'listening')
  await writeFile(file, before)
  await writeFile(
    resolve(folder, 'check.cjs'),
    [
      "if (!require('node:fs').readFileSync('app.ts','utf8').includes('enabled = true')) {",
      "  console.error('Flag check failed'); process.exit(1)",
      '}',
      "console.log('Flag check passed')",
    ].join('\n'),
  )
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const headers = { origin, 'Content-Type': 'application/json' }
  const login = await native(origin + '/session', {
    method: 'POST',
    headers,
    body: JSON.stringify({ key: pass() }),
  })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  async function api(path: string, body?: object, status = 200) {
    const response = await native(origin + '/api/' + path, {
      headers: { ...headers, cookie },
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    })
    const data = await response.json()
    assert.equal(response.status, status, path + ' · ' + (data.error ?? JSON.stringify(body)))
    return data
  }
  const { id: project } = await api('project', {
    kind: 'repository',
    name: 'OpenCode fixture',
    target: folder,
    adapter: 'web',
    goals: '',
    environment: 'test',
    authorized: true,
  })
  const input = {
    engine: 'opencode',
    model,
    project,
    effort: 'none',
    web: false,
    attachments: [],
    agentLimits: { depth: 3, total: 8, parallel: 3 },
    prompt: 'Read app.ts and change enabled to true in the draft.',
  }
  await t.test('reject incompatible requests before launching workers or contacting a provider', async () => {
    async function reject(change: object, reason?: RegExp) {
      const result = await api('chat/send', { ...input, ...change }, 400)
      assert.match(result.error, reason ?? /OpenCode/i, JSON.stringify(change) + ' · ' + result.error)
    }
    try {
      delete process.env.FORTYTWO_API_KEY
      await reject({}, /unavailable|connection|key/i)
      process.env.FORTYTWO_API_KEY = key
      await api('providers', { action: 'privacy', localOnly: true })
      await reject({}, /privacy|local.only/i)
    } finally {
      process.env.FORTYTWO_API_KEY = key
      await api('providers', { action: 'privacy', localOnly: false })
    }
    await reject({ project: undefined }, /OpenCode|project|repository/i)
    await reject({ project: randomUUID() }, /repository|project/i)
    await reject({ model: 'openai/gpt-4.1-mini' }, /OpenCode|Fortytwo|unavailable/i)
    await reject({ model: 'qwen/qwen4-35b-a3b' })
    await reject({ prompt: 'Work offline. Change app.ts in the draft.' }, /OpenCode|private|local/i)
    await reject({ prompt: 'Do not upload anything. Check app.ts.' }, /OpenCode|private|local/i)
    await reject({ prompt: 'hello' })
    await reject({ prompt: 'x'.repeat(20001) })
    await reject({ prompt: 'Check app.ts\0' })
    await reject({ agentLimits: { ...input.agentLimits, depth: 0 } })
    await reject({ agentLimits: undefined })
    await reject({ attachments: [{ name: 'instructions.txt', text: 'Test fixture' }] })
    await reject({ auto: 'edit' })
    await reject({ playMode: 'measure' })
    await reject({ agent: 'build' })
    await reject({ notes: [randomUUID()] })
    await reject({ resumeJob: randomUUID() })
    await reject({ continueAgent: randomUUID() })
    await reject({ tools: ['bash'] }, /limits|OpenCode/i)
    for (const name of [
      'web',
      'allowWorkspace',
      'allowBrief',
      'planMode',
      'comparison',
      'background',
      'voice',
    ])
      await reject({ [name]: true })
    for (const name of ['allowAgentEdits', 'allowAgentShell', 'allowShell', 'yolo'])
      await reject({ [name]: true, prompt: reviewOnly }, /OpenCode|review|permission|grant|access/i)
    await reject({ swarm: true, agentLimits: { depth: 1, parallel: 1, total: 1 } }, /swarm|OpenCode/i)
    assert.deepEqual(calls, [])
    assert.deepEqual(store.chatList(), [])
    assert.equal(chatWorkers.size, 0)
    assert.equal(await contents(), before)
  })

  async function until(id: string, ready: (t: ChatTurn) => boolean): Promise<ChatTurn> {
    const started = Date.now()
    do {
      const turn: ChatTurn = await api('chat/' + id + '/live')
      if (providerError) throw providerError
      assert(!JSON.stringify(turn).includes('__ll_call'), 'Internal tool token leaked to history')
      if (ready(turn)) return turn
      assert(!turn.end, turn.error ?? turn.status)
      await wait(50)
    } while (Date.now() - started < 45000)
    assert.fail('Timed out waiting for OpenCode after ' + calls.length + ' provider calls')
  }
  const finished = (id: string) => until(id, (turn) => !!turn.end)

  async function send(extra: object, script: Script): Promise<Conversation> {
    assert.equal(chatWorkers.size, 0)
    calls.length = 0
    providerError = undefined
    respond = script
    return api('chat/send', { ...input, ...extra })
  }
  const real = { skip: binary ? false : 'Set LASERLAB_TEST_OPENCODE=1 with OpenCode 2.4.3 installed' }
  await t.test(
    'OpenCode 2.4.3 reads and drafts in a copy, then manual apply and undo update the original',
    real,
    async () => {
      const chat = await send({}, (_, n) => {
        if (n === 1) return completion(n, [['read', { path: 'app.ts' }]])
        if (n === 2) return completion(n, [['write', { path: 'app.ts', content: after }]])
        return completion(n, final)
      })
      const turn = await finished(chat.id)
      assert.equal(turn.error, undefined, turn.error)
      assert.equal(turn.engine, 'opencode')
      assert.equal(turn.project, project)
      assert.equal(turn.id, chat.turns[0].id)
      assert.equal(turn.answer.trim(), final)
      assert.equal(calls.length, 3)
      for (const call of calls) {
        assert.equal(call.reasoning_effort, input.effort)
        assert.equal(call.store, false)
        for (const tool of call.tools)
          assert(
            ['read', 'write', 'edit', 'glob', 'grep', 'subagent'].includes(tool.function.name),
            tool.function.name,
          )
      }
      const tools = calls[0].tools.map((t) => t.function.name)
      assert(
        tools.includes('read') && tools.includes('write') && tools.includes('subagent'),
        tools.join(', '),
      )
      const outputs = calls[1].messages.filter((m) => m.role === 'tool')
      assert.match(JSON.stringify(outputs), /enabled = false/)
      const lead = turn.agents?.[0]
      assert.equal(lead?.status, 'done')
      assert.equal(lead.answer, final)
      const activity = lead.activity.filter((event) => event.tool)
      assert.deepEqual(
        activity.map((event) => event.tool),
        ['read', 'write'],
      )
      assert(activity.every((event) => event.end && !event.problem))
      assert.equal(turn.usage.calls, 3)
      assert.equal(turn.usage.input, 600)
      assert.equal(turn.usage.output, 150)
      assert(turn.usage.cost > 0)
      assert.equal(turn.usage.hold, 0)
      assert.equal(turn.patch?.state, 'pending')
      assert.deepEqual(turn.patch.paths, ['app.ts'])
      assert.match(turn.patch.diff, /enabled = true/)
      assert.equal(turn.patch.root, undefined)
      assert.equal(turn.patch.files, undefined)
      assert(!JSON.stringify(turn).includes(key))
      assert.equal(await contents(), before)
      const review = (action: 'apply' | 'undo') =>
        api('chat/' + chat.id + '/review', { turn: turn.id, action })
      const applied: Conversation = await review('apply')
      assert.equal(applied.turns[0].patch?.state, 'applied')
      assert.equal(await contents(), after)
      const undone: Conversation = await review('undo')
      assert.equal(undone.turns[0].patch?.state, 'undone')
      assert.equal(undone.turns[0].engine, 'opencode')
      assert.equal(await contents(), before)
      assert.equal(calls.length, 3)
    },
  )
  await t.test(
    'a nested worker can finish after its parent goes idle, returning a pending draft',
    real,
    async () => {
      const chat = await send(
        { prompt: 'Use nested workers to write leaf.ts in the draft.' },
        async (call, n) => {
          const first = String(call.messages.find((m) => m.role === 'user')?.content)
          if (!call.messages.some((m) => m.role === 'tool')) {
            if (first.includes('Use nested workers'))
              return completion(n, [
                [
                  'subagent',
                  { agent: 'general', description: 'Worker A', prompt: 'Delegate to a leaf worker.' },
                ],
              ])
            if (first.includes('Delegate to a leaf'))
              return completion(n, [
                [
                  'subagent',
                  { agent: 'general', description: 'Leaf B', prompt: 'Write leaf.ts in this copy.' },
                ],
              ])
            if (first.includes('Write leaf.ts')) {
              await wait(350)
              return completion(n, [['write', { path: 'leaf.ts', content: after }]])
            }
          }
          return completion(n, final)
        },
      )
      const turn = await finished(chat.id)
      assert.equal(turn.error, undefined, turn.error)
      assert.equal(turn.answer, final)
      assert.deepEqual(
        turn.agents?.map((a) => [a.depth, a.status]),
        [
          [1, 'done'],
          [2, 'done'],
          [3, 'done'],
        ],
      )
      const [lead, worker, leaf] = turn.agents!
      assert.equal(leaf.parent, worker.id)
      assert.equal(worker.parent, lead.id)
      assert(leaf.activity.some((e) => e.tool === 'write' && e.end && !e.problem))
      assert.deepEqual(turn.patch?.paths, ['leaf.ts'])
      assert.equal(turn.patch.state, 'pending')
      await assert.rejects(readFile(resolve(folder, 'leaf.ts')), { code: 'ENOENT' })
      assert.equal(turn.usage.hold, 0)
    },
  )
  await t.test(
    'Stop cancels OpenCode during an in-flight request without applying changes',
    real,
    async () => {
      let pending: AbortSignal | undefined
      const chat = await send({ prompt: reviewOnly }, (_, __, signal) => {
        pending = signal
        signal.throwIfAborted()
        return new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        )
      })
      await until(chat.id, () => !!pending)
      assert(pending, 'No OpenCode request to stop')
      const turn = chat.turns[0].id
      const denied = await api('chat/' + chat.id + '/steer', { turn, text: 'Also edit app.ts.' }, 400)
      assert.match(denied.error, /OpenCode/)
      await api('chat/' + chat.id + '/stop', { turn })
      const stopped = await finished(chat.id)
      assert.match(stopped.status, /stopped/i)
      assert.equal(stopped.agents?.[0].status, 'stopped')
      assert.equal(stopped.patch, undefined)
      assert.equal(pending.aborted, true)
      assert.equal(calls.length, 1)
      const offered = tools(calls[0])
      assert(!offered.includes('write') && !offered.includes('edit'), offered.join(', '))
      assert.equal(await contents(), before)
    },
  )

  await t.test(
    'project follow-ups remember the request and reply without inheriting access',
    real,
    async () => {
      const first = await send(
        { prompt: 'Inspect app.ts for the project named Nimbus.', yolo: true },
        (_, i) => completion(i, 'The flag is inactive.'),
      )
      const done = await finished(first.id)
      assert(!done.error)
      const second = await send({ id: first.id, parent: done.id, prompt: 'What was its name?' }, (_, i) =>
        completion(i, 'Nimbus.'),
      )
      const next = await finished(second.id)
      assert(!next.error, next.error)
      assert.equal(next.job, undefined)
      assert.equal(next.allowAgentEdits, undefined)
      assert.equal(next.allowAgentShell, undefined)
      const sent = JSON.stringify(calls[0].messages)
      assert.match(sent, /Nimbus/)
      assert.match(sent, /flag is inactive/)
      assert(!tools(calls[0]).some((t) => t.startsWith('laserlab_')))
    },
  )
  async function undo(chat: Conversation, turn: ChatTurn) {
    const writer = turn.agents!.filter((run) => run.changes?.length)
    assert.equal(writer.length, 1, 'Only the writer should have an Undo record')
    const [agent] = writer
    const changes = agent.changes!
    assert.equal(changes.length, 1)
    assert.equal(changes[0].state, 'applied')
    assert.deepEqual(changes[0].paths, ['app.ts'])
    assert.equal(changes[0].files, undefined)
    assert.equal(changes[0].root, undefined)
    assert.equal(turn.patch, undefined)
    assert.equal(await contents(), after)
    const result: { conversation: Conversation } = await api('chat/agent/undo', {
      chat: chat.id,
      turn: turn.id,
      id: agent.id,
      index: 0,
    })
    const saved = result.conversation.turns[0].agents!.find((a) => a.id === agent.id)
    assert.equal(saved?.changes?.[0].state, 'undone')
    assert.equal(await contents(), before)
  }

  const read = 'laserlab_read_file'
  const apply = 'laserlab_apply_edits'
  const shell = 'laserlab_run_shell'
  const readFlag: Tool = [read, { path: 'app.ts' }]
  const setFlag: Tool = [apply, edit]
  const checkFlag: Tool = [shell, { command: 'node check.cjs' }]
  function permissions(call: Call, edits: boolean, commands: boolean) {
    const offered = tools(call)
    assert(offered.includes(read), offered.join(', '))
    assert.equal(offered.includes(apply), edits, offered.join(', '))
    assert.equal(offered.includes(shell), commands, offered.join(', '))
    assert(
      !offered.some((t) =>
        ['write', 'edit', 'read', 'bash', 'run_shell', 'webfetch', 'websearch'].includes(t),
      ),
      offered.join(', '),
    )
  }

  await t.test(
    'direct grants use the real project and feed failed and successful checks back before Undo',
    real,
    async () => {
      const actions: Tool[] = [readFlag, checkFlag, setFlag, checkFlag]
      const chat = await send(
        {
          allowAgentEdits: true,
          allowAgentShell: true,
          prompt: 'Run node check.cjs, set enabled to true in app.ts, then rerun the check.',
        },
        (_, n) => completion(n, n <= actions.length ? [actions[n - 1]] : 'Changed the flag and verified it.'),
      )
      const turn = await finished(chat.id)
      assert.equal(turn.error, undefined, turn.error)
      assert.equal(calls.length, 5)
      for (const call of calls) permissions(call, true, true)
      assert.match(outputs(calls[1]), /enabled = false/)
      assert.match(outputs(calls[2]), /Flag check failed/)
      assert.match(outputs(calls[3]), /applied/)
      assert.match(outputs(calls[4]), /Flag check passed/)
      const steps = turn.agents![0].activity.filter((e) => e.tool?.endsWith('run_shell'))
      assert.equal(steps.length, 2)
      assert(steps[0].problem && steps[0].end)
      assert(steps[1].end && !steps[1].problem)
      assert.match(steps[1].result ?? '', /Flag check passed/)
      assert.equal(turn.usage.calls, 5)
      assert.equal(turn.usage.hold, 0)
      await undo(chat, turn)
    },
  )

  await t.test(
    'YOLO with Persistent reviews fresh evidence and accepts GOAL_DONE only on the second round',
    real,
    async () => {
      const verified = 'Verified that the flag is enabled.'
      const chat = await send(
        { yolo: true, persistent: true, prompt: 'Set enabled to true in app.ts. Verify the final file.' },
        (_, n) => {
          if (n === 1) return completion(n, [setFlag])
          if (n === 2) return completion(n, 'I changed the flag.\nGOAL_DONE')
          if (n === 3) return completion(n, [readFlag])
          return completion(n, verified + '\nGOAL_DONE')
        },
      )
      const turn = await finished(chat.id)
      assert.equal(turn.error, undefined, turn.error)
      assert.equal(calls.length, 4)
      for (const call of calls) permissions(call, true, true)
      assert.match(JSON.stringify(calls[2].messages.filter((m) => m.role === 'user')), /Persistent review 2/)
      assert.match(outputs(calls[3]), /enabled = true/)
      assert(turn.job?.persistent && turn.job.yolo)
      assert.equal(turn.job.round, 2)
      assert.equal(turn.job.state, 'complete')
      assert.equal(turn.answer, verified)
      await undo(chat, turn)
    },
  )

  await t.test(
    'Swarm attributes one direct edit to its native nested OpenCode worker and keeps the sibling read-only',
    real,
    async () => {
      const delegate = (description: string, prompt: string, agent = 'general'): Tool => [
        'subagent',
        { agent, description, prompt },
      ]
      const chat = await send(
        {
          allowAgentEdits: true,
          swarm: true,
          prompt:
            'Start two workers for the flag. Delegate the app.ts change to a nested worker and ask an explorer to inspect the check.',
        },
        (call, n) => {
          const first = String(call.messages.find((m) => m.role === 'user')?.content)
          if (!call.messages.some((m) => m.role === 'tool')) {
            if (first.includes('Start two workers'))
              return completion(n, [
                delegate('Coordinate the flag', 'Delegate the flag change to a leaf worker.'),
                delegate('Inspect the check', 'Inspect check.cjs to identify the expected value.', 'explore'),
              ])
            if (first.includes('Delegate the flag change'))
              return completion(n, [delegate('Edit the flag', 'Set enabled to true in app.ts.')])
            if (first.includes('Set enabled to true')) return completion(n, [setFlag])
            if (first.includes('Inspect check.cjs')) return completion(n, [[read, { path: 'check.cjs' }]])
          }
          return completion(n, 'The assigned work is complete.')
        },
      )
      const turn = await finished(chat.id)
      assert.equal(turn.error, undefined, turn.error)
      assert(turn.job?.swarm)
      const [lead, ...workers] = turn.agents!
      assert.equal(workers.length, 3)
      assert.equal(workers.filter((a) => a.parent === lead.id).length, 2)
      const leaf = workers.find((a) => a.depth === 3)!
      assert(workers.some((a) => a.id === leaf.parent && a.parent === lead.id))
      assert(workers.every((a) => a.status === 'done'))
      assert.equal(leaf.mode, 'work')
      assert(leaf.activity.some((e) => e.tool?.endsWith('apply_edits') && e.end && !e.problem))
      assert.equal(leaf.changes?.length, 1)
      const explorer = workers.find((a) => a.parent === lead.id && a.id !== leaf.parent)!
      assert.equal(explorer.mode, 'research')
      assert(explorer.activity.some((e) => e.tool?.endsWith('read_file') && e.end && !e.problem))
      assert(!calls.some((c) => tools(c).includes(shell)))
      assert.equal(turn.usage.calls, calls.length)
      await undo(chat, turn)
    },
  )

  for (const repeated of [false, true])
    await t.test(
      'a ' + (repeated ? 'repeatedly rejected' : 'corrected') + ' search leaves a parallel writer running',
      real,
      async () => {
        let searches = 0
        let edits = 0
        const chat = await send(
          {
            yolo: true,
            persistent: true,
            swarm: true,
            prompt: 'Start two workers for the flag. Have one find the tests and the other set the flag.',
          },
          async (call, n) => {
            const first = String(call.messages.find((m) => m.role === 'user')?.content)
            assert.doesNotMatch(JSON.stringify(call), /discarded-pattern/)
            if (!call.messages.some((m) => m.role === 'tool')) {
              if (first.includes('Start two workers'))
                return completion(n, [
                  [
                    'subagent',
                    { agent: 'general', description: 'Search', prompt: 'Locate the test source.' },
                  ],
                  [
                    'subagent',
                    { agent: 'general', description: 'Implement', prompt: 'Write the flag to app.ts.' },
                  ],
                ])
              if (first.includes('Locate the test source')) {
                searches++
                if (searches > 1) assert.match(String(call.messages.at(-1)?.content), /project-relative/)
                return completion(n, [
                  [
                    'laserlab_glob_files',
                    {
                      pattern: repeated || searches === 1 ? 'discarded-pattern/{*.ts,*.tsx}' : '**/*.ts',
                    },
                  ],
                ])
              }
              if (first.includes('Write the flag')) {
                await wait(600)
                edits++
                return completion(n, [setFlag])
              }
            }
            return completion(n, 'Finished the requested work.\nGOAL_DONE')
          },
        )
        const turn = await finished(chat.id)
        assert.equal(turn.error, undefined, turn.error)
        assert(turn.job?.persistent && turn.job.yolo && turn.job.swarm)
        assert.equal(searches, repeated ? 3 : 2)
        assert.equal(edits, 1)
        assert.equal(turn.usage.hold, 0)
        assert.equal(turn.usage.calls, calls.length)
        assert.equal(turn.agents?.length, 3)
        assert(turn.agents?.some((a) => a.changes?.length === 1 && a.status === 'done'))
        if (!repeated)
          assert(turn.agents?.some((a) => a.activity.some((e) => e.tool === 'glob_files' && e.end)))
        assert.doesNotMatch(JSON.stringify(turn), /discarded-pattern/)
        await undo(chat, turn)
      },
    )

  for (const stale of ['project', 'privacy'])
    await t.test('rechecks ' + stale + ' while an authorized edit is in flight', real, async () => {
      const saved = store.projects().find((p) => p.id === project)!
      const alternate = await mkdtemp(resolve('tests/fixtures', 'opencode-relinked-'))
      const other = resolve(alternate, 'app.ts')
      await writeFile(other, before)
      try {
        const chat = await send({ allowAgentEdits: true }, async (_, n) => {
          if (n > 1) return completion(n, 'Blocked.')
          if (stale === 'project') store.saveProject({ ...saved, target: alternate })
          else await api('providers', { action: 'privacy', localOnly: true })
          return completion(n, [setFlag])
        })
        const turn = await finished(chat.id)
        permissions(calls[0], true, false)
        assert.equal(calls.length, 1)
        assert(turn.error, 'Expected the request to fail when authorization changed')
        assert.equal(turn.usage.calls, 1)
        assert.equal(turn.usage.hold, 0)
        assert(!turn.agents?.some((a) => a.changes?.length))
        assert.equal(await contents(), before)
        assert.equal(await readFile(other, 'utf8'), before)
      } finally {
        store.saveProject(saved)
        await api('providers', { action: 'privacy', localOnly: false })
        await rm(alternate, { recursive: true, force: true, maxRetries: 4 })
      }
    })

  await t.test(
    'live steering reaches the same worker without interrupting it or expanding its grants',
    real,
    async () => {
      const text = 'Include the identifier and its current boolean value in the summary.'
      const answer = 'The enabled flag is false.'
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const chat = await send(
        { allowAgentEdits: true, prompt: 'Check the current flag in app.ts.' },
        async (call, n, signal) => {
          if (n === 1) {
            await gate
            signal.throwIfAborted()
            return completion(n, [readFlag])
          }
          const steered = call.messages.some((m) => m.role === 'user' && String(m.content).includes(text))
          return completion(n, steered ? answer : 'Inspected app.ts.')
        },
      )
      try {
        const live = await until(chat.id, () => calls.length === 1)
        const path = 'chat/' + chat.id + '/steer'
        await api(path, { turn: live.id, text, interrupt: true }, 400)
        await api(path, { turn: live.id, text: 'Stay offline. Do not upload anything.' }, 400)
        const accepted = await api(path, { turn: live.id, text })
        assert(accepted.live && accepted.picked)
        assert.equal(accepted.text, text)
      } finally {
        release()
      }
      const turn = await finished(chat.id)
      assert.equal(turn.error, undefined, turn.error)
      assert.equal(turn.answer, answer)
      assert.deepEqual(
        turn.steering?.map((s) => s.text),
        [text],
      )
      assert.equal(turn.agents?.length, 1)
      assert(turn.agents[0].activity.some((e) => e.tool === 'read_file' && e.end && !e.problem))
      assert(calls.length >= 2)
      for (const call of calls) permissions(call, true, false)
      assert.match(outputs(calls.at(-1)!), /enabled = false/)
      assert.equal(await contents(), before)
    },
  )

  await t.test(
    'Stop interrupts an active project command after its live output reaches the worker',
    real,
    async () => {
      await writeFile(
        resolve(folder, 'observe.cjs'),
        "console.log('Command is running')\nsetTimeout(()=>console.log('Unexpected finish'),15000)\n",
      )
      const chat = await send(
        { allowAgentShell: true, prompt: 'Run node observe.cjs and report its output.' },
        (_, n) => completion(n, n === 1 ? [[shell, { command: 'node observe.cjs' }]] : 'Command finished.'),
      )
      const live = await until(
        chat.id,
        (t) =>
          !!t.agents?.some((a) =>
            a.activity.some(
              (e) => e.tool?.endsWith('run_shell') && !e.end && e.result?.includes('Command is running'),
            ),
          ),
      )
      await api('chat/' + chat.id + '/stop', { turn: live.id })
      const stopped = await finished(chat.id)
      assert.equal(stopped.status, 'Stopped')
      assert.equal(calls.length, 1)
      permissions(calls[0], false, true)
      assert(stopped.agents?.some((a) => a.activity.some((e) => e.tool?.endsWith('run_shell') && e.end)))
      assert(!JSON.stringify(stopped).includes('Unexpected finish'))
      assert.equal(await contents(), before)
    },
  )

  await t.test(
    'command-only Persistent stops during the review request without extra grants or a new round',
    real,
    async () => {
      let pending: AbortSignal | undefined
      const chat = await send(
        { allowShell: true, persistent: true, prompt: 'Run echo ll-command-only and verify its output.' },
        (_, n, signal) => {
          if (n === 1) return completion(n, [[shell, { command: 'echo ll-command-only' }]])
          if (n === 2) return completion(n, 'The command printed the expected output.')
          pending = signal
          signal.throwIfAborted()
          return new Promise<never>((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          )
        },
      )
      const live = await until(chat.id, (t) => !!pending && t.job?.round === 2)
      assert(pending, 'No persistent review to stop')
      assert.equal(live.job?.round, 2)
      assert(live.job.persistent)
      await api('chat/' + chat.id + '/stop', { turn: live.id })
      const stopped = await finished(chat.id)
      assert.equal(stopped.job?.state, 'stopped')
      assert.equal(stopped.status, 'Stopped')
      assert.equal(pending.aborted, true)
      assert.equal(calls.length, 3)
      for (const call of calls) permissions(call, false, true)
      assert.match(outputs(calls[1]), /ll-command-only/)
      assert.equal(await contents(), before)
    },
  )
})
