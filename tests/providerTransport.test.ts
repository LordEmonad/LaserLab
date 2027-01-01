import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test, { type TestContext } from 'node:test'
import { ModelError, readStream, type Counts } from '../server/modelStream'
import { providerTransport } from '../server/providerTransport'

type Config = Parameters<typeof providerTransport>[0]
const key = 'synthetic-provider-key'
const openai: Config = { kind: 'openai', model: 'gpt-4.1-mini', key }
const claude: Config = { kind: 'anthropic', model: 'claude-haiku-4-5', key }
const ollama: Config = { kind: 'ollama', model: 'llama3' }
const studio: Config = { kind: 'lmstudio', model: 'local/assistant' }
const alias = (c: Config) => c.kind + '/' + (c.key ? c.model : 'local')
const parameters = {
  type: 'object',
  properties: { action: { type: 'string' } },
  required: ['action'],
  additionalProperties: false,
}
const tools = [
  { type: 'function', function: { name: 'open_workspace_tool', description: 'Open a tool.', parameters } },
]
const response_format = {
  type: 'json_schema',
  json_schema: { name: 'result', schema: parameters, strict: true },
}
const messages = [
  { role: 'system', content: 'Reply briefly.' },
  {
    role: 'user',
    content: [
      { type: 'text', text: 'Describe the image.' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
    ],
  },
]
const turn = (c: Config, signal = new AbortController().signal, options: object = {}) =>
  providerTransport(c, signal, {
    headers: {
      Authorization: 'Bearer unused-source-secret',
      'X-Api-Key': 'unused-source-secret',
      Cookie: 'unused-source-secret',
    },
    body: JSON.stringify({
      model: alias(c),
      messages:
        c.kind === 'ollama' || c.kind === 'lmstudio' ? [{ role: 'user', content: 'Say hello' }] : messages,
      stream: true,
      max_tokens: 4096,
      reasoning_effort: 'high',
      store: true,
      ...options,
    }),
  })
const type = { 'Content-Type': 'text/event-stream; charset=utf-8' }
const frame = (payload: unknown) => 'data: ' + JSON.stringify(payload) + '\r\n\r\n'
const done = 'data: [DONE]\n\n'
const choice = (delta: unknown, finish_reason: string | null = null, model?: string) =>
  frame({ model, choices: [{ index: 0, delta, finish_reason }] })
const usage = frame({
  choices: [],
  usage: { prompt_tokens: 75, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 8 } },
})
const stream = (s: string) => new Response(s, { headers: type })
const parse = async (c: Config, r: Response, signal = new AbortController().signal) => {
  const counts: Counts[] = []
  let shown = ''
  const result = await readStream(
    r,
    alias(c),
    (u) => counts.push(u),
    signal,
    () => {},
    {
      text: (s) => {
        shown += s
      },
      cite: () => assert.fail(),
    },
  )
  assert.equal(result.content, shown)
  assert.equal(counts.length, 1)
  return { result, counts: counts[0] }
}

function intercept(t: TestContext, reply: () => Response | Promise<Response>) {
  const calls: { url: string; headers: Headers; body: Record<string, unknown> }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert(!JSON.stringify(init).includes('unused-source-secret'))
    calls.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) })
    return reply()
  })
  return calls
}

test('OpenAI preserves the alias, schema, tools, vision, streaming and accounting', async (t) => {
  const source =
    choice({ content: 'First ', reasoning_content: 'private-chain' }, null, 'gpt-4.1-mini-2025-04-14') +
    choice({ content: '🚢' }, 'stop') +
    usage +
    done
  const bytes = new TextEncoder().encode(source)
  const calls = intercept(
    t,
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3))
            controller.close()
          },
        }),
        { headers: type },
      ),
  )
  const response = await turn(openai, undefined, {
    tools,
    parallel_tool_calls: true,
    tool_choice: 'auto',
    response_format,
  })
  const { url, headers, body } = calls[0]
  assert.equal(url, 'https://api.openai.com/v1/chat/completions')
  assert.equal(headers.get('authorization'), 'Bearer ' + key)
  assert(!headers.has('x-api-key'))
  assert.deepEqual(body, {
    model: openai.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    max_completion_tokens: 4096,
    store: false,
    tools,
    parallel_tool_calls: true,
    tool_choice: 'auto',
    response_format,
  })
  const raw = response.clone().text()
  const { result, counts } = await parse(openai, response)
  assert.doesNotMatch(await raw, /private-chain|reasoning/)
  assert.equal(result.content, 'First 🚢')
  assert.equal(result.finish, 'stop')
  assert.deepEqual(counts, {
    prompt_tokens: 75,
    completion_tokens: 10,
    prompt_tokens_details: { cached_tokens: 8 },
  })
})

