import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { AgentLimits, Conversation } from '../chat'
import { privateDelegation } from '../mediaPlan'
import { assignmentProblem } from './agentJob'
import { chatProviderKey, MODELS, providerResponse } from './model'
import { ModelError, type ToolCall, type Counts } from './modelStream'
import { eligibleOpenCodePath } from './openCodeSnapshot'
import { hasProviderSecret } from './providerPrivacy'
import { readChatReply } from './readChatReply'
import { sensitiveText } from './repoSource'
import * as store from './store'

type Options = AgentLimits & {
  dir: string
  root: string
  signal: AbortSignal
  chat: Conversation
  reserve: () => {
    max: number
    hold: number
    price: { context: number; input: number; output: number; cached: number }
  }
  onStep: (label: string, detail?: string, problem?: boolean) => void
  onError: (e: Error) => void
  allowEdits: boolean
  live?: { allowEdits: boolean; allowShell: boolean; prefix: string }
  onBatch?: (calls: { name: string; args: string }[]) => void
}

const dollars = (n: number) => Math.round(n * 1e6) / 1e6
const nanos = (n: number) => Math.round(n * 1000)
const fail = (reason: string): never => {
  throw new ModelError(reason)
}

// Only called for errors while reading an accepted response, before any
// part of a reply (including a tool call) can reach OpenCode.
function interruptedStream(error: unknown) {
  if (error instanceof ModelError)
    return (
      error.message === 'Fortytwo stopped mid-stream. Check usage before retrying.' ||
      error.message === 'Fortytwo stream disconnected before completion. Review usage before retrying.'
    )
  if (!(error instanceof Error) || error.name === 'AbortError') return false
  const cause = error instanceof TypeError && error.message === 'terminated' ? error.cause : error
  return (
    cause instanceof Error &&
    'code' in cause &&
    ['UND_ERR_SOCKET', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(String(cause.code))
  )
}
const text = z.union([
  z.string(),
  z
    .array(z.object({ type: z.literal('text'), text: z.string() }))
    .transform((parts) => parts.map((p) => p.text).join('\n')),
])
const id = z.string().min(1).max(256)
const toolName = z.string().min(1).max(100)
const input = z.object({
  model: z.string(),
  stream: z.literal(true),
  messages: z
    .array(
      z.discriminatedUnion('role', [
        z.object({ role: z.enum(['system', 'user']), content: text }),
        z.object({ role: z.literal('tool'), content: text, tool_call_id: id }),
        z.object({
          role: z.literal('assistant'),
          content: text.nullish(),
          tool_calls: z
            .array(
              z.object({
                type: z.literal('function'),
                id,
                function: z.object({ name: toolName, arguments: z.string() }),
              }),
            )
            .optional(),
        }),
      ]),
    )
    .min(1),
  tools: z
    .array(
      z.object({
        type: z.literal('function'),
        function: z.object({
          name: toolName,
          description: z.string().optional(),
          parameters: z.record(z.string(), z.unknown()),
        }),
      }),
    )
    .optional(),
})

const path = z.string().min(1).max(1024)
const limit = z.number().int().positive().optional()
const args = {
  read: z.strictObject({ path, offset: limit, limit }),
  glob: z.strictObject({ pattern: path, path: path.optional(), hidden: z.literal(false).optional(), limit }),
  grep: z.strictObject({
    pattern: z.string(),
    path: path.optional(),
    include: path.optional(),
    literal: z.boolean().optional(),
    caseSensitive: z.boolean().optional(),
    limit,
  }),
  edit: z.strictObject({
    path,
    oldString: z.string(),
    newString: z.string(),
    replaceAll: z.boolean().optional(),
  }),
  write: z.strictObject({ path, content: z.string() }),
  subagent: z.strictObject({
    agent: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    description: z.string().trim().min(1).max(200),
    prompt: z.string().trim().min(1).max(20000),
    sessionID: z
      .string()
      .regex(/^ses_[a-zA-Z0-9_-]{1,128}$/)
      .optional(),
  }),
}

// The live server alone owns project access. Never accept the same tools
// through OpenCode's native filesystem, shell, or a different MCP server.
const editFile = path.max(512)
const edits = z
  .array(z.strictObject({ file: editFile, before: z.string().max(100000), after: z.string().max(100000) }))
  .max(32)
const liveArgs = {
  read_file: args.read.extend({ limit: z.number().int().min(1).max(2000).optional() }),
  glob_files: args.glob
    .omit({ hidden: true })
    .extend({ limit: z.number().int().min(1).max(1000).optional() }),
  grep_files: args.grep.extend({
    pattern: z.string().min(1),
    limit: z.number().int().min(1).max(1000).optional(),
  }),
  apply_edits: z.union([
    z.strictObject({ edits: edits.min(1), include_staged: z.boolean().optional() }),
    z.strictObject({ edits: z.tuple([]), include_staged: z.literal(true) }),
    z.strictObject({ edits: z.tuple([]), retry_file: editFile }),
  ]),
  run_shell: z.strictObject({
    command: z.string().min(1).max(4000),
    timeoutSeconds: z.number().min(1).max(600).optional(),
  }),
}
type LiveTool = keyof typeof liveArgs
const privateField = '__ll_call'
function publicSchema(key: string, value: unknown) {
  if (key === privateField) return undefined
  if (key === 'required' && Array.isArray(value)) return value.filter((v) => v !== privateField)
  return value
}

function authorizedTools(opts: Options) {
  const { live } = opts
  const allowed = new Set<string>()
  const mcp = new Map<string, LiveTool>()
  if (live) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}_$/.test(live.prefix))
      fail('OpenCode needs a named LaserLab tool server.')
    const grant = (tool: LiveTool) => mcp.set(live.prefix + tool, tool)
    grant('read_file')
    grant('glob_files')
    grant('grep_files')
    if (opts.allowEdits && live.allowEdits) grant('apply_edits')
    if (live.allowShell) grant('run_shell')
    for (const name of mcp.keys()) allowed.add(name)
  } else {
    for (const name of ['read', 'glob', 'grep']) allowed.add(name)
    if (opts.allowEdits) {
      allowed.add('edit')
      allowed.add('write')
    }
  }
  if (opts.depth >= 2 && opts.total > 1) allowed.add('subagent')
  return { allowed, mcp }
}

