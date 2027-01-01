import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export type McpLocalServerConfig = {
  type: 'local'
  command: string[]
  cwd?: string
  environment?: Record<string, string>
  enabled?: boolean
}

export type McpRemoteServerConfig = {
  type: 'remote'
  url: string
  headers?: Record<string, string>
  enabled?: boolean
}

export type McpServerConfig = McpLocalServerConfig | McpRemoteServerConfig

export type McpConfig = { servers: Record<string, McpServerConfig>; sources: string[] }

export type McpTool = {
  server: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

type JsonObject = Record<string, unknown>
type RpcReply = { ok: true; result: unknown } | { ok: false; error: string }
type PendingRequest = { resolve: (reply: RpcReply) => void; timer: NodeJS.Timeout }
type ToolTarget = { server: string; originalName: string }
type ServerState = {
  name: string
  config: McpServerConfig
  child: ChildProcess | null
  controller: AbortController | null
  sessionId: string | null
  starting: Promise<boolean> | null
  ready: boolean
  failed: boolean
  closed: boolean
  error?: string
  nextId: number
  pending: Map<number, PendingRequest>
  buffer: string
  tools: McpTool[]
}
type ConfigCandidate = { file: string; label: string }

const WIN = process.platform === 'win32'
const DEFAULT_TIMEOUT_MS = 20000
const MAX_TIMER_MS = 2_147_483_647
const MAX_ERROR_CHARS = 500
const MAX_OUTPUT_LINE = 4 * 1024 * 1024
const MAX_CONFIG_CHARS = 1024 * 1024
const MAX_FUNCTION_NAME = 64
const MAX_REMOTE_URL = 2048
const MAX_REMOTE_HEADERS = 32
const MAX_HEADER_VALUE = 4096
const SERVER_NAME = /^[A-Za-z0-9_-]{1,40}$/
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/
const ENV_PLACEHOLDER = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g
const SECRET_ENV =
  /(API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|FORTYTWO|OPENAI|ANTHROPIC|IMGN|CODEX|EXA_|TAVILY)/i

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string')
}

function json(value: unknown): string {
  return JSON.stringify(value)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return 'MCP request failed.'
}

function rpcErrorText(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error
  if (isRecord(error) && typeof error.message === 'string' && error.message.trim()) return error.message
  return 'MCP server returned an error.'
}

function matchesRpcId(value: unknown, id: number): boolean {
  if (typeof value === 'number' && Number.isFinite(value)) return value === id
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value) === id
  return false
}

function extractRpcReply(payload: unknown, id: number): RpcReply | undefined {
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const reply = extractRpcReply(item, id)
      if (reply) return reply
    }
    return undefined
  }
  if (!isRecord(payload)) return undefined
  if (typeof payload.method === 'string') return undefined
  if (!matchesRpcId(payload.id, id)) return undefined
  if (payload.error !== undefined && payload.error !== null) {
    return { ok: false, error: rpcErrorText(payload.error) }
  }
  return { ok: true, result: payload.result }
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // body already closed or unreadable
  }
}

function sanitizeFunctionPart(text: string): string {
  return text.replace(/[^A-Za-z0-9_-]/g, '_')
}

function secretValues(environment?: Record<string, string>, headers?: Record<string, string>): string[] {
  const values = new Set<string>()
  const add = (key: string, value: string | undefined) => {
    if (!value || value.length < 6 || !SECRET_ENV.test(key)) return
    values.add(value)
  }
  for (const [key, value] of Object.entries(process.env)) add(key, value)
  if (environment) for (const [key, value] of Object.entries(environment)) add(key, value)
  if (headers) {
    for (const value of Object.values(headers)) {
      if (value && value.length >= 6) values.add(value)
    }
  }
  return [...values].sort((a, b) => b.length - a.length)
}