test('Ollama and LM Studio use only their loopback endpoints and discard local thinking across frames', async (t) => {
  const calls = intercept(t, () =>
    stream(
      choice({ content: '<thi', reasoning: 'not-shown' }) +
        choice({ content: 'nk>secret</th' }) +
        choice({ content: 'ink>Ready ', reasoning_details: ['hidden'] }) +
        choice({ content: 'to go.' }, 'stop') +
        done,
    ),
  )
  for (const c of [ollama, studio]) {
    const response = await turn(c)
    const raw = response.clone().text()
    const { counts, result } = await parse(c, response)
    assert.equal(result.content, 'Ready to go.')
    assert.equal(counts.prompt_tokens, 0)
    assert.doesNotMatch(await raw, /secret|think|hidden|not-shown/)
  }
  assert.deepEqual(
    calls.map((c) => c.url),
    ['http://127.0.0.1:11434/v1/chat/completions', 'http://127.0.0.1:1234/v1/chat/completions'],
  )
  for (const c of calls) {
    assert(!c.headers.has('authorization') && !c.headers.has('x-api-key'))
    assert.equal(c.body.max_tokens, 4096)
    assert(!('reasoning_effort' in c.body))
  }
})

test('local image data is blocked at dispatch except for a confirmed Ollama model', async (t) => {
  const calls = intercept(t, () => stream(choice({ content: 'ready' }, 'stop') + done))
  for (const config of [ollama, studio, { ...studio, vision: true as const }])
    await assert.rejects(turn(config, undefined, { messages }), /Image input is unavailable/)
  assert.equal(calls.length, 0)
  const response = await turn({ ...ollama, vision: true }, undefined, { messages })
  await response.text()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body.messages, messages)
})

test('local tool requests preserve split arguments and synthesize a missing call ID only for local models', async (t) => {
  const call = (name: string, args: string) => ({
    tool_calls: [{ index: 0, function: { name, arguments: args } }],
  })
  intercept(t, () =>
    stream(
      choice(call('open_workspace_tool', '{"action":'), null, 'llama3:latest') +
        choice(call('', '"library"}'), 'stop') +
        done,
    ),
  )
  const { result } = await parse(ollama, await turn(ollama, undefined, { tools }))
  assert.equal(result.finish, 'tool_calls')
  assert.equal(result.name, 'open_workspace_tool')
  assert.match(result.id, /^call_/)
  assert.equal(result.args, '{"action":"library"}')
})

const begin = frame({
  type: 'message_start',
  message: {
    model: 'claude-haiku-4-5-20251001',
    usage: {
      input_tokens: 100,
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 6,
      output_tokens: 1,
    },
  },
})
const block = (index: number, content_block: unknown) =>
  frame({ type: 'content_block_start', index, content_block })
const delta = (index: number, delta: unknown) => frame({ type: 'content_block_delta', index, delta })
const end = (index: number) => frame({ type: 'content_block_stop', index })
const final = (reason: string) =>
  frame({ type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 25 } }) +
  frame({ type: 'message_stop' })

