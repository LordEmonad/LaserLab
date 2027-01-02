import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { request as http } from 'node:http'
import { resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Conversation } from '../chat'
import { availableBudget } from '../shared'
import { testWorkspace } from './testWorkspace'

process.env.LASERLAB_TEST = '1'
const key = 'test-only-never-send'
process.env.FORTYTWO_API_KEY = key
const { openCodeGateway } = await import('../server/openCodeGateway')
const { ModelError } = await import('../server/modelStream')
const store = await import('../server/store')
testWorkspace(store.data)
const model = 'fortytwo/laser-blue'
const dir = resolve(store.data, 'copy')
const price = { context: 1048576, input: 0.225, cached: 0.004, output: 0.9 }
const tokens = { prompt_tokens: 2000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 1000 } }
const children = { agent: 'explore', description: 'Review file', prompt: 'Read src/a.ts.' }
const tools = ['read', 'write', 'edit', 'glob', 'grep', 'subagent', 'shell', 'webfetch'].map((name) => ({
  type: 'function',
  function: { name, parameters: { type: 'object' } },
}))
const request = {
  model: 'laser-blue',
  stream: true,
  messages: [{ role: 'user', content: 'Read src/a.ts.' }],
  tools,
}
const call = (name: string, args: unknown, index = 0) => ({
  index,
  id: 'call' + index,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})
type Calls = ReturnType<typeof call>[]
function stream(
  content = 'Done.',
  calls: Calls = [],
  usage = tokens,
  finish = calls.length ? 'tool_calls' : 'stop',
) {
  const packets = [
    {
      model,
      choices: [
        {
          delta: { reasoning_content: 'unpublished detail', content, tool_calls: calls },
          finish_reason: finish,
        },
      ],
    },
    { model, choices: [], usage },
  ]
  return new Response(
    packets.map((p) => 'data: ' + JSON.stringify(p) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )
}

type Options = Parameters<typeof openCodeGateway>[0]
async function fixture(
  t: TestContext,
  { persistent, ...overrides }: Partial<Options> & { persistent?: true } = {},
) {
  const controller = new AbortController()
  const project = {
    id: randomUUID(),
    kind: 'repository' as const,
    name: 'Gateway test',
    adapter: 'web' as const,
    target: resolve(store.data, 'repository'),
    environment: 'Test',
    goals: '',
  }
  store.saveProject(project)
  const usage = { calls: 0, cost: 0, hold: 0, searches: 0, input: 0, cached: 0, output: 0 }
  const chat: Conversation = {
    id: randomUUID(),
    title: 'Gateway test',
    updated: 0,
    turns: [
      {
        id: randomUUID(),
        engine: 'opencode',
        job: persistent ? { yolo: false, persistent, round: 1, state: 'working' } : undefined,
        project: project.id,
        model,
        prompt: 'Read src/a.ts.',
        effort: 'medium',
        usage,
        answer: '',
        web: false,
        status: 'Running',
        attachments: [],
        sources: [],
        start: Date.now(),
        actions: [],
        omitted: 0,
      },
    ],
  }
  store.writeChat(chat)
  const errors: Error[] = []
  const steps: string[] = []
  const gateway = await openCodeGateway({
    signal: controller.signal,
    chat,
    dir,
    root: project.target,
    allowEdits: true,
    depth: 2,
    total: 3,
    parallel: 2,
    reserve: () => ({ price, max: 24576, hold: 0.3 }),
    onStep: (label, detail) => steps.push(label + ' ' + detail),
    onError: (e) => errors.push(e),
    ...overrides,
  })
  assert.match(gateway.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/v1$/)
  const fetchLocal = globalThis.fetch
  const replies: (() => Response | Promise<Response>)[] = []
  const upstream: RequestInit[] = []
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    assert(init)
    upstream.push(init)
    const reply = replies.shift()
    assert(reply, 'unexpected provider call')
    return reply()
  }
  t.after(async () => {
    await gateway.close()
    globalThis.fetch = fetchLocal
    process.env.FORTYTWO_API_KEY = key
  })
  const post = (data: object = request, token: string = gateway.apiKey) =>
    fetchLocal(gateway.baseURL + '/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  return { post, controller, chat, project, usage, replies, steps, errors, upstream, ...gateway }
}
async function until(done: () => boolean) {
  for (let i = 0; i < 300 && !done(); i++) await sleep(10)
  assert(done(), 'timed out waiting for local gateway')
}

test('gateway authenticates, filters tools, reserves before dispatch and emits sanitized SSE', async (t) => {
  const g = await fixture(t)
  assert.equal((await g.post(request, 'wrong')).status, 403)
  for (const headers of [{ host: 'untrusted.invalid' }, { origin: 'https://untrusted.invalid' }]) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      http(
        g.baseURL + '/chat/completions',
        {
          method: 'POST',
          headers: { ...headers, authorization: 'Bearer ' + g.apiKey },
        },
        (res) => {
          res.resume()
          resolve(res.statusCode)
        },
      )
        .on('error', reject)
        .end(JSON.stringify(request))
    })
    assert.equal(status, 403)
  }
  assert.equal(g.errors.length, 0)
  assert.equal(g.upstream.length, 0)
  g.replies.push(() => {
    assert.equal(store.readChat(g.chat.id)?.turns[0].usage.hold, 0.3)
    return stream('', [
      call('read', { path: resolve(dir, 'src/a.ts') }),
      call('glob', { pattern: '**/*.{ts,tsx}' }, 1),
      call('write', { path: 'new.ts', content: 'let value = 1' }, 2),
    ])
  })
  const result = await g.post({
    ...request,
    max_tokens: 1,
    store: true,
    web_search_options: {},
    messages: [
      { role: 'system', content: '<env>\nPlatform: hidden-machine\nPrefer /home/private/tmp.</env>' },
      { role: 'user', content: [{ type: 'text', text: 'Read src/a.ts.' }] },
    ],
  })
  assert.equal(result.status, 200, g.errors[0]?.message)
  const sent = JSON.parse(String(g.upstream[0].body))
  assert.equal(sent.model, model)
  assert.equal(sent.max_tokens, 24576)
  assert.equal(sent.reasoning_effort, 'medium')
  assert.equal(sent.store, false)
  assert.equal(sent.stream_options.include_usage, true)
  assert(!('web_search_options' in sent))
  assert.equal(new Headers(g.upstream[0].headers).get('authorization'), 'Bearer ' + key)
  assert.deepEqual(
    sent.tools.map((tool: (typeof tools)[number]) => tool.function.name),
    ['read', 'write', 'edit', 'glob', 'grep', 'subagent'],
  )
  assert(!String(g.upstream[0].body).includes(g.apiKey))
  assert.doesNotMatch(String(g.upstream[0].body), /hidden-machine|home\/private|test-only-never-send/)
  const raw = await result.text()
  assert.doesNotMatch(raw, /unpublished detail|test-only-never-send/)
  const chunks = raw.trim().split('\n\n')
  assert.equal(chunks.pop(), 'data: [DONE]')
  const [first, finish, bill] = chunks.map((c) => JSON.parse(c.slice(6)))
  assert.equal(first.model, 'laser-blue')
  assert.equal(first.choices[0].delta.tool_calls[0].function.arguments, '{"path":"src/a.ts"}')
  assert.equal(finish.choices[0].finish_reason, 'tool_calls')
  assert.deepEqual(bill.usage, { ...tokens, total_tokens: 2200 })
  assert.deepEqual(g.usage, {
    calls: 1,
    cost: 0.000409,
    hold: 0,
    searches: 0,
    input: 2000,
    cached: 1000,
    output: 200,
  })
  assert.deepEqual(store.readChat(g.chat.id)?.turns[0].usage, g.usage)
  assert.doesNotMatch(g.steps.join(' '), /test-only|src\/a|new\.ts|let value|unpublished/)
})

