import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomFillSync, randomUUID } from 'node:crypto'
import {
  readdirSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  linkSync,
  unlinkSync,
  symlinkSync,
  realpathSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PNG } from 'pngjs'
import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { createCodexProvider, type CodexSteer } from '../server/codexProvider'
import { ModelError } from '../server/modelStream'

type Launch = Parameters<typeof createCodexProvider>[0]
type Rpc = { id?: number; method?: string; params: Record<string, unknown>; error?: { code: number } }
type Options = {
  account?: string | null
  change?: (method: string, result: Record<string, unknown>) => unknown
  turn?: (send: (msg: object) => void) => void
  steer?: (request: Rpc, send: (msg: object) => void) => void
  fail?: 'process' | 'rpc' | 'malformed'
}
const url = 'https://auth.openai.com/codex/device'
const message = [{ role: 'user', content: 'Say hello' }]
const item = (type: string, text: string, phase = 'final_answer', turnId = 'turn') => ({
  method: 'item/completed',
  params: { threadId: 'thread', turnId, item: { type, text, phase } },
})
const complete = {
  method: 'turn/completed',
  params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } },
}

// Simulate the stdio protocol, including split frames, unrelated events and process shutdown.
// Never invoke the installed CLI from the regression suite.
function fake(options: Options = {}) {
  const requests: Rpc[] = []
  const launches: { args: string[]; cwd: string; keys: string[] }[] = []
  let send: (msg: object) => void = () => {
    throw new Error('No session')
  }
  let closed = 0
  const provider = createCodexProvider((cwd, args, env) => {
    launches.push({ args, cwd, keys: Object.keys(env) })
    assert.deepEqual(readdirSync(cwd), [])
    if (options.fail === 'process') throw new Error('SENSITIVE')
    const stdout = new PassThrough(),
      stdin = new PassThrough()
    const child = Object.assign(new EventEmitter(), { stdin, stdout, kill: () => false, exitCode: 0 })
    stdin.on('finish', () => {
      closed++
      stdout.end()
      child.emit('close')
    })
    send = (msg) => {
      const bytes = Buffer.from(JSON.stringify(msg) + '\n')
      stdout.write(bytes.subarray(0, 4))
      stdout.write(bytes.subarray(4))
    }
    const features = Object.fromEntries(
      args
        .filter((s) => s.startsWith('features.'))
        .map((s) => [s.split('=')[0].slice(9), s.endsWith('true')]),
    )
    const account = options.account === undefined ? 'chatgpt' : options.account
    const results: Record<string, Record<string, unknown>> = {
      initialize: { userAgent: 'laserlab/0.177.3', codexHome: 'SENSITIVE' },
      'account/read': { account: account ? { type: account, email: 'SENSITIVE' } : null },
      'account/login/start': {
        type: 'chatgptDeviceCode',
        loginId: 'opaque',
        verificationUrl: url,
        userCode: 'ABCD-1234',
      },
      'model/list': {
        data: [
          { model: 'gpt-a', isDefault: true },
          { model: 'gpt-b' },
          { model: 'private', hidden: true },
          { model: '../../bad' },
          { model: 'sk-private' },
        ],
        nextCursor: null,
      },
      'config/read': {
        config: {
          features,
          model_provider: 'openai',
          openai_base_url: 'https://chatgpt.com/backend-api/codex',
          chatgpt_base_url: 'https://chatgpt.com/backend-api',
          approval_policy: 'never',
          sandbox_mode: 'read-only',
          web_search: 'disabled',
          notify: [],
          project_doc_max_bytes: 0,
          mcp_servers: { fixture: { env: { private: 'SENSITIVE' } } },
        },
      },
      'thread/start': {
        thread: { id: 'thread', ephemeral: true },
        cwd,
        modelProvider: 'openai',
        sandbox: { type: 'readOnly', networkAccess: false },
        approvalPolicy: 'never',
        runtimeWorkspaceRoots: [],
        instructionSources: [],
      },
      'mcpServerStatus/list': { data: [{ runtimeStatus: 'disabled', tools: {} }], nextCursor: null },
      'turn/start': { turn: { id: 'turn' } },
    }
    stdin.on('data', (b) => {
      const call: Rpc = JSON.parse(b.toString())
      requests.push(call)
      const { method, id } = call
      if (method === 'turn/steer') return options.steer?.(call, send)
      if (!method || !(method in results)) return
      if (options.fail === 'rpc') return send({ id, error: { code: 1, message: 'SENSITIVE' } })
      if (options.fail === 'malformed') return stdout.write('SENSITIVE\n')
      const result = options.change?.(method, results[method]) ?? results[method]
      if (method === 'turn/start' && !options.turn)
        send(item('agentMessage', 'racing commentary', 'commentary'))
      send({ id, result })
      if (method === 'turn/start') {
        if (options.turn) return options.turn(send)
        send(item('reasoning', 'SENSITIVE'))
        send(item('agentMessage', 'SENSITIVE', 'final_answer', 'other'))
        send(item('agentMessage', 'Hello 🎈'))
        send(complete)
      }
    })
    return child as unknown as ReturnType<Launch>
  })
  return {
    ...provider,
    launches,
    requests,
    send: (msg: object) => send(msg),
    closed: () => closed,
    methods: () => requests.map((req) => req.method),
    params: (method: string) => requests.find((req) => req.method === method)!.params,
    chat: (signal = new AbortController().signal) => provider.codexChat(message, signal, 128),
  }
}

