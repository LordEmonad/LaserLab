import type { Express } from 'express'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { BatchOptions, BatchView, EcosystemTarget, RouteReview, TargetResult } from '../portfolio'
import { ecoGoal, inProgress } from '../portfolio'
import {
  active,
  availableBudget,
  charges,
  devices,
  issues,
  stats,
  type Run,
  type Plan,
  type Project,
} from '../shared'
import { cancel, enqueue, liveRun } from './jobs'
import { ReviewPool, CoreWindow } from './reviewPool'
import { modelReady, MODELS } from './model'
import { readRepository } from './repoSource'
import * as db from './store'
import { ecosystemCatalog } from './ecosystemCatalog'
import { ecosystemLinks } from './ecosystemLinks'
import { ecosystemEvidence } from './ecosystemReview'
import { ecosystemReport } from './ecosystemReport'
import { packageRanges, sharedPackages } from './sharedPackages'

export type Item = { key: string; group: string; coverage: string; project: Project; unavailable?: string }
type Row = EcosystemTarget & {
  projectId: string
  runId?: string
  note?: string
  packages?: Record<string, string>
}
export type PortfolioRecord = Pick<
  BatchView,
  | 'id'
  | 'options'
  | 'start'
  | 'end'
  | 'status'
  | 'routes'
  | 'synthesisRun'
  | 'synthesisError'
  | 'error'
  | 'capacity'
> & { rows: Row[]; preparing?: string }
type Worker = { batch: PortfolioRecord; controller: AbortController; runs: Set<string>; pool: ReviewPool }
let current: Worker | undefined
export const activePortfolio = () => current?.batch.id
const opts = z.strictObject({
  parallel: z.enum(['serial', 'auto']).optional(),
  keys: z.array(z.string().min(1).max(120)).min(1).max(150),
  model: z.boolean(),
  optimize: z.boolean(),
  comprehensive: z.boolean(),
  effort: z.enum(['high', 'xhigh', 'max']),
})
function target(x: Item): EcosystemTarget {
  return {
    key: x.key,
    group: x.group,
    name: x.project.name,
    coverage: x.coverage,
    unavailable: x.unavailable,
    source: x.project.kind === 'repository',
    browser: x.project.kind !== 'repository' || !!x.project.browserBuild,
  }
}
function modelAvailable() {
  const { spent, reserved } = db.spending()
  return modelReady() && availableBudget(db.settings(), spent, reserved) > 0
}
function store(batch: PortfolioRecord) {
  if (current?.batch === batch && batch.options.model) batch.capacity = current.pool.view()
  db.savePortfolio(batch)
}
function takeRun(id?: string) {
  return id ? (liveRun(id) ?? db.read(id)) : undefined
}

function metrics(r?: Run) {
  return {
    ...charges(r?.results ?? []),
    tokens: r?.results.reduce((n, x) => n + x.usage.input + x.usage.output, 0) ?? 0,
  }
}
function targetView(b: PortfolioRecord, row: Row, r?: Run): TargetResult {
  const repo = r?.repository
  const samples = r?.baseline ?? []
  const browserChecks = samples.flatMap((s) => s.checks)
  const sourceChecks = repo?.checks ?? []
  const skipped = sourceChecks.filter((c) => c.status === 'skipped').length
  const findings = [...issues(samples), ...(repo?.findings ?? [])]
  const rank = { high: 0, medium: 1, low: 2 }
  const status =
    r?.status ??
    (row.unavailable
      ? 'unavailable'
      : row.note
        ? 'failed'
        : inProgress(b.status) && b.preparing === row.key
          ? 'preparing'
          : 'pending')
  const last = r?.results[0]
  return {
    ...row,
    status,
    note: r?.error ?? last?.error ?? row.note ?? row.unavailable,
    files: repo?.files ?? 0,
    lines: repo?.lines ?? 0,
    checks: browserChecks.length + sourceChecks.length - skipped,
    passed:
      browserChecks.filter((c) => c.passed).length + sourceChecks.filter((c) => c.status === 'passed').length,
    skipped,
    samples: samples.length,
    findings: findings.length,
    high: findings.filter((f) => f.severity === 'high').length,
    proposals: r?.proposals.length ?? 0,
    verified: r?.proposals.filter((p) => p.verdict?.verified).length ?? 0,
    lcpMs: stats(samples, 'lcpMs').median,
    fps: stats(samples, 'fps').median,
    highlights: findings
      .sort((a, b) => rank[a.severity] - rank[b.severity])
      .slice(0, 4)
      .map((f) => ({ severity: f.severity, title: f.title.slice(0, 160), detail: f.detail.slice(0, 360) })),
    summary: last?.analysis?.summary.slice(0, 800),
    partialCoverage:
      !!repo?.truncated || (!!r && !active(r) && row.browser && samples.length < devices.length),
    ...metrics(r),
  }
}
export function batchView(b: PortfolioRecord): BatchView {
  const { id, options, start, end, status, routes, synthesisRun, error } = b
  const live: Run[] = []
  const projects = b.rows.map((row) => {
    const run = takeRun(row.runId)
    if (run && active(run)) live.push(run)
    return targetView(b, row, run)
  })
  const summary = takeRun(synthesisRun)
  if (summary && active(summary)) live.push(summary)
  const workers = live.map((job) => ({
    name: job.project.name,
    runId: job.id,
    message: job.events.at(-1)?.message ?? 'Preparing local checks',
    events: job.events.slice(-6),
    request: job.results.at(-1)?.requests?.at(-1),
    preview: job.preview?.screenshot ?? job.baseline.at(-1)?.screenshot,
  }))
  const preparing = b.rows.find((r) => r.key === b.preparing)
  const cost = metrics(summary)
  for (const p of projects) {
    cost.tokens += p.tokens
    cost.cost += p.cost
    cost.reserved += p.reserved
  }
  const result = summary?.results[0]
  return {
    id,
    options,
    start,
    end,
    status,
    routes,
    projects,
    synthesisRun,
    synthesis: result?.analysis,
    synthesisError: b.synthesisError ?? summary?.error ?? result?.error,
    error,
    ...cost,
    capacity: options.model && current?.batch.id === b.id ? current.pool.view() : b.capacity,
    workers: inProgress(status) ? workers : undefined,
    current: inProgress(status)
      ? (workers[0] ??
        (preparing
          ? {
              name: preparing.name,
              events: [{ time: Date.now(), message: 'Mapping eligible source files locally' }],
            }
          : undefined))
      : undefined,
  }
}

