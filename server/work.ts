import { mountRoutines, runScheduledMedia, tick, type LocalBackend } from './routines'
import { scheduledPrompt } from './chat'
import { routineReview } from './routineReview'
import express from 'express'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { noteKinds, type Job } from '../work'
import { repository, put, rows, item } from './desk'
import { data, db, settings } from './store'
import { createTask, checkpoint, inspect, merge } from './workGit'
import { scanRepository } from './repoScan'
import { runUnitTests } from './repoUnit'
import { availableCommands, runRepoChecks } from './repoRunner'
import { runTrusted, trustedCommands } from './trustedRunner'
import { readRepository, sensitiveText } from './repoSource'
import { ModelError } from './modelStream'
import { redact } from './modelPrivacy'
import { replay, sample, scenario, actions } from './replay'
import { providerKey } from './credential'
import { chatProvider } from '../chatRouting'
const key = z.uuid()
const text = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .refine((s) => !sensitiveText(s) && (!providerKey() || !s.includes(providerKey())))
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const waiting: { job: Job; backend?: LocalBackend }[] = []
let current: { job: Job; controller: AbortController } | undefined
function fail(s: string): never {
  throw new ModelError(s)
}
async function commands(id: string, signal: AbortSignal) {
  const p = repository(id)
  const { map, files } = await readRepository(p.target, { signal, maxBytes: settings().maxMB * 1024 * 1024 })
  const list = [
    { task: 'local:verify', argv: ['LaserLab', 'diagnostics', '+', 'QuickJS', 'unit', 'tests'] },
    ...availableCommands(files),
  ].map((c) => ({ ...c, hash: map.hash, count: map.files, excluded: map.excluded }))
  if (repository(id).target !== p.target) fail('Project folder changed. Review the current folder.')
  return { list, files, folder: p.target }
}
async function execute(job: Job, signal: AbortSignal, backend?: LocalBackend) {
  let last = 0,
    raw = ''
  const save = () => {
    last = Date.now()
    put('job', job)
  }
  const update = (s: string) => {
    job.log = (job.log + s + '\n').slice(-32000)
    save()
  }
  job.status = 'running'
  save()
  try {
    const routine = job.routine ? item('routine', job.routine) : undefined
    if (routine?.project && repository(routine.project).target !== routine.target)
      fail('Project changed. Review the routine.')
    if (routine?.mode === 'local-media') {
      job.media = await runScheduledMedia(routine, job.created, signal, update, backend)
      job.status = 'passed'
      update('Saved local ' + job.media.kind + ' · ' + (job.media.bytes / (1024 * 1024)).toFixed(2) + ' MiB')
    } else if (routine?.mode === 'prompt') {
      const t = await scheduledPrompt(routine, signal, (id) => {
        job.conversation = id
        update('Started a fresh chat')
      })
      job.status = t.error ? 'failed' : 'passed'
      const calls = t.usage.calls
      update(
        t.status + ' · $' + t.usage.cost.toFixed(6) + ' est. · ' + calls + (calls === 1 ? ' call' : ' calls'),
      )
      if (t.error) update(t.error)
    } else if (job.scenario) job.status = await replay(job, signal, update)
    else if ((job.command || routine?.mode === 'verify') && job.project) {
      const { files, list, folder } = await commands(job.project, signal)
      const command = job.command ?? list[0]
      job.command = command
      if (job.command.trusted) {
        if (job.parent || job.routine) fail('Trusted scripts require a new manual review.')
        const fresh = trustedCommands(folder, files, list[0], job.command.trusted.seconds).find(
          (c) => c.task === command.task && c.hash === command.hash,
        )
        if (!fresh) fail('Folder, command or source changed since approval. Review the script again.')
        update('Starting the approved script in the project folder…')
        const result = await runTrusted(fresh, signal, (log) => {
          job.log = log
          save()
        })
        job.exit = result.exit
        job.status = result.passed ? 'passed' : 'failed'
        update(result.detail)
        return
      }
      if (!list.some((c) => c.task === command.task && c.hash === command.hash))
        fail('Source changed. Review the current command and queue a new run.')
      if (command.task === 'local:verify') {
        update('Checking ' + files.size + ' source files')
        const scan = await scanRepository(files, signal)
        update('Running supported JS and TS tests in QuickJS')
        const tests = await runUnitTests(files, signal)
        const checks = [...scan.checks, ...tests.checks]
        for (const row of checks) update(row.name + ' · ' + row.status + ' · ' + row.detail)
        for (const f of [...scan.findings, ...tests.findings].slice(0, 100))
          update(f.file + ' · ' + f.line + ' · ' + f.title)
        signal.throwIfAborted()
        const review = routine ? routineReview(routine, scan, tests) : undefined
        if (review) {
          // Keep this job live until both steps finish. A review cannot turn
          // failed checks into a pass, or grant the model access to the folder.
          update(
            'Checks failed. Requesting a review of diagnostic counts only from ' +
              chatProvider(review.model) +
              '.',
          )
          const turn = await scheduledPrompt(review, signal, (id) => {
            job.conversation = id
            update('Started a fresh review chat.')
          })
          const { calls, cost } = turn.usage
          update(
            'Failure review · ' +
              turn.status +
              ' · $' +
              cost.toFixed(6) +
              ' est. · ' +
              calls +
              (calls === 1 ? ' call' : ' calls'),
          )
          if (turn.error) update(turn.error)
        } else if (routine?.failureReview) update('No failed checks. No review requested.')
        job.status = checks.some((c) => c.status === 'failed')
          ? 'failed'
          : scan.truncated || tests.truncated || checks.some((c) => c.status !== 'passed')
            ? 'inconclusive'
            : 'passed'
        return
      }
      const [r] = await runRepoChecks(files, [command.task], signal, update, {
        output: (chunk) => {
          raw = (raw + chunk).slice(-32000)
          if (Date.now() - last > 200) {
            job.log = redact(raw.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ''), '')
            save()
          }
        },
        exit: (code) => {
          job.exit = code
        },
      })
      if (raw) job.log = redact(raw.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ''), '') + '\n'
      job.status = r.status === 'passed' ? 'passed' : r.status === 'skipped' ? 'skipped' : 'failed'
      update(r.detail)
    }
    signal.throwIfAborted()
  } catch (e) {
    const stopped = signal.aborted || (job.mediaKind && e instanceof DOMException && e.name === 'AbortError')
    job.status = stopped ? 'stopped' : 'failed'
    update(
      stopped
        ? 'Stopped by user.'
        : e instanceof ModelError
          ? e.message
          : 'Check folder access, browser availability, input limits and local files.',
    )
  } finally {
    if (job.routine && job.status === 'failed') {
      const r = item('routine', job.routine)
      put('routine', {
        ...r,
        enabled: false,
        missedAt: undefined,
        reason: 'Paused after failure. Review History.',
      })
    }
    job.end = Date.now()
    save()
    current = undefined
    startNext()
  }
}
function startNext() {
  if (current || !waiting.length) return
  const { job, backend } = waiting.shift()!,
    controller = new AbortController()
  current = { job, controller }
  void execute(job, controller.signal, backend)
}
function queue(
  input: Pick<Job, 'title' | 'command' | 'project' | 'scenario' | 'routine' | 'manual' | 'mediaKind'>,
  prior?: Job,
  backend?: LocalBackend,
) {
  if (waiting.length >= 10) fail('The local queue is full.')
  const job: Job = {
    ...input,
    id: randomUUID(),
    status: 'queued',
    log: '',
    created: Date.now(),
    attempt: (prior?.attempt ?? 0) + 1,
    parent: prior?.id,
  }
  put('job', job)
  waiting.push({ job, backend })
  startNext()
  return job
}
export function dispatchRoutines(now = Date.now(), backend?: LocalBackend) {
  tick((input) => queue(input, undefined, backend), now)
}
export function startRoutines() {
  const timer = setInterval(() => {
    try {
      dispatchRoutines()
    } catch {
      console.warn('Routine check unavailable. Review local storage.')
    }
  }, 10000)
  timer.unref()
}
export function mountWork(app: express.Express, backend?: LocalBackend) {
  const api = express.Router()
  mountRoutines(api, (input) => queue(input, undefined, backend), backend)
  api.get('/', (_, res) =>
    res.json({
      routines: rows('routine'),
      tasks: rows('task'),
      jobs: rows('job').slice(0, 40),
      sample: { before: sample('before'), after: sample('after') },
    }),
  )
  api.get('/notes/:id', (req, res) => {
    const p = repository(req.params.id)
    res.json(
      rows('note')
        .filter((n) => n.project === p.id && n.target === p.target)
        .map(({ target, ...n }) => n),
    )
  })
  api.post('/note', (req, res) => {
    const n = z.strictObject({ kind: z.enum(noteKinds), text: text(2000), project: key }).parse(req.body)
    const p = repository(n.project)
    if (rows('note').filter((r) => r.project === p.id).length >= 20)
      fail('Remove an old note first. Each folder holds up to 20 notes.')
    put('note', { ...n, id: randomUUID(), target: p.target })
    res.json({ ok: true })
  })
  api.post('/remove', (req, res) => {
    db.prepare("DELETE FROM desk WHERE kind='note' AND id=?").run(key.parse(req.body.id))
    res.json({ ok: true })
  })
  api.post('/task', async (req, res) => {
    const { project, title, brief } = z
      .strictObject({
        project: key,
        title: text(80),
        brief: text(8000).or(z.literal('')),
        trusted: z.literal(true),
      })
      .parse(req.body)
    res.json(await createTask(project, title, brief))
  })
  api.get('/review/:id', async (req, res) => res.json((await inspect(item('task', req.params.id))).review))
  api.post('/checkpoint', async (req, res) => {
    const { id, stamp, ids, name } = z
      .strictObject({ id: key, stamp: hash, ids: z.array(hash).min(1).max(400), name: text(160) })
      .parse(req.body)
    res.json(await checkpoint(item('task', id), stamp, ids, name))
  })
  api.post('/merge', async (req, res) => {
    const { id, stamp } = z.strictObject({ id: key, stamp: hash, approve: z.literal(true) }).parse(req.body)
    res.json(await merge(item('task', id), stamp))
  })
  api.get('/commands/:id', async (req, res) =>
    res.json((await commands(req.params.id, AbortSignal.timeout(20000))).list),
  )
  // Keep host execution separate from offline checks, chat, audits and retries.
  // Each approval is consumed once and covers exactly one reviewed snapshot.
  const approvals = new Map<string, { project: string; seconds: number; expires: number; hashes: string[] }>()
  api.post('/trusted-review', async (req, res) => {
    const { project, seconds } = z
      .strictObject({ project: key, seconds: z.int().min(5).max(600) })
      .parse(req.body)
    const { files, list, folder } = await commands(project, AbortSignal.timeout(20000))
    const choices = trustedCommands(folder, files, list[0], seconds)
    const ticket = randomUUID()
    const expires = Date.now() + 5 * 60000
    for (const [id, entry] of approvals)
      if (entry.expires <= Date.now() || approvals.size >= 64) approvals.delete(id)
    if (choices.length)
      approvals.set(ticket, { project, seconds, expires, hashes: choices.map((c) => c.hash) })
    res.json({ ticket, expires, commands: choices, files: [...files.keys()] })
  })
  api.post('/trusted-run', async (req, res) => {
    const input = z
      .strictObject({
        project: key,
        ticket: key,
        hash,
        task: z.enum(['trusted:build', 'trusted:test', 'trusted:lint', 'trusted:typecheck']),
        trust: z.literal(true),
        approve: z.literal(true),
      })
      .parse(req.body)
    const review = approvals.get(input.ticket)
    approvals.delete(input.ticket)
    if (
      !review ||
      review.project !== input.project ||
      review.expires <= Date.now() ||
      !review.hashes.includes(input.hash)
    )
      fail('Review this project script again. Approval is valid for one run within five minutes.')
    const { files, list, folder } = await commands(input.project, AbortSignal.timeout(20000))
    const command = trustedCommands(folder, files, list[0], review.seconds).find(
      (c) => c.task === input.task && c.hash === input.hash,
    )
    if (!command) fail('Folder, command or source changed. Review the script again.')
    const title = repository(input.project).name + ' · project script · ' + command.argv[2]
    res.json(queue({ project: input.project, title, command }))
  })
  api.post('/run', async (req, res) => {
    const {
      project,
      task,
      hash: digest,
    } = z.strictObject({ project: key, task: z.string(), hash, approve: z.literal(true) }).parse(req.body)
    const command = (await commands(project, AbortSignal.timeout(20000))).list.find(
      (c) => c.task === task && c.hash === digest,
    )
    if (!command) fail('Source or command changed. Review again.')
    res.json(queue({ project, title: repository(project).name + ' · ' + task, command }))
  })
  api.post('/replay', (req, res) => {
    const input = scenario.parse(req.body)
    actions(input.steps)
    res.json(queue({ title: 'Replay · ' + input.selector + ' = ' + input.expected, scenario: input }))
  })
  api.post('/retry', (req, res) => {
    const prev = item('job', key.parse(req.body.id))
    if (
      prev.routine ||
      prev.command?.trusted ||
      prev.attempt >= 3 ||
      !['interrupted', 'failed', 'skipped', 'stopped', 'inconclusive'].includes(prev.status) ||
      rows('job').some((j) => j.parent === prev.id)
    )
      fail('Retry unavailable. Review inputs and create a new run.')
    const { command, scenario, project, title } = prev
    res.json(queue({ title, command, project, scenario }, prev))
  })
  api.post('/stop', (req, res) => {
    const id = key.parse(req.body.id),
      i = waiting.findIndex(({ job }) => job.id === id)
    if (i >= 0) {
      const [{ job: j }] = waiting.splice(i, 1)
      put('job', { ...j, status: 'stopped', end: Date.now() })
    }
    if (current?.job.id === id) current.controller.abort()
    res.json({ ok: true })
  })
  api.get('/frame/:id/:name', (req, res) => {
    const j = item('job', key.parse(req.params.id))
    if (!j.result?.runs.flat().some((f) => f.image === req.params.name)) return res.sendStatus(404)
    res.sendFile(join(data, j.id, req.params.name), { dotfiles: 'allow' })
  })
  api.use(((e, _req, res, _next) =>
    res.status(400).json({
      error:
        e instanceof ModelError
          ? e.message
          : e instanceof z.ZodError
            ? 'Check your inputs, limits and sensitive content.'
            : 'Check local permissions, the folder and Git status.',
    })) as express.ErrorRequestHandler)
  app.use('/api/work', api)
}