test('disposable paths are removed and OpenCode child reports can reach the next request', async (t) => {
  const root = resolve(store.data, 'laserlab-opencode-unit')
  const childSession = 'ses_01a2B34'
  const g = await fixture(t, { dir: resolve(root, 'work') })
  g.replies.push(() => stream())
  const result = await g.post({
    ...request,
    messages: [
      {
        role: 'system',
        content:
          '<env>\n  Working directory: ' +
          resolve(root, 'work') +
          '\n  Platform: local-platform\n  Prefer ' +
          resolve(root, 'home', 'TMP') +
          '</env>',
      },
      ...request.messages,
      { role: 'assistant', content: null, tool_calls: [call('subagent', children)] },
      {
        role: 'tool',
        tool_call_id: 'call0',
        content: JSON.stringify({
          sessionID: childSession,
          output: 'Read ' + resolve(root, 'work', 'src', 'app.ts'),
        }),
      },
      {
        role: 'user',
        content:
          '<background-result kind="subagent" sessionID="' +
          childSession +
          '" state="completed" description="Inspect file">\nDone.\n</background-result>',
      },
    ],
  })
  assert.equal(result.status, 200, g.errors[0]?.message)
  const body = String(g.upstream[0].body)
  assert(!body.includes('laserlab-opencode-unit'))
  assert(!body.includes('local-platform'))
  assert(body.includes('app.ts'))
  assert(body.includes(childSession))
})

