import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ModelError } from './modelStream'

const endpoints = {
  ollama: 'http://127.0.0.1:11434/v1/chat/completions',
  lmstudio: 'http://127.0.0.1:1234/v1/chat/completions',
  openai: 'https://api.openai.com/v1/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
} as const
type Config = { kind: keyof typeof endpoints; model: string; key?: string; vision?: true }
const local = (c: Config) => c.kind === 'ollama' || c.kind === 'lmstudio'
const modelName = z.string().min(1).max(256)
const functionName = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const jsonObject = z.record(z.string(), z.unknown())
const imageData = /^data:(image\/(?:png|webp|jpeg|gif));base64,([A-Za-z0-9+/]+={0,2})$/
const message = z.discriminatedUnion('role', [
  z.object({ role: z.literal('system'), content: z.string() }),
  z.object({
    role: z.literal('user'),
    content: z.union([
      z.string(),
      z.array(
        z.discriminatedUnion('type', [
          z.object({ type: z.literal('text'), text: z.string() }),
          z.object({
            type: z.literal('image_url'),
            image_url: z.object({ url: z.string().regex(imageData) }),
          }),
        ]),
      ),
    ]),
  }),
  z.object({
    role: z.literal('assistant'),
    content: z.string().nullish(),
    tool_calls: z
      .array(
        z.object({
          type: z.literal('function'),
          id: z.string().min(1),
          function: z.object({ name: functionName, arguments: z.string() }),
        }),
      )
      .max(64)
      .optional(),
  }),
  z.object({ role: z.literal('tool'), tool_call_id: z.string().min(1), content: z.string() }),
])
// Construct a fresh request from the fields LaserLab owns. No provider
// extensions, hosted tools, remote image fetches or inbound request headers.
const request = z.object({
  model: modelName,
  messages: z.array(message).min(1),
  max_tokens: z.number().int().positive(),
  tools: z
    .array(
      z.object({
        type: z.literal('function'),
        function: z.object({
          name: functionName,
          description: z.string().optional(),
          parameters: jsonObject,
        }),
      }),
    )
    .optional(),
  tool_choice: z.enum(['none', 'auto', 'required']).optional(),
  parallel_tool_calls: z.boolean().optional(),
  web_search_options: z.never().optional(),
  response_format: z
    .object({
      type: z.literal('json_schema'),
      json_schema: z.object({ name: functionName, schema: jsonObject, strict: z.boolean().optional() }),
    })
    .optional(),
})
type Input = z.infer<typeof request>

function claudeMessage(m: Exclude<z.infer<typeof message>, { role: 'system' }>) {
  if (m.role === 'tool')
    return {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }],
    }
  if (m.role === 'assistant') {
    const calls = m.tool_calls ?? []
    if (!calls.length) return { role: m.role, content: m.content }
    return {
      role: m.role,
      content: [
        ...(m.content ? [{ type: 'text', text: m.content }] : []),
        ...calls.map((call) => ({
          type: 'tool_use',
          id: call.id,
          name: call.function.name,
          input: jsonObject.parse(JSON.parse(call.function.arguments)),
        })),
      ],
    }
  }
  if (typeof m.content === 'string') return m
  return {
    role: m.role,
    content: m.content.map((part) => {
      if (part.type === 'text') return part
      const [, media_type, data] = part.image_url.url.match(imageData)!
      return { type: 'image', source: { type: 'base64', media_type, data } }
    }),
  }
}

function payload(c: Config, r: Input) {
  const base = { model: c.model, stream: true }
  const tools = r.tools?.length && r.tool_choice !== 'none' ? r.tools : undefined
  if (c.kind === 'anthropic') {
    const system = r.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n')
    return {
      ...base,
      ...(system && { system }),
      max_tokens: Math.min(r.max_tokens, c.model === 'claude-sonnet-4-6' ? 128000 : 64000),
      messages: r.messages.filter((m) => m.role !== 'system').map(claudeMessage),
      ...(tools && {
        tools: tools.map(({ function: f }) => ({
          name: f.name,
          description: f.description,
          input_schema: f.parameters,
        })),
        tool_choice: { type: r.tool_choice === 'required' ? 'any' : 'auto' },
      }),
      ...(r.response_format && {
        output_config: { format: { type: 'json_schema', schema: r.response_format.json_schema.schema } },
      }),
    }
  }
  return {
    ...base,
    messages: r.messages,
    stream_options: { include_usage: true },
    ...(c.kind === 'openai'
      ? { store: false, max_completion_tokens: Math.min(32768, r.max_tokens) }
      : { max_tokens: r.max_tokens }),
    ...(tools && {
      tools,
      tool_choice: r.tool_choice ?? 'auto',
      ...(c.kind === 'openai' &&
        r.parallel_tool_calls !== undefined && { parallel_tool_calls: r.parallel_tool_calls }),
    }),
    response_format: r.response_format,
  }
}

