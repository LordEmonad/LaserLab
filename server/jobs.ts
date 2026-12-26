import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { createTwoFilesPatch } from 'diff'
import { auditPage } from './engine'
import { snapshot, serveSnapshot, applyPatch, suggestPatch, readSource } from './isolation'
import { analyze, type ModelTask } from './model'
import { isLocalOnly } from './providers'
import { compare, changed } from './verify'
import {
  availableBudget,
  charges,
  completedStatus,
  issues,
  type Plan,
  type Project,
  type Run,
  type Sample,
  type Proposal,
  type ModelPulse,
} from '../shared'
import { data, settings, save, spending, read, stream } from './store'
import { baselineRepo, optimizeRepo } from './repoAudit'
import { redact } from './engineNet'
import { proofFor, trialRunner, replayStatic } from './proof'

const queue: Run[] = []
const running = new Map<string, { job: Run; controller: AbortController }>()
export const evidenceDir = (id: string) => join(data, id, 'evidence')
type JobHooks = {
  done: (run: Run) => void
  review?: ModelTask['evidence']
  pool: import('./reviewPool').ReviewPool
  onCancel: () => void
}
const hooks = new WeakMap<Run, JobHooks>()
function checkPrivacy(plan: Plan) {
  if (plan.models.length && isLocalOnly())
    throw Error('Local-only mode is on. Run a local audit without Fortytwo models.')
}
export function enqueue(project: Project, plan: Plan, hook?: JobHooks) {
  checkPrivacy(plan)
  if (!hook && queue.length >= 10) throw Error('Queue full. Please finish an audit first.')
  const run: Run = {
    id: randomUUID(),
    project,
    plan,
    settings: settings(),
    start: Date.now(),
    status: 'queued',
    baseline: [],
    proposals: [],
    results: [],
    events: [],
  }
  save(run)
  if (hook) hooks.set(run, hook)
  queue.push(run)
  setImmediate(pump)
  return run.id
}
export function liveRun(id: string) {
  return running.get(id)?.job
}
export function cancel(id: string) {
  const current = running.get(id)
  if (current) {
    const { job, controller } = current
    if (!controller.signal.aborted) {
      job.cancelRequestedAt = Date.now()
      job.events.push({
        time: job.cancelRequestedAt,
        message: 'Cancellation requested · stopping active work',
      })
      controller.abort()
      save(job)
      hooks.get(job)?.onCancel()
    }
    return 'cancelling'
  }
  const index = queue.findIndex((r) => r.id === id)
  if (index >= 0) {
    const [r] = queue.splice(index, 1)
    r.status = 'cancelled'
    r.cancelRequestedAt = r.end = Date.now()
    r.events.push({ time: r.end, message: 'Cancelled before the worker started' })
    save(r)
    hooks.get(r)?.onCancel()
    hooks.get(r)?.done(r)
    return 'cancelled'
  }
  return read(id)?.status
}
async function pump() {
  if (!queue.length) return
  const pool = hooks.get(queue[0])?.pool
  // Standalone audits remain exclusive. Only jobs from one managed batch
  // may overlap and their local phases share a single lock.
  if (running.size && (!pool || [...running.values()].some(({ job }) => hooks.get(job)?.pool !== pool)))
    return
  const job = queue.shift()!,
    controller = new AbortController()
  running.set(job.id, { job, controller })
  if (pool && queue.length) setImmediate(pump)
  job.status = 'running'
  save(job)
  try {
    await execute(job, controller.signal)
    controller.signal.throwIfAborted()
    job.status = completedStatus(job)
    // Publish the final message with the terminal status, after cleanup succeeds.
    job.events.push({
      time: Date.now(),
      message:
        job.status === 'partial'
          ? 'Partial report prepared · model analysis incomplete · evidence saved locally'
          : 'Report prepared · evidence saved locally',
    })
  } catch (error) {
    job.status = controller.signal.aborted ? 'cancelled' : 'failed'
    if (job.status === 'failed') job.error = message(error)
  } finally {
    job.end = Date.now()
    if (job.status === 'cancelled') {
      delete job.preview
      job.events.push({ time: job.end, message: 'Audit cancelled · completed checks and reviews retained' })
    }
    save(job)
    running.delete(job.id)
    hooks.get(job)?.done(job)
    setImmediate(pump)
  }
}
function message(e: unknown) {
  const msg = e instanceof Error ? e.message.split('\n')[0] : 'Audit stopped'
  return redact(msg).replace(/[A-Z]:\\.*/i, '[local path]')
}

