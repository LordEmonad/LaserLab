import type express from 'express'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { db } from './store'
import { rows, item, put, repository } from './desk'
import { actions, scenario } from './replay'
import { sensitiveText } from './repoSource'
import { ModelError } from './modelStream'
import { CHAT_MODELS, CHAT_CATALOG } from './model'
import { exemptChat, isLocalChat } from '../chatRouting'
import { isLocalOnly, providerSecrets } from './providers'
import { providerKey } from './credential'
import type { Routine, Job } from '../work'
import type { LocalKind, LocalResult, LocalStatus } from '../localMedia'
import { redact } from './engineNet'

export type LocalBackend = {
  localMediaStatus: () => LocalStatus
  runLocalMedia: (
    kind: LocalKind,
    prompt: string,
    signal: AbortSignal,
    progress: (message: string) => void,
    seconds?: 5 | 10,
  ) => Promise<LocalResult>
}
type Enqueue = (opts: Pick<Job, 'title' | 'routine' | 'project' | 'scenario' | 'manual' | 'mediaKind'>) => Job
const schema = z.strictObject({
  id: z.uuid().optional(),
  revision: z.uuid().optional(),
  title: z.string().trim().min(1).max(80),
  mode: z.enum(['verify', 'prompt', 'replay', 'local-media']),
  failureReview: z.literal(true).optional(),
  mediaKind: z.enum(['image', 'video', 'music']).optional(),
  allowGpu: z.literal(true).optional(),
  seconds: z.union([z.literal(5), z.literal(10)]).optional(),
  project: z.uuid().optional(),
  model: z.enum(CHAT_MODELS).optional(),
  prompt: z.string().trim().min(1).max(8000).optional(),
  paid: z.literal(true).optional(),
  approved: z.literal(true).optional(),
  budget: z.union([z.literal(0), z.number().min(0.01).max(10)]).optional(),
  rate: z.enum(['once', 'hourly', 'daily', 'weekdays', 'weekly']),
  next: z.number().int().positive(),
  remaining: z.number().int().min(1).max(100),
  scenario: scenario.optional(),
})
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
function refuse(message: string): never {
  throw new ModelError(message)
}
const maxLocalMs = 45 * 60 * 1000
function privateInput(text: string) {
  return (
    sensitiveText(text) ||
    [providerKey(), ...providerSecrets(), process.env.IMGN_API_KEY, process.env.IMGN_API_SECRET].some(
      (v) => v && text.includes(v),
    )
  )
}
async function requireLocal(kind: LocalKind, backend?: LocalBackend) {
  try {
    const local = backend ?? (await import('./localMedia'))
    if (local.localMediaStatus()[kind] === true) return local
  } catch {
    /* Runtime paths and commands are private. */
  }
  return refuse('Local ' + kind + ' is unavailable. Check local model setup first.')
}

// Validate the persisted choice again at execution, even after a restart.
// This branch has no project access or paid fallback.
export async function runScheduledMedia(
  routine: Routine,
  created: number,
  signal: AbortSignal,
  progress: (line: string) => void,
  backend?: LocalBackend,
): Promise<LocalResult> {
  const { mediaKind: kind, prompt } = routine
  if (
    routine.mode !== 'local-media' ||
    routine.allowGpu !== true ||
    !kind ||
    !['image', 'video', 'music'].includes(kind) ||
    !prompt?.trim() ||
    prompt.length > 4000 ||
    privateInput(prompt) ||
    routine.project ||
    routine.scenario ||
    routine.budget !== undefined ||
    routine.model
  )
    refuse('Review the local model, prompt and permission to run.')
  signal.throwIfAborted()
  const local = await requireLocal(kind, backend)
  const remaining = maxLocalMs - Math.max(0, Date.now() - created)
  if (remaining <= 0) refuse('Local generation exceeded the 45-minute limit in the queue.')
  const deadline = AbortSignal.timeout(remaining)
  const combined = AbortSignal.any([deadline, signal])
  combined.throwIfAborted()
  progress('Local ' + kind + ' · 45-minute limit including queue time')
  let last = 0
  try {
    const result = await local.runLocalMedia(
      kind,
      prompt,
      combined,
      (message) => {
        if (combined.aborted || Date.now() - last < 250 || !message || privateInput(message)) return
        last = Date.now()
        progress(redact(message))
      },
      routine.seconds,
    )
    combined.throwIfAborted()
    if (
      result.kind !== kind ||
      !Number.isSafeInteger(result.bytes) ||
      result.bytes < 1 ||
      !result.mime.startsWith((kind === 'music' ? 'audio' : kind) + '/') ||
      !z.uuid().safeParse(result.id).success ||
      result.url !== '/api/local-media/download/' + result.id ||
      result.download !== result.url + '?download=1'
    )
      refuse('The local model did not return a usable result.')
    return result
  } catch (error) {
    signal.throwIfAborted()
    if (deadline.aborted) refuse('Local generation exceeded the 45-minute limit.')
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    return refuse('Local generation stopped. Check the local model setup and available storage.')
  }
}

