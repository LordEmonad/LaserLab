import { createTwoFilesPatch } from 'diff'
import { readRepository } from './repoSource'
import { scanRepository, suggestRepoEdit } from './repoScan'
import { runnerStatus, runRepoChecks } from './repoRunner'
import { runUnitTests } from './repoUnit'
import type { RepoContext, RepoEdit, RepoFinding, RepoPreview, RepoScan } from '../repository'
import type { Proposal, Run, Verdict } from '../shared'
import type { RepoTask } from './repoModel'

type Files = Map<string, string>
type Emit = (message: string) => void

export async function previewRepo(target: string, signal: AbortSignal, maxMB: number): Promise<RepoPreview> {
  const [{ map, files }, runner] = await Promise.all([
    readRepository(target, { signal, maxBytes: maxMB * 1024 ** 2 }),
    runnerStatus(),
  ])
  const names = [...files.keys()]
  const scripts = map.packages.find((p) => p.file === 'package.json')?.scripts
  const tasks = ['test', 'build', 'lint', 'typecheck']
    .filter((s) => scripts?.includes(s))
    .map((s) => 'npm:' + s)
  if (names.some((s) => /(^|\/)test[^/]*\.py$/.test(s))) tasks.push('python:unittest')
  if (files.has('go.mod') && names.some((s) => s.endsWith('_test.go'))) tasks.push('go:test')
  return { map, names, tasks, runner }
}

// Only local ranking runs across the source map. The model can request excerpts by opaque ID.
export function selectContexts(
  files: Files,
  goal: string,
  findings: RepoFinding[],
  scope?: string[],
  comprehensive = false,
): RepoContext[] {
  const words = [...new Set(goal.toLowerCase().match(/[a-z0-9_]{3,}/g))]
    .filter(
      (word) =>
        !/^(?:with|this|that|from|the|for|and|how|repository|code|file|audit|your|review|fix|can|what|please)$/.test(
          word,
        ),
    )
    .slice(0, 16)
  const entries = [...files]
    .filter(([file]) => !scope?.length || scope.includes(file))
    .map(([file, src]) => {
      const problem = findings.find((item) => item.file === file)
      const path = file.toLowerCase(),
        text = src.toLowerCase()
      let score = problem ? 50 : 0,
        offset = -1
      for (const word of words) {
        if (path.includes(word)) score += 12
        const i = text.indexOf(word)
        if (i !== -1) {
          score += 2
          if (offset === -1) offset = i
        }
      }
      if (/(^|\/)(?:server|index|main|app|worker)\.[a-z]+$/i.test(file)) score += 5
      if (/\.(?:json|md|toml|yaml|txt)$/i.test(file)) score -= 5
      return { file, score, src, offset, line: problem?.line }
    })
    .sort((a, b) => b.score - a.score)
  return entries.slice(0, 32).map(({ file, src, offset, line }) => {
    // Offer complete small source files in the opt-in review. Keep space in the
    // model context for screenshots, other selected files and the response.
    if (comprehensive && Buffer.byteLength(src) <= 64 * 1024) return { file, line: 1, text: src }
    const center = line ?? (offset > 0 ? src.slice(0, offset).split('\n').length : 1)
    const lines = src.split('\n')
    let start = Math.max(0, center - 18)
    while (start < center - 1 && lines.slice(start, center).join('\n').length > 3600) start++
    return {
      file,
      line: start + 1,
      partial: true,
      text: lines
        .slice(start, start + 120)
        .join('\n')
        .slice(0, 6000),
    }
  })
}

export async function inspect(files: Files, run: Run, signal: AbortSignal, emit: Emit): Promise<RepoScan> {
  signal.throwIfAborted()
  emit('Checking source syntax, types, imports and project files')
  const scan = await scanRepository(files, signal)
  if (run.plan.runUnits) {
    signal.throwIfAborted()
    emit('Running supported JavaScript and TypeScript tests in isolated memory')
    const unit = await runUnitTests(files, signal)
    scan.checks.push(...unit.checks)
    scan.findings.push(...unit.findings)
    scan.truncated ||= unit.truncated
  }
  if (run.plan.repoTasks?.length) {
    signal.throwIfAborted()
    scan.checks.push(...(await runRepoChecks(files, run.plan.repoTasks, signal, emit)))
  }
  for (const c of scan.checks.slice(0, 18)) emit(c.name + ' · ' + c.status)
  if (scan.truncated) emit('Partial coverage · see checks for limits')
  return scan
}