test('gateway respects the read-only and depth grants and rejects a mixed unauthorized batch', async (t) => {
  const g = await fixture(t, { depth: 1, allowEdits: false })
  for (let i = 0; i < 3; i++)
    g.replies.push(() =>
      stream('hidden reply', [
        call('read', { path: '.' }),
        call('write', { path: 'new.ts', content: 'blocked' }, 1),
      ]),
    )
  const result = await g.post()
  assert.equal(result.status, 400)
  assert.equal(await result.text(), '')
  assert.deepEqual(
    JSON.parse(String(g.upstream[0].body)).tools.map((v: (typeof tools)[number]) => v.function.name),
    ['read', 'glob', 'grep'],
  )
  assert.match(g.steps.at(-1)!, /permissions/)
  assert.equal(g.usage.cost, 0.001227)
  assert.equal(g.usage.hold, 0)
  assert.equal(g.upstream.length, 3)
  for (const req of g.upstream) assert.doesNotMatch(String(req.body), /hidden reply|new\.ts/)
  g.replies.push(() => stream('Other worker finished.'))
  assert.equal((await g.post()).status, 200)
  assert.equal(g.errors.length, 0)
})

const live = { prefix: 'laserlab_', allowShell: true, allowEdits: true }
const actions = ['read_file', 'glob_files', 'grep_files', 'apply_edits', 'run_shell']
const liveRequest = {
  ...request,
  tools: [
    ...tools,
    ...actions
      .flatMap((name) => [name, 'other_' + name, live.prefix + name])
      .map((name) => ({
        type: 'function',
        function: {
          name,
          strict: false,
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              __ll_call: { type: 'string', description: 'hidden metadata' },
            },
            required: ['path', '__ll_call'],
            additionalProperties: false,
          },
        },
      })),
  ],
}

async function emitted(response: Response): Promise<Calls> {
  const body = await response.text()
  assert.equal(response.status, 200)
  return JSON.parse(body.split('\n\n')[0].slice(6)).choices[0].delta.tool_calls
}

test('live MCP uses private matching IDs for each action and removes them before history replay', async (t) => {
  const batches: { name: string; args: string }[][] = []
  const g = await fixture(t, { live, onBatch: (calls) => batches.push(calls) })
  const calls = [
    call('laserlab_read_file', { path: 'src/a.ts' }),
    call('laserlab_glob_files', { pattern: '**/*.ts' }, 1),
    call('laserlab_grep_files', { pattern: 'entry', literal: true }, 2),
    call('laserlab_apply_edits', { edits: [{ file: 'src/a.ts', before: 'a', after: 'b' }] }, 3),
    call('laserlab_run_shell', { command: 'npm test' }, 4),
    call('subagent', children, 5),
  ]
  g.replies.push(
    () => stream('', calls),
    () => stream(),
  )
  const delivered = await emitted(await g.post(liveRequest))
  assert.equal(delivered.length, calls.length)
  const sent = JSON.parse(String(g.upstream[0].body))
  assert.deepEqual(
    sent.tools.map((v: (typeof tools)[number]) => v.function.name),
    ['subagent', ...actions.map((name) => live.prefix + name)],
  )
  assert.deepEqual(sent.tools[1].function.parameters.required, ['path'])
  assert.doesNotMatch(String(g.upstream[0].body), /__ll_call|hidden metadata/)
  assert.equal(batches.length, 1)
  const ids = new Set<string>()
  for (const [i, entry] of delivered.entries()) {
    const { __ll_call, ...args } = JSON.parse(entry.function.arguments)
    assert.deepEqual(args, JSON.parse(calls[i].function.arguments))
    assert.equal(batches[0][i].name, entry.function.name)
    assert.deepEqual(JSON.parse(batches[0][i].args), args)
    if (entry.function.name === 'subagent') {
      assert.equal(__ll_call, undefined)
      assert.equal(entry.id, calls[i].id)
    } else {
      assert.match(entry.id, /^call_[a-f0-9]{24}$/)
      assert.equal(entry.id, __ll_call)
      ids.add(entry.id)
    }
  }
  assert.equal(ids.size, 5)
  const next = await g.post({
    ...liveRequest,
    messages: [
      ...request.messages,
      { role: 'assistant', content: null, tool_calls: delivered },
      ...delivered.map((c) => ({ role: 'tool', tool_call_id: c.id, content: 'Result for ' + c.id })),
    ],
  })
  assert.equal(next.status, 200, g.errors[0]?.message)
  const replay = String(g.upstream[1].body)
  assert.doesNotMatch(replay, /__ll_call|hidden metadata/)
  for (const id of ids) assert(!replay.includes(id))
  const messages = JSON.parse(replay).messages
  for (const [i, c] of calls.entries()) {
    assert.equal(messages[1].tool_calls[i].id, c.id)
    assert.equal(messages[2 + i].tool_call_id, c.id)
    assert.deepEqual(
      JSON.parse(messages[1].tool_calls[i].function.arguments),
      JSON.parse(c.function.arguments),
    )
  }
})