// Strip // and /* */ comments and trailing commas without touching string literals.
function stripJsonc(text: string): string {
  const source = text.replace(/^\uFEFF/, '')
  let commentsRemoved = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === '"') {
      let j = i + 1
      while (j < source.length) {
        const c = source[j]
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === '"') {
          j++
          break
        }
        j++
      }
      commentsRemoved += source.slice(i, j)
      i = j
    } else if (ch === '/' && source[i + 1] === '/') {
      i += 2
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i++
    } else if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 2
      commentsRemoved += ' '
    } else {
      commentsRemoved += ch
      i++
    }
  }

  let out = ''
  i = 0
  while (i < commentsRemoved.length) {
    const ch = commentsRemoved[i]
    if (ch === '"') {
      let j = i + 1
      while (j < commentsRemoved.length) {
        const c = commentsRemoved[j]
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === '"') {
          j++
          break
        }
        j++
      }
      out += commentsRemoved.slice(i, j)
      i = j
    } else if (ch === ',') {
      let j = i + 1
      while (j < commentsRemoved.length && /\s/.test(commentsRemoved[j])) j++
      if (commentsRemoved[j] === '}' || commentsRemoved[j] === ']') {
        i++
      } else {
        out += ch
        i++
      }
    } else {
      out += ch
      i++
    }
  }
  return out
}

function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(stripJsonc(text))
  } catch {
    return undefined
  }
}

function localServerConfig(value: unknown): McpLocalServerConfig | undefined {
  if (!isRecord(value) || value.type !== 'local' || value.enabled === false) return
  const command = value.command
  if (!isStringArray(command) || command.length === 0) return
  if (!command[0] || command.some((part) => part.includes('\0'))) return

  const config: McpLocalServerConfig = { type: 'local', command: [...command] }
  if (value.enabled === true) config.enabled = true
  if (value.cwd !== undefined) {
    if (typeof value.cwd !== 'string' || !value.cwd || value.cwd.includes('\0')) return
    config.cwd = value.cwd
  }
  if (value.environment !== undefined) {
    if (!isRecord(value.environment)) return
    const environment: Record<string, string> = {}
    for (const [key, item] of Object.entries(value.environment)) {
      if (!key || key.includes('=') || key.includes('\0')) return
      if (typeof item !== 'string' || item.includes('\0')) return
      environment[key] = item
    }
    config.environment = environment
  }
  return config
}

function expandHeaderValue(value: string): string | null | undefined {
  let missing = false
  const expanded = value.replace(ENV_PLACEHOLDER, (_match: string, name: string) => {
    const replacement = process.env[name]
    if (replacement === undefined) {
      missing = true
      return ''
    }
    return replacement
  })
  if (missing) return null
  if (expanded.length > MAX_HEADER_VALUE || /[\u0000\r\n]/.test(expanded)) return undefined
  return expanded
}

function remoteServerConfig(value: unknown): McpRemoteServerConfig | undefined {
  if (!isRecord(value) || value.enabled === false) return
  const url = value.url
  if (typeof url !== 'string' || !url || url.length > MAX_REMOTE_URL || url.includes('\0')) return
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return
  if (parsed.username || parsed.password) return
  if (!parsed.hostname) return

  const config: McpRemoteServerConfig = { type: 'remote', url }
  if (value.enabled === true) config.enabled = true
  if (value.headers !== undefined) {
    if (!isRecord(value.headers)) return
    const entries = Object.entries(value.headers)
    if (entries.length > MAX_REMOTE_HEADERS) return
    const headers: Record<string, string> = {}
    for (const [key, item] of entries) {
      if (!HEADER_NAME.test(key)) return
      if (typeof item !== 'string' || item.length > MAX_HEADER_VALUE) return
      if (/[\u0000\r\n]/.test(item)) return
      const expanded = expandHeaderValue(item)
      if (expanded === undefined) return
      if (expanded === null) continue
      headers[key] = expanded
    }
    config.headers = headers
  }
  return config
}

function serverConfig(value: unknown): McpServerConfig | undefined {
  if (!isRecord(value)) return
  if (value.type === 'remote') return remoteServerConfig(value)
  return localServerConfig(value)
}

