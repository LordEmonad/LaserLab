import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AgentLimits, AgentRun, ChatTurn, CodePatch, Conversation, TurnEvent } from '../chat'
import { availableBudget, type Settings } from '../shared'
import { privateDelegation } from '../mediaPlan'
import type { ProjectAgent, AgentPermission } from './agents'
import { editPlan, preparePatch, type EditPlan } from './chatCode'
import { monitoringRequested, reviewGoal } from './agentJob'
import { runSubagent } from './subagent'
import { CHAT_CATALOG } from './model'
import { ModelError } from './modelStream'
import { redact } from './modelPrivacy'
import { hasProviderSecret } from './providerPrivacy'
import { applyAgentEdits } from './agentWorkspace'
import { runShellTool } from './agentTools'
import { sensitiveText, validateRepository } from './repoSource'
import * as store from './store'

export const agentLimits = z
  .strictObject({
    depth: z.number().int().min(0).max(3),
    total: z.number().int().min(1).max(12),
    parallel: z.number().int().min(1).max(4),
  })
  .refine((v) => v.parallel <= v.total)
const defaults: AgentLimits = { depth: 2, total: 8, parallel: 3 }
const taskInput = z.strictObject({
  description: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(20000),
  agent: z.string().max(80).optional(),
  mode: z.enum(['research', 'draft', 'work']).optional(),
  background: z.boolean().optional(),
  resume: z.uuid().optional(),
})
export const controlInput = z.strictObject({
  chat: z.uuid(),
  turn: z.uuid(),
  id: z.uuid(),
  action: z.enum(['pause', 'resume', 'steer', 'stop']),
  text: z.string().trim().min(1).max(4000).optional(),
})
export type AgentTask = z.infer<typeof taskInput>
type Options = {
  resumeIds?: () => string[]
  detach?: (task: AgentTask, coordinator: AgentRuns) => string
  chat: Conversation
  signal: AbortSignal
  start: Settings
  root?: string
  agents: ProjectAgent[]
  primary?: ProjectAgent
  editable?: { files: Map<string, string>; masked: ReadonlySet<string> }
  live: (force?: boolean) => void
  stale: () => boolean
}
type Worker = {
  run: AgentRun
  signal: AbortSignal
  abort: AbortController
  permissions: AgentPermission[]
  paused: boolean
  steering: string[]
  holding: boolean
  coding: boolean
  work: boolean
  drafts: Draft[]
  snapshot?: Map<string, string>
  descendantWrites: NonNullable<CodePatch['files']>
}
type Draft = { id: string; paths: string[]; plan: EditPlan }
const dollars = (n: number) => Math.round(n * 1e6) / 1e6
const failure = (error: string) => JSON.stringify({ error })
const unsafe = (v: string) =>
  v.includes('\0') || hasProviderSecret(v) || sensitiveText(v) || privateDelegation(v)
const denied = (permissions: AgentPermission[], names: string[], resource?: string) =>
  permissions.some((rule) => {
    if (rule.effect === 'allow' || (rule.action !== '*' && !names.includes(rule.action))) return false
    if (resource === undefined) return true
    const pattern = rule.resource
      .split('*')
      .map((x) => x.replace(/[.*+?^$()|[\]\\]/g, '\\$&'))
      .join('.*')
    return new RegExp('^' + pattern + '$', 'i').test(resource)
  })