test('Claude transforms tool history, inline images and one streamed function call without reasoning exposure', async (t) => {
  const source =
    'event: ping\ndata: {"type":"ping"}\n\n' +
    begin +
    block(0, { type: 'thinking', thinking: 'hidden' }) +
    delta(0, { type: 'thinking_delta', thinking: 'hidden' }) +
    delta(0, { type: 'signature_delta', signature: 'hidden' }) +
    end(0) +
    block(1, { type: 'text', text: '' }) +
    delta(1, { type: 'text_delta', text: 'Here.' }) +
    end(1) +
    block(2, { type: 'tool_use', id: 'toolu_new', name: 'open_workspace_tool', input: {} }) +
    delta(2, { type: 'input_json_delta', partial_json: '{"action":' }) +
    delta(2, { type: 'input_json_delta', partial_json: '"settings"}' }) +
    end(2) +
    final('tool_use')
  const calls = intercept(t, () => stream(source))
  const response = await turn(claude, undefined, {
    tools,
    tool_choice: 'required',
    messages: [
      ...messages,
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            type: 'function',
            id: 'toolu_old',
            function: { name: 'open_workspace_tool', arguments: '{"action":"tools"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'toolu_old', content: 'Available tools' },
    ],
  })
  const raw = response.clone().text()
  const { result, counts } = await parse(claude, response)
  assert.deepEqual(result, {
    content: 'Here.',
    finish: 'tool_calls',
    id: 'toolu_new',
    name: 'open_workspace_tool',
    args: '{"action":"settings"}',
    calls: [{ index: 0, id: 'toolu_new', name: 'open_workspace_tool', args: '{"action":"settings"}' }],
  })
  assert.deepEqual(counts, {
    prompt_tokens: 111,
    completion_tokens: 25,
    prompt_tokens_details: { cached_tokens: 6 },
  })
  assert.doesNotMatch(await raw, /hidden|signature|thinking/)
  const { url, headers, body } = calls[0]
  assert.equal(url, 'https://api.anthropic.com/v1/messages')
  assert.equal(headers.get('x-api-key'), key)
  assert.equal(headers.get('anthropic-version'), '2023-06-01')
  assert(!headers.has('authorization'))
  assert.equal(body.system, 'Reply briefly.')
  assert.deepEqual(body.tool_choice, { type: 'any' })
  assert.deepEqual(body.tools, [
    { name: 'open_workspace_tool', description: 'Open a tool.', input_schema: parameters },
  ])
  assert.deepEqual(body.messages, [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Describe the image.' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
      ],
    },
    {
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'toolu_old', name: 'open_workspace_tool', input: { action: 'tools' } },
      ],
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_old', content: 'Available tools' }],
    },
  ])
})

test('Claude recognizes output limits and structured responses, disabling tools when requested', async (t) => {
  const calls = intercept(t, () =>
    stream(
      begin +
        block(0, { type: 'text', text: '' }) +
        delta(0, { type: 'text_delta', text: '{' }) +
        end(0) +
        final('max_tokens'),
    ),
  )
  const { result } = await parse(
    claude,
    await turn(claude, undefined, { tools, tool_choice: 'none', response_format, max_tokens: 999999 }),
  )
  assert.equal(result.finish, 'length')
  assert.deepEqual(calls[0].body.output_config, { format: { type: 'json_schema', schema: parameters } })
  assert.equal(calls[0].body.max_tokens, 64000)
  assert(!('tools' in calls[0].body))
})

test('unsupported tools, online images, cloud model names and missing credentials fail before any fetch', async (t) => {
  const calls = intercept(t, () => stream(done))
  for (const config of [ollama, studio, openai, claude]) {
    await assert.rejects(
      turn(config, undefined, { tools: [{ type: 'fortytwo:web_search', parameters: { max_uses: 4 } }] }),
      ModelError,
    )
    await assert.rejects(
      turn(config, undefined, { tools: [{ type: 'untrusted', function: { name: 'x' } }] }),
      ModelError,
    )
    await assert.rejects(
      turn(config, undefined, {
        messages: [
          {
            role: 'user',
            content: [{ type: 'image_url', image_url: { url: 'https://example.invalid/remote.png' } }],
          },
        ],
      }),
      ModelError,
    )
  }
  for (const c of [
    { ...openai, key: undefined },
    { ...claude, key: 'x\nbad' },
    { ...ollama, model: 'other:cloud' },
    { ...studio, model: '../../x' },
    { ...openai, model: 'gpt-4.1-mini-unapproved' },
  ])
    await assert.rejects(turn(c), ModelError)
  await assert.rejects(turn(openai, undefined, { messages: [{ role: 'user', content: key }] }), ModelError)
  assert.equal(calls.length, 0)
})

test('reject redirects, discard HTTP bodies and headers, and never relay an external diagnostic', async (t) => {
  let mode = 0
  const calls = intercept(t, () => {
    if (mode === 0)
      return new Response('private diagnostic', {
        status: 307,
        headers: { Location: 'https://example.invalid/' },
      })
    if (mode === 1)
      return new Response('private diagnostic', {
        status: 429,
        headers: { 'X-Private': 'private diagnostic' },
      })
    throw Error('private diagnostic')
  })
  await assert.rejects(turn(openai), ModelError)
  mode++
  const response = await turn(claude)
  assert.equal(response.status, 429)
  assert.equal(await response.text(), '')
  assert(!response.headers.has('X-Private'))
  mode++
  await assert.rejects(turn(ollama), safeError)
  assert.equal(calls.length, 3)
})
function safeError(error: unknown) {
  return error instanceof ModelError && !/private|diagnostic|secret/i.test(error.message)
}

