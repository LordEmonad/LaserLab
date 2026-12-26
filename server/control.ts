import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import express from 'express'
import { z } from 'zod'
import {
  controlInstructions,
  controlLabel,
  requestsBrowserBack,
  RejectedControlInput,
  type ControlApproval,
} from '../control'
import type { Controlled, ControlAction, ControlProposal, ControlSession, ControlTarget } from '../control'
import { providerKey } from './credential'
import { ModelError } from './modelStream'
import { redact } from './modelPrivacy'
import { isLocalOnly } from './providers'
import { sensitiveText } from './repoSource'
import { listWindows, openWindowsUse } from './windowsUse'

type Drivers = {
  openBrowserUse(target: ControlTarget): Promise<Controlled>
  openWindowsUse(target: ControlTarget): Promise<Controlled>
  listWindows(): Promise<{ id: string; name: string }[]>
  planControl(
    session: ControlSession,
    goal: string,
    vision: boolean,
    signal: AbortSignal,
  ): Promise<ControlProposal>
}
// Load the browser engine and paid planner only when requested. Listing a window
// never creates a control session or sends an observation to the model.
const drivers: Drivers = {
  listWindows,
  openWindowsUse,
  async openBrowserUse(target) {
    return (await import('./browserUse')).openBrowserUse(target)
  },
  async planControl(...args) {
    return (await import('./controlPlan')).planControl(...args)
  },
}
const native = (t: ControlTarget) => t.kind === 'windows' || t.kind === 'desk'
const forbidden =
  /[\p{Cc}\p{Cf}\p{Cs}]|(?:javascript|vbscript|file|data|blob):|<\s*\/?\s*(?:script|iframe|object|svg)\b|\b(?:passwords?|passphrase|passcode|otp|mfa|credentials?|api[_ -]?key|private[_ -]?key|authorization|cookie|token|secret|bearer|powershell|cmd\.exe|terminal|shell|clipboard)\b|(?:\d[ -]?){13,19}/iu
function plain(text: string) {
  if (!text.trim() || forbidden.test(text) || sensitiveText(text) || redact(text, providerKey()) !== text)
    return false
  return ![process.env.IMGN_API_KEY, process.env.IMGN_API_SECRET].some((key) => key && text.includes(key))
}
const target = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('demo'), value: z.literal('') }),
  z.strictObject({ kind: z.literal('desk'), value: z.literal('') }),
  z.strictObject({ kind: z.literal('project'), value: z.uuid() }),
  z.strictObject({ kind: z.literal('windows'), value: z.uuid() }),
  z.strictObject({
    kind: z.literal('web'),
    value: z
      .string()
      .max(2048)
      .refine((raw) => {
        if (!/^https:\/\//i.test(raw) || /[?#\\\s]/.test(raw)) return false
        try {
          const url = new URL(raw)
          return (
            !url.port &&
            !url.username &&
            !url.password &&
            /^[\w.-]+\.[a-z]{2,}$/i.test(url.hostname) &&
            plain(decodeURIComponent(url.pathname))
          )
        } catch {
          return false
        }
      }),
  }),
])
const token = { id: z.uuid(), revision: z.number().int().positive() }
const ref = z.string().regex(/^[a-zA-Z0-9:_.-]{1,96}$/)
const fraction = z.number().min(0).max(1)
const step = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('click'), id: ref }),
  z.strictObject({ type: z.literal('type'), id: ref, text: z.string().max(500).refine(plain) }),
  z.strictObject({
    type: z.literal('scroll'),
    delta: z
      .number()
      .int()
      .min(-900)
      .max(900)
      .refine((n) => n !== 0),
  }),
  z.strictObject({ type: z.literal('point'), x: fraction, y: fraction }),
  z.strictObject({
    type: z.literal('key'),
    key: z.enum([
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Enter',
      'Escape',
      'Tab',
      'Space',
      'Home',
      'End',
      'PageUp',
      'PageDown',
      'w',
      'a',
      's',
      'd',
    ]),
  }),
  z.strictObject({ type: z.literal('back') }),
  z.strictObject({ type: z.literal('wait') }),
])
const proposal = z.strictObject({
  action: step.optional(),
  fromGoal: z.literal(true).optional(),
  summary: z.string().trim().min(1).max(300).refine(plain),
  done: z.boolean(),
})
const schemas = {
  open: z.strictObject({ target }),
  act: z.strictObject({ ...token, action: step }),
  plan: z.strictObject({
    ...token,
    goal: z.string().trim().min(1).max(1000).refine(plain),
    vision: z.boolean(),
  }),
  current: z.strictObject(token),
}