const canRead = (rules: AgentPermission[], name: string) => {
  if (name === 'webfetch') return !denied(rules, ['webfetch', 'web'])
  const aliases =
    name === 'glob_files'
      ? ['glob', 'list']
      : name === 'grep_files' || name === 'search_source'
        ? ['grep', 'search']
        : name === 'diagnose_project'
          ? ['diagnostics']
          : []
  return !denied(rules, [name, 'read', ...aliases])
}
export function observation(value: string, max = 3000) {
  const safe = redact(value, '')
  if (sensitiveText(safe)) return '[Private content omitted]'
  return safe.length > max ? safe.slice(0, max) + '\n… (truncated)' : safe
}
export function toolEvent(events: TurnEvent[], name: string, args: string, limit = 3000) {
  const event: TurnEvent = {
    at: Date.now(),
    label: 'Tool · ' + name,
    tool: name,
    args: observation(args, Math.min(limit, 1800)),
  }
  events.push(event)
  return (result: string, problem = false) => {
    event.end = Date.now()
    event.result = observation(result, limit)
    if (problem || /^\s*\{\s*"error"\s*:/.test(result)) event.problem = true
  }
}

// Linked chats keep separate durable ledgers, but stay inside the originating
// request's total, parallelism and spending limits, even after the parent ends.
class AgentPool {
  occupied = 0
  spawned = 0
  waiting = new Set<() => void>()
  members = new Set<ChatTurn>()
  get cost() {
    return dollars(Array.from(this.members).reduce((n, t) => n + t.usage.cost, 0))
  }
  get hold() {
    return dollars(Array.from(this.members).reduce((n, t) => n + t.usage.hold, 0))
  }
}
// One tree belongs to one running turn. Only in-flight model requests consume
// a slot. A parent waiting for children never locks its own descendants out.
export class AgentRuns {
  readonly turn: ChatTurn
  readonly limits: AgentLimits
  private workers = new Map<string, Worker>()
  private writeOrder = 0
  private targets: ProjectAgent[]
  private drafts = new Map<string, Draft>()
  constructor(
    private opts: Options,
    private pool = new AgentPool(),
  ) {
    this.turn = opts.chat.turns.at(-1)!
    this.pool.members.add(this.turn)
    this.limits = this.turn.agentLimits ?? defaults
    this.targets = opts.agents.filter((a) => a.mode === 'subagent' || a.mode === 'all')
  }
  get spending() {
    return { cost: this.pool.cost, hold: this.pool.hold }
  }
  fork(chat: Conversation, signal: AbortSignal, live: Options['live']) {
    return new AgentRuns(
      {
        ...this.opts,
        chat,
        signal,
        live,
        stale: () => false,
        detach: undefined,
        editable: this.opts.editable && { ...this.opts.editable, files: new Map(this.opts.editable.files) },
      },
      this.pool,
    )
  }
  wake() {
    for (const cb of [...this.pool.waiting]) cb()
  }
  private wait(signal: AbortSignal, ms?: number) {
    signal.throwIfAborted()
    return new Promise<void>((resolve) => {
      const cb = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cb)
        this.pool.waiting.delete(cb)
        resolve()
      }
      const timer = ms === undefined ? undefined : setTimeout(cb, ms)
      this.pool.waiting.add(cb)
      signal.addEventListener('abort', cb, { once: true })
    })
  }
  private commit() {
    if (!store.checkpointChat(this.opts.chat, 'draft'))
      throw new ModelError('Conversation changed during delegation.')
    this.opts.live(true)
  }
  private log(run: AgentRun, label: string, detail?: string, problem = false) {
    run.activity.push({
      at: Date.now(),
      label,
      detail: detail ? observation(detail, 1000) : undefined,
      problem,
    })
  }
  private taskAllowed(rules: AgentPermission[], target: string) {
    return !denied(rules, ['task', 'subagent', 'delegate'], target)
  }
  canDraft(parent?: Worker, rules = parent?.permissions ?? this.opts.primary?.permissions ?? []) {
    return !!(
      this.opts.root &&
      this.opts.editable &&
      (!parent || parent.coding) &&
      !denied(rules, ['edit', 'write', 'submit_draft', 'propose_edits', 'read'])
    )
  }
  access(parent?: Worker, rules = parent?.permissions ?? this.opts.primary?.permissions ?? []) {
    const allowed = this.opts.root && !this.turn.planMode && (!parent || parent.work)
    const editBlocked = denied(rules, ['edit', 'write', 'apply_edits', 'read'])
    return {
      edit: !!(allowed && this.opts.editable && this.turn.allowAgentEdits && !editBlocked),
      shell: !!(
        allowed &&
        this.turn.allowAgentShell &&
        !editBlocked &&
        !denied(rules, ['run_shell', 'shell', 'bash', 'exec', 'command'])
      ),
    }
  }
  private guardProject(w: Worker) {
    this.guard(w)
    const project = store.projects().find((p) => p.id === this.turn.project && p.kind === 'repository')
    if (!project || project.target !== this.opts.root || this.turn.projectSwitch)
      throw new ModelError('The project changed. Start a fresh request in the intended folder.')
  }
  private async submittedEdits(w: Worker, files: Map<string, string>, input: unknown) {
    await this.gate(w)
    this.guardProject(w)
    return applyAgentEdits({
      root: this.opts.root!,
      input,
      signal: w.signal,
      files,
      projectFiles: this.opts.editable!.files,
      masked: this.opts.editable!.masked,
      yolo: this.turn.job?.yolo,
      guard: () => {
        this.guardProject(w)
        if (w.paused || !this.access(w).edit)
          throw new ModelError('Editing is no longer enabled for this worker.')
      },
      save: (patch) => {
        const changes = (w.run.changes ??= [])
        patch.appliedOrder = ++this.writeOrder
        changes.push(patch)
        try {
          if (Buffer.byteLength(JSON.stringify(this.opts.chat)) > 46 * 1024 * 1024)
            throw new ModelError('The change history is full. Start a new chat.')
          if (!store.checkpointChat(this.opts.chat, 'draft'))
            throw new ModelError('Could not save the agent change.')
        } catch (error) {
          changes.pop()
          throw error
        }
        for (const file of patch.files ?? []) this.opts.editable!.files.set(file.file, file.after)
        // Only ancestors follow this branch's writes. Peers keep their original
        // snapshots so a concurrent edit can never silently rebase onto ours.
        let parent = w.run.parent
        while (parent) {
          const owner = this.workers.get(parent)
          if (!owner) break
          if (owner.snapshot) owner.descendantWrites.push(...(patch.files ?? []))
          parent = owner.run.parent
        }
      },
    })
  }
  private async command(w: Worker, input: unknown, onOutput: (text: string) => void) {
    await this.gate(w)
    this.guardProject(w)
    const root = await validateRepository(this.opts.root!, true)
    await this.gate(w)
    this.guardProject(w)
    if (root !== this.opts.root || !this.access(w).shell)
      throw new ModelError('Command access is unavailable in this folder.')
    // runShellTool validates the entire argument object, filters the environment
    // and owns timeouts and process tree cancellation.
    return runShellTool(root, input as Parameters<typeof runShellTool>[1], {
      allowed: true,
      signal: w.signal,
      onOutput,
    })
  }
  private async submit(w: Worker, input: unknown) {
    this.guard(w)
    const { root, editable } = this.opts
    if (!w.coding || !editable || !root) throw new ModelError('Drafting is disabled.')
    const plan = editPlan('propose_edits', input)
    if (plan.edits.some((e) => editable.masked.has(e.file)) || hasProviderSecret(JSON.stringify(plan)))
      throw new ModelError('Leave credential-bearing files untouched.')
    const patch = await preparePatch(root, editable.files, plan, w.signal, false, true)
    this.guard(w)
    if (patch.blocked) throw new ModelError('Draft blocked. ' + patch.blocked)
    const id = w.run.id.slice(0, 12)
    const paths = patch.paths
    // A later submission from this worker replaces its own earlier proposal.
    w.drafts = [...w.drafts.filter((d) => d.id !== id), { id, paths, plan }]
    this.log(w.run, 'Draft prepared', paths.join(', '))
    return JSON.stringify({ id, paths, status: 'Prepared for the parent. No files have been written.' })
  }
  discardDrafts() {
    this.drafts.clear()
  }
  combineTools() {
    if (!this.drafts.size) return []
    return [
      {
        type: 'function',
        function: {
          name: 'combine_drafts',
          description:
            'Assemble the selected successful worker drafts into one reviewable patch. Select one or more draft IDs with disjoint file paths. Changes are checked against the original project. Nothing is written.',
          parameters: {
            type: 'object',
            properties: {
              ids: {
                type: 'array',
                items: { type: 'string', enum: [...this.drafts.keys()] },
                minItems: 1,
                uniqueItems: true,
              },
            },
            additionalProperties: false,
            required: ['ids'],
          },
        },
      },
    ]
  }
  combine(input: unknown) {
    if (this.opts.stale() || !this.canDraft())
      throw new ModelError('The request or permissions changed. Start a new proposal.')
    const { ids } = z.strictObject({ ids: z.array(z.string()).min(1).max(12) }).parse(input)
    const paths = new Set<string>()
    const edits = ids.flatMap((id) => {
      const draft = this.drafts.get(id)
      if (!draft) throw new ModelError('Unknown or expired agent draft.')
      for (const path of draft.paths) {
        const normalized = path.toLowerCase()
        if (paths.has(normalized))
          throw new ModelError(
            'Conflicting agent drafts target the same file. Select one or reconcile with propose_edits.',
          )
        paths.add(normalized)
      }
      return draft.plan.edits
    })
    return editPlan('propose_edits', { edits })
  }
  tool(parent?: Worker) {
    if ((parent?.run.depth ?? 0) >= this.limits.depth || this.pool.spawned >= this.limits.total) return
    const rules = parent?.permissions ?? this.opts.primary?.permissions ?? []
    const { edit, shell } = this.access(parent)
    const work = edit || shell
    const draft = this.canDraft(parent) && !this.turn.background && !this.turn.job
    const detach = !parent && !!this.opts.detach
    const ids = detach ? this.opts.resumeIds?.() : undefined
    const named = this.targets.filter((a) => this.taskAllowed(rules, a.name))
    const generic = this.taskAllowed(rules, 'research')
    if (!generic && !named.length) return
    const readOnly = work
      ? named
          .filter((a) => {
            const granted = this.access(parent, [...rules, ...a.permissions])
            return !granted.edit && !granted.shell
          })
          .map((a) => a.name)
      : []
    const specialistHint =
      (work && generic
        ? ' For ordinary implementation use mode="work" and omit the optional agent field.'
        : '') +
      (readOnly.length ? ' Read-only specialists cannot use work mode: ' + readOnly.join(', ') + '.' : '')
    return {
      type: 'function',
      function: {
        name: 'task',
        description:
          'Start one independent subagent with its own context. Issue multiple task calls in the same response for parallel work. Keep each assignment concise and self-contained. Include every applicable user restriction, especially allowed commands and file scope. ' +
          (this.opts.root
            ? 'It can inspect allowed project files.'
            : 'No project is open. Use analysis of the supplied prompt only.') +
          (work
            ? ' The user granted mode="work" for ' +
              [
                edit ? 'apply_edits (immediate checked file changes)' : '',
                shell ? 'run_shell (run real commands)' : '',
              ]
                .filter(Boolean)
                .join(' and ') +
              '. Use it for requested actions.' +
              specialistHint
            : '') +
          (draft
            ? ' Use mode="draft" to prepare a proposal for review only. Assign non-overlapping files.'
            : '') +
          (detach
            ? ' Use background=true only for explicit asynchronous or background work. It returns immediately with a linked chat. Do not use draft mode for background work.'
            : '') +
          ((parent?.run.depth ?? 0) + 1 < this.limits.depth
            ? ' It may delegate a narrower task if explicitly needed.'
            : ' It cannot delegate further.'),
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            description: { type: 'string', description: 'Short task title, up to 200 characters' },
            prompt: {
              type: 'string',
              description: 'Self-contained assignment and relevant facts, up to 20,000 characters',
            },
            ...(work || draft
              ? {
                  mode: {
                    type: 'string',
                    enum: ['research', ...(draft ? ['draft'] : []), ...(work ? ['work'] : [])],
                    description:
                      'Default research is read-only. Use work only for explicitly requested actions.',
                  },
                }
              : {}),
            ...(detach
              ? {
                  background: {
                    type: 'boolean',
                    description: 'Return immediately and let a separate agent chat continue.',
                  },
                }
              : {}),
            ...(ids?.length
              ? {
                  resume: {
                    type: 'string',
                    enum: ids,
                    description:
                      'With background=true, continue an idle linked agent in its existing chat. Keep the same specialist. Only current permissions apply.',
                  },
                }
              : {}),
            ...(named.length
              ? {
                  agent: {
                    type: 'string',
                    enum: named.map((a) => a.name),
                    description: 'Project specialist.' + specialistHint,
                  },
                }
              : {}),
          },
          required: ['description', 'prompt', ...(!generic ? ['agent'] : [])],
        },
      },
    }
  }
  control(data: z.infer<typeof controlInput>) {
    const w = this.workers.get(data.id)
    if (
      !w ||
      w.signal.aborted ||
      this.turn.end ||
      this.turn.id !== data.turn ||
      this.opts.chat.id !== data.chat
    )
      throw new ModelError('This subagent is no longer active.')
    const r = w.run
    switch (data.action) {
      case 'stop':
        this.log(r, 'Stop requested')
        w.abort.abort()
        break
      case 'pause':
        w.paused = true
        r.status = w.holding || r.status === 'waiting' ? 'pausing' : 'paused'
        this.log(r, 'Pause requested', 'Finishing the current step')
        break
      case 'resume':
        if (!w.paused) throw new ModelError('This agent is not paused.')
        w.paused = false
        r.status = w.holding
          ? 'running'
          : Array.from(this.workers.values()).some((child) => child.run.parent === r.id)
            ? 'waiting'
            : 'queued'
        this.log(r, 'Resumed')
        break
      case 'steer':
        if (
          !data.text ||
          unsafe(data.text) ||
          /\b(?:local[- ]only|do not send|never upload)\b/i.test(data.text)
        )
          throw new ModelError('Enter a public instruction without credentials or private material.')
        if (w.steering.length >= 5) throw new ModelError('Wait for this agent to read its pending updates.')
        w.steering.push(data.text)
        this.log(r, 'Instruction queued', data.text)
    }
    this.wake()
    this.commit()
  }
  private guard(w: Worker) {
    w.signal.throwIfAborted()
    if (this.opts.stale()) throw new ModelError('The main request was updated. Subagent work stopped.')
  }
  private async gate(w: Worker) {
    this.guard(w)
    while (w.paused) {
      w.run.status = 'paused'
      this.opts.live(true)
      await this.wait(w.signal)
      this.guard(w)
    }
  }
  private async checkpoint(w: Worker) {
    await this.gate(w)
    // Checkpoints run after the whole tool batch settles. Never adopt a
    // descendant's edit during a concurrent command or across a conflict.
    const { snapshot, descendantWrites } = w
    if (snapshot && descendantWrites.length) {
      for (const { file, before, after } of descendantWrites) {
        if ((snapshot.get(file) ?? null) === before) snapshot.set(file, after)
      }
      descendantWrites.length = 0
    }
    return this.takeUpdates(w)
  }
  private takeUpdates(w: Worker) {
    const updates = w.steering.splice(0)
    if (updates.length) this.log(w.run, 'Instruction received', updates.length + ' updates')
    return updates
  }
  // This runs between provider requests. No inference slot or budget hold
  // is retained while sleeping. Control events and cancellation wake the wait.
  private async rest(w: Worker, seconds: number, reason?: string) {
    const t = this.turn,
      job = t.job!
    await this.gate(w)
    if (w.steering.length) return 'New instructions arrived before resting.'
    const wakeAt = Date.now() + seconds * 1000
    const previous = job.state
    job.wakeAt = wakeAt
    job.state = 'resting'
    t.status = 'Resting'
    w.run.status = 'waiting'
    this.log(w.run, 'Resting', reason)
    try {
      this.commit()
      for (;;) {
        await this.gate(w)
        if (w.steering.length || Date.now() >= wakeAt) break
        w.run.status = 'waiting'
        await this.wait(w.signal, Math.max(1, wakeAt - Date.now()))
      }
      return w.steering.length
        ? 'Woken by a user update. Follow the new instructions.'
        : 'The wait ended. Recheck the condition using current evidence.'
    } finally {
      delete job.wakeAt
      job.state = previous
      t.status = 'Running subagents'
      w.run.status = 'running'
      this.opts.live(true)
    }
  }
  private async reserve(w: Worker) {
    const { turn: t, opts } = this
    const price = CHAT_CATALOG.find((p) => p.id === t.model)!
    // Match the parent ledger: cover the full possible input and cap
    // generated tokens to the amount left after sibling reservations.
    const base = price.context * Math.round(price.input * 1000)
    const rate = Math.round(price.output * 1000)
    for (;;) {
      this.guard(w)
      const { spent, reserved } = store.spending()
      const remaining = Math.floor(
        availableBudget(store.settings(), spent, reserved, opts.start, this.pool.cost, this.pool.hold) * 1e6,
      )
      const maxTokens = Math.min(8192, price.maxOutput, Math.floor((remaining * 1000 - base) / rate))
      if (w.paused || this.pool.occupied >= this.limits.parallel || (maxTokens < 256 && this.pool.occupied)) {
        w.run.status = w.paused ? 'paused' : 'queued'
        opts.live(true)
        await this.wait(w.signal)
        continue
      }
      if (maxTokens < 256) throw new ModelError('Insufficient available budget for the subagent.')
      const hold = Math.ceil((base + maxTokens * rate) / 1000) / 1e6
      t.usage.hold = dollars(t.usage.hold + hold)
      t.usage.calls++
      w.run.usage.calls++
      w.holding = true
      this.pool.occupied++
      w.run.status = 'running'
      try {
        this.commit()
      } catch (e) {
        this.pool.occupied--
        w.holding = false
        t.usage.hold = dollars(t.usage.hold - hold)
        this.wake()
        throw e
      }
      let finished = false
      return {
        maxTokens,
        updates: this.takeUpdates(w),
        finish: (status: 'billed' | 'rejected' | 'unknown') => {
          if (finished) return
          finished = true
          this.pool.occupied--
          w.holding = false
          if (status !== 'unknown') t.usage.hold = dollars(t.usage.hold - hold)
          else {
            this.log(w.run, 'Usage unconfirmed', 'Reserved $' + hold.toFixed(6) + ' until reconciled.', true)
          }
          this.wake()
          this.commit()
        },
      }
    }
  }
  async launch(raw: unknown, parent?: Worker): Promise<string> {
    const { turn: t, opts } = this
    const depth = (parent?.run.depth ?? 0) + 1
    if (opts.stale() || opts.signal.aborted || parent?.signal.aborted)
      return failure('The main request was updated or stopped.')
    if (depth > this.limits.depth) return failure('Subagent depth limit reached.')
    if (this.pool.spawned >= this.limits.total) return failure('Subagent limit reached for this turn.')
    const parsed = taskInput.safeParse(raw)
    if (!parsed.success) return failure('Provide a description and prompt for the subagent.')
    const { description, prompt, agent } = parsed.data
    if (unsafe(prompt) || unsafe(description))
      return failure(
        'Private or sensitive content cannot be delegated. Keep private material out of agent assignments. If the work requires it, report the blocker.',
      )
    const selected = agent ? this.targets.find((a) => a.name === agent) : undefined
    const inherited = parent?.permissions ?? opts.primary?.permissions ?? []
    if ((agent && !selected) || !this.taskAllowed(inherited, agent ?? 'research'))
      return failure('The selected subagent is not available in this project.')
    const permissions = [...inherited, ...(selected?.permissions ?? [])]
    const coding = parsed.data.mode === 'draft'
    const work = parsed.data.mode === 'work'
    const access = this.access(parent, permissions)
    if (work && !access.edit && !access.shell) {
      const standard = this.access(parent, inherited)
      if (selected && (standard.edit || standard.shell) && this.taskAllowed(inherited, 'research'))
        return failure(
          'The selected specialist is read-only. Work mode denied for this specialist. For authorized general work omit agent. If a specific specialist was required, report the restriction.',
        )
      return failure('Agent edits and commands are disabled or denied. Only research is available.')
    }
    if (parsed.data.resume && !parsed.data.background)
      return failure('Only linked background agents can resume.')
    if (parsed.data.background) {
      if (parent || !opts.detach || coding)
        return failure('Background agents require a main chat and research or authorized work mode.')
      return opts.detach({ ...parsed.data, background: undefined }, this)
    }
    if (coding && (t.background || t.job || !this.canDraft(parent, permissions)))
      return failure(
        'Drafting is unavailable for this agent. Use a permitted coding agent in an editable project.',
      )
    const run: AgentRun = {
      id: randomUUID(),
      parent: parent?.run.id,
      depth,
      description: observation(description, 200),
      prompt: observation(prompt, 20000),
      agent: selected?.name ?? (work ? 'worker' : coding ? 'coder' : 'research'),
      model: t.model,
      start: Date.now(),
      status: 'queued',
      answer: '',
      activity: [],
      usage: { calls: 0, input: 0, cached: 0, output: 0, searches: 0, cost: 0 },
    }
    const abort = new AbortController()
    const signal = AbortSignal.any([parent?.signal ?? opts.signal, abort.signal])
    const snapshot = work && access.edit ? new Map(opts.editable!.files) : undefined
    const w: Worker = {
      run,
      snapshot,
      descendantWrites: [],
      signal,
      abort,
      permissions,
      coding,
      work,
      drafts: [],
      paused: false,
      steering: [],
      holding: false,
    }
    this.pool.spawned++
    this.workers.set(run.id, w)
    ;(t.agents ??= []).push(run)
    ;(t.activity ??= []).push({ at: run.start, label: 'Subagent · ' + run.description, detail: run.agent })
    t.actions.push('Subagent · ' + run.description)
    if (parent) parent.run.status = 'waiting'
    t.status = 'Running subagents'
    try {
      this.commit()
      const tool = this.tool(w)
      let partial = ''
      let request: TurnEvent | undefined
      const result = await runSubagent({
        root: opts.root,
        lead: !parent && !!t.job,
        persistentChild: !!parent && !!t.job?.persistent,
        rest:
          !parent && t.job?.persistent && monitoringRequested(t.prompt)
            ? (seconds, reason) => this.rest(w, seconds, reason)
            : undefined,
        review:
          !parent && t.job?.persistent
            ? reviewGoal(t.job, (round, answer) => {
                this.log(run, 'Round ' + round + ' assessment', answer)
                t.answer = observation(answer, 12000)
                opts.live(true)
              })
            : undefined,
        history:
          !parent && (t.background?.chat || t.job)
            ? opts.chat.turns
                .slice(0, -1)
                .filter(
                  (x) =>
                    x.end &&
                    !x.error &&
                    x.model === t.model &&
                    x.project === t.project &&
                    !x.localOnly &&
                    !x.localDraft &&
                    !x.imgn &&
                    !x.notes &&
                    !x.mediaTarget &&
                    (t.job
                      ? !unsafe(x.prompt) && !unsafe(x.answer)
                      : x.background?.chat === t.background?.chat),
                )
                .slice(-4)
                .map((x) => ({ prompt: observation(x.prompt, 3000), answer: observation(x.answer, 6000) }))
            : undefined,
        prompt,
        model: t.model,
        effort: t.effort,
        agent: selected,
        signal,
        taskTool: tool,
        applyEdits: snapshot ? (input) => this.submittedEdits(w, snapshot, input) : undefined,
        runShell: work && access.shell ? (input, onOutput) => this.command(w, input, onOutput) : undefined,
        onToolOutput: (text) => {
          const event = run.activity.findLast((row) => row.tool === 'run_shell' && !row.end)
          if (event) event.result = observation(text, 8192)
          t.lastOutput = Date.now()
          opts.live()
        },
        submitDraft: coding ? (input) => this.submit(w, input) : undefined,
        delegate: (args) => this.launch(args, w),
        allowTool: (name) =>
          name === 'task'
            ? this.pool.spawned < this.limits.total
            : name === 'apply_edits'
              ? this.access(w).edit
              : name === 'run_shell'
                ? this.access(w).shell
                : canRead(w.permissions, name),
        checkpoint: () => this.checkpoint(w),
        beforeTools: () => this.gate(w),
        beforeCall: () => this.reserve(w),
        onStep: (label, detail) => {
          if (!label.startsWith('Subagent tool')) this.log(run, label, detail)
          if (label.startsWith('Subagent request')) {
            partial = ''
            request = run.activity.at(-1)
          }
          opts.live()
        },
        onTool: (name, args) => {
          const done = toolEvent(run.activity, name, args, name === 'run_shell' ? 8192 : 3000)
          opts.live(true)
          return (value, problem) => {
            done(value, problem)
            opts.live(true)
          }
        },
        onProgress: (stats) => {
          if (stats.lastPacket) t.lastPacket = Math.max(t.lastPacket ?? 0, stats.lastPacket)
          if (stats.lastOutput) t.lastOutput = Math.max(t.lastOutput ?? 0, stats.lastOutput)
          if (request)
            request.detail = [
              stats.reasoningUpdates + ' processing updates',
              stats.toolUpdates + ' tool updates',
              stats.answerChars + ' answer characters',
            ].join(' · ')
          opts.live()
        },
        onText: (delta) => {
          t.lastOutput = Date.now()
          if (partial.length < 12000) partial += delta
          run.answer = observation(partial, 12000)
          opts.live()
        },
        onUsage: (delta) => {
          if (request) {
            request.end = Date.now()
            request.detail = [
              delta.input + ' in',
              delta.cached + ' cached',
              delta.output + ' out',
              '$' + delta.cost.toFixed(6) + ' est.',
            ].join(' · ')
          }
          for (const usage of [t.usage, run.usage]) {
            usage.input += delta.input
            usage.cached += delta.cached
            usage.output += delta.output
            usage.searches += delta.searches
            usage.cost = dollars(usage.cost + delta.cost)
          }
        },
      })
      signal.throwIfAborted()
      run.answer = observation(result.answer, 12000)
      run.status = result.error ? 'failed' : 'done'
      if (result.error) run.error = observation(result.error, 400)
    } catch (e) {
      run.status = signal.aborted ? 'stopped' : 'failed'
      run.error = signal.aborted
        ? 'Subagent stopped.'
        : e instanceof ModelError
          ? observation(e.message, 400)
          : 'The subagent could not finish.'
    } finally {
      run.end = Date.now()
      for (const event of run.activity)
        if (!event.end && event.label.startsWith('Subagent request')) {
          event.end = run.end
          event.problem = true
        }
      this.workers.delete(run.id)
      if (
        parent &&
        !parent.paused &&
        !Array.from(this.workers.values()).some((x) => x.run.parent === parent.run.id)
      )
        parent.run.status = 'running'
      if (run.error) this.log(run, 'Subagent stopped', run.error, true)
      this.wake()
      this.commit()
    }
    // Publish only a fully successful branch. Discard stopped/failed descendants.
    if (run.status === 'done' && !opts.stale() && !signal.aborted) {
      if (parent) parent.drafts.push(...w.drafts)
      else for (const draft of w.drafts) this.drafts.set(draft.id, draft)
    } else w.drafts = []
    // A child's prose may omit a command result. Give the lead the recorded
    // evidence as well so it needn't repeat a successful side effect.
    const commands = run.activity
      .filter((e) => e.tool === 'run_shell' && e.end)
      .slice(-4)
      .map((e) => ({
        args: observation(e.args ?? '', 350),
        result: observation(e.result ?? '', 800),
        problem: !!e.problem,
      }))
    const editProblems = run.activity
      .filter((e) => e.tool === 'apply_edits' && e.end && e.problem)
      .slice(-2)
      .map((e) => observation(e.result ?? 'Edit failed.', 700))
    return JSON.stringify({
      id: run.id,
      ...(editProblems.length ? { editProblems } : {}),
      ...(commands.length ? { commands } : {}),
      ...(run.changes?.length ? { applied: run.changes.flatMap((p) => p.paths) } : {}),
      ...(w.drafts.length ? { drafts: w.drafts.map(({ id, paths }) => ({ id, paths })) } : {}),
      agent: run.agent,
      steps: run.usage.calls,
      answer: run.answer,
      ...(run.error ? { error: run.error } : {}),
    })
  }
}