async function execute(run: Run, signal: AbortSignal) {
  const { plan, project, settings: limits } = run
  checkPrivacy(plan)
  const dir = evidenceDir(run.id),
    work = join(data, run.id, 'copies')
  const base = join(work, 'baseline'),
    local = !project.target.startsWith('https://')
  const options = { signal, maxBytes: limits.maxMB * 1024 ** 2 }
  let buildHash = ''
  const emit = (message: string) => {
    if (run.events.length < 1000) run.events.push({ time: Date.now(), message })
    save(run)
  }
  async function sample(root: string, bucket: Sample[], phase: string, devices = plan.devices) {
    const server = local ? await serveSnapshot(root) : undefined
    try {
      for (let rep = 1; rep <= plan.repeats; rep++)
        for (const device of devices) {
          signal.throwIfAborted()
          emit(phase + ' · ' + device + ' · sample ' + rep + ' of ' + plan.repeats)
          const sample = await auditPage({
            proof: run.proof,
            url: server?.url ?? project.target,
            local,
            device,
            adapter: project.adapter,
            dir,
            prefix: phase.toLowerCase().replaceAll(' ', '-') + '-' + device + '-' + rep,
            signal,
            emit,
            onCapture: (preview) => {
              run.preview = preview
            },
            timeoutMs: limits.timeout * 1000,
            maxRequests: limits.maxRequests,
          })
          delete run.preview
          bucket.push(sample)
          emit(device + ' · evidence saved · ' + sample.findings.length + ' findings')
        }
    } finally {
      await server?.close()
    }
  }
  const pool = hooks.get(run)?.pool
  let release = await pool?.local()
  try {
    signal.throwIfAborted()
    await mkdir(dir, { recursive: true })
    const focus = plan.focus
    const prior = focus ? read(focus.run) : undefined
    if (plan.prove) {
      if (!prior || prior.hash !== plan.repoHash) throw Error('Refresh the baseline before verifying a fix.')
      run.proof = proofFor(run, prior)
      emit('Verification target · ' + run.proof.title)
    }
    const selected =
      prior && focus?.type === 'browser' && !plan.verifyFrom ? issues(prior.baseline)[focus.index] : undefined
    const repo =
      project.kind === 'repository'
        ? await baselineRepo(
            run,
            signal,
            emit,
            focus?.type === 'source' ? prior?.repository?.findings[focus.index] : undefined,
          )
        : undefined
    const review = hooks.get(run)?.review
    const browser = !review && (!repo || plan.browserChecks)
    if (local && browser) {
      await mkdir(work, { recursive: true })
      emit('Copying static assets into a private workspace')
      const copy = await snapshot(repo ? project.browserBuild! : project.target, base, options)
      buildHash = copy.hash
      if (!repo) run.hash = copy.hash
      else
        emit(
          'Existing build · ' +
            copy.hash.slice(0, 9) +
            (plan.prove ? ' · pinned for replay' : ' · measured separately from source changes'),
        )
      emit(copy.files + ' files isolated · ' + (copy.bytes / 1e6).toFixed(1) + ' MB')
    }
    if (browser) await sample(base, run.baseline, 'Baseline')
    signal.throwIfAborted()
    const isSelected = (f: { code: string; selector?: string; title: string }) =>
      !selected ||
      (f.code === selected.code && f.selector === selected.selector && f.title === selected.title)
    if (selected && !issues(run.baseline).some(isSelected))
      throw Error('Selected browser finding did not reproduce. Review this baseline before retrying.')
    if (run.proof?.type === 'browser' && !run.baseline.some((s) => s.targets?.some((t) => !t.passed)))
      throw Error('The target checks did not reproduce the failure. No model request was sent.')
    const evidence = {
      coverage: {
        sampleCount: run.baseline.length,
        samplesPerDevice: Object.fromEntries(
          plan.devices.map((device) => [device, run.baseline.filter((s) => s.device === device).length]),
        ),
      },
      goals: plan.goal || project.goals,
      samples: run.baseline.map(({ device, metrics, findings, checks, targets }) => ({
        device,
        targets,
        metrics,
        findings: findings.filter((f) => isSelected(f) || f.code === run.proof?.code).slice(0, 16),
        checks,
      })),
    }
    const source = !repo && local && plan.source ? await readSource(base) : undefined
    const screenshot =
      !repo && plan.vision ? await readFile(join(dir, run.baseline[0].screenshot)) : undefined
    const viewports =
      repo && plan.vision && plan.comprehensive && plan.browserChecks
        ? await Promise.all(
            plan.devices.map(async (device) => ({
              device,
              image: await readFile(join(dir, run.baseline.find((s) => s.device === device)!.screenshot)),
            })),
          )
        : undefined
    if (viewports) emit('Initial viewport images selected for the design review · ' + viewports.length)
    if (!plan.models.length) emit('Local analysis only · no evidence sent to Fortytwo')
    if (plan.models.length && release) {
      release()
      release = undefined
    }
    for (const model of plan.models) {
      signal.throwIfAborted()
      checkPrivacy(plan)
      const { spent, reserved } = spending(),
        { cost, reserved: pending } = charges(run.results)
      // A parallel review may be temporarily holding the rest of the
      // budget. Every actual send rechecks all reservations in the pool.
      const budgetUsd = availableBudget(settings(), spent, pool ? 0 : reserved, limits, cost, pending)
      const remainingBudget = () => {
        const ledger = spending(),
          audit = charges(run.results)
        return availableBudget(settings(), ledger.spent, ledger.reserved, limits, audit.cost, audit.reserved)
      }
      emit('Analyzing the baseline · ' + model)
      const slot = run.results.length
      const result = await analyze({
        model,
        effort: plan.effort,
        repository: repo?.task,
        onTrial:
          plan.prove && repo
            ? trialRunner({
                run,
                repo,
                signal,
                emit,
                replay: (copy, files, p, source) =>
                  replayStatic(
                    { run, repo, base, hash: buildHash, dir, signal, sample, discard, emit },
                    copy,
                    files,
                    p,
                    source,
                  ),
              })
            : undefined,
        evidence: review ?? evidence,
        source,
        screenshot,
        viewports,
        budgetUsd: budgetUsd === Infinity ? null : budgetUsd,
        pool,
        remainingBudget,
        signal,
        onEvent: emit,
        onCheckpoint: (snapshot) => {
          run.results[slot] = snapshot
          save(run)
        },
        onPulse: (index, stats) => {
          const request = run.results[slot]?.requests?.[index]
          if (!request || signal.aborted) return
          Object.assign(request, stats)
          stream.emit('pulse', { id: run.id, model, index, stats } satisfies ModelPulse)
        },
      })
      run.results[slot] = result
      signal.throwIfAborted()
      emit(
        result.error ? 'Analysis incomplete · ' + result.error : 'Structured response validated · ' + model,
      )
      const patch = result.analysis?.patch
      if (patch && local && source && plan.optimize) {
        run.proposals.push({
          author: model,
          title: 'Proposed HTML change',
          file: 'index.html',
          before: patch.find,
          after: patch.replace,
          reason: patch.benefit,
          risk: patch.risk,
          decision: 'pending',
          samples: [],
        })
      }
    }
    if (pool && !release && plan.optimize) {
      emit('Waiting for isolated verification')
      release = await pool.local()
    }
    signal.throwIfAborted()
    if (repo) {
      if (plan.prove) {
        emit(
          run.proposals.some((p) => p.verdict?.verified)
            ? 'Fix verified · review the patch in Experiments'
            : run.proposals.length
              ? 'No attempt passed every required check. Original unchanged.'
              : 'No eligible patch returned. Original unchanged.',
        )
      } else if (plan.optimize)
        await optimizeRepo(run, repo, signal, emit, plan.verifyFrom ? read(plan.verifyFrom.run) : undefined)
      if (browser && !plan.prove)
        emit('Browser results describe the existing build. Source changes require a fresh build and replay.')
    } else if (local && plan.optimize) {
      const rule = selected ? null : await suggestPatch(base)
      if (rule && !run.proposals.some((p) => p.before === rule.before && p.after === rule.after)) {
        run.proposals.push({
          ...rule,
          author: 'Local rule',
          risk: 'Check semantics and rendering on each viewport before merging.',
          samples: [],
          decision: 'pending',
        })
      }
      if (!run.proposals.length) emit('No eligible single-attribute fix found')
      for (const [index, p] of run.proposals.entries()) {
        signal.throwIfAborted()
        const candidate = join(work, 'copy-' + index)
        try {
          emit('Testing change ' + (index + 1) + ' · ' + p.author)
          const cloned = await snapshot(base, candidate, options)
          if (cloned.hash !== run.hash) throw Error('Copy fingerprint changed')
          await applyPatch(candidate, p)
          const original = await readSource(base, p.file, 2 * 1024 * 1024)
          const updated = await readSource(candidate, p.file, 2 * 1024 * 1024)
          if (original === updated) throw Error('No visible source change')
          const diff = createTwoFilesPatch('a/' + p.file, 'b/' + p.file, original, updated, '', '', {
            context: 0,
          })
          if (
            diff.length > 24000 ||
            /(password|bearer\s+|api[_-]?key|secret|private key|access[_-]?token)/i.test(diff)
          )
            throw Error('Patch context too large or potentially sensitive')
          p.diff = diff
          await sample(candidate, p.samples, 'Candidate ' + (index + 1))
          const pixels: NonNullable<Proposal['verdict']>['pixels'] = {}
          for (const [i, s] of p.samples.entries()) {
            signal.throwIfAborted()
            pixels[s.device] = Math.max(
              pixels[s.device] ?? 0,
              await changed(dir, run.baseline[i].screenshot, s.screenshot),
            )
          }
          p.verdict = compare(run.baseline, p.samples, pixels)
          if (selected && issues(p.samples).some(isSelected)) {
            p.verdict.verified = false
            p.verdict.regressions.push('The selected finding remains unresolved.')
          }
          emit(
            p.verdict.verified
              ? 'Improvement verified · ready for review'
              : 'Change unverified · review the comparison',
          )
        } catch (e) {
          signal.throwIfAborted()
          p.error = message(e)
          emit('Candidate stopped · ' + p.error)
        } finally {
          await discard(candidate)
        }
      }
    }
    signal.throwIfAborted()
  } finally {
    try {
      if (local) await discard(work)
    } finally {
      release?.()
    }
  }
}
// Only disposable, generated names inside the job workspace are removable.
async function discard(path: string) {
  const target = resolve(path)
  if (!target.startsWith(data + sep)) return
  await rm(target, { recursive: true, force: true, maxRetries: 3 })
}