test('lists visible ChatGPT models, validates the chosen model and reports only matching reroutes', async () => {
  const p = fake({
    change: (method, r) => (method === 'thread/start' ? { ...r, model: 'gpt-b' } : r),
    turn(send) {
      for (const turnId of ['other', 'turn'])
        send({
          method: 'model/rerouted',
          params: { threadId: 'thread', turnId, toModel: turnId === 'turn' ? 'gpt-a' : 'wrong' },
        })
      send(item('agentMessage', 'Done'))
      send(complete)
    },
  })
  assert.deepEqual(await p.codexModels(), [
    { id: 'gpt-a', isDefault: true },
    { id: 'gpt-b', isDefault: false },
  ])
  const models: string[] = []
  assert.equal(
    await p.codexChat(message, new AbortController().signal, 128, {
      model: 'gpt-b',
      report: (id) => models.push(id),
    }),
    'Done',
  )
  assert.equal(p.params('thread/start').model, 'gpt-b')
  assert.deepEqual(models, ['gpt-b', 'gpt-a'])
  const unavailable = fake()
  await assert.rejects(
    unavailable.codexChat(message, new AbortController().signal, 128, { model: 'private' }),
    /unavailable/,
  )
  assert(!unavailable.methods().includes('thread/start'))
})
test('reports only cumulative UTF-8 bytes from matching assistant deltas, reset for each turn', async () => {
  const p = fake({
    turn(send) {
      const event = (method: string, delta: unknown, threadId = 'thread', turnId = 'turn') =>
        send({ method, params: { threadId, turnId, itemId: 'SENSITIVE', delta } })
      const writing = 'item/agentMessage/delta'
      event('item/reasoning/textDelta', 'SENSITIVE')
      event(writing, '{"decision":')
      event(writing, 'SENSITIVE', 'another')
      event(writing, 'SENSITIVE', 'thread', 'another')
      event(writing, { text: 'SENSITIVE' })
      event('item/reasoning/summaryTextDelta', 'SENSITIVE')
      event(writing, '🦊猫é')
      event('thread/tokenUsage/updated', 'SENSITIVE')
      send(item('agentMessage', 'Done'))
      send(complete)
    },
  })
  for (let i = 0; i < 2; i++) {
    const reports: unknown[][] = []
    const result = await p.codexChat(message, new AbortController().signal, 128, {
      progress: (...args) => reports.push(args),
    })
    assert.equal(result, 'Done')
    assert.deepEqual(reports, [
      [false, 1, 0],
      [true, 2, 12],
      [false, 3, 12],
      [true, 4, 21],
      [false, 5, 21],
      [false, 6, 21],
    ])
  }
})
test('steers a running Codex turn exactly once per update and revokes the hook before returning', async () => {
  const instruction = randomUUID()
  let active: CodexSteer | undefined,
    stale: CodexSteer | undefined,
    delivery: ReturnType<CodexSteer> | undefined
  const p = fake({
    turn(send) {
      send(item('agentMessage', 'Superseded', 'commentary'))
    },
    steer({ id }, send) {
      send({
        method: 'item/agentMessage/delta',
        params: { threadId: 'thread', turnId: 'turn', delta: 'Ready' },
      })
      send({ id, result: { turnId: 'turn' } })
      send(item('agentMessage', 'Updated'))
      send(complete)
    },
  })
  let delivered = false
  const result = await p.codexChat(message, new AbortController().signal, 128, {
    onSteer(steer) {
      active = steer
      if (!steer) return
      stale = steer
      delivery = steer(instruction, 'Use two lines.')
      assert.equal(delivery, steer(instruction, 'Use two lines.'))
      void delivery.then((status) => {
        delivered = status === 'accepted'
      })
    },
  })
  assert.equal(result, 'Updated')
  assert.equal(active, undefined)
  assert.ok(delivered)
  assert.equal(await delivery, 'accepted')
  assert.equal(await stale!(randomUUID(), 'Stale'), 'fallback')
  assert.equal(p.methods().filter((m) => m === 'turn/steer').length, 1)
  assert.equal(p.methods().filter((m) => m === 'turn/start').length, 1)
  assert.deepEqual(p.params('turn/steer'), {
    threadId: 'thread',
    expectedTurnId: 'turn',
    clientUserMessageId: instruction,
    input: [{ type: 'text', text: 'Use two lines.', text_elements: [] }],
  })
})