function prepare(c: Config, init: RequestInit) {
  if (
    !Object.hasOwn(endpoints, c.kind) ||
    c.model.length > 192 ||
    !/^[A-Za-z0-9][A-Za-z0-9_+.-]*(?:[/:][A-Za-z0-9][A-Za-z0-9_+.-]*)*$/.test(c.model) ||
    (local(c) && /(?:^|[-./_:])cloud(?:$|[-./_:])|\.\.|^sk-|:remote\b/i.test(c.model)) ||
    (c.kind === 'openai' && !['gpt-4.1', 'gpt-4.1-mini'].includes(c.model)) ||
    (c.kind === 'anthropic' && !['claude-sonnet-4-6', 'claude-haiku-4-5'].includes(c.model))
  )
    throw new ModelError('Unsupported provider or model.')
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
  if (!local(c)) {
    if (!c.key || !/^[!-~]{1,1024}$/.test(c.key)) throw new ModelError('Connect the selected provider first.')
    if (c.kind === 'anthropic') {
      headers['anthropic-version'] = '2023-06-01'
      headers['x-api-key'] = c.key
    } else headers.Authorization = 'Bearer ' + c.key
  }
  try {
    if (typeof init.body !== 'string') throw Error()
    const input = request.parse(JSON.parse(init.body))
    if (
      local(c) &&
      (c.kind !== 'ollama' || c.vision !== true) &&
      input.messages.some(
        (m) =>
          m.role === 'user' &&
          Array.isArray(m.content) &&
          m.content.some((part) => part.type === 'image_url'),
      )
    )
      throw new ModelError('Image input is unavailable. Test the selected local model in Manage providers.')
    const body = JSON.stringify(payload(c, input))
    if (c.key && c.key.length >= 12 && body.includes(c.key)) throw Error()
    return { headers, body, input }
  } catch (error) {
    if (error instanceof ModelError) throw error
    throw new ModelError(
      'Unsupported message, tool or output format. Turn off hosted web search for this provider.',
    )
  }
}

const malformed = () => new ModelError('Invalid or incomplete provider stream. Check usage before retrying.')
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw malformed()
  return value as Record<string, unknown>
}
function string(value: unknown) {
  if (typeof value !== 'string') throw malformed()
  return value
}
function tokens(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 1_048_576)
    throw malformed()
  return value
}
function validModel(c: Config, id: unknown) {
  if (id === c.model) return true
  if (typeof id !== 'string') return false
  // Providers echo dated or tagged snapshots of the requested model.
  if (c.kind === 'anthropic') return id.startsWith(c.model + '-')
  return id.startsWith(c.model + '-') || (c.kind === 'ollama' && id === c.model + ':latest')
}

// Some local servers emit <think> in the text channel instead of separating
// reasoning. Keep at most a partial tag between packets, never the thoughts.
function visibleText() {
  let tail = '',
    hidden = false
  return (part: string, final = false) => {
    const input = tail + part
    let result = '',
      at = 0
    tail = ''
    for (const match of input.matchAll(/<\/?think(?:ing)?>/gi)) {
      if (!hidden) result += input.slice(at, match.index)
      hidden = match[0][1] !== '/'
      at = match.index + match[0].length
    }
    let rest = input.slice(at)
    const start = rest.lastIndexOf('<')
    if (
      !final &&
      start >= 0 &&
      rest.length - start < 12 &&
      ['<think>', '</think>', '<thinking>', '</thinking>'].some((tag) =>
        tag.startsWith(rest.slice(start).toLowerCase()),
      )
    ) {
      tail = rest.slice(start)
      rest = rest.slice(0, start)
    }
    return result + (hidden ? '' : rest)
  }
}

