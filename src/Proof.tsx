import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  ScanSearch,
  ShieldCheck,
  WandSparkles,
  Play,
  CircleAlert,
  Download,
} from 'lucide-react'
import {
  active,
  availableBudget,
  canReplay,
  issues,
  labelRule,
  proofFocus,
  targetCounts,
  type Run,
  type Plan,
} from '../shared'
import { api, money, Select, useLab } from './context'
import { downloadProof } from './proofCard'
import './proof.css'

export function ProofSetup({ dialog }: { dialog: string }) {
  const { run: r, project: p, state, select } = useLab()
  const match = /^prove-(browser|source)-(\d+)$/.exec(dialog)
  const focus =
    r &&
    (match ? { run: r.id, type: match[1] as 'browser' | 'source', index: Number(match[2]) } : proofFocus(r))
  const browser = focus?.type === 'browser'
  const finding = focus && r && browser ? issues(r.baseline)[focus.index] : undefined
  const source = focus && !browser ? r?.repository?.findings[focus.index] : undefined
  const labels = finding?.code === labelRule
  const targets = labels
    ? issues(r!.baseline)
        .filter((f) => f.code === labelRule && /^#[a-zA-Z][\w-]*$/.test(f.selector ?? ''))
        .map((f) => f.selector!)
    : []
  const gallery = p?.adapter === 'foundation' && targets.includes('#scenePlay')
  const scope = r?.plan.scope?.length ? r.plan.scope : gallery ? ['index.html', 'motion.js'] : []
  const [effort, setEffort] = useState(r?.plan.effort ?? 'high')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [goal, setGoal] = useState(
    labels
      ? 'Fix the accessible names of ' +
          targets.join(' and ') +
          '. Keep the visible wording, duration, project identity, appearance and interactions intact. ' +
          (gallery ? 'The name must follow the selected project through all eight gallery states. ' : '') +
          'Return the smallest source patch that resolves the measured failures.'
      : 'Fix ' +
          (finding?.title ?? source?.title ?? 'the selected finding') +
          '. Preserve behavior, maintain test coverage and explain your proposed change.',
  )
  useEffect(() => {
    const before = document.title
    document.title = 'Fix and verify · ' + (p?.name ?? '') + ' · LaserLab'
    return () => {
      document.title = before
    }
  }, [p?.name])
  if (
    !p ||
    !r ||
    !focus ||
    r.status !== 'completed' ||
    !r.hash ||
    p.id !== r.project.id ||
    (!source && !(finding && canReplay(p, finding)))
  )
    return <p className="pad">Choose a reproducible finding from a repository audit first.</p>
  const id = p.id
  const remaining = availableBudget(state.settings, state.spent, state.reserved)
  const title = gallery
    ? 'Fix both trailer labels across the gallery'
    : labels
      ? 'Match each control to its visible label'
      : (finding?.title ?? source!.title)
  const plan: Plan = {
    goal: goal.trim(),
    repoHash: r.hash,
    focus,
    prove: true,
    models: [state.catalog[0].id],
    source: true,
    scope,
    browserChecks: browser,
    runUnits: true,
    repoTasks: r.plan.repoTasks ?? [],
    devices: ['desktop', 'tablet', 'mobile'],
    repeats: 1,
    optimize: true,
    comprehensive: false,
    vision: false,
    effort,
  }
  async function start() {
    if (busy) return
    setBusy(true)
    try {
      const result = await api('run', { project: id, ...plan })
      select(id, result.id, 'Live lab')
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <div className="auditSetup proofSetup">
      <div className="auditBody stack">
        <div className="proofHero">
          <div className="flex">
            <img src="/mark.svg" alt="" width="26" height="26" />
            <span>FORTYTWO / LASER BLUE</span>
          </div>
          <h3>{title}</h3>
          <span>{p.name}</span>
          {gallery && (
            <div className="proofStats">
              {[
                [targets.length + 7, 'Control states'],
                [3, 'Screen sizes'],
                [(targets.length + 7) * 3, 'Target checks'],
              ].map(([n, label]) => (
                <div key={label}>
                  <b>{n}</b>
                  <small>{label}</small>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="proofPath">
          <div>
            <ScanSearch />
            <p>
              <strong>Reproduce</strong>Run the original checks again. Stop before inference if the failure is
              gone.
            </p>
          </div>
          <div>
            <WandSparkles />
            <p>
              <strong>Repair</strong>Laser Blue proposes a patch for an isolated copy. It can correct a source
              mismatch once per proposal.
            </p>
          </div>
          <div>
            <ShieldCheck />
            <p>
              <strong>Verify</strong>
              {browser
                ? 'Replay all three screen sizes and compare screenshots and checks.'
                : 'Repeat source checks and supported tests.'}{' '}
              One revision is available if the checks fail.
            </p>
          </div>
        </div>
        <details>
          <summary>
            Goal and reasoning{' '}
            <span className="flex muted">
              {effort}
              <ChevronDown />
            </span>
          </summary>
          <div className="stack">
            <textarea
              aria-label="Repair goal"
              rows={5}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />
            <label>
              Reasoning effort
              <Select values={state.efforts} label="Reasoning effort" value={effort} onChange={setEffort} />
            </label>
          </div>
        </details>
        <p>
          Starting sends your goal, project map, diagnostics, failed checks
          {browser ? ' including control labels' : ''} and{' '}
          {scope.length ? 'filtered excerpts from ' + scope.join(', ') : 'up to eight filtered excerpts'} to
          Fortytwo. {browser ? 'Edited browser files run in sandboxed Edge. ' : ''}Screenshots stay local.
        </p>
        {!!plan.repoTasks?.length && (
          <p>Repeats previously selected isolated commands · {plan.repoTasks.join(', ')}</p>
        )}
        {(!state.ready || remaining < 0.24) && (
          <p className="amber">Check the Fortytwo key and available budget in Settings.</p>
        )}
        {error && (
          <p role="alert" className="red">
            {error}
          </p>
        )}
      </div>
      <div className="auditFooter">
        <div className="auditCost">
          <span>Review before applying</span>
          <small>
            {remaining === Infinity
              ? 'No spending limit'
              : money(remaining) +
                (state.settings.perRun === null ? ' available in workspace' : ' available for this run')}
          </small>
        </div>
        <button
          className="primary"
          disabled={busy || !state.ready || remaining < 0.24 || !goal.trim() || active(r)}
          onClick={start}
        >
          <Play />
          {busy ? 'Starting…' : 'Start verification'}
        </button>
      </div>
    </div>
  )
}

export function ProofPanel({ run: r }: { run: Run }) {
  const { go, error } = useLab()
  const [chosen, choose] = useState(-1)
  const [device, pick] = useState('desktop')
  const proof = r.proof
  if (!proof) return null
  const index = chosen < 0 ? r.proposals.length - 1 : chosen
  const p = r.proposals[index]
  const verified = r.status === 'completed' && p?.verdict?.verified
  const before = targetCounts(r.baseline),
    after = targetCounts(p?.samples ?? [])
  const baseline = r.baseline.find((s) => s.device === device)?.targets ?? []
  const candidate = p?.samples.find((s) => s.device === device)?.targets ?? []
  const requests = r.results.at(-1)?.requests ?? []
  const latest = requests.at(-1)
  const correcting = active(r) && latest?.phase === 'correction' && !latest.end
  const title = verified
    ? 'Fix verified'
    : active(r)
      ? correcting
        ? 'Correcting source edits'
        : p?.verdict?.verified
          ? 'Finalizing checks'
          : p?.verdict
            ? 'Requesting a revision'
            : p
              ? 'Testing the patch'
              : r.results.length
                ? 'Preparing the patch'
                : 'Reproducing the issue'
      : r.status === 'cancelled'
        ? 'Verification cancelled'
        : p
          ? 'Attempt unverified'
          : 'No verified fix'
  const isBrowser = proof.type === 'browser'
  const steps = [...r.proposals]
  return (
    <section className="panel proofResult">
      <div className="panelhead spread wrapLine">
        <h2 className={'flex ' + (verified ? 'green' : '')}>
          {verified ? <ShieldCheck /> : active(r) ? <ScanSearch /> : <CircleAlert />}
          {title}
        </h2>
        {p && (
          <button className="link" onClick={() => go('Experiments')}>
            Review changes <ArrowRight />
          </button>
        )}
      </div>
      <div className="pad stack">
        <div>
          <h3>{proof.code === labelRule ? 'Match visible and accessible labels' : proof.title}</h3>
          <p>{proof.targets.join(' · ') || proof.code}</p>
        </div>
        {correcting && <p className="amber">{requests.findLast((q) => q.validation)?.validation}</p>}
        {steps.length > 1 && (
          <div className="flex wrapLine">
            {steps.map((trial, i) => (
              <button key={i} aria-pressed={i === index} onClick={() => choose(i)}>
                Attempt {i + 1}
                {trial.verdict?.verified && <Check className="green" />}
              </button>
            ))}
          </div>
        )}
        {isBrowser && before.total > 0 && (
          <>
            <div className="proofMeasure">
              <div>
                <small>Original · targets passed</small>
                <b>
                  {before.passed} / {before.total}
                </b>
              </div>
              <ArrowRight />
              <div>
                <small>{p ? 'Attempt ' + (index + 1) : 'Candidate'} · targets passed</small>
                <b className={verified ? 'green' : ''}>
                  {after.total ? after.passed + ' / ' + before.total : 'Pending'}
                </b>
              </div>
            </div>
            <div className="proofDevices">
              {r.plan.devices.map((d) => {
                const count = targetCounts(p?.samples.filter((s) => s.device === d) ?? [])
                return (
                  <button key={d} aria-pressed={device === d} onClick={() => pick(d)}>
                    {d}
                    <span className={count.total && count.total === count.passed ? 'green' : ''}>
                      {count.total ? count.passed + '/' + count.total : '—'}
                    </span>
                  </button>
                )
              })}
            </div>
            {baseline.map((b, i) => {
              const a = candidate[i]
              return (
                <details key={b.key}>
                  <summary>
                    <span>
                      {b.project || b.key}
                      {b.visible ? ' · ' + b.visible : ''}
                    </span>
                    <span className="flex">
                      {a ? (
                        <span className={a.passed ? 'green' : 'amber'}>{a.passed ? 'Passed' : 'Failed'}</span>
                      ) : b.passed ? (
                        'Passed'
                      ) : (
                        'Failed'
                      )}{' '}
                      <ChevronDown />
                    </span>
                  </summary>
                  <div className="proofNames">
                    {b.name !== undefined && <p>Original name · {b.name || 'Missing'}</p>}
                    {a?.name !== undefined && <p>Candidate name · {a.name || 'Missing'}</p>}
                    {(a ?? b).problem && <p className="amber">{(a ?? b).problem}</p>}
                  </div>
                </details>
              )
            })}
          </>
        )}
        {!p && !active(r) && (
          <p className="amber">
            {r.error || r.results.at(-1)?.error || r.results.at(-1)?.patchNote || 'No candidate was tested.'}
          </p>
        )}
        {p?.error && <p className="amber">{p.error}</p>}
        {!!p?.timingNotes?.length && (
          <details>
            <summary>
              Timing rechecks <ChevronDown />
            </summary>
            <div className="proofNames">
              {p.timingNotes.map((n) => (
                <p key={n}>{n}</p>
              ))}
            </div>
          </details>
        )}
        {p?.verdict?.regressions.slice(0, 2).map((v, i) => (
          <p key={i} className="amber">
            {v}
          </p>
        ))}
        {p?.verdict && !isBrowser && <p>{p.verdict.improvements.join(' ') || 'No improvement confirmed.'}</p>}
        {verified && r.status === 'completed' && (
          <div className="spread wrapLine">
            <small>Verified on isolated copies. Original unchanged.</small>
            {isBrowser && (
              <button
                onClick={() => downloadProof(r, index).catch(() => error('Could not save the result image.'))}
              >
                <Download />
                Save result card
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