class Problem extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}
function validate(session: ControlSession, a: ControlAction, goal?: string) {
  const desktop = native(session.target)
  if (a.type === 'click' || a.type === 'type') {
    const controls = session.view.controls.filter((c) => c.id === a.id)
    const c = controls[0]
    if (controls.length !== 1 || !plain(c.label))
      throw new Problem('Choose one visible control from the current view.')
    if (a.type === 'type') {
      if (
        !c.canType ||
        (desktop && a.text.length > 256) ||
        (goal !== undefined && !goal.includes(a.text)) ||
        /:\/\/|\\\\|[a-z]:[\\/]/i.test(a.text)
      )
        throw new Problem('Use short, non-sensitive text in a visible editable field.')
    } else if ((desktop && c.role !== 'button') || (goal !== undefined && c.canType))
      throw new Problem('Choose a listed button or type directly into an editable field.')
    return
  }
  if (desktop) throw new Problem('Only listed buttons and text fields are available on Windows.')
  if (a.type === 'back' && goal !== undefined && !requestsBrowserBack(goal))
    throw new Problem('Ask to go back before suggesting browser history navigation.')
  if (
    a.type === 'point' &&
    (goal !== undefined || !session.view.image || !session.view.controls.some((c) => c.role === 'canvas'))
  )
    throw new Problem('Choose a visible canvas on the browser preview.')
}

// Keep the comparison private to this process. A new goal can ask for a
// different value in the same field. No digest is serialized or logged.
const comparisonKey = randomBytes(32)
const typedChecks = new WeakMap<ControlApproval, string>()
const compareText = (text: string) => createHmac('sha256', comparisonKey).update(text).digest('hex')
function relevantApprovals(state: ControlSession, goal: string) {
  const parts = controlInstructions(goal)
  const latest = new Map<string, ControlApproval>()
  for (const step of state.approved ?? [])
    if (step.type === 'type') latest.set(controlLabel(step.label), step)
  return state.approved?.filter((step) => {
    if (step.type !== 'type') return true
    const field = controlLabel(step.label)
    const entries = parts.filter((p) => p.entry?.field === field)
    if (entries.length !== 1) return true
    return latest.get(field) === step && typedChecks.get(step) === compareText(entries[0].entry!.text)
  })
}

function describeApproval(state: ControlSession, action: ControlAction): ControlApproval {
  if (action.type === 'type' || action.type === 'click') {
    // Capture the prior observation before act() changes its handles. Never
    // retain the text that was entered or copy untrusted fields from a proposal.
    const { role, label } = state.view.controls.find((c) => c.id === action.id)!
    const approval = { type: action.type, role, label }
    if (action.type === 'type') typedChecks.set(approval, compareText(action.text))
    return approval
  }
  if (action.type === 'scroll') return { type: 'scroll', delta: action.delta }
  if (action.type === 'key') return { type: 'key', key: action.key }
  return { type: action.type }
}
type Lease = {
  state: ControlSession
  stop: AbortController
  driver?: Controlled
  timer?: NodeJS.Timeout
  deadline: number
  busy: boolean
}
const expired = () => new Problem('This session ended. Open a new view to continue.', 410)
const closeDriver = async (driver: Controlled) => {
  try {
    await driver.close()
  } catch {
    /* The window may already have closed. */
  }
}

