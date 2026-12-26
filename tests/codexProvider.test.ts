import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readdirSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { createCodexProvider } from '../server/codexProvider'
import { ModelError } from '../server/modelStream'

type Launch = Parameters<typeof createCodexProvider>[0]
type Rpc = { id?: number; method?: string; params: Record<string, unknown>; error?: { code: number } }
type Options = {
  account?: string | null
  change?: (method: string, result: Record<string, unknown>) => unknown
  turn?: (send: (msg: object) => void) => void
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
    await assert.rejects(p.chat(), /text-only session/)
    assert.deepEqual(p.params('turn/interrupt'), { threadId: 'thread', turnId: 'turn' })
    if ('id' in event) assert.equal(p.requests.find((r) => r.id === 99)?.error?.code, -32601)
    assert.doesNotMatch(JSON.stringify(p.requests), /SENSITIVE/)
  }
})
test('no CLI process for media or cancelled input, abort interrupts an active turn', async () => {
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
    /text chat only/,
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