export async function loadMcpConfig(root: string, home: string): Promise<McpConfig> {
  const rootDir = typeof root === 'string' && root ? resolve(root) : ''
  const homeDir = typeof home === 'string' && home ? resolve(home) : ''
  const candidates: ConfigCandidate[] = []
  if (homeDir) {
    candidates.push(
      {
        file: join(homeDir, '.config', 'opencode', 'opencode.json'),
        label: '~/.config/opencode/opencode.json',
      },
      {
        file: join(homeDir, '.config', 'opencode', 'opencode.jsonc'),
        label: '~/.config/opencode/opencode.jsonc',
      },
    )
  }
  if (rootDir) {
    candidates.push(
      { file: join(rootDir, 'opencode.json'), label: 'opencode.json' },
      { file: join(rootDir, 'opencode.jsonc'), label: 'opencode.jsonc' },
      { file: join(rootDir, '.opencode', 'opencode.json'), label: '.opencode/opencode.json' },
      { file: join(rootDir, '.opencode', 'opencode.jsonc'), label: '.opencode/opencode.jsonc' },
    )
  }

  const merged = new Map<string, unknown>()
  const origin = new Map<string, string>()
  const processed: string[] = []
  for (const candidate of candidates) {
    let text: string
    try {
      text = await readFile(candidate.file, 'utf8')
    } catch {
      continue
    }
    if (text.length > MAX_CONFIG_CHARS) continue
    const parsed = parseJsonc(text)
    if (!isRecord(parsed) || !isRecord(parsed.mcp)) continue
    const mcp = parsed.mcp
    let entries: Record<string, unknown>
    if (Object.hasOwn(mcp, 'servers')) {
      if (!isRecord(mcp.servers)) continue
      entries = mcp.servers
    } else {
      entries = mcp
    }
    processed.push(candidate.label)
    for (const [name, value] of Object.entries(entries)) {
      merged.set(name, value)
      origin.set(name, candidate.label)
    }
  }

  const servers: Array<[string, McpServerConfig]> = []
  const contributing = new Set<string>()
  for (const [name, value] of merged) {
    if (!SERVER_NAME.test(name)) continue
    const config = serverConfig(value)
    if (!config) continue
    servers.push([name, config])
    const label = origin.get(name)
    if (label) contributing.add(label)
  }
  const sources = processed.filter((label) => contributing.has(label))
  return { servers: Object.fromEntries(servers), sources }
}

function killChild(child: ChildProcess): void {
  const pid = child.pid
  if (WIN && typeof pid === 'number') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      killer.on('error', () => {
        // taskkill is best effort
      })
    } catch {
      // ignore
    }
  }
  try {
    child.kill()
  } catch {
    // already exited
  }
}

export class McpHub {
  private readonly states = new Map<string, ServerState>()
  private readonly cwd: string | undefined
  private readonly timeoutMs: number
  private readonly names = new Map<string, string>()
  private readonly usedNames = new Map<string, string>()
  private readonly reverse = new Map<string, ToolTarget>()
  private closed = false

  constructor(servers: Record<string, McpServerConfig>, options?: { cwd?: string; timeoutMs?: number }) {
    this.cwd = options?.cwd
    const timeout = options?.timeoutMs
    this.timeoutMs =
      typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0
        ? Math.min(timeout, MAX_TIMER_MS)
        : DEFAULT_TIMEOUT_MS
    for (const [name, config] of Object.entries(servers)) {
      if (!config || config.enabled === false) continue
      this.states.set(name, {
        name,
        config,
        child: null,
        controller: config.type === 'remote' ? new AbortController() : null,
        sessionId: null,
        starting: null,
        ready: false,
        failed: false,
        closed: false,
        nextId: 0,
        pending: new Map(),
        buffer: '',
        tools: [],
      })
    }
  }

  async listTools(): Promise<McpTool[]> {
    try {
      await this.discoverAll()
      return this.collectedTools()
    } catch {
      return []
    }
  }