// The adapter can be waiting on a browser or COM call when the user closes.
// Stop accepting its result instantly, including when the underlying call takes longer.
async function during<T>(signal: AbortSignal, work: () => Promise<T>) {
  signal.throwIfAborted()
  let cancel!: () => void
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
  })
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.race([work(), stopped])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export function mountControl(app: express.Express, api: Drivers = drivers, idleMs = 8 * 60_000) {
  const router = express.Router()
  const live = new Map<string, Lease>()
  let listing = false
  function stop(lease: Lease, reason = expired()) {
    if (lease.stop.signal.aborted) return
    live.delete(lease.state.id)
    clearTimeout(lease.timer)
    lease.stop.abort(reason)
    if (lease.driver) void closeDriver(lease.driver)
  }
  function arm(lease: Lease, ms: number) {
    clearTimeout(lease.timer)
    lease.timer = setTimeout(() => stop(lease), Math.min(ms, lease.deadline - Date.now())).unref()
  }
  function lookup(input: z.infer<typeof schemas.current>) {
    const lease = live.get(input.id)
    if (!lease) throw expired()
    if (lease.busy || lease.state.revision !== input.revision)
      throw new Problem('The view is busy or changed. Review the latest view before continuing.', 409)
    return lease
  }
  async function run(
    lease: Lease,
    res: express.Response,
    op: 'open' | 'view' | 'plan' | 'approve',
    task: (signal: AbortSignal) => Promise<string>,
  ) {
    const {
      state,
      stop: { signal },
    } = lease
    lease.busy = true
    arm(lease, op === 'plan' ? 65000 : op === 'open' ? 60000 : 30000)
    const disconnected = () => {
      if (!res.writableEnded) stop(lease)
    }
    res.once('close', disconnected)
    try {
      if (res.destroyed) stop(lease)
      const line = await during(signal, () => task(signal))
      signal.throwIfAborted()
      commit(lease, line, res)
    } catch (error) {
      if (signal.aborted) throw signal.reason
      // A rejected input consumed the proposal, but did not alter the page.
      // Preserve the session so the operator can refresh or choose again.
      if (op === 'approve' && error instanceof RejectedControlInput) {
        arm(lease, idleMs)
        throw new Problem(error.message, 422)
      }
      if (op === 'plan') {
        arm(lease, idleMs)
        if (error instanceof Problem || error instanceof ModelError) throw error
        throw new Problem(
          'The suggestion could not be confirmed. Review provider usage before trying again.',
          502,
        )
      }
      stop(lease)
      if (op === 'open')
        throw new Problem(
          native(state.target)
            ? 'Could not connect. Select a visible Calculator or blank untitled Notepad again, or try the Windows practice desk.'
            : 'Could not open the isolated browser. Choose a clean public HTTPS page or a static repository with index.html.',
          422,
        )
      throw new Problem(
        op === 'approve'
          ? 'The action could not be verified. Check the result before opening a new session.'
          : 'The view is unavailable. Reopen the session.',
        409,
      )
    } finally {
      res.off('close', disconnected)
      lease.busy = false
    }
  }
  function commit(lease: Lease, line: string, res: express.Response) {
    lease.state.revision++
    lease.state.log = [...lease.state.log.slice(-39), line]
    arm(lease, idleMs)
    res.json(lease.state)
  }

  router.get('/windows', async (req, res) => {
    if (req.method !== 'GET' || listing) throw new Problem('Wait for the current window list.', 409)
    listing = true
    try {
      const windows = await api.listWindows()
      res.json(windows.map(({ id, name }) => ({ id, name })))
    } catch {
      throw new Problem('Could not list supported windows. Use an interactive Windows session.', 503)
    } finally {
      listing = false
    }
  })
  router.post('/open', async (req, res) => {
    const { target } = schemas.open.parse(req.body)
    if (live.size >= 3) throw new Problem('Close a control session before opening another.', 429)
    const state: ControlSession = {
      id: randomUUID(),
      revision: 0,
      target,
      view: { title: '', text: '', controls: [] },
      log: [],
    }
    const lease: Lease = {
      state,
      stop: new AbortController(),
      busy: false,
      deadline: Date.now() + 13 * 60_000,
    }
    live.set(state.id, lease)
    await run(lease, res, 'open', async (signal) => {
      const driver = await (native(target) ? api.openWindowsUse(target) : api.openBrowserUse(target))
      if (signal.aborted) {
        await closeDriver(driver)
        throw signal.reason
      }
      lease.driver = driver
      state.view = await driver.observe()
      return native(target) ? 'Connected to the selected Windows window.' : 'Opened a separate browser view.'
    })
  })
  router.post('/view', async (req, res) => {
    const lease = lookup(schemas.current.parse(req.body))
    delete lease.state.proposal
    await run(lease, res, 'view', async () => {
      lease.state.view = await lease.driver!.observe()
      return 'Refreshed the view and cleared previous actions.'
    })
  })
  router.post('/act', (req, res) => {
    const input = schemas.act.parse(req.body)
    const lease = lookup(input)
    validate(lease.state, input.action)
    lease.state.proposal = {
      action: input.action,
      summary: 'Review this step before running it.',
      done: false,
    }
    commit(lease, 'Manual step ready for review.', res)
  })
  router.post('/plan', async (req, res) => {
    const input = schemas.plan.parse(req.body)
    if (isLocalOnly()) throw new Problem('Local-only mode is on. Manual controls are still available.', 403)
    const lease = lookup(input)
    const { state } = lease
    if (input.vision && (native(state.target) || !state.view.image))
      throw new Problem('Only browser views support screenshot sharing.')
    delete state.proposal
    await run(lease, res, 'plan', async (signal) => {
      const snapshot = structuredClone({ ...state, log: [], approved: relevantApprovals(state, input.goal) })
      if (!input.vision) delete snapshot.view.image
      const result = proposal.safeParse(await api.planControl(snapshot, input.goal, input.vision, signal))
      signal.throwIfAborted()
      if (!result.success)
        throw new Problem('The suggestion was unavailable or unsafe. Choose a manual step.', 422)
      if (result.data.action) {
        if (result.data.done) throw new Problem('Review the view and choose another action.')
        validate(state, result.data.action, input.goal)
      }
      state.proposal = result.data
      if (result.data.fromGoal) return 'Matched the next step directly from the goal. Review before applying.'
      return (
        'Laser Blue reviewed ' + (input.vision ? 'the view and screenshot.' : 'the available text controls.')
      )
    })
  })
  router.post('/approve', async (req, res) => {
    const lease = lookup(schemas.current.parse(req.body))
    const { state } = lease
    const action = state.proposal?.action
    if (!action) throw new Problem('Choose a step to review before approving.', 409)
    validate(state, action)
    const approved = describeApproval(state, action)
    // Consume before yielding. Both drivers re-inspect the original target inside
    // act(). Calling observe() first would destroy those handles and mint new IDs.
    delete state.proposal
    await run(lease, res, 'approve', async (signal) => {
      await lease.driver!.act(action)
      signal.throwIfAborted()
      state.view = await lease.driver!.observe()
      signal.throwIfAborted()
      state.approved = [...(state.approved ?? []).slice(-11), approved]
      return 'Applied ' + action.type + ' and refreshed the view.'
    })
  })
  router.post('/close', (req, res) => {
    const { id } = schemas.current.parse(req.body)
    const lease = live.get(id)
    if (lease) stop(lease)
    res.json({ ok: true })
  })
  router.use(((error, _req, res, next) => {
    if (res.headersSent) return next(error)
    if (res.destroyed) return
    if (error instanceof Problem) return res.status(error.status).json({ error: error.message })
    if (error instanceof ModelError) return res.status(422).json({ error: error.message })
    if (error instanceof z.ZodError)
      return res.status(400).json({ error: 'Check the target and step. Use only short, non-sensitive text.' })
    res.status(500).json({ error: 'The control request could not be completed.' })
  }) as express.ErrorRequestHandler)
  app.use('/api/control', router)
  return () => {
    for (const lease of live.values()) stop(lease)
  }
}