test('live tool grants are independent, and staged edits keep their schema defaults', async (t) => {
  const g = await fixture(t, { live: { ...live, allowShell: false }, depth: 1 })
  const corrections = [
    call('laserlab_apply_edits', { edits: [], include_staged: true }),
    call('laserlab_apply_edits', { edits: [], retry_file: 'src/part.ts' }, 1),
  ]
  g.replies.push(() => stream('', corrections))
  const delivered = await emitted(await g.post(liveRequest))
  const sent = JSON.parse(String(g.upstream[0].body))
  assert.deepEqual(
    sent.tools.map((v: (typeof tools)[number]) => v.function.name),
    actions.slice(0, 4).map((name) => live.prefix + name),
  )
  for (const [i, c] of delivered.entries()) {
    const { __ll_call, ...args } = JSON.parse(c.function.arguments)
    assert.equal(__ll_call, c.id)
    assert.deepEqual(args, JSON.parse(corrections[i].function.arguments))
  }
})

test('live MCP denies raw names, wrong servers, missing grants, forged IDs and additional fields before any action', async (t) => {
  const read = { path: 'src/app.ts' }
  const edit = { edits: [{ file: 'src/app.ts', before: 'x', after: 'y' }] }
  const cases: [string, unknown, Partial<Options>?][] = [
    ['read_file', read],
    ['read', read],
    ['other_read_file', read],
    ['write', { ...read, content: 'x' }],
    ['run_shell', { command: 'npm test' }],
    ['laserlab_run_shell', { command: 'npm test' }, { live: { ...live, allowShell: false } }],
    ['laserlab_apply_edits', edit, { live: { ...live, allowEdits: false } }],
    ['laserlab_apply_edits', edit, { allowEdits: false }],
    ['laserlab_apply_edits', { edits: [], retry_file: '../escape.ts' }],
    ['laserlab_apply_edits', { edits: [{ file: '../escape.ts', before: 'x', after: 'y' }] }],
    ['laserlab_read_file', { ...read, __ll_call: 'call_000000000000000000000000' }],
    ['laserlab_run_shell', { command: 'echo __ll_call' }],
    ['laserlab_run_shell', { command: 'echo api_key="unsafe-example"' }],
    [
      'laserlab_apply_edits',
      { edits: [{ file: 'src/a.ts', before: 'a', after: 'const password="unsafe-example"' }] },
    ],
    ['laserlab_run_shell', { command: 'npm test', extra: true }],
    ['laserlab_run_shell', { command: 'npm test', timeoutSeconds: 700 }],
    ['laserlab_grep_files', { pattern: 'text', path: '../outside' }],
    ['laserlab_glob_files', { pattern: '../*' }],
    ['laserlab_read_file', read, { live: undefined }],
  ]
  for (const [i, [name, args, settings]] of cases.entries())
    await t.test(i + ' ' + name, async (t) => {
      let batches = 0
      const g = await fixture(t, {
        live,
        ...settings,
        onBatch: () => {
          batches++
        },
      })
      for (let i = 0; i < 3; i++)
        g.replies.push(() => stream('', [call('laserlab_read_file', read), call(name, args, 1)]))
      const response = await g.post(liveRequest)
      assert.equal(response.status, 400)
      assert.equal(await response.text(), '')
      assert.equal(g.errors.length, 0)
      assert.equal(batches, 0)
      assert.equal(g.usage.cost, 0.001227)
      for (const req of g.upstream)
        assert.doesNotMatch(String(req.body), /unsafe-example|__ll_call|escape\.ts|\.\.\/outside|npm test/)
    })
})

test('mismatched live call IDs in history never reach the provider', async (t) => {
  const g = await fixture(t, { live })
  g.replies.push(() =>
    stream('', [
      call('laserlab_read_file', { path: 'a.ts' }),
      call('laserlab_read_file', { path: 'b.ts' }, 1),
    ]),
  )
  const calls = await emitted(await g.post(liveRequest))
  calls[0].function.arguments = calls[1].function.arguments
  const response = await g.post({
    ...liveRequest,
    messages: [...request.messages, { role: 'assistant', tool_calls: calls }],
  })
  assert.equal(response.status, 400)
  assert.equal(g.upstream.length, 1)
  assert.match(g.errors[0].message, /unmatched/)
})