  toolDefinitions(tools: McpTool[]): Array<{
    type: 'function'
    function: { name: string; description: string; parameters: Record<string, unknown> }
  }> {
    const definitions: Array<{
      type: 'function'
      function: { name: string; description: string; parameters: Record<string, unknown> }
    }> = []
    if (!Array.isArray(tools)) return definitions
    for (const tool of tools) {
      if (!isRecord(tool) || typeof tool.server !== 'string' || typeof tool.name !== 'string' || !tool.name)
        continue
      const name = this.registerToolName(tool.server, tool.name)
      const summary = typeof tool.description === 'string' ? tool.description.trim() : ''
      const description = summary ? summary : `MCP tool ${tool.name} from ${tool.server}`
      const schema = tool.inputSchema
      const parameters =
        isRecord(schema) && schema.type === 'object' ? schema : { type: 'object', properties: {} }
      definitions.push({
        type: 'function',
        function: { name, description: `${description}\n(Server: ${tool.server})`, parameters },
      })
    }
    return definitions
  }

  async call(toolName: string, args: unknown, signal?: AbortSignal): Promise<string> {
    try {
      if (signal?.aborted) return this.failMessage('MCP call was cancelled.')
      if (this.closed) return this.failMessage('MCP server is not available.')
      let target = typeof toolName === 'string' ? this.reverse.get(toolName) : undefined
      if (!target) {
        await this.discoverAll(signal)
        if (signal?.aborted) return this.failMessage('MCP call was cancelled.')
        target = typeof toolName === 'string' ? this.reverse.get(toolName) : undefined
      }
      if (!target) return this.failMessage('Unknown MCP tool.')
      if (signal?.aborted) return this.failMessage('MCP call was cancelled.')
      const state = this.states.get(target.server)
      if (!state || state.closed) return this.failMessage('MCP server is not available.')
      const ready = await this.waitReady(state, signal)
      if (!ready) {
        if (signal?.aborted) return this.failMessage('MCP call was cancelled.')
        return this.failMessage(state.error ?? 'MCP server is not available.', state)
      }
      const callArgs = args !== null && typeof args === 'object' ? args : {}
      const reply = await this.request(
        state,
        'tools/call',
        { name: target.originalName, arguments: callArgs },
        signal,
      )
      if (!reply.ok) return this.failMessage(reply.error, state)
      return this.formatResult(state, target.originalName, reply.result)
    } catch (error) {
      return this.failMessage(errorMessage(error))
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const state of this.states.values()) {
      state.closed = true
      state.ready = false
      state.failed = true
      if (!state.error) state.error = 'MCP server was closed.'
      const controller = state.controller
      if (controller && !controller.signal.aborted) controller.abort()
      const child = state.child
      state.child = null
      this.failPending(state, 'MCP server was closed.')
      if (child) killChild(child)
    }
  }

  private async discoverAll(signal?: AbortSignal): Promise<void> {
    if (this.closed) return
    const states = [...this.states.values()].filter((state) => !state.closed)
    await Promise.all(states.map((state) => this.waitReady(state, signal)))
  }

  private collectedTools(): McpTool[] {
    if (this.closed) return []
    const tools: McpTool[] = []
    for (const state of this.states.values()) {
      if (state.ready) tools.push(...state.tools)
    }
    return tools
  }

  private registerToolName(server: string, toolName: string): string {
    const name = this.functionNameFor(server, toolName)
    this.reverse.set(name, { server, originalName: toolName })
    return name
  }

  private functionNameFor(server: string, toolName: string): string {
    const key = server + '\0' + toolName
    const existing = this.names.get(key)
    if (existing) return existing
    const base = 'mcp_' + sanitizeFunctionPart(server) + '_' + sanitizeFunctionPart(toolName)
    let candidate = base
    if (candidate.length > MAX_FUNCTION_NAME || this.usedNames.has(candidate)) {
      const digest = createHash('sha256').update(key).digest('hex')
      for (let length = 8; length <= 32; length += 4) {
        const suffix = '_' + digest.slice(0, length)
        candidate = base.slice(0, MAX_FUNCTION_NAME - suffix.length) + suffix
        if (!this.usedNames.has(candidate)) break
      }
      let counter = 1
      while (this.usedNames.has(candidate) || candidate.length > MAX_FUNCTION_NAME) {
        const suffix = '_' + digest.slice(0, 8) + '_' + String(counter++)
        candidate = base.slice(0, Math.max(0, MAX_FUNCTION_NAME - suffix.length)) + suffix
      }
    }
    this.names.set(key, candidate)
    this.usedNames.set(candidate, key)
    return candidate
  }