export function advance(r: Routine, now: number) {
  if (r.rate === 'once' || !r.remaining) {
    r.enabled = false
    r.reason = 'Finished'
    return
  }
  const next = new Date(r.next)
  do {
    if (r.rate === 'hourly') next.setTime(next.getTime() + 3600000)
    else next.setDate(next.getDate() + (r.rate === 'weekly' ? 7 : 1))
    if (r.rate === 'weekdays') while ([6, 0].includes(next.getDay())) next.setDate(next.getDate() + 1)
  } while (next.getTime() <= now)
  r.next = next.getTime()
}
const live = (id: string) =>
  db
    .prepare(
      "SELECT id FROM desk WHERE kind='job' AND json_extract(body,'$.routine')=? AND json_extract(body,'$.status') IN ('queued','running') LIMIT 1",
    )
    .get(id)
function fire(r: Routine, enqueue: Enqueue, manual: boolean) {
  if (live(r.id)) refuse('Already running. Open History to see progress.')
  if (r.project && repository(r.project).target !== r.target)
    refuse('The connected folder changed. Review this routine.')
  return enqueue({
    routine: r.id,
    manual,
    mediaKind: r.mediaKind,
    project: r.project,
    scenario: r.scenario,
    title: r.title,
  })
}
export function tick(enqueue: Enqueue, now = Date.now()) {
  for (const r of rows('routine')) {
    if (!r.enabled || r.next > now) continue
    if (r.tz !== zone()) {
      put('routine', { ...r, enabled: false, reason: 'Time zone changed. Review schedule.' })
      continue
    }
    // A later privacy change takes precedence over an earlier approval, even
    // when no browser is open. Do not claim an occurrence or queue a job.
    if ((r.mode === 'prompt' || r.failureReview) && isLocalOnly() && !isLocalChat(r.model)) {
      put('routine', {
        ...r,
        enabled: false,
        reason: 'Local-only mode blocked the scheduled model. Review the model and start time.',
      })
      continue
    }
    const late = now - r.next > 300000
    if (late || live(r.id)) {
      r.missedAt = r.next
      r.missed++
      advance(r, now)
      r.reason = late
        ? 'Skipped a run more than five minutes late.'
        : 'Skipped a run while another was active.'
      put('routine', r)
      continue
    }
    // Claim the occurrence before dispatch. Never replay an uncertain paid request.
    r.remaining--
    r.last = now
    r.reason = undefined
    r.missedAt = undefined
    advance(r, now)
    put('routine', r)
    try {
      fire(r, enqueue, false)
    } catch {
      put('routine', { ...r, enabled: false, reason: 'Check queue and folder access.' })
    }
  }
}
export function mountRoutines(api: express.Router, enqueue: Enqueue, backend?: LocalBackend) {
  api.post('/routine', async (req, res) => {
    const { paid, approved, id, revision, ...input } = schema.parse(req.body)
    const prior = id ? item('routine', id) : undefined
    if (prior?.revision !== revision)
      refuse('Routine changed. Close the editor and review the latest schedule.')
    if (id && live(id)) refuse('Wait for the active run to finish before editing.')
    if (!id && rows('routine').length >= 40) refuse('Remove an old routine first.')
    if (input.next <= Date.now() || input.next > Date.now() + 366 * 86400000)
      refuse('Choose a future start in the next year.')
    if (input.rate === 'weekdays' && [0, 6].includes(new Date(input.next).getDay()))
      refuse('Start weekday routines Monday through Friday.')
    const s = input.title + ' ' + (input.prompt ?? '')
    if (privateInput(s)) refuse('Remove potential credentials.')
    if (input.seconds !== undefined && (input.mode !== 'local-media' || input.mediaKind !== 'video'))
      refuse('Only local videos have a clip length.')
    if (input.mode !== 'local-media' && (input.allowGpu || input.mediaKind))
      refuse('Choose local generation to use the local GPU.')
    if (input.mode === 'prompt' || input.failureReview) {
      if (
        !input.model ||
        input.scenario ||
        (input.failureReview ? input.mode !== 'verify' || !!input.prompt : !input.prompt)
      )
        refuse('Review the model and the information this routine can use.')
      if (isLocalOnly() && !isLocalChat(input.model))
        refuse('Local models only is on. Choose Ollama or LM Studio.')
      if (input.mode === 'prompt' && input.project && !CHAT_CATALOG.find((m) => m.id === input.model)?.tools)
        refuse('Choose a model with tools or remove folder access.')
      if (exemptChat(input.model)) {
        if (!approved || paid || input.budget !== 0)
          refuse('Approve the selected model and its scheduled use.')
      } else if (!paid || approved || !input.budget)
        refuse('Approve the paid model and a per-run spending limit.')
    } else if (input.mode === 'local-media') {
      if (
        !input.allowGpu ||
        !input.mediaKind ||
        !input.prompt ||
        input.prompt.length > 4000 ||
        input.remaining > 30 ||
        input.project ||
        input.scenario ||
        paid ||
        approved ||
        input.model ||
        input.budget !== undefined
      )
        refuse(
          'Choose a local model, a prompt up to 4,000 characters and up to 30 runs. Confirm local GPU use.',
        )
      await requireLocal(input.mediaKind, backend)
      if (id && live(id)) refuse('Wait for the active run to finish before editing.')
      if (id && JSON.stringify(item('routine', id)) !== JSON.stringify(prior))
        refuse('Routine changed. Review it again.')
      if (!id && rows('routine').length >= 40) refuse('Remove an old routine first.')
    } else if (paid || approved || input.prompt || input.model || input.budget !== undefined)
      refuse('Choose a local action or an approved model prompt.')
    if (input.mode === 'replay') {
      if (!input.scenario || input.project) refuse('Choose a replay.')
      actions(input.scenario.steps)
    } else if (input.scenario || (!input.project && input.mode === 'verify'))
      refuse('Choose a repository for local checks.')
    const r: Routine = {
      ...input,
      id: id ?? randomUUID(),
      target: input.project ? repository(input.project).target : undefined,
      remaining: input.rate === 'once' ? 1 : input.remaining,
      enabled: true,
      missed: prior?.missed ?? 0,
      last: prior?.last,
      tz: zone(),
    }
    res.json(put('routine', r))
  })
  api.post('/routine-action', async (req, res) => {
    const { id, action, allowGpu, paid, approved, revision } = z
      .strictObject({
        id: z.uuid(),
        revision: z.uuid().optional(),
        action: z.enum(['run', 'pause', 'resume', 'remove']),
        allowGpu: z.literal(true).optional(),
        paid: z.literal(true).optional(),
        approved: z.literal(true).optional(),
      })
      .parse(req.body)
    const r = item('routine', id)
    if (r.revision !== revision) refuse('Routine changed. Review the latest schedule before trying again.')
    const starting = action === 'run' || action === 'resume'
    if (starting && (r.mode === 'prompt' || r.failureReview) && isLocalOnly() && !isLocalChat(r.model))
      refuse('Local models only is on. Choose Ollama or LM Studio.')
    if (r.failureReview && starting) {
      if (r.mode !== 'verify' || (exemptChat(r.model) ? !approved || paid : !paid || approved))
        refuse('Confirm the failure review before continuing.')
    } else if (paid || approved) refuse('Review the selected routine and its permissions.')
    if ((action === 'run' || action === 'resume') && r.mode === 'local-media') {
      if (!allowGpu || !r.allowGpu || !r.mediaKind)
        refuse('Confirm local GPU use before starting this routine.')
      await requireLocal(r.mediaKind, backend)
      if (JSON.stringify(item('routine', id)) !== JSON.stringify(r))
        refuse('This routine changed. Review it again.')
    } else if (allowGpu) refuse('Review the selected routine and its permissions.')
    if (action === 'run') {
      const job = fire(r, enqueue, true)
      // Consume this approval even when a very short run finishes before a second click.
      put('routine', item('routine', id))
      return res.json(job)
    }
    if (action === 'remove') {
      if (live(id)) refuse('Stop the current run first.')
      db.prepare("DELETE FROM desk WHERE kind='routine' AND id=?").run(id)
      return res.json({ ok: true })
    }
    if (action === 'resume' && (!r.remaining || r.next <= Date.now() || r.tz !== zone()))
      refuse('Edit the start time and run count before resuming.')
    r.enabled = action === 'resume'
    r.reason = r.enabled ? undefined : 'Paused'
    res.json(put('routine', r))
  })
}