test('no shell, external path, traversal, private assignment, model override or incomplete batch reaches OpenCode', async (t) => {
  for (const [name, args] of [
    ['shell', { command: 'echo ignored' }],
    ['read', { path: '../hidden.txt' }],
    ['edit', { path: resolve(dir, '../other/file.ts'), oldString: '', newString: 'x' }],
    ['write', { path: 'C:\\outside\\someone\\file', content: 'never' }],
    ['write', { path: 'AGENTS.md', content: 'never' }],
    ['write', { path: 'opencode.json', content: '{}' }],
    ['write', { path: 'src/.env', content: 'never' }],
    ['glob', { pattern: '../**' }],
    ['grep', { pattern: 'text', include: '**/../*' }],
    ['subagent', { ...children, prompt: 'Keep this private.' }],
    ['subagent', { ...children, model: 'other/provider' }],
    ['read', { path: 'src/a.ts', command: 'echo ignored' }],
  ] as const)
    await t.test(name + ' ' + JSON.stringify(args), async (t) => {
      const g = await fixture(t)
      for (let i = 0; i < 3; i++) g.replies.push(() => stream('hidden reply', [call(name, args)]))
      const result = await g.post()
      assert.equal(result.status, 400)
      assert.equal(await result.text(), '')
      assert.equal(g.errors.length, 0)
      assert.equal(g.usage.cost, 0.001227)
      for (const req of g.upstream)
        assert.doesNotMatch(
          String(req.body),
          /hidden\.txt|someone|provider\/|Keep this private|ignored|hidden reply/,
        )
    })
})

test('gateway caps total workers including the lead, but allows follow-ups', async (t) => {
  const g = await fixture(t, { total: 2 })
  for (const args of [children, { ...children, sessionID: 'ses_abc' }, children, children, children])
    g.replies.push(() => stream('', [call('subagent', args)]))
  assert.equal((await g.post()).status, 200)
  assert.equal((await g.post()).status, 200)
  assert.equal((await g.post()).status, 400)
  assert.match(g.steps.at(-1)!, /subagent limit/)
  assert.equal(g.errors.length, 0)
  assert.match(String(g.upstream[1].body), /Only follow-ups/)
  assert.equal(g.usage.calls, 5)
  assert.equal(g.usage.hold, 0)
})

test('a private assignment in prior tool calls is refused before replay', async (t) => {
  const g = await fixture(t)
  const denied = await g.post({
    ...request,
    messages: [
      ...request.messages,
      {
        role: 'assistant',
        content: null,
        tool_calls: [call('subagent', { ...children, prompt: 'Do not send this to a model.' })],
      },
    ],
  })
  assert.equal(denied.status, 400)
  assert.equal(g.upstream.length, 0)
  assert.match(g.errors[0].message, /private|sensitive/i)
  assert.doesNotMatch(g.errors[0].message, /Do not send this to a model/)
})

test('a rejected search corrects just its own request while two other workers finish', async (t) => {
  const delivered: string[][] = []
  const g = await fixture(t, {
    live,
    persistent: true,
    parallel: 3,
    total: 2,
    reserve: () => ({ price, max: 49152, hold: 0.280167 }),
    onBatch: (batch) => delivered.push(batch.map((c) => c.name)),
  })
  const release: ((r: Response) => void)[] = []
  for (let i = 0; i < 3; i++) g.replies.push(() => new Promise((resolve) => release.push(resolve)))
  const jobs = [g.post(liveRequest), g.post(liveRequest), g.post(liveRequest)]
  await until(() => release.length === 3)
  const bad = 'private-ignored/{*.ts,*.tsx}'
  g.replies.push(() => stream('', [call('laserlab_glob_files', { pattern: 'src/**/*.ts' })]))
  release[0](
    stream('discard me', [
      call('subagent', children),
      call('laserlab_run_shell', { command: 'echo do-not-run' }, 1),
      call('laserlab_glob_files', { pattern: bad }, 2),
    ]),
  )
  await until(() => (g.upstream.length === 4 && g.usage.hold === 0.560334) || g.errors.length > 0)
  const pending = g.usage.hold
  release[1](stream('Worker A finished'))
  release[2](stream('Worker B finished'))
  const replies = await Promise.allSettled(jobs)
  assert.equal(g.errors.length, 0, g.errors[0]?.message)
  assert.equal(g.upstream.length, 4)
  assert.equal(pending, 0.560334)
  assert(replies.every((r) => r.status === 'fulfilled' && r.value.status === 200))
  assert.deepEqual(delivered, [['laserlab_glob_files']])
  const retried = String(g.upstream[3].body)
  assert.doesNotMatch(retried, /private-ignored|do-not-run|discard me/)
  assert.match(retried, /project-relative/)
  assert(g.steps.some((s) => s.includes('Correcting')))
  assert.equal(g.usage.hold, 0)
  assert.equal(g.usage.cost, 0.001636)
  // An unissued subagent call did not take the last slot.
  g.replies.push(() => stream('', [call('subagent', children)]))
  assert.equal((await g.post(liveRequest)).status, 200)
  assert.equal(g.usage.calls, 5)
  assert.deepEqual(store.readChat(g.chat.id)?.turns[0].usage, g.usage)
})

