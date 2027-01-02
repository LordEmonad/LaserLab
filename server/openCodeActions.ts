import type { AgentRun, Conversation } from '../chat'
import { observation, toolEvent } from './agentRuns'
import {
  agentToolDefs,
  globFilesTool,
  grepFilesTool,
  readFileTool,
  runShellTool,
  shellResultPreview,
} from './agentTools'
import { applyAgentEdits, type AgentStaging } from './agentWorkspace'
import { codeTools, editFormat } from './chatCode'
import { chatProviderKey, MODELS } from './model'
import { ModelError } from './modelStream'
import { createOpenCodeSnapshot, eligibleOpenCodePath } from './openCodeSnapshot'
import { sensitiveText, validateRepository } from './repoSource'
import * as store from './store'
import { contextFiles } from './testCopy'

type Options = {
  chat: Conversation
  root: string
  files: Map<string, string>
  masked: Set<string>
  signal: AbortSignal
  allowEdits: boolean
  allowShell: boolean
  update: () => void
}

type AgentState = { files: Map<string, string>; staging: AgentStaging }
type Tool = { name: string; description: string; inputSchema: object }
const tokenPattern = /^call_[a-f0-9]{24}$/
const unavailable = 'This OpenCode action is no longer authorized.'
function deny(): never {
  throw new ModelError(unavailable)
}
const error = (message: string) => JSON.stringify({ error: message })

function schema(name: string, description: string, parameters: Record<string, unknown>): Tool {
  return {
    name,
    description,
    inputSchema: {
      ...parameters,
      properties: { ...(parameters.properties as object), __ll_call: { type: 'string' } },
      required: [...(parameters.required as string[]), '__ll_call'],
      additionalProperties: false,
    },
  }
}

function toolList(edits: boolean, shell: boolean) {
  const tools = agentToolDefs
    .filter(({ function: f }) => f.name !== 'run_shell' || shell)
    .map(({ function: f }) => schema(f.name, f.description, f.parameters))
  if (edits) {
    const parameters = codeTools.find(({ function: f }) => f.name === 'propose_edits')!.function.parameters
    const properties = parameters.properties as Record<string, object>
    tools.push(
      schema(
        'apply_edits',
        'Validate and write authorized edits to the live project. ' +
          editFormat +
          ' When staged, use include_staged=true with short corrections, or edits:[] to recheck after another worker adds dependencies.',
        {
          ...parameters,
          properties: {
            edits: { ...properties.edits, minItems: 0 },
            retry_file: { type: 'string', description: 'Only with edits:[] after a missing file error.' },
            include_staged: { type: 'boolean', description: 'Retry only your previous staged edits.' },
          },
        },
      ),
    )
  }
  return tools
}

// MCP delivery and the session event travel over different local connections.
// An opaque id can authorize exactly one invocation of its named tool.
function callers(names: Set<string>, signal: AbortSignal) {
  type Caller = { name: string; agent: AgentRun }
  const issued = new Map<string, Caller>()
  const claimed = new Set<string>()
  const waiting = new Map<string, () => void>()
  function register(token: string, agent: AgentRun, name: string) {
    if (
      signal.aborted ||
      !tokenPattern.test(token) ||
      !names.has(name) ||
      issued.has(token) ||
      (claimed.has(token) && !waiting.has(token))
    )
      deny()
    issued.set(token, { agent, name })
    waiting.get(token)?.()
  }
  async function take(token: string, name: string, stop: AbortSignal) {
    if (!tokenPattern.test(token) || claimed.has(token) || !names.has(name)) deny()
    claimed.add(token)
    if (!issued.has(token))
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          waiting.delete(token)
          stop.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, 5000)
        waiting.set(token, done)
        stop.addEventListener('abort', done, { once: true })
        if (stop.aborted) done()
      })
    const caller = issued.get(token)
    issued.delete(token)
    if (!caller || caller.name !== name || stop.aborted) deny()
    return caller.agent
  }
  return { register, take }
}

function visibleFiles(files: ReadonlyMap<string, string>, masked: ReadonlySet<string>) {
  return new Map([...files].filter(([file]) => !masked.has(file) && eligibleOpenCodePath(file)))
}