  private cleanError(message: string, state?: ServerState): string {
    let text = String(message)
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!text) text = 'MCP request failed.'
    const config = state?.config
    const environment = config?.type === 'local' ? config.environment : undefined
    const headers = config?.type === 'remote' ? config.headers : undefined
    for (const secret of secretValues(environment, headers)) {
      if (text.includes(secret)) text = text.split(secret).join('[redacted]')
    }
    if (text.length > MAX_ERROR_CHARS) text = text.slice(0, MAX_ERROR_CHARS - 1) + '…'
    return text
  }

  private failMessage(message: string, state?: ServerState): string {
    return json({ error: this.cleanError(message, state) })
  }

  private formatResult(state: ServerState, originalName: string, raw: unknown): string {
    if (!isRecord(raw)) return json({ text: '', server: state.name, tool: originalName })
    const texts: string[] = []
    const omitted: string[] = []
    if (Array.isArray(raw.content)) {
      const entries: unknown[] = raw.content
      for (const entry of entries) {
        if (!isRecord(entry)) {
          if (!omitted.includes('content')) omitted.push('content')
          continue
        }
        if (entry.type === 'text' && typeof entry.text === 'string') {
          texts.push(entry.text)
          continue
        }
        const kind =
          typeof entry.type === 'string' && /^[A-Za-z0-9_-]{1,20}$/.test(entry.type) ? entry.type : 'content'
        if (!omitted.includes(kind)) omitted.push(kind)
      }
    }
    let text = texts.join('\n')
    if (omitted.length) {
      const notes = omitted.map((kind) => `[${kind} omitted]`).join(' ')
      text = text ? text + '\n' + notes : notes
    }
    if (raw.isError === true) return this.failMessage(text || 'MCP tool returned an error.', state)
    return json({ text, server: state.name, tool: originalName })
  }

  private async waitReady(state: ServerState, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false
    if (state.ready) return true
    if (state.failed || state.closed) return false
    const started = this.ensureStarted(state)
    if (!signal) return await started
    return await new Promise<boolean>((resolvePromise) => {
      let settled = false
      function finish(value: boolean): void {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        resolvePromise(value)
      }
      function onAbort(): void {
        finish(false)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      started.then(
        (value) => finish(value),
        () => finish(false),
      )
    })
  }

  private ensureStarted(state: ServerState): Promise<boolean> {
    if (state.ready) return Promise.resolve(true)
    if (state.closed || state.failed) return Promise.resolve(false)
    if (!state.starting) {
      state.starting = this.runHandshake(state).catch(() => {
        this.failServer(state, 'MCP server failed.')
        return false
      })
    }
    return state.starting
  }

  private async runHandshake(state: ServerState): Promise<boolean> {
    if (this.closed || state.closed) return false
    const config = state.config
    if (config.type === 'remote') return await this.runRemoteHandshake(state, config)
    const command = config.command
    if (!Array.isArray(command) || command.length === 0 || typeof command[0] !== 'string' || !command[0]) {
      state.failed = true
      if (!state.error) state.error = 'MCP server failed to start.'
      return false
    }
    let child: ChildProcess
    try {
      child = spawn(command[0], command.slice(1), {
        cwd: config.cwd ?? this.cwd,
        env: { ...process.env, ...(config.environment ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch {
      state.failed = true
      if (!state.error) state.error = 'MCP server failed to start.'
      return false
    }
    state.child = child
    this.wireChild(state, child)

    const initialized = await this.request(state, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'LaserLab', version: '0.3.0-dev.0' },
    })
    if (state.closed || state.child !== child) return false
    if (!initialized.ok) {
      this.failServer(state, initialized.error)
      return false
    }
    this.notify(state, 'notifications/initialized')
    const listed = await this.request(state, 'tools/list', {})
    if (state.closed || state.child !== child) return false
    if (!listed.ok) {
      this.failServer(state, listed.error)
      return false
    }
    return this.applyToolList(state, listed.result)
  }

  private async runRemoteHandshake(state: ServerState, config: McpRemoteServerConfig): Promise<boolean> {
    if (this.closed || state.closed) return false
    const initialized = await this.remoteRequest(state, config, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'LaserLab', version: '0.3.0-dev.0' },
    })
    if (state.closed || this.closed) return false
    if (!initialized.ok) {
      this.failServer(state, initialized.error)
      return false
    }
    await this.notifyRemote(state, config, 'notifications/initialized')
    if (state.closed || this.closed) return false
    const listed = await this.remoteRequest(state, config, 'tools/list', {})
    if (state.closed || this.closed) return false
    if (!listed.ok) {
      this.failServer(state, listed.error)
      return false
    }
    return this.applyToolList(state, listed.result)
  }

  private applyToolList(state: ServerState, raw: unknown): boolean {
    if (!isRecord(raw) || !Array.isArray(raw.tools)) {
      this.failServer(state, 'MCP server returned an invalid tool list.')
      return false
    }
    const tools: McpTool[] = []
    const seen = new Set<string>()
    const items: unknown[] = raw.tools
    for (const item of items) {
      if (!isRecord(item) || typeof item.name !== 'string' || !item.name || seen.has(item.name)) continue
      seen.add(item.name)
      const description = typeof item.description === 'string' ? item.description : ''
      const inputSchema = isRecord(item.inputSchema) ? item.inputSchema : {}
      tools.push({ server: state.name, name: item.name, description, inputSchema })
    }
    state.tools = tools
    for (const tool of tools) this.registerToolName(tool.server, tool.name)
    state.ready = true
    return true
  }

  private async postRemote(
    state: ServerState,
    config: McpRemoteServerConfig,
    message: unknown,
    signal: AbortSignal,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(config.headers ?? {}),
    }
    const sessionId = state.sessionId
    if (sessionId) headers['Mcp-Session-Id'] = sessionId
    const response = await fetch(config.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(message),
      signal,
    })
    const nextSession = response.headers.get('mcp-session-id')
    if (nextSession) state.sessionId = nextSession
    return response
  }

  private async notifyRemote(
    state: ServerState,
    config: McpRemoteServerConfig,
    method: string,
  ): Promise<void> {
    const serverSignal = state.controller?.signal
    if (!serverSignal || serverSignal.aborted || state.closed || this.closed) return
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    serverSignal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    timer.unref()
    try {
      const response = await this.postRemote(state, config, { jsonrpc: '2.0', method }, controller.signal)
      await discardBody(response)
    } catch {
      // notifications are best effort
    } finally {
      clearTimeout(timer)
      serverSignal.removeEventListener('abort', onAbort)
    }
  }

  private remoteRequest(
    state: ServerState,
    config: McpRemoteServerConfig,
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<RpcReply> {
    return new Promise<RpcReply>((resolvePromise) => {
      if (signal?.aborted) {
        resolvePromise({ ok: false, error: 'MCP call was cancelled.' })
        return
      }
      const serverSignal = state.controller?.signal
      if (!serverSignal || state.closed || this.closed) {
        resolvePromise({ ok: false, error: state.error ?? 'MCP server is not available.' })
        return
      }
      if (serverSignal.aborted) {
        resolvePromise({ ok: false, error: state.error ?? 'MCP server was closed.' })
        return
      }
      const id = ++state.nextId
      const controller = new AbortController()
      let settled = false
      let timer: NodeJS.Timeout | undefined
      const finish = (reply: RpcReply): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onCallerAbort)
        serverSignal.removeEventListener('abort', onServerAbort)
        resolvePromise(reply)
      }
      const onCallerAbort = (): void => {
        finish({ ok: false, error: 'MCP call was cancelled.' })
        controller.abort()
      }
      const onServerAbort = (): void => {
        finish({ ok: false, error: state.error ?? 'MCP server was closed.' })
        controller.abort()
      }
      timer = setTimeout(() => {
        finish({ ok: false, error: 'MCP server timed out.' })
        controller.abort()
      }, this.timeoutMs)
      timer.unref()
      signal?.addEventListener('abort', onCallerAbort, { once: true })
      serverSignal.addEventListener('abort', onServerAbort, { once: true })
      const message = { jsonrpc: '2.0', id, method, params }
      void this.dispatchRemote(state, config, message, id, controller.signal).then(
        (reply) => finish(reply),
        (error: unknown) => finish({ ok: false, error: errorMessage(error) }),
      )
    })
  }

  private async dispatchRemote(
    state: ServerState,
    config: McpRemoteServerConfig,
    message: unknown,
    id: number,
    signal: AbortSignal,
  ): Promise<RpcReply> {
    const response = await this.postRemote(state, config, message, signal)
    if (!response.ok) {
      await discardBody(response)
      return { ok: false, error: `MCP server returned HTTP ${response.status}.` }
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.startsWith('application/json')) {
      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        return { ok: false, error: 'MCP server returned an invalid response.' }
      }
      const reply = extractRpcReply(payload, id)
      if (reply) return reply
      return { ok: false, error: 'MCP server returned an invalid response.' }
    }
    if (contentType.startsWith('text/event-stream')) {
      return await this.readSseReply(response, id, signal)
    }
    await discardBody(response)
    return { ok: false, error: 'MCP server returned an unsupported response.' }
  }

  private async readSseReply(response: Response, id: number, signal: AbortSignal): Promise<RpcReply> {
    const body = response.body
    if (!body) return { ok: false, error: 'MCP server returned an invalid response.' }
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let dataLines: string[] = []

    const consumeData = (): RpcReply | undefined => {
      if (dataLines.length === 0) return undefined
      const data = dataLines.join('\n')
      if (!data.trim()) {
        dataLines = []
        return undefined
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(data)
      } catch {
        // multi-line JSON payload may continue on the next data line
        return undefined
      }
      dataLines = []
      return extractRpcReply(parsed, id)
    }

    const processEvent = (): RpcReply | undefined => {
      if (dataLines.length === 0) return undefined
      const data = dataLines.join('\n')
      dataLines = []
      if (!data.trim()) return undefined
      let parsed: unknown
      try {
        parsed = JSON.parse(data)
      } catch {
        return undefined
      }
      return extractRpcReply(parsed, id)
    }

    const processLine = (rawLine: string): RpcReply | undefined => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
      if (line === '') return processEvent()
      if (line.startsWith(':')) return undefined
      const colon = line.indexOf(':')
      const field = colon >= 0 ? line.slice(0, colon) : line
      let value = colon >= 0 ? line.slice(colon + 1) : ''
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'data') {
        dataLines.push(value)
        return consumeData()
      }
      return undefined
    }

    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) {
          buffer += decoder.decode()
          const remaining = buffer
          buffer = ''
          if (remaining) {
            for (const line of remaining.split('\n')) {
              const reply = processLine(line)
              if (reply) return reply
            }
          }
          const reply = processEvent()
          if (reply) return reply
          return { ok: false, error: 'MCP server closed the stream without a response.' }
        }
        buffer += decoder.decode(chunk.value, { stream: true })
        if (buffer.length > MAX_OUTPUT_LINE) {
          return { ok: false, error: 'MCP server response was too large.' }
        }
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          const reply = processLine(line)
          if (reply) return reply
          newline = buffer.indexOf('\n')
        }
      }
    } catch (error) {
      if (signal.aborted) return { ok: false, error: 'MCP call was cancelled.' }
      return { ok: false, error: errorMessage(error) }
    } finally {
      try {
        void reader.cancel().catch(() => {
          // stream already closed
        })
      } catch {
        // stream already closed
      }
      try {
        reader.releaseLock()
      } catch {
        // reader already released
      }
    }
  }

  private wireChild(state: ServerState, child: ChildProcess): void {
    const onGone = (message: string) => {
      if (state.child === child) state.child = null
      this.failPending(state, message)
      if (!state.closed) {
        state.ready = false
        state.failed = true
        if (!state.error) state.error = message
      }
    }
    if (child.stdout) {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => this.onStdout(state, chunk))
    }
    child.stderr?.resume()
    child.stdin?.on('error', () => {
      // write failures surface through pending requests and the close handler
    })
    child.once('error', () => onGone('MCP server failed to start.'))
    child.once('close', () => onGone('MCP server exited.'))
  }

  private onStdout(state: ServerState, chunk: string): void {
    state.buffer += chunk
    let newline = state.buffer.indexOf('\n')
    while (newline >= 0) {
      const line = state.buffer.slice(0, newline).trim()
      state.buffer = state.buffer.slice(newline + 1)
      if (line) this.onMessage(state, line)
      newline = state.buffer.indexOf('\n')
    }
    if (state.buffer.length > MAX_OUTPUT_LINE) state.buffer = ''
  }

  private onMessage(state: ServerState, line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    if (!isRecord(parsed)) return
    if (typeof parsed.method === 'string') return
    let id: number | null = null
    if (typeof parsed.id === 'number' && Number.isFinite(parsed.id)) id = parsed.id
    else if (typeof parsed.id === 'string' && /^\d+$/.test(parsed.id)) id = Number(parsed.id)
    if (id === null) return
    const pending = state.pending.get(id)
    if (!pending) return
    if (parsed.error !== undefined && parsed.error !== null) {
      pending.resolve({ ok: false, error: rpcErrorText(parsed.error) })
    } else {
      pending.resolve({ ok: true, result: parsed.result })
    }
  }

  private notify(state: ServerState, method: string): void {
    const stdin = state.child?.stdin
    if (!stdin || stdin.destroyed || !stdin.writable) return
    try {
      stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n')
    } catch {
      // the pending tools/list request fails when the child closes
    }
  }

  private request(
    state: ServerState,
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<RpcReply> {
    if (state.config.type === 'remote') return this.remoteRequest(state, state.config, method, params, signal)
    return this.localRequest(state, method, params, signal)
  }

  private localRequest(
    state: ServerState,
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<RpcReply> {
    return new Promise<RpcReply>((resolvePromise) => {
      if (signal?.aborted) {
        resolvePromise({ ok: false, error: 'MCP call was cancelled.' })
        return
      }
      const stdin = state.child?.stdin
      if (state.closed || !stdin || stdin.destroyed || !stdin.writable) {
        resolvePromise({ ok: false, error: state.error ?? 'MCP server is not available.' })
        return
      }
      const id = ++state.nextId
      let settled = false
      let timer: NodeJS.Timeout | undefined
      function finish(reply: RpcReply): void {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        state.pending.delete(id)
        resolvePromise(reply)
      }
      function onAbort(): void {
        finish({ ok: false, error: 'MCP call was cancelled.' })
      }
      timer = setTimeout(() => finish({ ok: false, error: 'MCP server timed out.' }), this.timeoutMs)
      timer.unref()
      state.pending.set(id, { resolve: finish, timer })
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      } catch {
        finish({ ok: false, error: state.error ?? 'MCP server is not running.' })
      }
    })
  }

  private failPending(state: ServerState, error: string): void {
    if (state.pending.size === 0) return
    for (const entry of [...state.pending.values()]) entry.resolve({ ok: false, error })
  }

  private failServer(state: ServerState, error: string): void {
    if (!state.error) state.error = error
    state.failed = true
    state.ready = false
    const controller = state.controller
    if (controller && !controller.signal.aborted) controller.abort()
    const child = state.child
    state.child = null
    this.failPending(state, error)
    if (child) killChild(child)
  }
}