function stop(worker: Worker) {
  if (!worker.controller.signal.aborted) {
    worker.batch.status = 'cancelling'
    worker.controller.abort()
    for (const id of [...worker.runs]) cancel(id)
    store(worker.batch)
  }
}

// Slots belong to this portfolio. The final synthesis waits for every child.
function schedule(
  worker: Worker,
  project: Project,
  plan: Plan,
  row?: Row,
  review?: ReturnType<typeof ecosystemEvidence>,
) {
  return new Promise<Run>((done) => {
    worker.controller.signal.throwIfAborted()
    const id = enqueue(project, plan, {
      pool: worker.pool,
      review,
      onCancel: () => stop(worker),
      done: (run) => {
        worker.runs.delete(run.id)
        if (run.status === 'cancelled') stop(worker)
        store(worker.batch)
        done(run)
        worker.pool.wake()
      },
    })
    worker.runs.add(id)
    if (row) row.runId = id
    else worker.batch.synthesisRun = id
    delete worker.batch.preparing
    store(worker.batch)
  })
}
function catalogLinks(): RouteReview {
  try {
    return ecosystemLinks()
  } catch {
    return {
      sources: 0,
      destinations: 0,
      hosts: 0,
      observations: [
        { title: 'Site navigation', state: 'unavailable', detail: 'The local catalogs were not readable.' },
      ],
    }
  }
}
async function processPortfolio(w: Worker, items: Item[]) {
  const b = w.batch,
    { signal } = w.controller,
    options = b.options
  let gaps = false
  const pending: Promise<void>[] = []
  const template: Plan = {
    portfolioId: b.id,
    devices: [...devices],
    repeats: 1,
    models: options.model ? [MODELS[0]] : [],
    effort: options.effort,
    source: options.model,
    vision: false,
    optimize: options.optimize,
  }
  try {
    // Send the quickest evidence first so remote work overlaps Edge. The
    // stored order (and the order sent to synthesis) stays unchanged.
    const order =
      w.pool.maximum > 1 ? [...b.rows].sort((a, c) => Number(a.browser) - Number(c.browser)) : b.rows
    for (const row of order) {
      signal.throwIfAborted()
      const item = items.find((i) => i.key === row.key)!
      const project = item.project
      if (row.unavailable) {
        gaps = true
        continue
      }
      await w.pool.room(signal, () => w.runs.size)
      const release = await w.pool.local()
      try {
        signal.throwIfAborted()
        b.preparing = row.key
        store(b)
        const plan: Plan = {
          ...template,
          goal:
            project.goals +
            '\n' +
            ecoGoal +
            '\n' +
            item.coverage +
            ' Group repeated compiler diagnostics. Unavailable package typings and project aliases can produce misleading errors. Verify against the inspected source.',
        }
        if (row.source) {
          const { map, files } = await readRepository(project.target, {
            signal,
            maxBytes: db.settings().maxMB * 1024 ** 2,
          })
          plan.repoHash = map.hash
          row.packages = packageRanges(files)
          b.routes.libraries = sharedPackages(b.rows)
          plan.browserChecks = row.browser
          plan.runUnits = true
          plan.comprehensive = options.model && options.comprehensive
        }
        signal.throwIfAborted()
        if (options.model && !modelAvailable() && !w.pool.view().active) {
          row.note = 'Laser Blue unavailable or workspace budget exhausted. Local checks only.'
          gaps = true
          Object.assign(plan, { models: [], source: false, comprehensive: false })
        }
        db.saveProject(project)
        const child = schedule(w, project, plan, row)
        pending.push(
          child.then(
            (run) => {
              if (run.status !== 'completed' || run.repository?.truncated) gaps = true
            },
            () => {
              row.note = 'Unable to queue this project.'
              gaps = true
            },
          ),
        )
        // Give the queued baseline first access to the local worker.
        await new Promise<void>((resolve) => setImmediate(resolve))
      } catch {
        signal.throwIfAborted()
        row.note = 'Unable to prepare this project. Check the local files, size limits and queue capacity.'
        gaps = true
      } finally {
        release()
      }
      delete b.preparing
      store(b)
    }
    await Promise.all(pending)
    signal.throwIfAborted()
    if (options.model) {
      const runs = b.rows.flatMap((row) => {
        const r = takeRun(row.runId)
        return r ? [r] : []
      })
      if (modelAvailable() && runs.some((r) => r.baseline.length || r.repository)) {
        const summary: Project = {
          id: b.id,
          name: 'Ecosystem synthesis',
          goals: ecoGoal,
          environment: 'Cross-project evidence',
          adapter: 'web',
          target: 'ecosystem',
        }
        const libs = (b.routes.libraries ?? []).map((g) => ({
          title: 'Shared runtime library ' + g.name,
          state: 'observed',
          detail: 'Declared ranges only. ' + g.targets.map((t) => t.name + ' ' + t.range).join(', '),
        }))
        const review = ecosystemEvidence(runs, [...b.routes.observations, ...libs])
        const result = await schedule(
          w,
          summary,
          { ...template, rollup: true, source: false, optimize: false, goal: ecoGoal },
          undefined,
          review,
        )
        if (result.status === 'cancelled') stop(w)
        if (result.status !== 'completed') gaps = true
      } else {
        b.synthesisError =
          'Cross-project analysis needs a completed local check, a configured model and available budget.'
        gaps = true
      }
    }
    signal.throwIfAborted()
    b.status = gaps ? 'partial' : 'completed'
  } catch {
    const cancelled = signal.aborted
    if (!cancelled) stop(w)
    await Promise.allSettled(pending)
    b.status = cancelled ? 'cancelled' : 'failed'
    if (!cancelled) b.error = 'The worker stopped early. Completed project results are saved.'
  } finally {
    delete b.preparing
    b.end = Date.now()
    if (options.model) b.capacity = w.pool.view()
    current = undefined
    store(b)
  }
}