test('matches out-of-order replies and userMessage echoes, never another turn or assistant text', async () => {
  const ids = [randomUUID(), randomUUID(), randomUUID()]
  const delivery: ReturnType<CodexSteer>[] = []
  const rpc: Rpc[] = []
  const p = fake({
    turn() {},
    steer(call, send) {
      rpc.push(call)
      if (rpc.length !== 3) return
      const echo = (clientId: string, threadId: string, turnId: string) =>
        send({
          method: 'item/completed',
          params: { threadId, turnId, item: { type: 'userMessage', clientId } },
        })
      echo(ids[1], 'other', 'turn')
      echo(ids[1], 'thread', 'other')
      send(item('agentMessage', ids[1], 'commentary'))
      send({ id: rpc[2].id, result: { turnId: 'turn' } })
      send({ id: rpc[1].id, error: { code: -32602, message: 'SENSITIVE' } })
      echo(ids[0], 'thread', 'turn')
      send(item('agentMessage', 'Ready'))
      send(complete)
    },
  })
  await p.codexChat(message, new AbortController().signal, 128, {
    onSteer(steer) {
      if (steer) for (const id of ids) delivery.push(steer(id, 'Same text'))
    },
  })
  assert.deepEqual(await Promise.all(delivery), ['accepted', 'fallback', 'accepted'])
  assert.deepEqual(
    rpc.map((call) => call.params.clientUserMessageId),
    ids,
  )
})

test('waits briefly for replies overtaken by the terminal event without reopening steering', async () => {
  let delivery: ReturnType<CodexSteer> | undefined,
    active = false
  const p = fake({
    turn() {},
    steer({ id }, send) {
      send(item('agentMessage', 'Updated'))
      send(complete)
      void setImmediate().then(() => {
        assert.equal(active, false)
        send({ id, result: { turnId: 'turn' } })
      })
    },
  })
  const result = await p.codexChat(message, new AbortController().signal, 128, {
    onSteer(steer) {
      active = !!steer
      if (steer) delivery = steer(randomUUID(), 'Keep the subtitle.')
    },
  })
  assert.equal(result, 'Updated')
  assert.equal(await delivery, 'accepted')
})

test('marks unmatched steering receipts uncertain, without repeating or blocking the completed turn', async () => {
  let delivery: ReturnType<CodexSteer> | undefined
  const p = fake({
    turn() {},
    steer({ id }, send) {
      send({ id: 99999, result: { turnId: 'turn' } })
      send({ id, result: { turnId: 'another' } })
      send(item('agentMessage', 'Done'))
      send(complete)
    },
  })
  assert.equal(
    await p.codexChat(message, new AbortController().signal, 128, {
      onSteer(steer) {
        if (steer) delivery = steer(randomUUID(), 'Keep it short.')
      },
    }),
    'Done',
  )
  assert.equal(await delivery, 'uncertain')
  assert.equal(p.methods().filter((m) => m === 'turn/steer').length, 1)
})

test('abort and tool denials settle pending delivery without treating a server request as a receipt', async () => {
  for (const abort of [true, false]) {
    const controller = new AbortController()
    let delivery: ReturnType<CodexSteer> | undefined,
      active = false
    const p = fake({
      turn() {},
      steer({ id }, send) {
        if (abort) void setImmediate().then(() => controller.abort())
        else send({ id, method: 'item/tool/call', params: { turnId: 'turn' } })
      },
    })
    await assert.rejects(
      p.codexChat(message, controller.signal, 128, {
        onSteer(steer) {
          active = !!steer
          if (steer) delivery = steer(randomUUID(), 'Stop the background.')
        },
      }),
      abort ? /cancelled/ : /isolated session/,
    )
    assert.equal(active, false)
    assert.equal(await delivery, 'uncertain')
    assert.deepEqual(p.params('turn/interrupt'), { threadId: 'thread', turnId: 'turn' })
  }
})

test('invalid and private steering is rejected before writing a frame', async () => {
  const deliveries: ReturnType<CodexSteer>[] = []
  const p = fake()
  await p.codexChat(message, new AbortController().signal, 128, {
    onSteer(steer) {
      if (!steer) return
      deliveries.push(steer('invalid', 'Test'))
      for (const text of ['  ', 'bad\0', 'a'.repeat(4001), 'password="SENSITIVE"'])
        deliveries.push(steer(randomUUID(), text))
    },
  })
  assert.deepEqual(await Promise.all(deliveries), Array(5).fill('fallback'))
  assert.ok(!p.methods().includes('turn/steer'))
})