test('a draft grep can correct its filter without resending a rejected batch', async (t) => {
  const g = await fixture(t)
  g.replies.push(
    () => stream('', [call('grep', { pattern: 'entry', include: '/not-here/*.ts' })]),
    () => stream('', [call('grep', { pattern: 'entry', include: '**/*.ts' })]),
  )
  const result = await emitted(await g.post())
  assert.equal(result.length, 1)
  assert.deepEqual(JSON.parse(result[0].function.arguments), { pattern: 'entry', include: '**/*.ts' })
  assert.doesNotMatch(String(g.upstream[1].body), /not-here/)
  assert.match(JSON.parse(String(g.upstream[1].body)).messages.at(-1).content, /project-relative/)
  assert.equal(g.usage.hold, 0)
})

test('correction respects Stop, project permissions and the remaining budget', async (t) => {
  for (const scenario of ['stop', 'grants', 'budget'])
    await t.test(scenario, async (t) => {
      const g = await fixture(t, {
        reserve: () => {
          if (scenario === 'budget' && g.usage.calls) throw new ModelError('Insufficient budget.')
          return { price, max: 24576, hold: 0.3 }
        },
        onStep(label) {
          if (label !== 'Correcting tool request') return
          if (scenario === 'stop') g.controller.abort()
          if (scenario === 'grants') g.chat.turns[0].planMode = true
        },
      })
      g.replies.push(() => stream('', [call('glob', { pattern: '../*' })]))
      await Promise.allSettled([g.post()])
      assert.equal(g.upstream.length, 1)
      assert.equal(g.usage.hold, 0)
      assert.equal(g.usage.cost, 0.000409)
      if (scenario === 'stop') assert.equal(g.errors.length, 0)
      else assert.match(g.errors[0].message, scenario === 'grants' ? /permissions/ : /budget/)
    })
})

test('parallel requests queue and settle their own holds in completion order', async (t) => {
  const initial = store.spending()
  const settings = { ...store.settings(), budget: initial.spent + initial.reserved + 1, perRun: 1 }
  const budgets: number[] = []
  let current: { hold: number; cost: number }
  const g = await fixture(t, {
    reserve: () => {
      const { spent, reserved } = store.spending()
      const budget = availableBudget(settings, spent, reserved, settings, current.cost, current.hold)
      assert(Math.abs(spent - initial.spent - current.cost) < 1e-8)
      assert(Math.abs(reserved - initial.reserved - current.hold) < 1e-8)
      budgets.push(Math.round(budget * 1e6))
      return { price, max: 24576, hold: 0.3 }
    },
  })
  current = g.usage
  const release: ((r: Response) => void)[] = []
  for (let i = 0; i < 3; i++) g.replies.push(() => new Promise((resolve) => release.push(resolve)))
  const jobs = [g.post(), g.post(), g.post()]
  await until(() => release.length === 2)
  assert.equal(g.usage.calls, 2)
  assert.equal(g.usage.hold, 0.6)
  release[1](stream())
  await until(() => release.length === 3)
  assert.equal(g.usage.calls, 3)
  assert.equal(g.usage.hold, 0.6)
  assert.equal(g.usage.cost, 0.000409)
  assert.deepEqual(budgets, [1_000_000, 700_000, 699_591])
  release[2](stream())
  release[0](stream())
  for (const r of await Promise.all(jobs)) {
    assert.equal(r.status, 200)
    assert.match(await r.text(), /"finish_reason":"stop"/)
  }
  assert.equal(g.usage.hold, 0)
  assert.equal(g.usage.cost, 0.001227)
  assert.deepEqual(store.readChat(g.chat.id)?.turns[0].usage, g.usage)
})

test('stop revokes the gateway and interrupts in-flight and queued work without losing unknown holds', async (t) => {
  const g = await fixture(t, { parallel: 1 })
  g.replies.push(() => new Promise(() => {}))
  const jobs = Promise.allSettled([g.post(), g.post()])
  await until(() => g.upstream.length === 1)
  g.controller.abort()
  await g.close()
  await jobs
  assert.equal(g.upstream[0].signal?.aborted, true)
  assert.equal(g.usage.calls, 1)
  assert.equal(g.usage.hold, 0.3)
  assert.equal(g.errors.length, 0)
  await assert.rejects(g.post())
})

test('relinking the saved project prevents both provider dispatch and in-flight tool delivery', async (t) => {
  for (const mode of ['draft', 'live']) {
    const options = mode === 'live' ? { live } : {}
    const payload = mode === 'live' ? liveRequest : request
    await t.test(mode + ' before dispatch', async (t) => {
      const g = await fixture(t, options)
      store.saveProject({ ...g.project, target: resolve(store.data, 'another') })
      assert.equal((await g.post(payload)).status, 400)
      assert.equal(g.upstream.length, 0)
      assert.equal(g.usage.calls, 0)
      assert.equal(g.usage.hold, 0)
      assert.match(g.errors[0].message, /project changed/i)
    })
    await t.test(mode + ' during inference', async (t) => {
      let batches = 0
      const g = await fixture(t, {
        ...options,
        onBatch: () => {
          batches++
        },
      })
      g.replies.push(() => {
        store.saveProject({ ...g.project, target: resolve(store.data, 'another') })
        return stream('', [call(mode === 'live' ? 'laserlab_read_file' : 'read', { path: 'a.ts' })])
      })
      const reply = await g.post(payload)
      assert.equal(reply.status, 400)
      assert.equal(await reply.text(), '')
      assert.equal(batches, 0)
      assert.equal(g.usage.cost, 0.000409)
      assert.equal(g.usage.hold, 0)
      assert.match(g.errors[0].message, /project changed/i)
    })
  }
})