// Resolve no links and accept no parent segments or alternate drives. Even for
// an absolute path in the disposable copy, only emit a relative path to the CLI.
function projectPath(value: string, dir: string, writing: boolean) {
  let p = value.replaceAll('\\', '/')
  if (p === dir) p = '.'
  if (p.startsWith(dir + '/')) p = p.slice(dir.length + 1)
  if (p.startsWith('./')) p = p.slice(2)
  if (!writing && p.endsWith('/') && p.length > 1) p = p.slice(0, -1)
  if (!writing && p === '.') return p
  if (p.startsWith('~') || !eligibleOpenCodePath(p, !writing))
    fail('OpenCode requested an ineligible path. Use project-relative source paths only.')
  return p
}
function checkGlob(pattern: string) {
  const withoutExtensions = pattern.replace(/\{[\w-]+(?:,[\w-]+)+\}/g, '*').replace(/^\.\//, '')
  if (/^[\/~!-]|[\\:{}\x00-\x1f]|\.\.|(?:^|\/)\./.test(withoutExtensions))
    fail(
      'Use a simple project-relative file pattern such as src/**/*.ts. Use forward slashes, omit hidden paths and search one extension at a time.',
    )
}

// The previous request can advertise more tools than remain authorized when
// its reply arrives. Validate the entire batch before emitting a single delta.
function checkedCalls(
  batch: Pick<ToolCall, 'name' | 'args' | 'id'>[],
  offered: Set<string>,
  mcp: ReadonlyMap<string, LiveTool>,
  dir: string,
  room: number,
) {
  let launches = 0
  const seen = new Set<string>()
  const calls = batch.map((call, index) => {
    const name = call.name
    const local = mcp.get(name)
    if (!offered.has(name) || (!local && !Object.hasOwn(args, name)))
      fail(
        'That tool is outside this turn’s permissions. Use only the listed tools and respect the original restrictions.',
      )
    if (!id.safeParse(call.id).success || seen.has(call.id))
      fail('OpenCode received an invalid tool call ID.')
    seen.add(call.id)
    let input: unknown
    try {
      input = JSON.parse(call.args)
    } catch {
      fail('OpenCode received incomplete tool arguments. Try a smaller change.')
    }
    const schema = local ? liveArgs[local] : args[name as keyof typeof args]
    const parsed = schema.safeParse(input)
    if (!parsed.success)
      return fail('OpenCode received invalid tool arguments. Model overrides and extra options are disabled.')
    const data = parsed.data
    if (local) {
      // Quoted source and commands can contain credentials that are escaped
      // in the outer JSON. Check the decoded strings before issuing a handle.
      const fields = 'edits' in data ? data.edits.flatMap((edit) => Object.values(edit)) : Object.values(data)
      if (
        fields.some(
          (v) => typeof v === 'string' && (v.includes(privateField) || v.includes('\0') || sensitiveText(v)),
        )
      )
        fail('OpenCode blocked private or invalid LaserLab tool arguments.')
    }
    if ('agent' in data) {
      const problem = assignmentProblem(data)
      if (problem) fail(problem)
      if (!data.sessionID && ++launches > room)
        fail(
          'The subagent limit was reached. Continue the work yourself or follow up with an existing worker.',
        )
    } else if ('edits' in data) {
      for (const edit of data.edits) edit.file = projectPath(edit.file, dir, true)
      if ('retry_file' in data) data.retry_file = projectPath(data.retry_file, dir, true)
    } else if (!('command' in data)) {
      if (data.path !== undefined)
        data.path = projectPath(data.path, dir, name === 'write' || name === 'edit')
      if ('include' in data && typeof data.include === 'string') checkGlob(data.include)
      if ((name === 'glob' || local === 'glob_files') && 'pattern' in data) checkGlob(data.pattern)
    }
    return { index, id: call.id, type: 'function', function: { name, arguments: JSON.stringify(data) } }
  })
  return { calls, launches }
}

async function bodyOf(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 8 * 1024 * 1024) fail('The OpenCode request is too large. Start with a shorter assignment.')
    chunks.push(chunk)
  }
  return input.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
}