test('limits Codex actions to the offered tools and passes a checked result back for the next step', async () => {
  const tools = [
    {
      type: 'function',
      function: {
        name: 'read_source',
        description: 'Read a file',
        parameters: {
          type: 'object',
          properties: { file: { type: 'string' }, line: { type: 'integer' } },
          required: ['file', 'line'],
        },
      },
    },
  ]
  const request = { action: 'read_source', args: { file: 'index.html', line: 1 } }
  const make = (decision: unknown) =>
    fake({
      turn(send) {
        send(item('agentMessage', JSON.stringify({ decision })))
        send(complete)
      },
    })
  const p = make(request)
  const result = await p.codexChat(message, new AbortController().signal, 1024, { tools })
  assert.deepEqual(result, { name: 'read_source', args: JSON.stringify(request.args) })
  assert.deepEqual(p.params('thread/start').dynamicTools, [])
  assert.match(JSON.stringify(p.params('turn/start').outputSchema), /read_source/)
  assert.doesNotMatch(JSON.stringify(p.params('turn/start').outputSchema), /propose_edits/)
  const denied = make({ action: 'propose_edits', args: {} })
  await assert.rejects(denied.codexChat(message, new AbortController().signal, 1024, { tools }), ModelError)
  const follow = make({ action: 'answer', text: 'It says Welcome.' })
  const history = [
    ...message,
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          type: 'function',
          id: 'step',
          function: { name: request.action, arguments: JSON.stringify(request.args) },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'step', content: '<h1>Welcome</h1>' },
  ]
  assert.equal(
    await follow.codexChat(history, new AbortController().signal, 1024, { tools }),
    'It says Welcome.',
  )
  assert.match(JSON.stringify(follow.params('turn/start').input), /Welcome/)
})
test('account status inspects only managed ChatGPT readiness without starting a login or thread', async () => {
  for (const account of ['chatgpt', 'apiKey', 'amazonBedrock', null]) {
    const p = fake({ account })
    assert.deepEqual(await p.codexStatus(), {
      ready: account === 'chatgpt',
      message: account === 'chatgpt' ? 'Signed in with ChatGPT.' : 'Sign in with ChatGPT to use Codex.',
    })
    assert.deepEqual(p.methods(), ['initialize', 'initialized', 'account/read'])
    assert.deepEqual(p.params('account/read'), { refreshToken: false })
    if (account !== null) await assert.rejects(p.codexLogin(), ModelError)
    if (account !== 'chatgpt') await assert.rejects(p.chat(), /Sign in with ChatGPT/)
    assert.ok(!p.methods().includes('account/login/start') && !p.methods().includes('thread/start'))
  }
})
test('device login coalesces requests and stays open until matching completion, never logs out', async () => {
  const p = fake({ account: null })
  const result = p.codexLogin()
  assert.equal(result, p.codexLogin())
  assert.deepEqual(await result, { url, code: 'ABCD-1234' })
  assert.deepEqual(p.params('account/login/start'), { type: 'chatgptDeviceCode' })
  p.send({ method: 'account/login/completed', params: { loginId: 'other' } })
  await setImmediate()
  assert.equal(p.closed(), 0)
  p.send({ method: 'account/login/completed', params: { loginId: 'opaque', success: true } })
  await setImmediate()
  assert.equal(p.closed(), 1)
  assert.deepEqual(p.methods(), ['initialize', 'initialized', 'account/read', 'account/login/start'])
  await p.codexLogin()
  p.codexCancelLogin()
  await setImmediate()
  assert.equal(p.closed(), 2)
  assert.deepEqual(p.params('account/login/cancel'), { loginId: 'opaque' })
  assert.ok(!p.methods().includes('account/logout'))
})
test('device pages, code format and login mode are allowlisted', async () => {
  for (const override of [
    { verificationUrl: url + '?redirect=SENSITIVE' },
    { userCode: 'abc SENSITIVE' },
    { type: 'chatgptAuthTokens' },
  ]) {
    const p = fake({
      account: null,
      change: (m, r) => (m === 'account/login/start' ? { ...r, ...override } : r),
    })
    await assert.rejects(p.codexLogin(), (e) => e instanceof ModelError && !e.message.includes('SENSITIVE'))
  }
})
test('checks sandbox, environment and disabled MCP before sending only the supplied conversation', async () => {
  const p = fake()
  const messages = [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Say hello', meta: 'SENSITIVE' },
        { type: 'text', text: 'again' },
      ],
    },
  ]
  assert.equal(await p.codexChat(messages, new AbortController().signal, 128), 'Hello 🎈')
  assert.deepEqual(p.methods(), [
    'initialize',
    'initialized',
    'account/read',
    'config/read',
    'thread/start',
    'mcpServerStatus/list',
    'turn/start',
  ])
  const { args, cwd, keys } = p.launches[0]
  assert.deepEqual(args.slice(0, 2), ['app-server', '--stdio'])
  for (const setting of [
    'notify=[]',
    'web_search="disabled"',
    'features.hooks=false',
    'features.shell_tool=false',
    'features.unified_exec=false',
    'features.apps=false',
    'features.plugins=false',
    'features.image_generation=false',
    'features.multi_agent=false',
    'history.persistence="none"',
  ])
    assert.ok(args.includes(setting), setting)
  assert.ok(!keys.some((k) => /KEY|TOKEN|SECRET|BASE_URL|PASSWORD/.test(k)))
  assert.notEqual(cwd, process.cwd())
  const thread = p.params('thread/start')
  assert.deepEqual(thread.config, { 'mcp_servers.fixture.enabled': false })
  assert.equal(thread.cwd, cwd)
  assert.equal(thread.sandbox, 'read-only')
  assert.equal(thread.approvalPolicy, 'never')
  assert.equal(thread.ephemeral, true)
  for (const key of ['environments', 'runtimeWorkspaceRoots', 'dynamicTools', 'selectedCapabilityRoots'])
    assert.deepEqual(thread[key], [])
  const turn = p.params('turn/start')
  assert.deepEqual(turn.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.deepEqual(turn.environments, [])
  assert.deepEqual(turn.input, [
    {
      type: 'text',
      text: JSON.stringify([...messages.slice(0, 3), { role: 'user', content: 'Say hello\nagain' }]),
      text_elements: [],
    },
  ])
  assert.doesNotMatch(JSON.stringify(p.requests), /SENSITIVE/)
})
test('rejects changed policy, inherited tools and incompatible CLI before sending conversation', async () => {
  for (const [stage, override] of [
    ['initialize', { userAgent: 'laserlab/0.100.0' }],
    ['config/read', { config: { features: { hooks: true } } }],
    ['thread/start', { instructionSources: ['private'] }],
    ['thread/start', { runtimeWorkspaceRoots: ['private'] }],
    ['thread/start', { sandbox: { type: 'readOnly', networkAccess: true } }],
    ['thread/start', { thread: { id: 'thread', ephemeral: false } }],
    ['thread/start', { modelProvider: 'alternate' }],
    ['thread/start', { cwd: 'private' }],
    ['mcpServerStatus/list', { data: [{ runtimeStatus: 'ready', tools: {} }] }],
    ['mcpServerStatus/list', { nextCursor: 'more' }],
  ] as const) {
    const p = fake({ change: (m, r) => (m === stage ? { ...r, ...override } : r) })
    await assert.rejects(p.chat(), ModelError)
    assert.ok(!p.methods().includes('turn/start'))
    assert.doesNotMatch(JSON.stringify(p.requests), /Say hello/)
  }
})
test('rejects unexpected command events and denies client requests even with valid turn IDs', async () => {
  for (const event of [
    item('commandExecution', 'SENSITIVE'),
    { id: 99, method: 'item/tool/call', params: { name: 'SENSITIVE' } },
  ]) {
    const p = fake({ turn: (send) => send(event) })
    await assert.rejects(p.chat(), /isolated session/)
    assert.deepEqual(p.params('turn/interrupt'), { threadId: 'thread', turnId: 'turn' })
    if ('id' in event) assert.equal(p.requests.find((r) => r.id === 99)?.error?.code, -32601)
    assert.doesNotMatch(JSON.stringify(p.requests), /SENSITIVE/)
  }
})
const upload = (url: string) => ({ type: 'image_url', image_url: { url, detail: 'SENSITIVE' } })
test('sends a reviewed screenshot as a native image only for the current user, without enabling any native tools', async () => {
  const earlier = samplePng().toString('base64')
  const screenshot = samplePng(768, 768).toString('base64')
  assert.ok(screenshot.length > 2_000_000)
  const url = 'data:image/png;base64,' + screenshot
  const p = fake({
    change: (m, r) => (m === 'thread/start' ? { ...r, model: 'gpt-a' } : r),
    turn(send) {
      // The app-server may include a copy of the input image in the userMessage event.
      send({
        method: 'item/started',
        params: {
          threadId: 'thread',
          turnId: 'turn',
          item: { type: 'userMessage', content: [{ type: 'image', url }] },
        },
      })
      send(item('agentMessage', 'Marker identified'))
      send(complete)
    },
  })
  const messages = [
    { role: 'system', content: 'Always ask before changing files.' },
    {
      role: 'user',
      content: [{ type: 'text', text: 'Earlier question' }, upload('data:image/png;base64,' + earlier)],
    },
    { role: 'assistant', content: 'Earlier reply' },
    { role: 'user', content: [{ type: 'text', text: 'Look at my marker.' }, upload(url)] },
  ]
  const activity: unknown[] = []
  const answer = await p.codexChat(messages, new AbortController().signal, 256, {
    model: 'gpt-a',
    progress: (...a) => activity.push(a),
  })
  assert.equal(answer, 'Marker identified')
  const parts = p.params('turn/start').input as { type: string; text?: string; url?: string }[]
  assert.equal(parts.length, 2)
  assert.equal(parts[0].type, 'text')
  assert.match(parts[0].text!, /Earlier question/)
  assert.match(parts[0].text!, /Look at my marker/)
  assert.doesNotMatch(parts[0].text!, /base64|data:image|iVBOR|image_url|SENSITIVE/)
  assert.deepEqual(parts[1], { type: 'image', url })
  assert.ok(!JSON.stringify(p.requests).includes(earlier))
  assert.doesNotMatch(JSON.stringify(activity), /iVBOR|SENSITIVE/)
  assert.deepEqual(p.params('turn/start').environments, [])
  assert.deepEqual(p.params('turn/start').sandboxPolicy, { type: 'readOnly', networkAccess: false })
  for (const name of [
    'image_generation',
    'shell_tool',
    'code_mode',
    'code_mode_host',
    'view_image',
    'apps',
    'plugins',
  ])
    assert.ok(p.launches[0].args.includes('features.' + name + '=false'))
})
test('preserves reviewed screenshot through project tools and steering, returns only a validated action', async () => {
  const url = 'data:image/png;base64,' + samplePng().toString('base64')
  const args = { file: 'main.js', line: 1 }
  const decision = { action: 'read_source', args }
  const tools = [
    {
      type: 'function',
      function: {
        name: 'read_source',
        description: 'Read a file',
        parameters: {
          type: 'object',
          properties: { file: { type: 'string' }, line: { type: 'integer' } },
          required: ['file', 'line'],
        },
      },
    },
  ]
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'Fix the marked button.' }, upload(url)] },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'call', type: 'function', function: { name: 'read_source', arguments: JSON.stringify(args) } },
      ],
    },
    { role: 'tool', tool_call_id: 'call', content: '// source' },
    { role: 'user', content: 'Keep the original colors.' },
  ]
  const p = fake({
    turn(send) {
      send(item('agentMessage', JSON.stringify({ decision })))
      send(complete)
    },
  })
  assert.deepEqual(
    await p.codexChat(messages, new AbortController().signal, 1024, { tools, userMessageIndex: 0 }),
    { name: 'read_source', args: JSON.stringify(args) },
  )
  const turn = p.params('turn/start')
  assert.match(JSON.stringify(turn.outputSchema), /read_source/)
  const parts = turn.input as { type: string; text?: string; url?: string }[]
  assert.match(parts[0].text!, /Keep the original colors/)
  assert.doesNotMatch(parts[0].text!, /iVBOR|data:image/)
  assert.deepEqual(parts[1], { type: 'image', url })
  const later = fake()
  await later.codexChat(messages, new AbortController().signal, 1024)
  assert.doesNotMatch(JSON.stringify(later.requests), /iVBOR|data:image/)
})
test('rejects remote, disguised, oversized, corrupt and non-user pictures before starting Codex', async () => {
  const p = fake()
  const png = samplePng().toString('base64')
  const data = 'data:image/png;base64,' + png
  for (const content of [
    [upload('https://example.invalid/SENSITIVE')],
    [upload('file:///SENSITIVE')],
    [upload('data:image/jpeg;base64,' + png)],
    [upload('data:image/png;base64,' + 'A'.repeat(16))],
    [upload(data + '%20')],
    Array.from({ length: 9 }, () => upload(data)),
    [upload('data:image/png;base64,' + 'A'.repeat(12 * 1024 * 1024))],
    [upload('data:image/png;base64,' + 'A'.repeat(11 * 1024 * 1024))],
  ]) {
    await assert.rejects(
      p.codexChat([{ role: 'user', content }], new AbortController().signal, 128),
      (e) => e instanceof ModelError && !/SENSITIVE|base64|iVBOR/.test(e.message),
    )
  }
  for (const role of ['assistant', 'system', 'tool']) {
    await assert.rejects(
      p.codexChat([{ role, content: [upload(data)] }, ...message], new AbortController().signal, 128),
      ModelError,
    )
  }
  assert.equal(p.launches.length, 0)
})