// Translate only visible text, requested function calls and token counts.
// Claude's message_delta counters are cumulative, not an increment per frame.
function normalize(c: Config, input: Input) {
  const visible = visibleText()
  let finish = '',
    billed = false
  let claudeUsage: Record<string, unknown> | undefined
  let block: unknown
  const claudeSlots = new Map<unknown, number>()
  let nextClaudeSlot = 0
  const callLimit = 64
  const calls: { id: string; name: string; args: string; hasArgs: boolean }[] = []
  const publish = (event: unknown) => 'data: ' + JSON.stringify(event) + '\n\n'
  return (data: string, send: (frame: string) => void) => {
    const packet = (delta: unknown, reason?: string) =>
      send(publish({ model: input.model, choices: [{ index: 0, delta, finish_reason: reason }] }))
    function text(content: string) {
      if (content) packet({ content })
    }
    function tool(slot: number, callId: unknown, fn: unknown, args: unknown) {
      if (!input.tools?.length || input.tool_choice === 'none' || slot < 0 || slot >= callLimit)
        throw malformed()
      const call = (calls[slot] ??= { id: '', name: '', args: '', hasArgs: false })
      const id = callId == null ? '' : string(callId)
      const name = fn == null ? '' : string(fn)
      const argsPart = args == null ? '' : string(args)
      call.id += id
      call.name += name
      call.args += argsPart
      if (call.name.length > 64 || call.id.length > 256) throw malformed()
      call.hasArgs ||= argsPart !== ''
      packet({
        tool_calls: [{ type: 'function', index: slot, id, function: { name, arguments: argsPart } }],
      })
    }
    function usage(prompt: number, completion: number, cached = 0) {
      if (billed || cached > prompt || prompt > 1_048_576 || completion > 393_216) throw malformed()
      billed = true
      send(
        publish({
          model: input.model,
          choices: [],
          usage: {
            prompt_tokens: prompt,
            completion_tokens: completion,
            prompt_tokens_details: { cached_tokens: cached },
          },
        }),
      )
    }
    function complete() {
      if (!finish) throw malformed()
      if (!billed && local(c)) usage(0, 0)
      if (!billed) throw malformed()
      for (let slot = 0; slot < calls.length; slot++) {
        const call = calls[slot]
        if (!call) continue
        if (!call.id && local(c)) tool(slot, 'call_' + randomUUID(), null, null)
        if (!call.id || !input.tools?.some((t) => t.function.name === call.name)) throw malformed()
        if (!call.hasArgs) tool(slot, null, null, '{}')
      }
      const issued = calls.filter(Boolean).length
      if (issued && finish === 'stop') finish = 'tool_calls'
      if ((finish === 'tool_calls') !== !!issued) throw malformed()
      if (!['stop', 'length', 'tool_calls'].includes(finish))
        throw new ModelError('The provider declined or stopped this response. Check usage before retrying.')
      if (local(c)) text(visible('', true))
      packet({}, finish)
      send('data: [DONE]\n\n')
      return true
    }
    if (data.trim() === '[DONE]') {
      if (c.kind === 'anthropic') throw malformed()
      return complete()
    }
    const event = object(JSON.parse(data))
    if (event.error || event.type === 'error') throw malformed()
    if (c.kind === 'anthropic') {
      if (event.type === 'ping') return
      if (event.type === 'message_start') {
        const start = object(event.message)
        if (claudeUsage || !validModel(c, start.model)) throw malformed()
        claudeUsage = object(start.usage)
        return
      }
      if (!claudeUsage) throw malformed()
      if (event.type === 'content_block_start') {
        const part = object(event.content_block)
        block = part.type
        if (block === 'tool_use') {
          if (claudeSlots.has(event.index) || nextClaudeSlot >= callLimit) throw malformed()
          const slot = nextClaudeSlot++
          claudeSlots.set(event.index, slot)
          const initial =
            part.input && Object.keys(object(part.input)).length ? JSON.stringify(part.input) : ''
          tool(slot, part.id, part.name, initial)
        } else if (block === 'text' && part.text) text(string(part.text))
      } else if (event.type === 'content_block_delta') {
        const delta = object(event.delta)
        if (delta.type === 'text_delta' && block === 'text') text(string(delta.text))
        else if (delta.type === 'input_json_delta' && block === 'tool_use' && claudeSlots.has(event.index))
          tool(claudeSlots.get(event.index)!, null, null, string(delta.partial_json))
      } else if (event.type === 'content_block_stop') block = undefined
      else if (event.type === 'message_delta') {
        const delta = object(event.delta)
        claudeUsage = { ...claudeUsage, ...object(event.usage) }
        if (delta.stop_reason) {
          if (finish) throw malformed()
          const reason = string(delta.stop_reason)
          finish =
            reason === 'end_turn' || reason === 'stop_sequence'
              ? 'stop'
              : reason === 'tool_use'
                ? 'tool_calls'
                : reason === 'max_tokens' || reason === 'model_context_window_exceeded'
                  ? 'length'
                  : 'refused'
          const read = tokens(claudeUsage.cache_read_input_tokens ?? 0)
          usage(
            tokens(claudeUsage.input_tokens) + read + tokens(claudeUsage.cache_creation_input_tokens ?? 0),
            tokens(object(event.usage).output_tokens),
            read,
          )
        }
      } else if (event.type === 'message_stop') return complete()
      return
    }
    if (event.model != null && !validModel(c, event.model)) throw malformed()
    const choices = event.choices ?? []
    if (!Array.isArray(choices) || choices.length > 1) throw malformed()
    if (choices.length) {
      const choice = object(choices[0])
      if (choice.index != null && choice.index !== 0) throw malformed()
      const delta = object(choice.delta ?? {})
      if (delta.content) {
        const s = string(delta.content)
        text(local(c) ? visible(s) : s)
      }
      if (delta.tool_calls != null) {
        const list = delta.tool_calls
        if (!Array.isArray(list) || list.length > callLimit) throw malformed()
        for (const raw of list) {
          const call = object(raw)
          if (call.type != null && call.type !== 'function') throw malformed()
          const index = call.index == null ? 0 : call.index
          if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= callLimit)
            throw malformed()
          const f = object(call.function ?? {})
          tool(index, call.id, f.name, f.arguments)
        }
      }
      if (choice.finish_reason) finish = string(choice.finish_reason)
    }
    if (event.usage != null) {
      const u = object(event.usage)
      const detail = object(u.prompt_tokens_details ?? {})
      usage(tokens(u.prompt_tokens), tokens(u.completion_tokens), tokens(detail.cached_tokens ?? 0))
    }
  }
}