function emit(
  res: ServerResponse,
  model: string,
  content: string,
  calls: ReturnType<typeof checkedCalls>['calls'],
  usage: Counts,
) {
  const meta = {
    id: 'chatcmpl-' + randomUUID(),
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
  }
  const frame = (data: object) => 'data: ' + JSON.stringify({ ...meta, ...data }) + '\n\n'
  const delta = {
    role: 'assistant',
    ...(content ? { content } : {}),
    ...(calls.length ? { tool_calls: calls } : {}),
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  res.end(
    frame({ choices: [{ index: 0, delta, finish_reason: null }] }) +
      frame({ choices: [{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }] }) +
      frame({
        choices: [],
        usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens },
      }) +
      'data: [DONE]\n\n',
  )
}

export async function openCodeGateway(opts: Options) {
  opts.signal.throwIfAborted()
  const t = opts.chat.turns.at(-1)!
  const { model, usage, project, job, prompt } = t
  const access = () =>
    JSON.stringify([
      t.engine,
      t.localOnly,
      t.planMode,
      t.allowAgentEdits,
      t.allowAgentShell,
      t.shell,
      t.agentLimits,
      t.job?.yolo,
    ])
  const initialAccess = access()
  // One recovery across this turn, including concurrent child requests.
  let recoveryAvailable = !!job?.persistent
  const stillWorking = () =>
    t.job === job && job?.persistent && (job.state === 'working' || job.state === 'reviewing')
  const target = opts.root
  const key = chatProviderKey(model)
  if (!key || !MODELS.some((m) => m === model)) fail('OpenCode needs an available Fortytwo model.')
  if (![opts.total, opts.parallel, opts.depth].every((n) => Number.isSafeInteger(n) && n > 0))
    fail('OpenCode needs positive agent limits.')
  const apiKey = randomUUID()
  const dir = resolve(opts.dir).replaceAll('\\', '/')
  const root = dirname(resolve(opts.dir))
  const paths = [resolve(opts.dir)]
  if (basename(dir) === 'work' && /^laserlab-opencode-[\w-]+$/.test(basename(root))) paths.push(root)
  const temporary = paths.flatMap((base, index) =>
    [...new Set([base, base.replaceAll('\\', '/'), JSON.stringify(base).slice(1, -1)])].map((path) => ({
      pattern: new RegExp(
        path.replace(/[.*+?^$()|[\]\\]/g, '\\$&') + '(?=$|[\\\\/\\s<>),"]|\\.(?:\\s|$))',
        process.platform === 'win32' ? 'gi' : 'g',
      ),
      value: index === 0 ? '.' : '[temporary]',
    })),
  )
  const auth = 'Bearer ' + apiKey
  const stop = new AbortController()
  const jobs = new Set<Promise<void>>()
  const { allowed, mcp } = authorizedTools(opts)
  const issued = new Map<string, { name: string; id: string }>()
  let remaining = opts.total - 1
  let busy = 0
  const waiting = new Set<() => void>()
  const available = async (signal: AbortSignal) => {
    while (busy >= opts.parallel) {
      signal.throwIfAborted()
      await new Promise<void>((wake) => {
        const ready = () => {
          waiting.delete(ready)
          signal.removeEventListener('abort', ready)
          wake()
        }
        signal.addEventListener('abort', ready, { once: true })
        waiting.add(ready)
      })
    }
    signal.throwIfAborted()
    busy++
  }

  function check(value: string) {
    // Session identifiers are scoped to the disposable profile. They are
    // public handles, unlike arbitrary session tokens or configured keys.
    const withoutIds = value
      .replace(/"sessionID"\s*:\s*"ses_[a-zA-Z0-9_-]{1,128}"/g, '')
      .replace(/<background-result kind="subagent" sessionID="ses_[a-zA-Z0-9_-]{1,128}"/g, '')
    if (value.includes(apiKey) || hasProviderSecret(value) || sensitiveText(withoutIds))
      fail('OpenCode blocked possible credentials in the request or reply.')
  }
  function clean(value: string) {
    check(value)
    if (opts.live) value = value.replace(/call_[a-f0-9]{24}/g, (id) => (issued.has(id) ? '[local call]' : id))
    for (const item of temporary) value = value.replace(item.pattern, item.value)
    // Keep user names and absolute host paths out of provider requests.
    if (
      [homedir(), homedir().replaceAll('\\', '/'), JSON.stringify(homedir()).slice(1, -1)].some(
        (p) => p.length > 1 && value.includes(p),
      ) ||
      /\b[A-Za-z]:[\\/]|\/(?:Users|home|private\/var\/folders)\/[^/\s]+\/|(?:^|\s)\\\\[^\\\s]+\\[^\\\s]+\\/.test(
        value,
      )
    )
      fail('OpenCode blocked a local path outside the isolated project.')
    return value
  }
  const active = () => opts.chat.turns.at(-1) === t && !t.end && t.model === model
  function guardProject() {
    if (
      !project ||
      !target ||
      t.project !== project ||
      t.projectSwitch ||
      !store.projects().some((p) => p.id === project && p.kind === 'repository' && p.target === target)
    )
      fail('The OpenCode project changed. Reopen the project before starting another turn.')
  }
  function save() {
    if (!active() || !store.checkpointChat(opts.chat)) {
      // Never lose a late charge because the original chat was closed.
      store.chatCharge(t)
      fail('This conversation changed. Reopen it before continuing OpenCode.')
    }
  }
  async function dispatch(req: IncomingMessage, res: ServerResponse, signal: AbortSignal) {
    const data = await bodyOf(req)
    if (![model, model.split('/').at(-1)].includes(data.model))
      fail('OpenCode requested a different model. Start a fresh turn.')
    const tools = data.tools?.filter((tool) => allowed.has(tool.function.name)) ?? []
    for (const tool of tools) {
      if (tool.function.description) tool.function.description = clean(tool.function.description)
      if (
        ['glob', 'grep', 'glob_files', 'grep_files'].includes(
          mcp.get(tool.function.name) ?? tool.function.name,
        )
      )
        tool.function.description = [
          tool.function.description,
          'Use project-relative file filters like src/**/*.ts with forward slashes. Avoid absolute or hidden paths, parent folders, negation and complex brace groups.',
        ]
          .filter(Boolean)
          .join(' ')
      const schema = JSON.stringify(
        tool.function.parameters,
        mcp.has(tool.function.name) ? publicSchema : undefined,
      )
      tool.function.parameters = JSON.parse(clean(schema))
    }
    const offered = new Set(tools.map((tool) => tool.function.name))
    for (const message of data.messages) {
      if (message.content) {
        // v2.4.3 injects the user's OS, local workspace and an approved
        // external temporary folder into an environment block.
        if (message.role === 'system')
          message.content = message.content.replace(
            /<env>[\s\S]*?<\/env>/gi,
            'Use relative paths inside the isolated project only.',
          )
        message.content = clean(message.content)
        if (message.role === 'user' && privateDelegation(message.content))
          fail('A private instruction cannot be sent to OpenCode through Fortytwo.')
      }
      if (message.role === 'tool')
        message.tool_call_id = issued.get(message.tool_call_id)?.id ?? message.tool_call_id
      if (message.role === 'assistant' && message.tool_calls?.length) {
        const previous = message.tool_calls.map((call) => {
          // Restore the provider's original IDs on both sides of each pair.
          // A private argument may only arrive here from a call we issued.
          const local = issued.get(call.id)
          if (local) {
            const data = JSON.parse(call.function.arguments)
            if (local.name !== call.function.name || data?.[privateField] !== call.id)
              fail('OpenCode returned an unmatched LaserLab tool call.')
            delete data[privateField]
            call.function.arguments = JSON.stringify(data)
            call.id = local.id
          }
          call.function.arguments = clean(call.function.arguments)
          return { id: call.id, name: call.function.name, args: call.function.arguments }
        })
        // Validate replayed assignments too, without charging slots twice.
        checkedCalls(previous, allowed, mcp, dir, Infinity)
      }
    }
    if (!data.messages.some((m) => m.role === 'user')) fail('OpenCode sent no user assignment.')
    const delegate = tools.find((tool) => tool.function.name === 'subagent')?.function
    const description = delegate?.description
    // This belongs to one pending OpenCode response, never the entire swarm.
    // Re-plan from the last accepted history. No rejected output is replayed.
    let corrections = 0
    let feedback = ''
    async function send(retryOf?: number): Promise<void> {
      signal.throwIfAborted()
      if (chatProviderKey(model) !== key) fail('The Fortytwo connection changed. Start a new turn.')
      if (!active()) fail('The conversation changed before the OpenCode request. Reopen it to continue.')
      guardProject()
      check(t.prompt)
      if (privateDelegation(t.prompt)) fail('Private instructions cannot be sent to Fortytwo.')
      if (
        access() !== initialAccess ||
        prompt !== t.prompt ||
        t.job !== job ||
        (retryOf && !stillWorking()) ||
        (corrections && job && job.state !== 'working' && job.state !== 'reviewing')
      )
        fail('The OpenCode task or its permissions changed. Start a fresh turn.')
      if (delegate)
        delegate.description = [
          description,
          remaining
            ? 'New worker slots shared across this turn: ' + remaining + '.'
            : 'Only follow-ups with an existing child sessionID are available.',
          'Do not override the model.',
        ]
          .filter(Boolean)
          .join(' ')
      const { max, hold, price } = opts.reserve()
      const body = JSON.stringify({
        model,
        messages: feedback ? [...data.messages, { role: 'system', content: feedback }] : data.messages,
        stream: true,
        stream_options: { include_usage: true },
        store: false,
        reasoning_effort: t.effort,
        max_tokens: max,
        ...(tools.length ? { tools, tool_choice: 'auto', parallel_tool_calls: true } : {}),
      })
      check(body)
      const number = ++usage.calls
      usage.hold = dollars(usage.hold + hold)
      if (!store.checkpointChat(opts.chat)) {
        usage.hold = dollars(usage.hold - hold)
        usage.calls--
        fail('The conversation changed before the OpenCode request. Reopen it to continue.')
      }
      opts.onStep(
        'OpenCode request ' + number,
        (retryOf ? 'Retry of request ' + retryOf + ' · ' : '') +
          'Up to ' +
          max.toLocaleString('en-US') +
          ' output tokens',
      )
      const response = await providerResponse(signal, {
        method: 'POST',
        redirect: 'error',
        body,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        if (![502, 504].includes(response.status)) {
          usage.hold = dollars(usage.hold - hold)
          save()
        }
        fail('Fortytwo returned ' + response.status + '. Check the provider status before retrying.')
      }
      let receipt: Counts | undefined
      const reply = await readChatReply(
        response,
        model,
        (counts) => {
          const { prompt_tokens: input, completion_tokens: output } = counts
          const cached = counts.prompt_tokens_details?.cached_tokens ?? 0
          if (
            cached > input ||
            input > price.context ||
            output > max ||
            counts.server_tool_use?.web_search_requests
          )
            fail('Unexpected OpenCode usage. Check the Fortytwo log before retrying.')
          const micro = Math.round(
            ((input - cached) * nanos(price.input) +
              cached * nanos(price.cached) +
              output * nanos(price.output)) /
              1000,
          )
          usage.input += input
          usage.cached += cached
          usage.output += output
          usage.cost = dollars(usage.cost + micro / 1e6)
          usage.hold = dollars(usage.hold - hold)
          receipt = counts
          save()
          opts.onStep('OpenCode usage ' + number, input + ' in · ' + cached + ' cached · ' + output + ' out')
        },
        signal,
        (stats) => {
          t.lastPacket = stats.lastPacket
          if (stats.lastOutput) t.lastOutput = stats.lastOutput
        },
        { text: () => {}, cite: () => {} },
      ).catch((error: unknown) => {
        signal.throwIfAborted()
        if (
          !recoveryAvailable ||
          !stillWorking() ||
          res.headersSent ||
          res.destroyed ||
          !interruptedStream(error)
        )
          throw error
        recoveryAvailable = false
        opts.onStep(
          'OpenCode stream interrupted',
          'Request ' +
            number +
            ' delivered no actions. ' +
            (receipt ? 'Usage recorded.' : 'Usage unknown. $' + hold.toFixed(6) + ' remains reserved.') +
            ' Checking budget for one retry.',
          true,
        )
        return undefined
      })
      if (!reply) {
        // Discard all partial output. Keep this concurrency slot, then run
        // all dispatch guards and reserve again against the remaining budget.
        await delay(500, undefined, { signal })
        return send(number)
      }
      signal.throwIfAborted()
      if (chatProviderKey(model) !== key) fail('The Fortytwo connection changed. Start a new turn.')
      // A relink during inference still incurs usage, but authorizes no action.
      guardProject()
      if (
        !receipt ||
        !['stop', 'tool_calls'].includes(reply.finish) ||
        (!reply.calls.length && (reply.finish !== 'stop' || !reply.content.trim()))
      )
        return fail('Fortytwo did not return a complete OpenCode reply. Try a smaller assignment.')
      check(reply.content)
      let batch: ReturnType<typeof checkedCalls>
      try {
        for (const call of reply.calls) check(call.args)
        batch = checkedCalls(reply.calls, offered, mcp, dir, remaining)
        check(JSON.stringify(batch.calls))
      } catch (error) {
        if (!(error instanceof ModelError)) throw error
        // Only new proposals are correctable. The entire batch is still
        // unissued. No command, edit, MCP handle or worker slot was used.
        if (corrections >= 2) {
          opts.onStep('Tool request could not be corrected', error.message, true)
          // Let OpenCode report this worker's failure to its parent without
          // tearing down the gateway and cancelling unrelated requests.
          res.writeHead(400).end()
          return
        }
        corrections++
        feedback = [
          'No actions from the proposed batch ran.',
          error.message,
          'Submit a corrected batch within your original permissions. Do not repeat completed actions or bypass restrictions. If blocked, report the remaining work.',
        ].join(' ')
        opts.onStep('Correcting tool request', 'Request ' + number + ' · ' + error.message)
        return send()
      }
      const { calls, launches } = batch
      remaining -= launches
      if (calls.length)
        opts.onBatch?.(calls.map((call) => ({ name: call.function.name, args: call.function.arguments })))
      // Bind MCP execution to the exact OpenCode session event. Only the
      // private local service receives this random one-use handle.
      for (const call of calls) {
        if (!mcp.has(call.function.name)) continue
        const token = 'call_' + randomBytes(12).toString('hex')
        issued.set(token, { id: call.id, name: call.function.name })
        call.id = token
        call.function.arguments = JSON.stringify({
          ...JSON.parse(call.function.arguments),
          [privateField]: token,
        })
      }
      emit(res, data.model, reply.content, calls, receipt)
    }
    await available(signal)
    try {
      await send()
    } finally {
      busy--
      waiting.values().next().value?.()
    }
  }

  const gateway = createServer((req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== '/v1/chat/completions' ||
      req.headers.host !== '127.0.0.1:' + req.socket.localPort ||
      req.headers.authorization !== auth ||
      req.headers.origin !== undefined ||
      stop.signal.aborted
    ) {
      res.writeHead(403).end()
      return
    }
    const client = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) client.abort()
    })
    const signal = AbortSignal.any([stop.signal, client.signal, opts.signal])
    const job = dispatch(req, res, signal)
      .catch((error) => {
        if (!res.headersSent) res.writeHead(400)
        res.end()
        if (stop.signal.aborted || opts.signal.aborted) return
        stop.abort()
        opts.onError(
          error instanceof ModelError
            ? error
            : new ModelError(
                'OpenCode could not complete its Fortytwo request. Check the connection and recorded usage.',
              ),
        )
      })
      .finally(() => jobs.delete(job))
    jobs.add(job)
  })
  gateway.listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  const address = gateway.address()
  if (!address || typeof address === 'string') return fail('Could not start the local OpenCode connection.')
  let closing: Promise<void> | undefined
  function close() {
    return (closing ??= (async () => {
      opts.signal.removeEventListener('abort', close)
      stop.abort()
      const closed = once(gateway, 'close')
      gateway.close()
      gateway.closeAllConnections()
      await Promise.allSettled([...jobs, closed])
    })())
  }
  opts.signal.addEventListener('abort', close, { once: true })
  if (opts.signal.aborted) {
    await close()
    opts.signal.throwIfAborted()
  }
  return { baseURL: 'http://127.0.0.1:' + address.port + '/v1', apiKey, close }
}