test('budget denial, private user text, key rotation and stale chats stop before network dispatch', async (t) => {
  for (const scenario of ['budget', 'private', 'secret', 'rotation', 'stale'])
    await t.test(scenario, async (t) => {
      const g = await fixture(
        t,
        scenario === 'budget'
          ? {
              reserve: () => {
                throw new ModelError('Insufficient budget.')
              },
            }
          : {},
      )
      const prompt =
        scenario === 'private' ? 'Keep this offline.' : scenario === 'secret' ? key : 'Read src/a.ts.'
      if (scenario === 'rotation') process.env.FORTYTWO_API_KEY = 'synthetic-runner-check'
      if (scenario === 'stale') store.deleteChat(g.chat.id)
      const res = await g.post({ ...request, messages: [{ role: 'user', content: prompt }] })
      assert.equal(res.status, 400)
      assert.equal(g.upstream.length, 0)
      assert.equal(g.errors.length, 1)
      assert(!g.errors[0].message.includes(key))
      assert.equal(g.usage.calls, 0)
      assert.equal(g.usage.hold, 0)
    })
})

function interrupted(kind: 'error' | 'disconnect' | 'done' = 'error') {
  const delta = {
    content: 'partial text',
    tool_calls: [call('laserlab_run_shell', { command: 'do-not-run' })],
  }
  const partial = 'data: ' + JSON.stringify({ model, choices: [{ delta }] }) + '\n\n'
  const end =
    kind === 'error'
      ? 'data: {"error":{"message":"hidden error"}}\n\n'
      : kind === 'done'
        ? 'data: [DONE]\n\n'
        : ''
  return new Response(partial + end, { headers: { 'content-type': 'text/event-stream' } })
}

test('Persistent retries an interrupted request once with a fresh reservation and no partial tool delivery', async (t) => {
  const batches: { name: string; args: string }[][] = []
  let checks = 0
  const g = await fixture(t, {
    persistent: true,
    live,
    reserve: () => ({ price, max: ++checks === 1 ? 24576 : 12000, hold: checks === 1 ? 0.3 : 0.2 }),
    onBatch: (calls) => batches.push(calls),
  })
  g.replies.push(
    () => interrupted(),
    () => {
      assert.equal(store.readChat(g.chat.id)?.turns[0].usage.hold, 0.5)
      assert.deepEqual(batches, [])
      return stream('', [call('laserlab_read_file', { path: 'safe.ts' })])
    },
  )
  const calls = await emitted(await g.post(liveRequest))
  assert.deepEqual(
    calls.map((c) => c.function.name),
    ['laserlab_read_file'],
  )
  assert.deepEqual(batches, [[{ name: 'laserlab_read_file', args: '{"path":"safe.ts"}' }]])
  const [original, retry] = g.upstream.map((r) => JSON.parse(String(r.body)))
  assert.deepEqual(retry, { ...original, max_tokens: 12000 })
  assert.equal(checks, 2)
  assert.equal(g.usage.calls, 2)
  assert.equal(g.usage.hold, 0.3)
  assert.equal(g.usage.cost, 0.000409)
  assert.deepEqual(store.readChat(g.chat.id)?.turns[0].usage, g.usage)
  assert.equal(g.errors.length, 0)
  assert.match(g.steps.join(' '), /interrupted.*\$0\.300000 remains reserved.*Retry of request 1/)
  assert.doesNotMatch(g.steps.join(' '), /do-not-run|partial text|hidden error/)

  // Another worker in this turn cannot start a second recovery.
  g.replies.push(() => interrupted())
  assert.equal((await g.post(liveRequest)).status, 400)
  assert.equal(g.upstream.length, 3)
  assert.equal(g.usage.hold, 0.5)
  assert.equal(batches.length, 1)
  assert.match(g.errors[0].message, /stopped mid-stream/)
})

test('Persistent disconnect recovery ends after one attempt and retains both unknown holds', async (t) => {
  const g = await fixture(t, { persistent: true })
  g.replies.push(
    () => interrupted('disconnect'),
    () => interrupted(),
  )
  assert.equal((await g.post()).status, 400)
  assert.equal(g.upstream.length, 2)
  assert.equal(g.usage.hold, 0.6)
  assert.equal(g.usage.cost, 0)
  assert.deepEqual(store.readChat(g.chat.id)?.turns[0].usage, g.usage)
  assert.match(g.errors[0].message, /stopped mid-stream/)
})