const frameLimit = 8 * 1024 * 1024
const idleTime = 120000
export async function providerTransport(
  config: Config,
  signal: AbortSignal,
  init: RequestInit,
): Promise<Response> {
  signal.throwIfAborted()
  const { headers, body, input } = prepare(config, init)
  const consume = normalize(config, input)
  const upstream = new AbortController()
  const timeout = new ModelError('Provider timed out. Check usage before retrying.')
  // Bound inactivity, not the full duration of a productive coding session.
  const timer = setTimeout(() => upstream.abort(timeout), idleTime).unref()
  const cancel = () => upstream.abort(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let rejectPending: (error: unknown) => void
  const aborted = new Promise<never>((_, reject) => {
    rejectPending = reject
  })
  const stop = () => {
    rejectPending(upstream.signal.reason)
    dispose()
  }
  function dispose() {
    signal.removeEventListener('abort', cancel)
    upstream.signal.removeEventListener('abort', stop)
    clearTimeout(timer)
    if (reader) {
      void reader.cancel().catch(() => {})
      reader = undefined
    }
  }
  upstream.signal.addEventListener('abort', stop, { once: true })
  try {
    const pending = fetch(endpoints[config.kind], {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      credentials: 'omit',
      signal: upstream.signal,
    }).then((response) => {
      if (upstream.signal.aborted) void response.body?.cancel().catch(() => {})
      return response
    })
    const response = await Promise.race([pending, aborted])
    upstream.signal.throwIfAborted()
    if (
      !response.ok ||
      response.redirected ||
      !response.body ||
      !/^text\/event-stream\b/i.test(response.headers.get('content-type') ?? '')
    ) {
      void response.body?.cancel().catch(() => {})
      dispose()
      if (!response.redirected && response.status >= 400 && response.status <= 599)
        return new Response(null, { status: response.status })
      throw malformed()
    }
    reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const encoder = new TextEncoder()
    let buffer = ''
    const output = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          // A read may contain only a partial frame, a keepalive or a
          // reasoning update. Continue until there is output for this pull.
          let emitted = false
          while (!emitted) {
            upstream.signal.throwIfAborted()
            const { done, value } = await reader!.read()
            upstream.signal.throwIfAborted()
            if (value?.byteLength) timer.refresh()
            buffer += decoder.decode(value, { stream: !done })
            if (done) buffer += '\n\n'
            const events = buffer.split(/\r?\n\r?\n/)
            buffer = events.pop() ?? ''
            if (buffer.length > frameLimit) throw malformed()
            for (const event of events) {
              if (event.length > frameLimit) throw malformed()
              const data = event
                .split(/\r?\n/)
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).trimStart())
                .join('\n')
              if (
                data &&
                consume(data, (frame) => {
                  emitted = true
                  controller.enqueue(encoder.encode(frame))
                })
              ) {
                controller.close()
                dispose()
                return
              }
            }
            if (done) throw malformed()
          }
        } catch (e) {
          dispose()
          controller.error(
            upstream.signal.aborted ? upstream.signal.reason : e instanceof ModelError ? e : malformed(),
          )
        }
      },
      cancel() {
        upstream.abort()
        dispose()
      },
    })
    return new Response(output, { headers: { 'Content-Type': 'text/event-stream' } })
  } catch (e) {
    dispose()
    signal.throwIfAborted()
    if (upstream.signal.aborted) throw timeout
    if (e instanceof ModelError) throw e
    throw new ModelError('Could not connect to the selected provider. Check its service and settings.')
  }
}
