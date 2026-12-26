import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { existsSync, mkdtempSync, rmdir } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, relative } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'
import { ModelError } from './modelStream'

type Message = { role: string; content: unknown }
type Login = { url: string; code?: string }
type Launch = (
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => ChildProcessByStdio<Writable, Readable, null>
const install = 'Install or update the official Codex CLI on the LaserLab host, then try again.'
const signIn = 'Sign in with ChatGPT to use Codex.'
const failed = 'Codex could not complete this request. Check your sign-in and usage limits.'
const unsafe = 'Codex could not confirm a text-only session. Update the CLI and check its configuration.'
const deviceUrl = 'https://auth.openai.com/codex/device'
const api = 'https://chatgpt.com/backend-api'
const disabled = [
  'apps',
  'browser_use',
  'browser_use_external',
  'computer_use',
  'code_mode',
  'code_mode_host',
  'enable_mcp_apps',
  'hooks',
  'image_generation',
  'js_repl',
  'memories',
  'multi_agent',
  'multi_agent_v2',
  'plugins',
  'plugin_hooks',
  'shell_tool',
  'unified_exec',
  'shell_snapshot',
  'shell_snapshot_v2',
  'sleep_tool',
  'tool_search',
  'tool_suggest',
  'search_tool',
  'standalone_web_search',
  'view_image',
  'current_time_reminder',
  'skill_mcp_dependency_install',
  'goals',
]
// Process overrides only. Never force a login method (that can sign out a different CLI account).
const settings = [
  'model_provider="openai"',
  'openai_base_url="' + api + '/codex"',
  'chatgpt_base_url="' + api + '"',
  'approval_policy="never"',
  'sandbox_mode="read-only"',
  'web_search="disabled"',
  'project_doc_max_bytes=0',
  'notify=[]',
  'history.persistence="none"',
  'analytics.enabled=false',
  'check_for_update_on_startup=false',
  'skills.bundled.enabled=false',
  'skills.include_instructions=false',
  'features.skip_host_skill_discovery=true',
  'features.omit_skill_descriptions=true',
  'developer_instructions=""',
  'memories.use_memories=false',
  'memories.generate_memories=false',
  'otel.exporter="none"',
  'otel.trace_exporter="none"',
  ...disabled.map((name) => 'features.' + name + '=false'),
]
function environment() {
  // No API keys, repository variables, alternate endpoints or parent Codex thread handles.
  const env: NodeJS.ProcessEnv = {}
  for (const name of [
    'PATH',
    'HOME',
    'USERPROFILE',
    'SYSTEMROOT',
    'WINDIR',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'TEMP',
    'TMP',
    'TMPDIR',
    'CODEX_HOME',
    'LANG',
    'COMSPEC',
    'HOMEDRIVE',
    'HOMEPATH',
  ])
    if (process.env[name]) env[name] = process.env[name]
  return env
}

const native: Launch = (cwd, args, env) => {
  if (process.env.LASERLAB_TEST === '1') throw new ModelError(install)
  // Resolve npm's packaged Windows executable without a shell, npm script or .cmd bridge.
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  for (const dir of (env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const names =
      process.platform === 'win32'
        ? [
            'codex.exe',
            join(
              'node_modules',
              '@openai',
              'codex',
              'node_modules',
              '@openai',
              'codex-win32-' + process.arch,
              'vendor',
              arch + '-pc-windows-msvc',
              'bin',
              'codex.exe',
            ),
          ]
        : ['codex']
    for (const name of names) {
      const exe = join(dir, name)
      if (existsSync(exe))
        return spawn(exe, args, {
          cwd,
          env,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'ignore'],
        })
    }
  }
  throw new ModelError(install)
}

const envelope = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
})
type Frame = z.infer<typeof envelope>
async function* frames(stdout: Readable) {
  let buffer = ''
  for await (const chunk of stdout.setEncoding('utf8')) {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      if (end > 2_000_000) throw new ModelError(failed)
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (line) yield envelope.parse(JSON.parse(line))
    }
    if (buffer.length > 2_000_000) throw new ModelError(failed)
  }
}