export function mountPortfolio(app: Express, catalog: () => Promise<Item[]> = ecosystemCatalog) {
  app.get('/api/portfolio', async (_, res) => {
    const targets = (await catalog()).map(target)
    const history = db.portfolios().map(({ id, status, start }) => ({ id, status, start }))
    res.json({ targets, history, current: activePortfolio() })
  })
  app.post('/api/portfolio', async (req, res) => {
    const parsed = opts.safeParse(req.body)
    if (!parsed.success)
      return res.status(400).json({ error: 'Check the selected targets and review settings.' })
    const options: BatchOptions = parsed.data
    const keys = new Set(options.keys)
    const all = await catalog()
    if (current) return res.status(409).json({ error: 'An ecosystem audit is already active.' })
    const items = all.filter((x) => keys.has(x.key))
    if (keys.size !== options.keys.length || items.length !== keys.size || !items.some((x) => !x.unavailable))
      return res.status(400).json({ error: 'Choose available projects from the current catalog.' })
    if (options.model && !modelAvailable())
      return res.status(400).json({ error: 'Check your Fortytwo key and remaining workspace budget.' })
    if (db.history().some(active))
      return res
        .status(409)
        .json({ error: 'Wait for the current audit to finish before starting an ecosystem audit.' })
    const batch: PortfolioRecord = {
      id: randomUUID(),
      start: Date.now(),
      status: 'running',
      options,
      routes: catalogLinks(),
      rows: items.map((x) => ({ ...target(x), projectId: x.project.id })),
    }
    const auto = options.model && options.parallel === 'auto'
    const maximum = auto ? items.filter((x) => !x.unavailable).length : 1
    const pool = new ReviewPool(
      maximum,
      new CoreWindow(options.model ? db.recentRequests(MODELS[0]) : [], 250),
    )
    const worker: Worker = { batch, controller: new AbortController(), runs: new Set(), pool }
    store(batch)
    current = worker
    setImmediate(() => void processPortfolio(worker, items))
    res.status(202).json({ id: batch.id })
  })
  app.post('/api/portfolio/:id/cancel', (req, res) => {
    if (!current || current.batch.id !== req.params.id)
      return res.status(409).json({ error: 'This audit is no longer active.' })
    stop(current)
    res.status(202).json({ status: current.batch.status })
  })
  app.get('/api/portfolio/:id', (req, res) => {
    const row = db.portfolios().find((r) => r.id === req.params.id)
    if (!row) return res.sendStatus(404)
    res.json(batchView(row))
  })
  app.get('/api/portfolio/:id/report', (req, res) => {
    const row = db.portfolios().find((r) => r.id === req.params.id)
    if (!row) return res.sendStatus(404)
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
    res
      .attachment('Demo-ecosystem-' + row.id.slice(0, 8) + '.html')
      .type('html')
      .send(ecosystemReport(batchView(row)))
  })
}