test('no CLI process for invalid media or cancelled input, abort interrupts an active turn', async () => {
  const controller = new AbortController()
  const p = fake({
    turn: () => {
      void setImmediate().then(() => controller.abort())
    },
  })
  await assert.rejects(
    p.codexChat(
      [{ role: 'user', content: [{ type: 'image_url', image_url: 'private' }] }],
      controller.signal,
      500,
    ),
    /requires text input/,
  )
  await assert.rejects(p.chat(AbortSignal.abort()), /cancelled/)
  assert.equal(p.launches.length, 0)
  await assert.rejects(p.chat(controller.signal), /cancelled/)
  assert.deepEqual(p.params('turn/interrupt'), { threadId: 'thread', turnId: 'turn' })
})
test('sanitizes malformed frames, RPC errors, process failures and incomplete output', async () => {
  for (const fail of ['process', 'rpc', 'malformed'] as const) {
    const p = fake({ fail })
    const status = await p.codexStatus()
    assert.equal(status.ready, false)
    assert.doesNotMatch(status.message, /SENSITIVE/)
    await assert.rejects(p.chat(), (e) => e instanceof ModelError && !e.message.includes('SENSITIVE'))
  }
  await assert.rejects(
    fake({
      turn: (send) => {
        send(item('agentMessage', 'comment', 'commentary'))
        send(complete)
      },
    }).chat(),
    ModelError,
  )
  await assert.rejects(
    fake({
      turn: (send) => {
        send(item('agentMessage', 'a'.repeat(513)))
        send(complete)
      },
    }).chat(),
    /response limit/,
  )
})