// One private JSONL channel per operation. Only one RPC is outstanding at a time.
// Never relay raw RPC, process, configuration or account diagnostics into LaserLab.
class Session {
  private child: ReturnType<Launch>
  private inbox: ReturnType<typeof frames>
  private queue: Frame[] = []
  private sequence = 0
  private closed = false
  private timer?: NodeJS.Timeout
  private abort = () => this.close('Codex request cancelled.')
  private reason?: string
  private signal?: AbortSignal
  private failure = install
  interrupt?: { method: string; params: object }
  readonly cwd: string
  constructor(launch: Launch, timeout: number, signal?: AbortSignal) {
    if (signal?.aborted) throw new ModelError('Codex request cancelled.')
    try {
      this.cwd = mkdtempSync(join(tmpdir(), 'laserlab-codex-'))
    } catch {
      throw new ModelError('Codex could not create an isolated temporary folder.')
    }
    try {
      this.child = launch(
        this.cwd,
        ['app-server', '--stdio', ...settings.flatMap((k) => ['-c', k])],
        environment(),
      )
    } catch {
      rmdir(this.cwd, () => {})
      throw new ModelError(install)
    }
    const child = this.child
    this.inbox = frames(child.stdout)
    child.on('error', () => this.close(this.failure))
    child.stdin.on('error', () => this.close(this.failure))
    child.stdout.on('error', () => this.close(this.failure))
    child.once('close', () => rmdir(this.cwd, () => {}))
    this.signal = signal
    signal?.addEventListener('abort', this.abort, { once: true })
    this.deadline(timeout)
  }
  deadline(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.close('Codex timed out. Please try again.'), ms)
  }
  close(reason?: string) {
    if (this.closed) return
    this.closed = true
    this.reason = reason
    clearTimeout(this.timer)
    this.signal?.removeEventListener('abort', this.abort)
    const child = this.child
    if (this.interrupt && child.stdin.writable)
      child.stdin.write(JSON.stringify({ id: ++this.sequence, ...this.interrupt }) + '\n')
    child.stdin.end()
    child.stdout.destroy()
    const kill = setTimeout(() => {
      if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL')
    }, 1000)
    kill.unref()
    child.once('close', () => clearTimeout(kill))
  }
  error(e: unknown) {
    if (this.reason) return new ModelError(this.reason)
    return e instanceof ModelError ? e : new ModelError(this.failure)
  }
  private send(data: object) {
    if (this.closed || !this.child.stdin.writable) throw this.error(null)
    this.child.stdin.write(JSON.stringify(data) + '\n')
  }
  private async next() {
    if (this.closed) throw this.error(null)
    const { value, done } = await this.inbox.next()
    if (!value || done || this.closed) throw this.error(null)
    if (value.method && value.id !== undefined) {
      this.send({ id: value.id, error: { code: -32601, message: 'Client tools are disabled.' } })
      throw new ModelError(unsafe)
    }
    return value
  }
  async event() {
    return this.queue.shift() ?? this.next()
  }
  async call(method: string, params: object) {
    const id = ++this.sequence
    this.send({ id, method, params })
    while (true) {
      const frame = await this.next()
      if (frame.id === id) {
        if (frame.error || frame.result == null) throw new ModelError(this.failure)
        return frame.result
      }
      // A fast host can notify before acknowledging a turn or login.
      if (method === 'turn/start' || method === 'account/login/start') {
        if (this.queue.length >= 64) throw new ModelError(failed)
        this.queue.push(frame)
      }
    }
  }
  async account() {
    const init = await this.call('initialize', {
      clientInfo: { name: 'laserlab', title: 'LaserLab', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    const version = z
      .object({ userAgent: z.string() })
      .parse(init)
      .userAgent.match(/\b(\d+)\.(\d+)\.\d+\b/)
    // Older builds can silently ignore environments:[].
    if (!version || (!Number(version[1]) && Number(version[2]) < 177)) throw new ModelError(install)
    this.send({ method: 'initialized', params: {} })
    this.failure = failed
    return z
      .object({ account: z.object({ type: z.string() }).nullable() })
      .parse(await this.call('account/read', { refreshToken: false })).account?.type
  }
}

const configuration = z.object({
  config: z.object({
    features: z.record(z.string(), z.unknown()),
    model_provider: z.literal('openai'),
    openai_base_url: z.literal(api + '/codex'),
    chatgpt_base_url: z.literal(api),
    approval_policy: z.literal('never'),
    sandbox_mode: z.literal('read-only'),
    web_search: z.literal('disabled'),
    notify: z.array(z.unknown()).length(0),
    project_doc_max_bytes: z.literal(0),
    mcp_servers: z.record(z.string().regex(/^[\w-]+$/), z.unknown()).nullish(),
    profile: z.null().optional(),
    model_instructions_file: z.null().optional(),
  }),
})
const threadResult = z.object({
  thread: z.object({ id: z.string().min(1), ephemeral: z.literal(true) }),
  modelProvider: z.literal('openai'),
  sandbox: z.object({ type: z.literal('readOnly'), networkAccess: z.literal(false) }),
  approvalPolicy: z.literal('never'),
  cwd: z.string(),
  runtimeWorkspaceRoots: z.array(z.unknown()).length(0),
  instructionSources: z.array(z.unknown()).length(0),
})
const inventory = z.object({
  nextCursor: z.null().optional(),
  data: z.array(
    z.object({
      runtimeStatus: z.literal('disabled'),
      tools: z.record(z.string(), z.unknown()).refine((t) => !Object.keys(t).length),
    }),
  ),
})

async function isolatedThread(session: Session, limit: number) {
  const cwd = session.cwd
  const check = configuration.safeParse(await session.call('config/read', { cwd, includeLayers: false }))
  if (!check.success || disabled.some((name) => check.data.config.features[name] !== false))
    throw new ModelError(unsafe)
  // Codex merges config tables, so mcp_servers={} would retain inherited tools.
  const servers = Object.keys(check.data.config.mcp_servers ?? {})
  const config = Object.fromEntries(servers.map((name) => ['mcp_servers.' + name + '.enabled', false]))
  const result = threadResult.safeParse(
    await session.call('thread/start', {
      cwd,
      modelProvider: 'openai',
      config,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ephemeral: true,
      environments: [],
      runtimeWorkspaceRoots: [],
      dynamicTools: [],
      selectedCapabilityRoots: [],
      baseInstructions:
        'You are a text-only assistant in LaserLab. Respond to the latest user message in the supplied conversation. Do not act outside this chat, call tools, access files, browse, or run commands.',
      developerInstructions:
        'The input is a JSON conversation in chronological order. Use system messages as conversation guidance. Reply directly in plain text or Markdown, without a JSON wrapper. Keep the response within ' +
        limit +
        ' tokens.',
    }),
  )
  if (!result.success || relative(cwd, result.data.cwd)) throw new ModelError(unsafe)
  const threadId = result.data.thread.id
  if (
    !inventory.safeParse(
      await session.call('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly', limit: 100 }),
    ).success
  )
    throw new ModelError(unsafe)
  return threadId
}

const input = z
  .array(
    z.object({
      role: z.enum(['user', 'assistant', 'system']),
      content: z.union([
        z.string(),
        z
          .array(z.object({ type: z.literal('text'), text: z.string() }))
          .min(1)
          .transform((parts) => parts.map((p) => p.text).join('\n')),
      ]),
    }),
  )
  .min(1)
const turnFrame = z.object({ threadId: z.string(), turn: z.object({ id: z.string(), status: z.string() }) })
const itemFrame = z.object({
  threadId: z.string(),
  turnId: z.string(),
  item: z.object({ type: z.string(), phase: z.string().nullish(), text: z.string().optional() }),
})
async function turn(session: Session, threadId: string, text: string) {
  const start = await session.call('turn/start', {
    threadId,
    environments: [],
    runtimeWorkspaceRoots: [],
    approvalPolicy: 'never',
    sandboxPolicy: { type: 'readOnly', networkAccess: false },
    serviceTierForTurn: 'default',
    input: [{ type: 'text', text, text_elements: [] }],
  })
  const turnId = z.object({ turn: z.object({ id: z.string().min(1) }) }).parse(start).turn.id
  session.interrupt = { method: 'turn/interrupt', params: { threadId, turnId } }
  let answer = ''
  while (true) {
    const { method, params } = await session.event()
    if (method === 'turn/completed') {
      const result = turnFrame.parse(params)
      if (result.threadId !== threadId || result.turn.id !== turnId) continue
      session.interrupt = undefined
      if (result.turn.status !== 'completed' || !answer.trim()) throw new ModelError(failed)
      return answer
    }
    if (method !== 'item/started' && method !== 'item/completed') continue
    const event = itemFrame.parse(params)
    if (event.threadId !== threadId || event.turnId !== turnId) continue
    const { item } = event
    if (!['userMessage', 'agentMessage', 'reasoning'].includes(item.type)) throw new ModelError(unsafe)
    if (
      method === 'item/completed' &&
      item.type === 'agentMessage' &&
      (!item.phase || item.phase === 'final_answer') &&
      item.text
    )
      answer = item.text
  }
}

const device = z.object({
  type: z.literal('chatgptDeviceCode'),
  loginId: z.string().min(1),
  verificationUrl: z.literal(deviceUrl),
  userCode: z
    .string()
    .regex(/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/)
    .min(4)
    .max(24),
})
const completion = z.object({ loginId: z.string().nullish() })

/** Transport injection keeps tests entirely offline, including device login. */
export function createCodexProvider(launch: Launch) {
  let signing: { promise: Promise<Login>; abort: AbortController } | undefined
  async function codexStatus(): Promise<{ ready: boolean; message: string }> {
    let session: Session | undefined
    try {
      session = new Session(launch, 12_000)
      const ready = (await session.account()) === 'chatgpt'
      return { ready, message: ready ? 'Signed in with ChatGPT.' : signIn }
    } catch {
      return { ready: false, message: install }
    } finally {
      session?.close()
    }
  }
  async function authorize(resolve: (value: Login) => void, signal: AbortSignal) {
    const session = new Session(launch, 30_000, signal)
    try {
      const account = await session.account()
      if (account)
        throw new ModelError(
          account === 'chatgpt'
            ? 'Already signed in with ChatGPT.'
            : 'Switch to ChatGPT in the Codex CLI first.',
        )
      const response = device.parse(await session.call('account/login/start', { type: 'chatgptDeviceCode' }))
      const loginId = response.loginId
      session.interrupt = { method: 'account/login/cancel', params: { loginId } }
      session.deadline(15 * 60_000)
      resolve({ url: deviceUrl, code: response.userCode })
      while (true) {
        const event = await session.event()
        if (
          event.method === 'account/login/completed' &&
          completion.parse(event.params).loginId === loginId
        ) {
          session.interrupt = undefined
          return
        }
      }
    } catch (e) {
      throw session.error(e)
    } finally {
      session.close()
    }
  }
  function codexLogin(): Promise<Login> {
    if (signing) return signing.promise
    const abort = new AbortController()
    const promise = new Promise<Login>((resolve, reject) => {
      void authorize(resolve, abort.signal)
        .catch(reject)
        .finally(() => {
          if (signing?.abort === abort) signing = undefined
        })
    })
    signing = { promise, abort }
    return promise
  }
  function codexCancelLogin() {
    signing?.abort.abort()
    signing = undefined
  }
  async function codexChat(messages: Message[], signal: AbortSignal, maxTokens: number): Promise<string> {
    const parsed = input.safeParse(messages)
    if (!parsed.success || parsed.data.at(-1)?.role !== 'user')
      throw new ModelError('Codex supports text chat only.')
    const text = JSON.stringify(parsed.data)
    if (Buffer.byteLength(text) > 1_000_000)
      throw new ModelError('Shorten the conversation before sending it to Codex.')
    // app-server has no per-turn token cap. Give the model a target and bound the returned text.
    const limit = Number.isFinite(maxTokens) ? Math.max(1, Math.min(Math.floor(maxTokens), 65536)) : 4096
    const session = new Session(launch, 180_000, signal)
    try {
      if ((await session.account()) !== 'chatgpt') throw new ModelError(signIn)
      const threadId = await isolatedThread(session, limit)
      const answer = await turn(session, threadId, text)
      if (answer.length > limit * 4)
        throw new ModelError('Codex exceeded the response limit. Ask for a shorter answer.')
      return answer
    } catch (e) {
      throw session.error(e)
    } finally {
      session.close()
    }
  }
  return { codexStatus, codexLogin, codexCancelLogin, codexChat }
}

export const { codexStatus, codexLogin, codexCancelLogin, codexChat } = createCodexProvider(native)