test('mismatched models, malformed SSE, unexpected tools, duplicate usage and incomplete paid streams cannot complete', async (t) => {
  let packet = ''
  intercept(t, () => stream(packet))
  const stop = choice({ content: 'Hello' }, 'stop')
  for (const value of [
    choice({ content: 'x' }, 'stop', 'gpt-4.1') + usage + done,
    frame({ error: { message: 'private diagnostic' } }) + done,
    'data: private diagnostic\n\n',
    stop + usage + usage + done,
    stop + usage,
    stop + done,
    usage + done,
    choice(
      { tool_calls: [{ type: 'function', id: 'id', function: { name: 'unexpected', arguments: '{}' } }] },
      'tool_calls',
    ) +
      usage +
      done,
    choice({ tool_calls: [{ index: 0 }, { index: 1 }] }, 'tool_calls') + usage + done,
    stop +
      frame({
        usage: { prompt_tokens: 3, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 4 } },
      }) +
      done,
  ]) {
    packet = value
    await assert.rejects(parse(openai, await turn(openai, undefined, { tools })), safeError)
  }
  packet = begin + frame({ type: 'error', error: { message: 'private diagnostic' } })
  await assert.rejects(parse(claude, await turn(claude)), safeError)
  packet = begin + frame({ type: 'message_stop' })
  await assert.rejects(parse(claude, await turn(claude)), safeError)
  packet = stop
  await assert.rejects(parse(studio, await turn(studio)), safeError)
})

test('cancellation before headers rejects immediately and cancels a response that arrives late', async (t) => {
  let resolve!: (r: Response) => void
  const pending = new Promise<Response>((ok) => {
    resolve = ok
  })
  const calls = intercept(t, () => pending)
  const controller = new AbortController()
  const request = turn(claude, controller.signal)
  controller.abort()
  await assert.rejects(request, { name: 'AbortError' })
  let disposed = false
  resolve(
    new Response(
      new ReadableStream({
        cancel() {
          disposed = true
        },
      }),
      { headers: type },
    ),
  )
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert(disposed)
  await assert.rejects(turn(studio, controller.signal), { name: 'AbortError' })
  assert.equal(calls.length, 1)
})

test('a pending stream read is interrupted even if the server never acknowledges abort', async (t) => {
  let disposed = 0
  intercept(
    t,
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(': ping\n\ndata: {"choices":['))
          },
          cancel() {
            disposed++
          },
        }),
        { headers: type },
      ),
  )
  const controller = new AbortController()
  const response = await turn(ollama, controller.signal)
  const pending = parse(ollama, response, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(disposed, 1)
  const another = await turn(ollama)
  await another.body!.cancel()
  assert.equal(disposed, 2)
})

test('a real loopback fixture delivers content before completion and strips inherited provider credentials', async (t) => {
  let release!: () => void
  const gate = new Promise<void>((ok) => {
    release = ok
  })
  const server = createServer(async (req, res) => {
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    let body = ''
    for await (const chunk of req) body += chunk
    assert.equal(JSON.parse(body).model, studio.model)
    res.writeHead(200, type)
    res.write(choice({ content: 'First' }))
    await gate
    res.end(choice({ content: ' second.' }, 'stop') + usage + done)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  t.after(() => {
    release()
    server.closeAllConnections()
    server.close()
  })
  const real = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:1234/v1/chat/completions')
    return real('http://127.0.0.1:' + addr.port + '/v1/chat/completions', init)
  })
  const signal = AbortSignal.timeout(6000)
  let shown = ''
  const answer = await readStream(
    await turn(studio, signal),
    alias(studio),
    () => {},
    signal,
    () => {},
    {
      text(part) {
        shown += part
        if (shown === 'First') release()
      },
      cite: () => assert.fail(),
    },
  )
  assert.equal(answer.content, 'First second.')
})