export async function baselineRepo(run: Run, signal: AbortSignal, emit: Emit, focus?: RepoFinding) {
  const { plan } = run
  emit('Mapping the authorized project locally')
  const { map, files } = await readRepository(run.project.target, {
    signal,
    maxBytes: run.settings.maxMB * 1024 ** 2,
  })
  if (map.hash !== plan.repoHash)
    throw Error('Source changed since preview. Reopen the task to review the new files.')
  if (plan.scope?.some((file) => !files.has(file))) throw Error('Choose files in the current preview.')
  run.hash = map.hash
  run.repository = { ...map, checks: [], findings: [] }
  emit(
    map.files +
      ' files · ' +
      map.lines.toLocaleString('en-US') +
      ' lines · ' +
      map.languages.length +
      ' languages',
  )
  const baseline = await inspect(files, run, signal, emit)
  run.repository = { ...map, ...baseline }
  emit('Source baseline saved · ' + baseline.findings.length + ' findings')
  const goal = plan.goal || run.project.goals
  const findings = focus ? baseline.findings.filter((f) => matches(f, focus)) : baseline.findings
  if (focus && !findings.length)
    throw Error('The selected finding did not reproduce. Inspect the current results before retrying.')
  const contexts =
    plan.models.length && plan.source
      ? selectContexts(files, goal, findings, plan.scope, plan.comprehensive || plan.prove)
      : []
  if (contexts.length) emit(contexts.length + ' filtered excerpts available for model inspection')
  const task: RepoTask = {
    unique: (file, before) => {
      const original = files.get(file)
      return (
        !!original && original.includes(before) && original.indexOf(before) === original.lastIndexOf(before)
      )
    },
    map,
    goal,
    checks: baseline.checks,
    findings,
    contexts,
    comprehensive: plan.comprehensive,
    proof: run.proof,
  }
  return { files, task, baseline, focus }
}

function matches(a: RepoFinding, b: RepoFinding) {
  return a.file === b.file && a.code === b.code && a.line === b.line && a.title === b.title
}

export function compareRepo(a: RepoScan, b: RepoScan, focus?: RepoFinding, browserEvidence = false): Verdict {
  const improvements: string[] = [],
    regressions: string[] = []
  if (a.truncated || b.truncated) regressions.push('Partial diagnostic coverage prevents verification.')
  const left = [...b.findings]
  for (const f of a.findings) {
    // Do not count an issue as resolved merely because an edit moved it down a line.
    const index = left.findIndex((g) => g.file === f.file && g.code === f.code && g.title === f.title)
    if (index >= 0) left.splice(index, 1)
    else if (!focus || matches(f, focus))
      improvements.push('Resolved ' + f.file + ':' + f.line + ' · ' + f.title)
  }
  for (const f of left) regressions.push('New finding in ' + f.file + ':' + f.line + ' · ' + f.title)
  const checks = [...b.checks]
  for (const c of a.checks) {
    const i = checks.findIndex((x) => x.name === c.name)
    const next = i < 0 ? undefined : checks.splice(i, 1)[0]
    if (!next || (c.status !== 'skipped' && next.status === 'skipped'))
      regressions.push(c.name + ' lost coverage')
    else if (c.status === 'passed' && next.status === 'failed') regressions.push(c.name + ' now fails')
    else if (!focus && c.status === 'failed' && next.status === 'passed')
      improvements.push(c.name + ' now passes')
  }
  for (const check of checks) if (check.status === 'failed') regressions.push(check.name + ' now fails')
  if (!browserEvidence && !b.checks.some((c) => c.status === 'passed'))
    regressions.push('No passing check confirms this change.')
  return {
    verified: !!improvements.length && !regressions.length,
    improvements: improvements.slice(0, 50),
    regressions: regressions.slice(0, 50),
    pixels: {},
  }
}

