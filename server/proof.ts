import { join } from 'node:path'
import type { RepoEdit } from '../repository'
import { issues, labelRule, type Proof, type Proposal, type Run, type Sample, type Verdict } from '../shared'
import { applyRepoEdits, compareRepo, inspect, type baselineRepo } from './repoAudit'
import { snapshot, stageBrowserEdits } from './isolation'
import { changed, compare } from './verify'

export function proofFor(run: Run, prior: Run): Proof {
  const focus = run.plan.focus!
  if (focus.type === 'source') {
    const f = prior.repository!.findings[focus.index]
    return { type: 'source', title: f.title, code: f.code, targets: [f.file + ':' + f.line] }
  }
  const list = issues(prior.baseline)
  const f = list[focus.index]
  const targets =
    f.code === labelRule
      ? list
          .filter((item) => item.code === f.code && /^#[a-zA-Z][\w-]*$/.test(item.selector ?? ''))
          .map((item) => item.selector!)
      : f.selector
        ? [f.selector]
        : []
  return { type: 'browser', code: f.code, title: f.title, targets: [...new Set(targets)] }
}

export function compareTargets(
  before: Sample[],
  after: Sample[],
  source: Verdict,
  pixels: Verdict['pixels'],
): Verdict {
  const verdict = compare(before, after, pixels)
  verdict.regressions.push(...source.regressions)
  let resolved = 0
  for (const [i, s] of before.entries()) {
    const a = s.targets ?? [],
      b = after[i]?.targets ?? []
    if (!a.length || a.length !== b.length)
      verdict.regressions.push(s.device + ' · incomplete target coverage')
    for (const [pos, t] of a.entries()) {
      const next = b[pos]
      const label = s.device + ' · ' + t.key
      if (!next || next.key !== t.key || next.fingerprint !== t.fingerprint) {
        verdict.regressions.push(label + ' · visible control or state changed')
      } else if (!next.passed) {
        verdict.regressions.push(label + ' · ' + (next.problem ?? 'target still fails'))
      } else if (!t.passed) resolved++
    }
  }
  if (!resolved) verdict.regressions.push('No failing target was resolved.')
  if (resolved) verdict.improvements.unshift(resolved + ' failing target checks now pass')
  verdict.verified = resolved > 0 && !verdict.regressions.length
  return verdict
}

type TrialOptions = {
  run: Run
  repo: Awaited<ReturnType<typeof baselineRepo>>
  signal: AbortSignal
  emit: (message: string) => void
  replay: (copy: Map<string, string>, files: string[], p: Proposal, source: Verdict) => Promise<Verdict>
}

export function trialRunner({ run, repo, signal, emit, replay }: TrialOptions) {
  const proof = run.proof!
  return async (edits: RepoEdit[], attempt: number) => {
    signal.throwIfAborted()
    const p: Proposal = {
      attempt,
      author: run.plan.models[0],
      title: edits[0].title,
      file: edits[0].file,
      reason: edits.map((e) => e.benefit).join(' '),
      risk: edits.map((e) => e.risk).join(' '),
      before: '',
      after: '',
      decision: 'pending',
      samples: [],
    }
    run.proposals.push(p)
    try {
      if (run.plan.scope?.length && edits.some((e) => !run.plan.scope!.includes(e.file))) throw Error()
      const { copy, diffs } = applyRepoEdits(repo.files, edits)
      p.diff = diffs.map((d) => d.diff).join('')
      p.repoDiffs = diffs
      if (run.proposals.slice(0, -1).some((other) => other.diff === p.diff)) {
        p.error = 'The revision repeated the previous patch. No additional test was needed.'
        emit(p.error)
        return
      }
      emit('Attempt ' + attempt + ' · checking ' + diffs.length + ' changed file(s) against the original')
      const checked = await inspect(copy, run, signal, emit)
      signal.throwIfAborted()
      p.repoTrial = checked
      const browser = proof.type === 'browser'
      const source = compareRepo(repo.baseline, checked, repo.focus, browser)
      if (browser && !source.regressions.length) {
        p.verdict = await replay(
          copy,
          diffs.map((d) => d.file),
          p,
          source,
        )
        signal.throwIfAborted()
      } else {
        p.verdict = source
        if (browser) p.verdict.verified = false
        if (
          !browser &&
          repo.focus &&
          checked.findings.some(
            (f) =>
              f.file === repo.focus!.file && f.code === repo.focus!.code && f.title === repo.focus!.title,
          )
        ) {
          source.verified = false
          source.regressions.push('Selected source finding still present.')
        }
      }
      const v = p.verdict
      emit(
        'Attempt ' +
          attempt +
          (v.verified
            ? ' · verified against the selected checks'
            : ' · unverified · ' + (v.regressions[0] ?? 'no improvement measured')),
      )
      if (!v.verified && attempt === 1)
        return JSON.stringify({
          result: 'unverified',
          issues: v.regressions.slice(0, 16),
          remaining: checked.findings
            .filter((f) => f.code === proof.code)
            .slice(0, 4)
            .map((f) => ({ code: f.code, line: f.line, title: f.title.slice(0, 160) })),
          failedChecks: checked.checks
            .filter((c) => c.status === 'failed')
            .map((c) => c.name)
            .slice(0, 8),
          targetFailures: p.samples.map((s) => ({
            device: s.device,
            failed: s.targets?.filter((t) => !t.passed).map((t) => t.key),
            examples: s.targets
              ?.filter((t) => !t.passed && t.visible)
              .slice(0, 2)
              .map((t) => ({ target: t.key, visible: t.visible, accessible: t.name })),
          })),
        })
    } catch {
      signal.throwIfAborted()
      p.error =
        'Could not safely stage or replay this exact patch. Check file scope, build identity and test coverage.'
      emit(p.error)
    }
  }
}

function assess(proof: Proof, before: Sample[], after: Sample[], source: Verdict, pixels: Verdict['pixels']) {
  const result = compareTargets(before, after, source, pixels)
  for (const f of issues(after)) {
    if (f.code === proof.code && (proof.targets.length === 0 || proof.targets.includes(f.selector ?? ''))) {
      result.verified = false
      result.regressions.push('Initial page still fails · ' + f.code + ' · ' + (f.selector ?? f.title))
    }
  }
  return result
}

// One timing spike warrants two more matched pairs on the affected viewport.
// Both must pass independently. Coverage, transfer, layout and pixel failures
// cannot be dismissed by repeating the trial.
export async function confirmTimings(
  proof: Proof,
  baseline: Sample[],
  p: Proposal,
  source: Verdict,
  initial: Verdict,
  repeat: (
    device: Sample['device'],
    round: number,
  ) => Promise<{ before: Sample; after: Sample; pixel: number }>,
  emit: (message: string) => void,
) {
  const spikes = initial.regressions.map((text) =>
    /^(desktop|tablet|mobile) · increased (loadMs|lcpMs|inpMs|jsMs|frameP95Ms)$/.exec(text),
  )
  if (!spikes.length || spikes.some((s) => !s)) return initial
  const notes: string[] = (p.timingNotes = [])
  const counts = new Set(spikes.map((s) => s![1] as Sample['device']))
  const peaks = { ...initial.pixels }
  for (const device of counts) {
    const original = baseline.find((s) => s.device === device)!
    const patch = p.samples.find((s) => s.device === device)!
    const metrics = spikes.filter((s) => s![1] === device).map((s) => s![2] as keyof Sample['metrics'])
    const values = (a: Sample, b: Sample) =>
      metrics.map((k) => k + ' ' + a.metrics[k] + ' → ' + b.metrics[k]).join(', ')
    notes.push(device + ' · initial ' + values(original, patch))
    emit(device + ' · confirming timing change with two more original and patched pairs')
    for (let round = 1; round <= 2; round++) {
      const { before, after, pixel } = await repeat(device, round)
      notes.push(device + ' · recheck ' + round + ' · ' + values(before, after))
      const trial = assess(proof, [before], [after], source, { [device]: pixel })
      if (
        !trial.verified ||
        before.device !== device ||
        after.device !== device ||
        metrics.some((k) => !Number.isFinite(before.metrics[k]) || !Number.isFinite(after.metrics[k])) ||
        original.targets?.some(
          (t, i) =>
            t.key !== before.targets?.[i]?.key ||
            t.fingerprint !== before.targets?.[i]?.fingerprint ||
            t.passed !== before.targets?.[i]?.passed,
        ) ||
        before.targets?.length !== original.targets?.length
      ) {
        notes.push(device + ' · recheck failed · ' + (trial.regressions[0] ?? 'coverage changed'))
        return initial
      }
      peaks[device] = Math.max(peaks[device] ?? 0, pixel)
    }
    notes.push(device + ' · both rechecks passed. The initial slowdown did not repeat.')
    emit(notes.at(-1)!)
  }
  return { ...initial, verified: true, regressions: [], pixels: peaks }
}

export async function replayStatic(
  opts: {
    run: Run
    repo: TrialOptions['repo']
    base: string
    hash: string
    dir: string
    signal: AbortSignal
    sample: (path: string, samples: Sample[], phase: string, devices?: Sample['device'][]) => Promise<void>
    emit: TrialOptions['emit']
    discard: (path: string) => Promise<void>
  },
  copy: Map<string, string>,
  files: string[],
  p: Proposal,
  source: Verdict,
) {
  const { run, repo, base, hash, dir, signal, sample, discard } = opts
  const path = join(base, '..', 'attempt-' + p.attempt)
  try {
    const cloned = await snapshot(base, path, { signal, maxBytes: run.settings.maxMB * 1024 ** 2 })
    if (!hash || cloned.hash !== hash || run.project.browserBuild !== run.project.target) throw Error()
    await stageBrowserEdits(
      path,
      files.map((file) => ({ file, original: repo.files.get(file)!, updated: copy.get(file)! })),
    )
    signal.throwIfAborted()
    await sample(path, p.samples, 'Attempt ' + p.attempt)
    const pixels: Verdict['pixels'] = {}
    for (const [i, s] of p.samples.entries()) {
      signal.throwIfAborted()
      pixels[s.device] = Math.max(
        pixels[s.device] ?? 0,
        await changed(dir, run.baseline[i].screenshot, s.screenshot),
      )
    }
    const result = assess(run.proof!, run.baseline, p.samples, source, pixels)
    return await confirmTimings(
      run.proof!,
      run.baseline,
      p,
      source,
      result,
      async (device, round) => {
        const a: Sample[] = [],
          b: Sample[] = []
        const prefix = 'Attempt ' + p.attempt + ' recheck ' + round
        if (round === 1) await sample(path, b, prefix + ' patch', [device])
        await sample(base, a, prefix + ' original', [device])
        if (round === 2) await sample(path, b, prefix + ' patch', [device])
        return { before: a[0], after: b[0], pixel: await changed(dir, a[0].screenshot, b[0].screenshot) }
      },
      opts.emit,
    )
  } finally {
    await discard(path)
  }
}