export function createOpenCodeActions(opts: Options) {
  const { chat, root, files, masked, update } = opts
  const turn = chat.turns.at(-1)!
  const { project, model, id: turnId } = turn
  const chatId = chat.id
  const key = chatProviderKey(model)
  const edits = () => opts.allowEdits && !turn.planMode && !!(turn.allowAgentEdits || turn.job?.yolo)
  const shell = (agent?: AgentRun) =>
    opts.allowShell &&
    !turn.planMode &&
    !!(turn.allowAgentShell || turn.job?.yolo || (!agent?.parent && turn.shell))
  const tools = toolList(edits(), shell())
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, opts.signal])
  const calls = callers(new Set(tools.map((t) => t.name)), signal)
  const states = new Map<AgentRun, AgentState>()
  let order = 0
  let projection: Awaited<ReturnType<typeof createOpenCodeSnapshot>> | undefined
  let queue: Promise<void> = Promise.resolve()

  function writable(agent: AgentRun) {
    let owner: AgentRun | undefined = agent
    const visited = new Set<AgentRun>()
    while (owner) {
      if (
        visited.has(owner) ||
        owner.mode !== 'work' ||
        /^(?:explore|reviewer)$/i.test(owner.specialist ?? owner.agent)
      )
        return false
      visited.add(owner)
      const parent: string | undefined = owner.parent
      if (!parent) return true
      owner = turn.agents?.find((row) => row.id === parent)
    }
    return false
  }

  function guard(agent: AgentRun, name: string, stop: AbortSignal) {
    if (
      stop.aborted ||
      signal.aborted ||
      chat.id !== chatId ||
      turn.id !== turnId ||
      chat.turns.at(-1) !== turn ||
      turn.end ||
      turn.projectSwitch ||
      turn.engine !== 'opencode' ||
      turn.project !== project ||
      turn.model !== model ||
      !key ||
      !MODELS.some((m) => m === model) ||
      chatProviderKey(model) !== key ||
      !turn.agents?.includes(agent) ||
      agent.end ||
      agent.status !== 'running' ||
      (name === 'apply_edits' && (!edits() || !writable(agent))) ||
      (name === 'run_shell' && (!shell(agent) || !writable(agent))) ||
      !store.projects().some((p) => p.id === project && p.kind === 'repository' && p.target === root) ||
      !store.chatList().some((c) => c.id === chat.id && c.updated === chat.updated)
    )
      deny()
  }

  function state(agent: AgentRun) {
    let row = states.get(agent)
    if (!row) {
      row = { files: new Map(files), staging: {} }
      states.set(agent, row)
    }
    return row
  }
  function register(token: string, agent: AgentRun, name: string) {
    if (!turn.agents?.includes(agent)) deny()
    calls.register(token, agent, name)
    state(agent)
  }
  async function invalidate() {
    const old = projection
    projection = undefined
    await old?.close()
  }

  // The generic search helpers can include hidden paths when explicitly
  // requested. Restrict them to the filtered projection, never the host tree.
  async function read(name: string, args: Record<string, unknown>, row: AgentState, stop: AbortSignal) {
    if (!projection) projection = await createOpenCodeSnapshot(visibleFiles(files, masked), stop)
    const { dir } = projection
    let result: string
    if (name === 'read_file') {
      const file = args.path
      if (typeof file !== 'string' || !projection.files.has(file))
        return error('File not available in the project source.')
      result = await readFileTool(dir, args as Parameters<typeof readFileTool>[1])
      if (!JSON.parse(result).error) {
        const current = projection.files.get(file)!
        if (row.files.get(file) !== current) {
          if (row.staging.plan?.edits.some((e) => e.file === file)) delete row.staging.plan
          delete row.staging.missingFile
          row.files.set(file, current)
        }
      }
    } else if (name === 'glob_files')
      result = await globFilesTool(dir, args as Parameters<typeof globFilesTool>[1])
    else result = await grepFilesTool(dir, args as Parameters<typeof grepFilesTool>[1])
    return result
  }

  async function apply(args: Record<string, unknown>, agent: AgentRun, row: AgentState, stop: AbortSignal) {
    const result = await applyAgentEdits({
      root,
      files: row.files,
      projectFiles: files,
      masked,
      input: args,
      signal: stop,
      staging: row.staging,
      yolo: turn.job?.yolo,
      guard: () => guard(agent, 'apply_edits', stop),
      save(patch) {
        const changes = (agent.changes ??= [])
        patch.appliedOrder = ++order
        changes.push(patch)
        try {
          if (
            Buffer.byteLength(JSON.stringify(chat)) > 46 * 1024 * 1024 ||
            !store.checkpointChat(chat, 'draft')
          )
            deny()
        } catch (e) {
          changes.pop()
          throw e
        }
        for (const f of patch.files ?? []) files.set(f.file, f.after)
      },
    })
    if (JSON.parse(result).status === 'applied') await invalidate()
    return result
  }

  async function command(
    args: Record<string, unknown>,
    agent: AgentRun,
    row: AgentState,
    stop: AbortSignal,
    output: (value: string) => void,
  ) {
    const monitor = new AbortController()
    const running = AbortSignal.any([stop, monitor.signal])
    const current = () => {
      try {
        guard(agent, 'run_shell', stop)
        return true
      } catch {
        monitor.abort()
        return false
      }
    }
    const timer = setInterval(current, 250)
    try {
      return await runShellTool(root, args as Parameters<typeof runShellTool>[1], {
        allowed: true,
        signal: running,
        onOutput(text) {
          if (current()) output(observation(text, 8192))
        },
      })
    } finally {
      clearInterval(timer)
      // Even a failed or interrupted command can change files. Never continue
      // from the pre-command projection if a complete refresh is impossible.
      if (!signal.aborted)
        try {
          await invalidate()
          guard(agent, 'run_shell', signal)
          const fresh = await contextFiles(root, signal)
          guard(agent, 'run_shell', signal)
          if (fresh.notice) throw new ModelError('The project scan is incomplete.')
          for (const file of fresh.masked) masked.add(file)
          const next = visibleFiles(fresh.files, masked)
          files.clear()
          for (const [file, text] of next) files.set(file, text)
          for (const state of states.values()) {
            if (state.staging.plan?.edits.some((e) => files.get(e.file) !== state.files.get(e.file)))
              delete state.staging.plan
            delete state.staging.missingFile
          }
          row.files = new Map(files)
        } catch {
          controller.abort()
          deny()
        }
    }
  }

  function validPath(file: unknown, folder = false) {
    return (
      typeof file === 'string' &&
      !file.startsWith('~') &&
      eligibleOpenCodePath(file, folder) &&
      ![...masked].some((f) => f.toLowerCase() === file.toLowerCase())
    )
  }

  async function execute(agent: AgentRun, name: string, args: Record<string, unknown>, stop: AbortSignal) {
    guard(agent, name, stop)
    if ((await validateRepository(root, true)) !== root) deny()
    guard(agent, name, stop)
    const row = state(agent)
    const raw = JSON.stringify(args)
    function rejectInput(message: string) {
      if (name === 'apply_edits') row.staging = {}
      return error(message)
    }
    if (
      raw.includes('__ll_call') ||
      /\bcall_[a-f0-9]{24}\b/.test(raw) ||
      sensitiveText(raw) ||
      Object.values(args).some((v) => typeof v === 'string' && sensitiveText(v))
    )
      return rejectInput('Private or invalid arguments were blocked.')
    if (name === 'apply_edits') {
      if (
        !Array.isArray(args.edits) ||
        args.edits.some((e) => !e || typeof e !== 'object' || ('file' in e && !validPath(e.file))) ||
        ('retry_file' in args && !validPath(args.retry_file))
      )
        return rejectInput('Choose an eligible project source path.')
    } else if ('path' in args && args.path !== '.' && !validPath(args.path, name !== 'read_file'))
      return error('Choose an eligible project source path.')
    const summary =
      name === 'apply_edits'
        ? JSON.stringify({
            edits: (args.edits as { file?: string }[]).map((e) => e.file),
            retry_file: args.retry_file,
            include_staged: args.include_staged,
          })
        : raw
    const finish = toolEvent(agent.activity, name, summary, name === 'run_shell' ? 8192 : 3000)
    const event = agent.activity.at(-1)!
    try {
      update()
      guard(agent, name, stop)
      const result =
        name === 'apply_edits'
          ? await apply(args, agent, row, stop)
          : name === 'run_shell'
            ? await command(args, agent, row, stop, (text) => {
                event.result = text
                update()
              })
            : await read(name, args, row, stop)
      guard(agent, name, stop)
      if (name === 'run_shell') {
        const preview = shellResultPreview(result)
        const text = observation(preview.text, 8192)
        finish(text, preview.problem)
        if (!store.checkpointChat(chat, 'draft')) deny()
        const { exitCode, timedOut, aborted } = JSON.parse(result)
        return JSON.stringify({ exitCode, timedOut, aborted, output: text, problem: preview.problem })
      }
      // Sanitize decoded strings rather than invalidating escaped tool JSON.
      const safe = JSON.stringify(JSON.parse(result), (_, v) =>
        typeof v === 'string' ? observation(v, 20000) : v,
      )
      const content = safe.length <= 64000 ? safe : error('Tool output is too large. Narrow the request.')
      finish(content)
      return content
    } catch (e) {
      const message = stop.aborted
        ? 'Action stopped.'
        : e instanceof ModelError
          ? observation(
              e.message.replace(
                /(?:Draft retained for this turn\. )?Use repair_edit with index \d+[^.]*\.(?: Omit after to reuse it, or replace both fields\.)?/,
                'Correct this edit and resubmit the batch with apply_edits.',
              ),
              1024,
            )
          : 'The project action could not finish.'
      finish(message, true)
      guard(agent, name, stop)
      return error(message)
    } finally {
      update()
    }
  }

  async function call(name: string, input: unknown, client?: AbortSignal): Promise<string> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) deny()
    const { __ll_call, ...args } = input as Record<string, unknown>
    if (typeof __ll_call !== 'string') deny()
    const stop = client ? AbortSignal.any([signal, client]) : signal
    const agent = await calls.take(__ll_call, name, stop)
    // File reads see a complete state between mutations. A queued action must
    // still own its turn, project and permission when it reaches the front.
    const next = queue.then(() => execute(agent, name, args, stop))
    queue = next.then(
      () => {},
      () => {},
    )
    return next
  }
  async function close() {
    controller.abort()
    await queue
    await invalidate()
  }
  return { tools, register, call, close }
}
