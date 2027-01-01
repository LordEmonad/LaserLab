import { useState, useEffect, useRef } from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  ArrowRight,
  Check,
  ShieldCheck,
  ScanSearch,
  Timer,
  CircleCheck,
  Download,
  ExternalLink,
  Link2,
  Unlink,
  Radio,
  FileText,
  ChevronDown,
  Maximize2,
  Copy,
} from 'lucide-react'
import { api, base, Devices, Empty, img, money, Panel, Status, uid, useLab, date } from './context'
import {
  accessibilityNotes,
  active,
  issues,
  timingNotes,
  charges,
  stats,
  type Sample,
  canReplay,
} from '../shared'
import { ProofPanel } from './Proof'
import { auditSummary, quantity } from './auditSummary'
import { RepoOverview, RepoCheckPanel, RepoFindings, CheckList } from './Repo'
import { LiveModel } from './LiveModel'
function clock(time: number) {
  return new Date(time).toLocaleTimeString('en-GB')
}
function FindingsList({ short = false }: { short?: boolean }) {
  const { run, go, modal } = useLab()
  const [filter, set] = useState('all')
  const data = issues(run!.baseline)
  const rows = data.filter((f) => filter === 'all' || filter === f.severity)
  return (
    <Panel
      title={short ? 'Top findings' : 'Measured findings'}
      tools={
        short ? (
          <button className="link" onClick={() => go('Findings')}>
            View all <ArrowRight />
          </button>
        ) : (
          <select value={filter} aria-label="Severity" onChange={(e) => set(e.target.value)}>
            {['all', 'high', 'medium', 'low'].map((s) => (
              <option key={s} value={s}>
                {s === 'all' ? 'All severities' : s}
              </option>
            ))}
          </select>
        )
      }
    >
      {rows.slice(0, short ? 3 : undefined).map((f, i) => (
        <details className="finding" key={i + f.code + f.selector}>
          <summary>
            <i className={'level ' + f.severity} />
            <div>
              <div>
                {f.code === 'axe-label-content-name-mismatch'
                  ? f.selector === '#watchRoblox'
                    ? 'Trailer button label mismatch'
                    : f.selector === '#scenePlay'
                      ? 'Scene control label mismatch'
                      : 'Visible and accessible labels differ'
                  : f.title}
              </div>
              <small>
                {f.selector || f.code} · {f.devices.join(', ')}
              </small>
            </div>
            <ChevronDown />
          </summary>
          <div className="explainIssue stack">
            <div className="flex">
              <span className="tag">{f.severity} impact</span>
              <code>{f.code}</code>
            </div>
            <p>{f.detail}</p>
            {f.code === 'axe-label-content-name-mismatch' && (
              <p>
                Start the accessible name with the words printed on the control so speech input can identify
                it.
              </p>
            )}
            <div>
              <h4>Recommendation</h4>
              <p>{f.recommendation}</p>
            </div>
            {run?.status === 'completed' && run.hash && canReplay(run.project, f) && (
              <button className="primary" onClick={() => modal('prove-browser-' + data.indexOf(f))}>
                Fix and verify <ArrowRight />
              </button>
            )}
            {!active(run) && (
              <button onClick={() => modal('fix-browser-' + data.indexOf(f))}>
                {run?.project.target.startsWith('https:')
                  ? 'Investigate with Laser Blue'
                  : 'Work on this finding'}{' '}
                <ArrowRight />
              </button>
            )}
          </div>
        </details>
      ))}
      {!rows.length && (
        <Empty title={run!.baseline.length ? 'No matching findings' : 'Waiting for browser evidence'} />
      )}
    </Panel>
  )
}
function Preview({ live = false }: { live?: boolean }) {
  const { run, go, device, setDevice } = useLab()
  const samples = [...run!.baseline, ...run!.proposals.flatMap((p) => p.samples)]
  const s = live ? (run!.preview ?? samples.at(-1)) : run!.baseline.find((s) => s.device === device)
  return (
    <Panel
      title={live ? 'Latest capture' : 'Browser evidence'}
      tools={live ? <span className="mono muted">{s?.device}</span> : <Devices />}
    >
      {s ? (
        <>
          <button
            className="capture"
            onClick={() => {
              if (s === run!.preview) {
                window.open(img(run!, s), '_blank', 'noopener')
                return
              }
              setDevice(s.device)
              go('Visual tests')
            }}
          >
            <img src={img(run!, s)} alt={'Captured ' + s.device + ' viewport'} />
            {live && active(run) && !!run?.preview && <span className="laser" />}
          </button>
          <div className="panelFoot spread">
            <code>
              {s.width} × {s.height} px
            </code>
            <button
              className="link"
              onClick={() => {
                if (s === run!.preview) {
                  window.open(img(run!, s), '_blank', 'noopener')
                  return
                }
                setDevice(s.device)
                go('Visual tests')
              }}
            >
              <Maximize2 />
              Inspect
            </button>
          </div>
        </>
      ) : (
        <Empty title={active(run) ? 'Capturing browser evidence…' : 'No screenshot recorded'} />
      )}
    </Panel>
  )
}
function Evidence({ samples }: { samples: Sample[] }) {
  const { run } = useLab()
  const [k, set] = useState(0)
  const s = samples[k] ?? samples[0]
  if (!s) return null
  return (
    <Panel
      title="Evidence log"
      tools={
        <select aria-label="Evidence sample" value={k} onChange={(e) => set(+e.target.value)}>
          {samples.map((v, i) => (
            <option key={v.trace} value={i}>
              {v.screenshot.replace('.png', '')}
            </option>
          ))}
        </select>
      }
    >
      <div className="pad stack">
        <div className="spread">
          <span className="muted">
            {s.checks.filter((c) => c.passed).length} of {s.checks.length} checks passed
          </span>
          <a className="btn" href={base(run!) + '/evidence/' + s.trace}>
            <Download />
            Trace
          </a>
        </div>
        <details className="fold" open>
          <summary>
            Browser checks <ChevronDown />
          </summary>
          {s.checks.map((c, i) => (
            <div className="row" key={i}>
              <div>
                {c.name}
                {!c.passed &&
                  c.name === 'Automated accessibility rules' &&
                  accessibilityNotes([s]).map((note, index) => (
                    <p key={index} className="muted">
                      {note}
                    </p>
                  ))}
              </div>
              <Status status={c.passed ? 'completed' : 'failed'} />
            </div>
          ))}
        </details>
        {!!s.replay.length && (
          <details className="fold">
            <summary>
              Game input replay <ChevronDown />
            </summary>
            <pre>{s.replay.join('\n')}</pre>
          </details>
        )}
        <details className="fold">
          <summary>
            Console errors · {s.console.length} <ChevronDown />
          </summary>
          <pre>{s.console.join('\n') || 'No errors captured.'}</pre>
        </details>
        <details className="fold">
          <summary>
            Network requests · {s.network.length} <ChevronDown />
          </summary>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Path</th>
                  <th>Type</th>
                  <th>Bytes</th>
                </tr>
              </thead>
              <tbody>
                {s.network.map((n, i) => (
                  <tr key={i}>
                    <td>{n.status || 'Failed'}</td>
                    <td>{n.path}</td>
                    <td>{n.type}</td>
                    <td>{n.bytes.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </Panel>
  )
}
export function Overview() {
  const { run, device, go } = useLab()
  if (run?.project.kind === 'repository') return <RepoOverview r={run} />
  const r = run!,
    a = r.baseline,
    f = issues(a),
    checks = a.flatMap((s) => s.checks),
    passed = checks.filter((c) => c.passed).length
  const capture = a.filter((s) => s.device === device),
    load = stats(capture, 'loadMs')
  const verified = r.proposals.filter((p) => p.verdict?.verified).length
  const tiles = [
    [
      ScanSearch,
      'Findings',
      f.length,
      f.filter((i) => i.severity === 'high').length + ' high impact',
      'Findings',
      'amber',
    ],
    [
      CircleCheck,
      'Checks passed',
      passed + ' / ' + checks.length,
      quantity(a.length, 'browser sample'),
      'Live lab',
      'green',
    ],
    [
      Timer,
      'Median load',
      load.n ? Math.round(load.median!) + ' ms' : '—',
      device + ' · ' + quantity(load.n, 'sample'),
      'Performance',
      'blue',
    ],
    [ShieldCheck, 'Verified changes', verified, r.proposals.length + ' proposed', 'Experiments', 'cyan'],
  ] as const
  return (
    <div className="stack">
      <div className="metrics">
        {tiles.map(([Icon, title, num, note, page, color]) => (
          <button key={title} onClick={() => go(page)}>
            <span>
              <Icon className={color} />
              {title}
            </span>
            <strong>{a.length ? num : '—'}</strong>
            <small>{note}</small>
          </button>
        ))}
      </div>
      {active(r) && (
        <button className="notice" onClick={() => go('Live lab')}>
          <Radio />
          {r.events.at(-1)?.message || 'Queued'}
          <ChevronRight />
        </button>
      )}
      <div className="split">
        <Preview />
        <div className="stack">
          <FindingsList short />
          <Panel
            title="Verification"
            tools={
              <button className="link" onClick={() => go('Experiments')}>
                Review <ArrowRight />
              </button>
            }
          >
            {r.proposals.length ? (
              r.proposals.map((p, i) => (
                <div key={i} className="pad stack">
                  <Status
                    status={
                      p.verdict?.verified
                        ? 'verified'
                        : p.error
                          ? 'failed'
                          : p.verdict
                            ? 'unverified'
                            : r.status
                    }
                  />
                  <h3>{p.title}</h3>
                  <p>
                    {p.verdict?.verified
                      ? p.reason
                      : p.verdict?.regressions.join(' · ') || p.error || p.reason}
                  </p>
                </div>
              ))
            ) : (
              <p className="pad">No eligible change recorded for this audit.</p>
            )}
          </Panel>
        </div>
      </div>
      <div className="spread wrapLine">
        <p>
          {r.results.length
            ? charges(r.results).cost.toFixed(6) + ' USD estimated model usage'
            : 'Browser evidence and local rules only'}
        </p>
        <button onClick={() => go('Reports')}>
          <FileText />
          View report
          <ChevronRight />
        </button>
      </div>
    </div>
  )
}
export function Live() {
  const { run, state, select } = useLab(),
    r = run!
  const log = useRef<HTMLDivElement>(null)
  const [follow, setFollow] = useState(true)
  useEffect(() => {
    if (follow && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [r.events.length, follow])
  const total = charges(r.results),
    queue = state.history.filter((h) => active(h) && h.id !== r.id)
  return (
    <div className="stack">
      {queue.map((s) => (
        <button className="row" key={s.id} onClick={() => select(s.project.id, s.id, 'Live lab')}>
          {s.project.name} · {uid(s.id)}
          <Status status={s.status} />
        </button>
      ))}
      {!!r.plan.models.length && <LiveModel run={r} />}
      {r.proof && <ProofPanel run={r} />}
      <div className="split">
        {r.project.kind === 'repository' && !r.plan.browserChecks ? (
          <RepoCheckPanel r={r} />
        ) : (
          <Preview live />
        )}
        <Panel
          title="Activity"
          tools={
            <div className="flex wrapLine">
              <span className="mono muted">
                {money(total.cost)} · {money(total.reserved)} held
              </span>
              <button className="link" aria-pressed={follow} onClick={() => setFollow(!follow)}>
                {follow ? 'Pause scroll' : 'Show latest'}
              </button>
            </div>
          }
        >
          <div
            className="log"
            ref={log}
            role="log"
            onWheel={(e) => {
              if (e.deltaY < 0) setFollow(false)
            }}
            onTouchMove={() => setFollow(false)}
          >
            {r.events.map((ev, i) => (
              <div key={i}>
                <time>{clock(ev.time)}</time>
                <span>{ev.message}</span>
              </div>
            ))}
            {!r.events.length && <p>Waiting for the worker.</p>}
          </div>
        </Panel>
      </div>
      {r.project.kind === 'repository' && r.plan.browserChecks && <RepoCheckPanel r={r} />}
      {r.project.kind === 'repository' && !active(r) && <RepoOverview r={r} compact />}
      {!!r.baseline.length && (
        <Evidence samples={[...r.baseline, ...r.proposals.flatMap((p) => p.samples)]} />
      )}
    </div>
  )
}
export function Findings() {
  const { run, go, select, error } = useLab(),
    r = run!
  const [checking, setChecking] = useState(false)
  async function verify(model: string) {
    if (checking) return
    setChecking(true)
    try {
      const { id } = await api(base(r) + '/verify', { model })
      select(r.project.id, id, 'Live lab')
    } catch (e) {
      error((e as Error).message)
      setChecking(false)
    }
  }
  return (
    <div className="stack">
      {r.end && (
        <div>
          <button onClick={() => go('Discuss audit')}>Discuss findings in chat</button>
        </div>
      )}
      {r.project.kind === 'repository' && <RepoFindings r={r} />}
      {r.proof && <ProofPanel run={r} />}
      {r.project.kind !== 'repository' || r.baseline.length > 0 ? <FindingsList /> : null}
      {!r.results.length && (
        <Panel title="Model analysis">
          <div className="pad stack">
            <p>
              {active(r) && r.plan.models.length
                ? 'Waiting for local evidence before model review.'
                : 'No model output saved for this audit.'}
            </p>
            <div>
              <button onClick={() => go('Settings')}>Model settings</button>
            </div>
          </div>
        </Panel>
      )}
      {r.results.map((m) => (
        <Panel key={m.model} title={m.model} tools={<span className="tag">AI hypotheses</span>}>
          <div className="pad stack">
            {m.error && <p className="amber">{m.error}</p>}
            {!m.analysis && !m.error && (
              <p>
                {active(r)
                  ? 'Review in progress. Completed sections appear here as they arrive.'
                  : 'No final answer saved.'}
              </p>
            )}
            <p>{m.analysis?.summary}</p>
            {m.reviews?.map((s) => (
              <details key={s.title}>
                <summary>
                  {s.title} <ChevronDown />
                </summary>
                <div className="stack">
                  <p>{s.analysis.summary}</p>
                  {s.analysis.hypotheses.map((h, i) => (
                    <div key={i}>
                      <h3>
                        {h.title} · {h.impact} impact
                      </h3>
                      <p>{h.cause}</p>
                      <p>{h.recommendation}</p>
                    </div>
                  ))}
                  {s.analysis.tests.map((test, i) => (
                    <p key={i}>Suggested check · {test}</p>
                  ))}
                </div>
              </details>
            ))}
            {m.patchNote && <p>{m.patchNote}</p>}
            {!r.plan.optimize && !!m.repoEdits?.length && (
              <details>
                <summary>
                  Review proposed edits · {m.repoEdits.length}
                  <ChevronDown />
                </summary>
                <div className="stack">
                  {m.repoEdits.map((edit, i) => (
                    <div key={i} className="patch">
                      <h3>{edit.title}</h3>
                      <code>{edit.file}</code>
                      <pre className="red">− {edit.before}</pre>
                      <pre className="green">+ {edit.after}</pre>
                      <p>
                        {edit.benefit} Review risk · {edit.risk}
                      </p>
                    </div>
                  ))}
                  <p>
                    Repeat source checks on an isolated copy, including previously selected commands. No new
                    model call.
                  </p>
                  <button disabled={checking || r.status !== 'completed'} onClick={() => verify(m.model)}>
                    Verify proposed edits
                  </button>
                </div>
              </details>
            )}
            {m.analysis?.hypotheses.map((h, i) => (
              <div key={i}>
                <h3>
                  {h.title} · {h.impact} impact
                </h3>
                <p>{h.cause}</p>
                <p>{h.recommendation}</p>
              </div>
            ))}
            {m.analysis?.tests.length ? (
              <div>
                <h3>Suggested tests</h3>
                {m.analysis.tests.map((t, i) => (
                  <p key={i}>{t}</p>
                ))}
              </div>
            ) : null}
          </div>
        </Panel>
      ))}
      {!!r.baseline.length && <Evidence samples={r.baseline} />}
    </div>
  )
}
export function Experiments() {
  const { run, go, refresh, error, pick } = useLab(),
    r = run!
  async function review(index: number, decision: string) {
    try {
      await api(base(r) + '/review', { index, decision })
      refresh()
    } catch (e) {
      error((e as Error).message)
    }
  }
  return (
    <div className="stack">
      <p>
        Each change runs against a fresh copy of the same build. Acceptance unlocks a patch download. Original
        files stay untouched.
      </p>
      {!r.proposals.length && (
        <Empty title="No proposed changes">
          <p>Use a local project and enable isolated tests to check eligible changes.</p>
        </Empty>
      )}
      {r.proposals.map((p, i) => (
        <Panel
          key={i}
          title={p.attempt ? 'Attempt ' + p.attempt + ' · ' + p.author : p.author}
          tools={
            <Status
              status={
                p.verdict?.verified ? 'verified' : p.error ? 'failed' : p.verdict ? 'unverified' : r.status
              }
            />
          }
        >
          <div className="pad stack">
            <h2>{p.title}</h2>
            <p>{p.reason}</p>
            {p.repoDiffs ? (
              p.repoDiffs.map((d) => (
                <div className="patch" key={d.file}>
                  <code>{d.file}</code>
                  <pre>{d.diff}</pre>
                </div>
              ))
            ) : (
              <div className="patch">
                <code>{p.file}</code>
                <pre className="red">− {p.before}</pre>
                <pre className="green">+ {p.after}</pre>
              </div>
            )}
            <p>Review risk · {p.risk}</p>
            {p.error && <p className="red">{p.error}</p>}
            {p.verdict && (
              <>
                <h3>Matched results</h3>
                {p.repoTrial && (
                  <>
                    <p>
                      {r.repository
                        ? quantity(r.repository.findings.length, 'source finding') + ' before · '
                        : ''}
                      {quantity(p.repoTrial.findings.length, 'source finding')} after
                    </p>
                    <CheckList scan={p.repoTrial} />
                  </>
                )}
                {(!p.repoTrial || p.samples.length > 0) && (
                  <div className="scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Viewport</th>
                          <th>Samples per build</th>
                          <th>Baseline findings</th>
                          <th>After</th>
                          <th>Changed pixels</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.plan.devices.map((d) => (
                          <tr key={d}>
                            <td>{d}</td>
                            <td>{r.plan.repeats}</td>
                            <td>{issues(r.baseline.filter((s) => s.device === d)).length}</td>
                            <td>{issues(p.samples.filter((s) => s.device === d)).length}</td>
                            <td>{p.verdict!.pixels[d]?.toFixed(3)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {p.verdict.improvements.map((s, k) => (
                  <p key={k} className="green">
                    {s}
                  </p>
                ))}
                {p.verdict.regressions.map((s, k) => (
                  <p key={k} className="amber">
                    {s}
                  </p>
                ))}
                {accessibilityNotes(p.samples).map((note, k) => (
                  <p className="amber" key={k}>
                    Accessibility after this edit · {note}
                  </p>
                ))}
                {p.timingNotes?.map((note) => (
                  <p key={note}>{note}</p>
                ))}
                {timingNotes(r.baseline, p.samples).map((note) => (
                  <p className="amber" key={note}>
                    {note}
                  </p>
                ))}
                {!p.verdict.improvements.length && <p>No reproducible improvement measured.</p>}
                {(!p.repoTrial || p.samples.length > 0) && (
                  <div className="flex wrapLine">
                    <button
                      onClick={() => {
                        pick(String(i))
                        go('Performance')
                      }}
                    >
                      Performance <ArrowUpRight />
                    </button>
                    <button
                      onClick={() => {
                        pick(String(i))
                        go('Visual tests')
                      }}
                    >
                      Visual tests <ArrowUpRight />
                    </button>
                  </div>
                )}
              </>
            )}
            <hr />
            <div className="spread wrapLine">
              <Status status={p.decision} />
              <div className="flex wrapLine">
                {p.decision !== 'rejected' && (
                  <button disabled={active(r)} onClick={() => review(i, 'rejected')}>
                    Reject
                  </button>
                )}
                {p.decision === 'accepted' ? (
                  <a className="btn primary" href={base(r) + '/patch/' + i}>
                    <Download />
                    Download patch
                  </a>
                ) : (
                  <button
                    className="primary"
                    disabled={!p.verdict?.verified || active(r) || (r.plan.prove && r.status !== 'completed')}
                    onClick={() => review(i, 'accepted')}
                  >
                    <Check />
                    Accept change
                  </button>
                )}
              </div>
            </div>
          </div>
        </Panel>
      ))}
    </div>
  )
}
export function Benchmarks() {
  const { run, state, select, go } = useLab(),
    r = run!
  const comparisons = state.history.filter((h) => h.plan.models.length > 1)
  return (
    <div className="stack">
      <Panel title="Model comparison">
        <div className="pad stack">
          <p>
            Each selected model gets the same baseline evidence, task, reasoning setting and optional source.
            A validated response counts as completion. A verified fix requires a measured improvement on the
            same checks without a detected regression.
          </p>
          {!r.results.length ? (
            <Empty title="No model trials in this run">
              <p>Choose Compare models to benchmark Laser Blue against other Fortytwo models.</p>
              <button onClick={() => go('Settings')}>Check spending limits</button>
            </Empty>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {[
                      'Model',
                      'Response',
                      'Correctness',
                      'Calls',
                      'Input / cached / output',
                      'Time',
                      'Cost',
                      'Regressions',
                      'Improvements',
                    ].map((s) => (
                      <th key={s}>{s}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.results.map((m) => {
                    const v = r.proposals.find((p) => p.author === m.model)?.verdict,
                      u = m.usage
                    return (
                      <tr key={m.model}>
                        <td>{m.model}</td>
                        <td>{m.analysis ? 'Complete' : m.error ? 'Failed' : 'Pending'}</td>
                        <td>{v ? (v.verified ? 'Verified' : 'Unverified') : 'Unscored'}</td>
                        <td>{u.calls}</td>
                        <td>
                          {u.input} / {u.cached} / {u.output}
                        </td>
                        <td>{(m.elapsedMs / 1000).toFixed(1)} s</td>
                        <td>{money(u.costUsd)}</td>
                        <td>{v ? (v.regressions.length ? '1 / 1' : '0 / 1') : '—'}</td>
                        <td>{v?.improvements.length ?? '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {r.results
            .filter((m) => m.error)
            .map((m) => (
              <p key={m.model} className="amber">
                {m.model} · {m.error}
              </p>
            ))}
        </div>
      </Panel>
      <Panel title="Comparison history">
        <div className="pad stack">
          {comparisons.map((h) => (
            <button key={h.id} className="row" onClick={() => select(h.project.id, h.id, 'Benchmarks')}>
              {h.project.name} · {date(h.start)}
              <span>{h.plan.models.length} models</span>
              <Status status={h.status} />
            </button>
          ))}
          {!comparisons.length && <p>Multi-model runs will appear here.</p>}
        </div>
      </Panel>
    </div>
  )
}
export function Reports() {
  const { run, error } = useLab(),
    r = run!
  const [url, set] = useState(''),
    [info, show] = useState('')
  async function share(revoke: boolean) {
    try {
      const res = await api(base(r) + '/share', { revoke })
      set(res.path ? location.origin + res.path : '')
      show(revoke ? 'Summary links revoked.' : 'Link ready for this computer.')
    } catch (e) {
      error((e as Error).message)
    }
  }
  return (
    <div className="stack">
      <Panel title="Audit report" tools={<span className="mono muted">{uid(r.id)}</span>}>
        <div className="pad stack">
          <h2>{r.project.name}</h2>
          <p>
            {date(r.start)} · {auditSummary(r)}
          </p>
          <p>
            Full reports include private screenshots and findings. Open the report to print or save it as a
            PDF.
          </p>
          <div className="flex wrapLine">
            <a className="btn primary" href={base(r) + '/report'} target="_blank" rel="noreferrer">
              Open report <ExternalLink />
            </a>
            <a className="btn" href={base(r) + '/report?download=1'}>
              <Download />
              Download HTML
            </a>
          </div>
        </div>
      </Panel>
      <Panel title="Private summary">
        <div className="pad stack">
          <p>
            Anyone with the link on this computer can view the project name and aggregate results for 24 hours
            while LaserLab runs. Creating a link replaces any previous one. Screenshots, source and free text
            are excluded.
          </p>
          <div className="flex wrapLine">
            <button onClick={() => share(false)}>
              <Link2 />
              Create local link
            </button>
            <button onClick={() => share(true)}>
              <Unlink />
              Revoke link
            </button>
          </div>
          {url && (
            <div className="flex">
              <input aria-label="Private link" value={url} readOnly onFocus={(e) => e.target.select()} />
              <button
                aria-label="Copy link"
                onClick={() =>
                  navigator.clipboard
                    .writeText(url)
                    .then(() => show('Copied.'))
                    .catch(() => show('Select the link to copy it manually.'))
                }
              >
                <Copy />
              </button>
            </div>
          )}
          {info && <p>{info}</p>}
        </div>
      </Panel>
    </div>
  )
}