function generated(fields: Record<string, unknown>, turnId = 'turn') {
  return {
    method: 'item/completed',
    params: {
      threadId: 'thread',
      turnId,
      item: { type: 'imageGeneration', id: 'ig_fixture', status: 'completed', ...fields },
    },
  }
}
function samplePng(width = 2, height = 2) {
  const image = new PNG({ width, height })
  randomFillSync(image.data)
  return PNG.sync.write(image)
}

test('image turns alone enable native still generation, pass inline references and accept large verified output', async () => {
  const reference = samplePng()
  const output = samplePng(760, 760)
  const result = output.toString('base64')
  assert.ok(result.length > 2_000_000)
  const progress: string[] = []
  const p = fake({
    turn(send) {
      send(generated({ result: 'SENSITIVE' }, 'unrelated'))
      send({ ...generated({}), method: 'item/started' })
      send(generated({ result, revisedPrompt: 'SENSITIVE' }))
      send(item('agentMessage', 'SENSITIVE'))
      send(complete)
    },
  })
  const actual = await p.codexImage('A kitten in rain', new AbortController().signal, {
    model: 'gpt-a',
    reference,
    progress: (msg) => progress.push(msg),
  })
  assert.deepEqual(actual, output)
  assert.ok(p.launches[0].args.includes('features.image_generation=true'))
  assert.ok(p.launches[0].args.includes('features.code_mode_host=true'))
  for (const name of [
    'code_mode',
    'js_repl',
    'image_generation_animation',
    'view_image',
    'shell_tool',
    'apps',
    'plugins',
    'unified_exec',
    'multi_agent',
    'hooks',
  ])
    assert.ok(p.launches[0].args.includes('features.' + name + '=false'))
  assert.equal(p.params('thread/start').model, 'gpt-a')
  assert.deepEqual(p.params('thread/start').environments, [])
  assert.deepEqual(p.params('thread/start').config, { 'mcp_servers.fixture.enabled': false })
  const turn = p.params('turn/start')
  assert.deepEqual(turn.environments, [])
  assert.deepEqual(turn.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.deepEqual((turn.input as object[])[1], {
    type: 'image',
    url: 'data:image/png;base64,' + reference.toString('base64'),
  })
  assert.doesNotMatch(JSON.stringify([p.requests, progress]), /SENSITIVE/)
  assert.match(progress.join(' '), /Generating/)
  await assert.rejects(p.chat(), /isolated session/)
  assert.ok(p.launches[1].args.includes('features.image_generation=false'))
  assert.ok(p.launches[1].args.includes('features.code_mode_host=false'))
})

test('does not send image content without account, selected model, privacy approval or isolation', async () => {
  for (const setup of [{ account: 'apiKey' }, { model: 'absent' }, { changed: true }, { privacy: true }]) {
    const p = fake({
      account: setup.account,
      change: (method, r) =>
        setup.changed && method === 'thread/start' ? { ...r, instructionSources: ['private'] } : r,
    })
    await assert.rejects(
      p.codexImage('UNSENT', new AbortController().signal, {
        model: setup.model,
        reference: samplePng(),
        beforeSend() {
          if (setup.privacy) throw new Error('SENSITIVE')
        },
      }),
      (e) => e instanceof ModelError && !e.message.includes('SENSITIVE'),
    )
    assert.ok(!p.methods().includes('turn/start'))
    assert.doesNotMatch(JSON.stringify(p.requests), /UNSENT|data:image/)
  }
})

test('only accepts matching complete generations, never file references in assistant responses', async () => {
  const png = samplePng().toString('base64')
  for (const event of [
    item('agentMessage', 'data:image/png;base64,' + png),
    generated({ result: png }, 'wrong-turn'),
    generated({ result: png, status: 'failed' }),
    generated({ result: 'bogus' }),
    generated({ fileId: 'https://example.invalid/SENSITIVE', savedPath: '../SENSITIVE' }),
    generated({ failure: { type: 'usageLimitExceeded' } }),
    item('commandExecution', 'SENSITIVE'),
  ]) {
    const p = fake({
      turn(send) {
        send(event)
        send(complete)
      },
    })
    await assert.rejects(
      p.codexImage('A kitten', new AbortController().signal),
      (e) => e instanceof ModelError && !e.message.includes('SENSITIVE'),
    )
    assert.ok(!p.methods().includes('fs/readFile'))
  }
})

test('uses only the current generation’s verified PNG under CLI storage for file-backed results', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'laserlab-codex-fixture-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'generated_images', 'thread')
  mkdirSync(dir, { recursive: true })
  const bytes = samplePng()
  const path = join(dir, 'ig_fixture.png')
  const other = join(home, 'other.png')
  writeFileSync(path, bytes)
  writeFileSync(other, samplePng())
  const run = (savedPath?: string) =>
    fake({
      change: (method, r) => (method === 'initialize' ? { ...r, codexHome: home } : r),
      turn(send) {
        send(generated({ fileId: 'opaque', savedPath }))
        send(complete)
      },
    }).codexImage('A kitten', new AbortController().signal)
  assert.deepEqual(await run(path), bytes)
  assert.deepEqual(await run(), bytes)
  await assert.rejects(run(other), /valid PNG/)
  unlinkSync(path)
  linkSync(other, path)
  await assert.rejects(run(path), /valid PNG/)
})