test('transport times out stalled headers and blocked reads, releasing a pending upstream reader', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let opened = false
  let cancelled = 0
  intercept(t, () => {
    if (!opened) return new Promise<Response>(() => {})
    return new Response(
      new ReadableStream({
        cancel() {
          cancelled++
        },
      }),
      { headers: type },
    )
  })
  const request = turn(openai)
  t.mock.timers.tick(120001)
  await assert.rejects(request, /Provider timed out/)
  opened = true
  const response = await turn(studio)
  const incomplete = parse(studio, response)
  t.mock.timers.tick(120001)
  await assert.rejects(incomplete, /Provider timed out/)
  assert.equal(cancelled, 1)
})

test('a Sonnet turn passes standard text and cumulative output counts without exposing earlier thinking', async (t) => {
  const config: Config = { ...claude, model: 'claude-sonnet-4-6' }
  const s =
    frame({
      type: 'message_start',
      message: { model: config.model, usage: { input_tokens: 5, output_tokens: 0 } },
    }) +
    block(0, { type: 'text', text: '' }) +
    delta(0, { type: 'text_delta', text: 'Welcome' }) +
    end(0) +
    frame({ type: 'message_delta', delta: { stop_reason: null }, usage: { output_tokens: 3 } }) +
    final('end_turn')
  intercept(t, () => stream(s))
  const { result, counts } = await parse(config, await turn(config))
  assert.equal(result.finish, 'stop')
  assert.equal(result.content, 'Welcome')
  assert.equal(counts.completion_tokens, 25)
  assert.equal(counts.prompt_tokens, 5)
})

test('several tool calls in one step are preserved in index order for OpenAI-compatible and Claude streams', async (t) => {
  const twoCalls =
    choice({
      tool_calls: [
        { index: 0, id: 'call_a', function: { name: 'open_workspace_tool', arguments: '{"action":' } },
      ],
    }) +
    choice({
      tool_calls: [
        {
          index: 1,
          id: 'call_b',
          function: { name: 'open_workspace_tool', arguments: '{"action":"tools"}' },
        },
      ],
    }) +
    choice({ tool_calls: [{ index: 0, function: { arguments: '"library"}' } }] }, 'tool_calls') +
    usage +
    done
  intercept(t, () => stream(twoCalls))
  const { result } = await parse(openai, await turn(openai, undefined, { tools, parallel_tool_calls: true }))
  assert.equal(result.finish, 'tool_calls')
  assert.deepEqual(result.calls, [
    { index: 0, id: 'call_a', name: 'open_workspace_tool', args: '{"action":"library"}' },
    { index: 1, id: 'call_b', name: 'open_workspace_tool', args: '{"action":"tools"}' },
  ])
  assert.equal(result.id, 'call_a')
  assert.equal(result.args, '{"action":"library"}')

  const claudeTwo =
    begin +
    block(0, { type: 'tool_use', id: 'toolu_a', name: 'open_workspace_tool', input: {} }) +
    delta(0, { type: 'input_json_delta', partial_json: '{"action":"one"}' }) +
    end(0) +
    block(1, { type: 'tool_use', id: 'toolu_b', name: 'open_workspace_tool', input: {} }) +
    delta(1, { type: 'input_json_delta', partial_json: '{"action":"two"}' }) +
    end(1) +
    final('tool_use')
  intercept(t, () => stream(claudeTwo))
  const claudeResult = await parse(claude, await turn(claude, undefined, { tools }))
  assert.equal(claudeResult.result.finish, 'tool_calls')
  assert.deepEqual(claudeResult.result.calls, [
    { index: 0, id: 'toolu_a', name: 'open_workspace_tool', args: '{"action":"one"}' },
    { index: 1, id: 'toolu_b', name: 'open_workspace_tool', args: '{"action":"two"}' },
  ])
})

test('a tool step finished with stop is normalized to tool_calls', async (t) => {
  intercept(t, () =>
    stream(
      choice(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_x',
              function: { name: 'open_workspace_tool', arguments: '{"action":"tools"}' },
            },
          ],
        },
        'stop',
      ) +
        usage +
        done,
    ),
  )
  const { result } = await parse(openai, await turn(openai, undefined, { tools }))
  assert.equal(result.finish, 'tool_calls')
  assert.deepEqual(result.calls, [
    { index: 0, id: 'call_x', name: 'open_workspace_tool', args: '{"action":"tools"}' },
  ])
})