test('a mid-stream socket disconnect after usage keeps both receipts and issues no duplicate tools', async (t) => {
  const batches: { name: string; args: string }[][] = []
  const g = await fixture(t, { persistent: true, onBatch: (calls) => batches.push(calls) })
  const read = call('read', { path: 'a.ts' })
  const partial = (await stream('', [read]).text()).split('data: [DONE]')[0]
  g.replies.push(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(partial))
          },
          pull(controller) {
            const cause = Object.assign(new Error('hidden error'), { code: 'UND_ERR_SOCKET' })
            controller.error(new TypeError('terminated', { cause }))
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    () => stream('', [read]),
  )
  assert.equal((await g.post()).status, 200)
  assert.equal(g.usage.calls, 2)
  assert.equal(g.usage.hold, 0)
  assert.equal(g.usage.cost, 0.000818)
  assert.equal(batches.length, 1)
  assert.match(g.steps.join(' '), /interrupted.*Usage recorded.*Retry of request 1/)
})

test('Stop during the Persistent retry delay cancels recovery without a second charge', async (t) => {
  const g = await fixture(t, { persistent: true })
  g.replies.push(() => interrupted())
  const pending = g.post()
  await until(() => g.steps.some((step) => step.includes('interrupted')))
  g.controller.abort()
  await Promise.allSettled([pending, g.close()])
  assert.equal(g.upstream.length, 1)
  assert.equal(g.usage.hold, 0.3)
  assert.equal(g.errors.length, 0)
})

test('Persistent recovery rechecks budget, project, chat, privacy and permissions before sending', async (t) => {
  for (const [scenario, reason] of [
    ['budget', /budget/],
    ['project', /project changed/],
    ['chat', /conversation changed/],
    ['privacy', /Private instructions/],
    ['grants', /permissions changed/],
    ['key', /connection changed/],
  ] as const)
    await t.test(scenario, async (t) => {
      const g = await fixture(t, {
        persistent: true,
        reserve: () => {
          if (scenario === 'budget' && g.usage.hold >= 0.3) throw new ModelError('Insufficient budget.')
          return { price, max: 24576, hold: 0.3 }
        },
      })
      g.replies.push(() => {
        if (scenario === 'project')
          store.saveProject({ ...g.project, target: resolve(store.data, 'relinked') })
        if (scenario === 'chat') store.deleteChat(g.chat.id)
        if (scenario === 'privacy') g.chat.turns[0].prompt = 'Keep this offline.'
        if (scenario === 'grants') g.chat.turns[0].planMode = true
        if (scenario === 'key') process.env.FORTYTWO_API_KEY = 'synthetic-rotation'
        return interrupted()
      })
      assert.equal((await g.post()).status, 400)
      assert.equal(g.upstream.length, 1)
      assert.equal(g.usage.calls, 1)
      assert.equal(g.usage.hold, 0.3)
      assert.match(g.errors[0].message, reason)
    })
})

test('ordinary jobs never retry an interrupted stream', async (t) => {
  const g = await fixture(t)
  g.replies.push(() => interrupted())
  assert.equal((await g.post()).status, 400)
  assert.equal(g.upstream.length, 1)
  assert.equal(g.usage.hold, 0.3)
  assert.match(g.errors[0].message, /stopped mid-stream/)
})

test('HTTP rejection releases its hold, uncertain calls stay reserved and blocked replies are still billed', async (t) => {
  for (const [name, reply, hold, cost] of [
    ['rejected', () => new Response('hidden error', { status: 429 }), 0, 0],
    ['uncertain', () => new Response('hidden error', { status: 504 }), 0.3, 0],
    ['missing receipt at DONE', () => interrupted('done'), 0.3, 0],
    ['malformed', () => stream('hidden error', [], { ...tokens, completion_tokens: 24577 }), 0.3, 0],
    ['private', () => stream(key), 0, 0.000409],
    ['length', () => stream('clipped', [call('read', { path: 'x' })], tokens, 'length'), 0, 0.000409],
  ] as const)
    await t.test(name, async (t) => {
      const g = await fixture(t, { persistent: true })
      g.replies.push(reply)
      const r = await g.post()
      assert.equal(r.status, 400)
      assert.equal(g.upstream.length, 1)
      assert.equal(await r.text(), '')
      assert.equal(g.usage.hold, hold)
      assert.equal(g.usage.cost, cost)
      assert.deepEqual(store.readChat(g.chat.id)?.turns[0].usage, g.usage)
      assert.doesNotMatch(g.errors[0].message, /hidden error|test-only|clipped/)
    })
})