test('accepts an aliased parent of the CLI home while rejecting redirects inside image storage', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'laserlab-home-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = join(root, 'long profile name')
  const alias = join(root, 'alias')
  const home = join(alias, 'cli')
  const storage = join(profile, 'cli', 'generated_images')
  const dir = join(storage, 'thread')
  mkdirSync(dir, { recursive: true })
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(profile, alias, linkType)
  const png = samplePng()
  const path = join(dir, 'ig_fixture.png')
  writeFileSync(path, png)
  const run = (savedPath?: string) =>
    fake({
      change: (method, r) => (method === 'initialize' ? { ...r, codexHome: home } : r),
      turn(send) {
        send(generated({ fileId: 'opaque', savedPath }))
        send(complete)
      },
    }).codexImage('A kitten', new AbortController().signal)
  assert.deepEqual(await run(join(home, 'generated_images', 'thread', 'ig_fixture.png')), png)
  assert.deepEqual(await run(realpathSync.native(path)), png)
  assert.deepEqual(await run(), png)
  const other = join(root, 'elsewhere')
  mkdirSync(other)
  writeFileSync(join(other, 'ig_fixture.png'), png)
  rmSync(dir, { recursive: true })
  symlinkSync(other, dir, linkType)
  await assert.rejects(run(), /valid PNG/)
  await assert.rejects(run(join(other, 'ig_fixture.png')), /valid PNG/)
})

test('rejects damaged, oversized and disguised PNG references before any account connection', async () => {
  const p = fake()
  const dimensions = samplePng(),
    crc = samplePng()
  dimensions.writeUInt32BE(65535, 16)
  crc[32] ^= 1
  for (const reference of [dimensions, crc, Buffer.from('bad'), Buffer.alloc(16 * 1024 * 1024 + 1)]) {
    await assert.rejects(p.codexImage('A kitten', new AbortController().signal, { reference }), /PNG/)
  }
  assert.equal(p.launches.length, 0)
})

test('cancel during rendering interrupts the current turn without returning partial image bytes', async () => {
  const controller = new AbortController()
  const p = fake({
    turn(send) {
      send({ ...generated({}), method: 'item/started' })
      void setImmediate().then(() => controller.abort())
    },
  })
  await assert.rejects(p.codexImage('Kitten', controller.signal), /cancelled/)
  assert.deepEqual(p.params('turn/interrupt'), { threadId: 'thread', turnId: 'turn' })
})