// All edits are resolved against the same immutable version. Never let an edit select a host path.
export function applyRepoEdits(files: Files, edits: RepoEdit[]) {
  if (!edits.length || edits.length > 3) throw Error('Invalid number of changes.')
  const copy = new Map(files)
  const diffs: { file: string; diff: string }[] = []
  for (const file of new Set(edits.map((e) => e.file))) {
    const original = files.get(file)
    if (
      !original ||
      !/^[\w@./+ -]+\.(?:[cm]?[jt]s|[jt]sx|go|py|rs|java|cs|cpp|c|css|html)$/i.test(file) ||
      file.split('/').some((part) => !part || part.startsWith('.')) ||
      /(?:^|[./_-])(?:tests?|specs?|fixtures?|__tests__|configs?|mocks?|e2e)(?:[./_-]|$)|\.d\.[cm]?ts$|(?:Test|Spec|Config)s?\.[^.]+$/i.test(
        file,
      )
    )
      throw Error('Only an existing implementation file can be changed.')
    const changes = edits
      .filter((e) => e.file === file)
      .map((e) => ({ ...e, start: original.indexOf(e.before) }))
      .sort((a, b) => b.start - a.start)
    let updated = original,
      upper = original.length
    for (const e of changes) {
      if (
        !e.before.trim() ||
        e.before === e.after ||
        e.start < 0 ||
        e.start !== original.lastIndexOf(e.before) ||
        e.start + e.before.length > upper ||
        e.before.length > 2000 ||
        e.after.length > 3000 ||
        /\0|@ts-(?:ignore|nocheck|expect-error)|eslint-disable|istanbul ignore|\.skip\s*\(/i.test(e.after)
      )
        throw Error('A change was ambiguous or would weaken checks.')
      updated = updated.slice(0, e.start) + e.after + updated.slice(e.start + e.before.length)
      upper = e.start
    }
    const diff = createTwoFilesPatch('a/' + file, 'b/' + file, original, updated, '', '', { context: 3 })
    if (
      updated === original ||
      diff.length > 24000 ||
      /(?:password|bearer\s+|api[_-]?key|secret|private key|access[_-]?token|sk-[\w-]{12,})/i.test(diff)
    )
      throw Error('Unsafe, oversized or empty change.')
    diffs.push({ file, diff })
    copy.set(file, updated)
  }
  return { copy, diffs }
}

export async function optimizeRepo(
  run: Run,
  repo: Awaited<ReturnType<typeof baselineRepo>>,
  signal: AbortSignal,
  emit: Emit,
  previous?: Run,
) {
  const { files, baseline, focus } = repo
  const verify = run.plan.verifyFrom
  const candidates = (
    verify ? (previous?.results.filter((m) => m.model === verify.model) ?? []) : run.results
  )
    .filter((m) => m.repoEdits?.length)
    .map((m) => ({ author: m.model, edits: m.repoEdits! }))
  const rule =
    verify || run.plan.focus?.type === 'browser' ? undefined : suggestRepoEdit(files, repo.task.findings)
  if (
    rule &&
    !candidates.some((c) =>
      c.edits.some((e) => e.file === rule.file && e.before === rule.before && e.after === rule.after),
    )
  )
    candidates.push({ author: 'Local rule', edits: [rule] })
  if (!candidates.length) emit('No eligible source edit proposed')
  for (const { author, edits } of candidates) {
    signal.throwIfAborted()
    const first = edits[0]
    const p: Proposal = {
      author,
      file: first.file,
      title: first.title,
      reason: edits.map((e) => e.benefit).join(' '),
      risk: edits.map((e) => e.risk).join(' '),
      before: '',
      after: '',
      decision: 'pending',
      samples: [],
    }
    run.proposals.push(p)
    try {
      if (run.plan.scope?.length && edits.some((e) => !run.plan.scope!.includes(e.file)))
        throw Error('Edit outside selected files.')
      const { copy, diffs } = applyRepoEdits(files, edits)
      p.before = first.before
      p.after = first.after
      p.repoDiffs = diffs
      p.diff = diffs.map((d) => d.diff).join('')
      emit('Rechecking ' + diffs.length + ' changed file(s) in a new in-memory copy · ' + author)
      const trial = await inspect(copy, run, signal, emit)
      p.repoTrial = trial
      p.verdict = compareRepo(baseline, trial, focus)
      if (run.plan.focus?.type === 'browser') {
        p.verdict.verified = false
        p.verdict.regressions.push('Rebuild and replay the game or site to confirm this browser finding.')
      }
      emit(
        p.verdict.verified
          ? 'Source improvement verified against recorded checks'
          : 'Change unverified · inspect the checks',
      )
    } catch {
      signal.throwIfAborted()
      p.error = 'Could not safely apply or verify these edits. Original files are unchanged.'
      emit(p.error)
    }
  }
}
