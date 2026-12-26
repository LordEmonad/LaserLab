import { useEffect, useState, useRef } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  CodeXml,
  Download,
  Gamepad2,
  Globe2,
  Orbit,
  Play,
  RefreshCw,
  Search,
  Server,
  Square,
  SwatchBook,
  Monitor,
  FileCode2,
  LoaderCircle,
  Activity,
  CheckCheck,
  Timer,
  ChevronRight,
} from 'lucide-react'
import { api, date, money, Status, useLab, workspaceFunds } from './context'
import { active, availableBudget } from '../shared'
import {
  inProgress,
  type BatchIndex,
  type BatchOptions,
  type BatchView,
  type TargetResult,
} from '../portfolio'
import './portfolio.css'

const icon = (group: string) =>
  group === 'Games'
    ? Gamepad2
    : group === 'Services'
      ? Server
      : group === 'Creative tools'
        ? SwatchBook
        : Globe2
const num = (n: number) => n.toLocaleString('en-US')
const clock = (ms: number) => {
  const s = Math.floor(Math.max(0, ms) / 1000)
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
const suggested: BatchOptions = {
  keys: [],
  effort: 'xhigh',
  parallel: 'auto',
  model: true,
  comprehensive: false,
  optimize: true,
}

function Orbital() {
  return (
    <svg className="ecArt" viewBox="0 0 540 240" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id="orb">
          <stop stopColor="#d9ffff" />
          <stop offset=".06" stopColor="#6bdfff" />
          <stop offset=".22" stopColor="#218bff" stopOpacity=".65" />
          <stop offset="1" stopColor="#1066ff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="beamline">
          <stop stopColor="#029bff" stopOpacity="0" />
          <stop offset=".7" stopColor="#8deaff" />
          <stop offset="1" stopColor="#257dff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <ellipse cx="327" cy="116" rx="188" ry="129" fill="url(#orb)" opacity=".55" />
      {Array.from({ length: 17 }, (_, i) => (
        <ellipse
          key={i}
          cx="327"
          cy="116"
          rx={154 - i * 2}
          ry={36 + i * 2.1}
          transform={'rotate(' + (-42 + 5 * i) + ' 327 116)'}
          stroke={i % 4 ? '#4baafe' : '#77dcff'}
          strokeOpacity={i % 4 ? 0.23 : 0.59}
          strokeWidth={i % 4 ? 0.8 : 1.3}
        />
      ))}
      <path d="M0 116H540" stroke="url(#beamline)" strokeWidth="2" />
      <ellipse cx="327" cy="116" rx="210" ry="9" fill="url(#orb)" />
      {[
        [327, 116, 42],
        [212, 153, 19],
        [245, 56, 18],
        [465, 130, 22],
        [407, 45, 20],
        [362, 188, 16],
        [279, 207, 15],
        [195, 88, 12],
        [426, 169, 8],
        [310, 30, 7],
        [156, 116, 7],
        [500, 116, 13],
      ].map(([x, y, r]) => (
        <g key={x}>
          <circle cx={x} cy={y} r={r} fill="url(#orb)" />
          <circle cx={x} cy={y} r={r / 9} fill="#edffff" />
        </g>
      ))}
    </svg>
  )
}
function Counts({ items }: { items: [string, number | string][] }) {
  return (
    <div className="ecCounts">
      {items.map(([name, n]) => (
        <div key={name}>
          <strong>{typeof n === 'string' ? n : num(n)}</strong>
          <small>{name}</small>
        </div>
      ))}
    </div>
  )
}
function PlanPanel({
  catalog,
  onStart,
  posting,
  defaults,
}: {
  catalog: BatchIndex
  onStart: (o: BatchOptions) => void
  posting: boolean
  defaults?: BatchOptions
}) {
  const { state, go } = useLab()
  const all = catalog.targets.filter((row) => !row.unavailable).map((row) => row.key)
  const [opt, setOpt] = useState<BatchOptions>(() =>
    defaults
      ? { ...suggested, ...defaults, keys: defaults.keys.filter((k) => all.includes(k)) }
      : { ...suggested, keys: all },
  )
  const [group, choose] = useState('All'),
    [q, search] = useState('')
  const change = (x: Partial<BatchOptions>) => setOpt((prev) => ({ ...prev, ...x }))
  const targets = catalog.targets.filter((p) => opt.keys.includes(p.key))
  const builds = targets.filter((p) => p.browser).length
  const visible = catalog.targets.filter(
    (t) => (group === 'All' || t.group === group) && t.name.toLowerCase().includes(q.trim().toLowerCase()),
  )
  const visibleKeys = visible.filter((t) => !t.unavailable).map((t) => t.key)
  const checked = visibleKeys.length > 0 && visibleKeys.every((k) => opt.keys.includes(k))
  const busy = state.history.some(active) || !!catalog.current
  const left = availableBudget(state.settings, state.spent, state.reserved)
  const noModel = opt.model && (!state.ready || left <= 0)
  const start = () => {
    if (!posting && targets.length && !busy && !noModel) onStart(opt)
  }
  return (
    <>
      <section className="ecHero">
        <Orbital />
        <div className="ecIntro">
          <div className="ecKicker">
            <Orbit />
            EMONAD FOUNDATION
          </div>
          <h1>Ecosystem audit</h1>
          <p>Trace recurring issues across releases. Test eligible fixes in isolated copies.</p>
        </div>
        <Counts
          items={[
            ['Selected targets', targets.length],
            ['Source scans', targets.filter((p) => p.source).length],
            ['Browser builds', builds],
            ['Screen checks', builds * 3],
          ]}
        />
      </section>
      <div className="ecLayout">
        <section className="panel ecTargets">
          <div className="ecTools">
            <h2>Release inventory</h2>
            <label className="ecSearch">
              <Search />
              <input
                type="search"
                aria-label="Find targets"
                placeholder="Find a target"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
            </label>
          </div>
          <div className="ecChips">
            {['All', ...new Set(catalog.targets.map((t) => t.group))].map((g) => (
              <button key={g} aria-pressed={g === group} onClick={() => choose(g)}>
                {g}
                <span>{catalog.targets.filter((t) => t.group === g || g === 'All').length}</span>
              </button>
            ))}
          </div>
          <div className="ecCols">
            <label>
              <input
                type="checkbox"
                aria-label="Select visible targets"
                disabled={!visibleKeys.length}
                checked={checked}
                onChange={() =>
                  change({
                    keys: checked
                      ? opt.keys.filter((k) => !visibleKeys.includes(k))
                      : [...new Set([...opt.keys, ...visibleKeys])],
                  })
                }
              />
              {checked ? 'Deselect shown' : 'Select shown'}
            </label>
            <span>Coverage</span>
          </div>
          {!visible.length && <p className="pad">No matching targets.</p>}
          {visible.map((t) => {
            const Icon = icon(t.group)
            return (
              <div key={t.key} className="ecPick">
                <input
                  aria-label={'Include ' + t.name}
                  disabled={!!t.unavailable}
                  type="checkbox"
                  checked={opt.keys.includes(t.key)}
                  onChange={(e) =>
                    change({
                      keys: e.target.checked ? [...opt.keys, t.key] : opt.keys.filter((k) => k !== t.key),
                    })
                  }
                />
                <details>
                  <summary>
                    <span className="ecIcon">
                      <Icon />
                    </span>
                    <strong>{t.name}</strong>
                    <span className="ecTags">
                      {t.unavailable ? (
                        <span className="amber">Unavailable</span>
                      ) : (
                        <>
                          {t.source && (
                            <span>
                              <CodeXml />
                              Source
                            </span>
                          )}
                          {t.browser && (
                            <span>
                              <Monitor />
                              Browser
                            </span>
                          )}
                        </>
                      )}
                    </span>
                    <ChevronDown />
                  </summary>
                  <p>{t.unavailable || t.coverage}</p>
                </details>
              </div>
            )
          })}
        </section>
        <section className="panel ecLaunch">
          <div className="ecEngine">
            <img src="/mark.svg" alt="" />
            <div>
              <h2>{opt.model ? 'Laser Blue' : 'Local checks'}</h2>
              <small>{opt.model ? 'Fortytwo · ' + opt.effort + ' reasoning' : 'No model requests'}</small>
            </div>
            <span className={'ecReady ' + (noModel ? 'amber' : 'green')}>
              <i />
              {noModel ? 'Check setup' : 'Ready'}
            </span>
          </div>
          {opt.model && (
            <small className="ecPrivacy">
              Sends goals, diagnostics, filtered code or HTML excerpts and project summaries to Fortytwo.
              Screenshots stay local.
            </small>
          )}
          {opt.model && (
            <label className="ecParallel">
              <span>
                <Activity /> Review capacity
              </span>
              <select
                aria-label="Review capacity"
                value={opt.parallel ?? 'auto'}
                onChange={(e) => change({ parallel: e.target.value as BatchOptions['parallel'] })}
              >
                <option value="auto">Auto · maximum</option>
                <option value="serial">One at a time</option>
              </select>
              <small>
                {opt.parallel === 'serial'
                  ? 'Complete each project before starting the next.'
                  : 'Reviews scale with available capacity. Browser tests run one at a time.'}
              </small>
            </label>
          )}
          {noModel && <button onClick={() => go('Settings')}>Check key and budget</button>}
          {busy && <small className="amber">An audit is active. Wait until it finishes.</small>}
          <button
            className="primary ecGo"
            disabled={posting || busy || noModel || !targets.length}
            onClick={start}
          >
            {posting ? <LoaderCircle className="ecSpin" /> : <Play fill="currentColor" />}
            {posting ? 'Starting…' : 'Start ecosystem audit'}
          </button>
          <small className="ecBudget">
            {opt.model
              ? workspaceFunds(state) +
                (state.settings.perRun === null
                  ? ''
                  : ' · ' + money(state.settings.perRun) + ' per child audit')
              : 'Local only · $0 model spend'}
          </small>
          <div className="ecSteps">
            <div>
              <FileCode2 />
              <div>
                <strong>Inspect the code</strong>
                <small>Map selected sources and run supported tests in memory.</small>
              </div>
            </div>
            <div>
              <Monitor />
              <div>
                <strong>Replay the builds</strong>
                <small>Check desktop, tablet and mobile in isolated Edge sessions.</small>
              </div>
            </div>
            <div>
              <CheckCheck />
              <div>
                <strong>{opt.model ? 'Prioritize fixes across projects' : 'Compare local findings'}</strong>
                <small>{opt.optimize ? 'Test eligible changes on copies. ' : ''}You decide what ships.</small>
              </div>
            </div>
          </div>
          <details className="ecOptions">
            <summary>
              Checks and access
              <ChevronDown />
            </summary>
            <label>
              <input
                type="checkbox"
                checked={opt.model}
                onChange={(e) => change({ model: e.target.checked })}
              />
              Analyze with Laser Blue
            </label>
            {opt.model && (
              <>
                <label>
                  Reasoning effort
                  <select
                    value={opt.effort}
                    onChange={(e) => change({ effort: e.target.value as BatchOptions['effort'] })}
                  >
                    {['high', 'xhigh', 'max'].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={opt.comprehensive}
                    onChange={(e) => change({ comprehensive: e.target.checked })}
                  />
                  Multiple review passes per repository
                </label>
              </>
            )}
            <label>
              <input
                type="checkbox"
                checked={opt.optimize}
                onChange={(e) => change({ optimize: e.target.checked })}
              />
              Test eligible changes in isolation
            </label>
            <small>
              Also compares links in the local Foundation, hub and Arcade catalogs. Services get code checks
              only. No live accounts, multiplayer sessions or production changes.
            </small>
          </details>
        </section>
      </div>
    </>
  )
}
function RunPanel({
  b,
  cancel,
  posting,
  reset,
}: {
  b: BatchView
  cancel: () => void
  posting: boolean
  reset: (options: BatchOptions) => void
}) {
  const { select } = useLab()
  const running = inProgress(b.status)
  const [now, time] = useState(Date.now),
    [find, filter] = useState('')
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => time(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  const rows = b.projects
  const sum = (get: (p: TargetResult) => number) => rows.reduce((n, r) => n + get(r), 0)
  const todo = rows.filter((p) => !['completed', 'unavailable'].includes(p.status))
  const done = rows.filter((p) => !['preparing', 'pending', 'running', 'queued'].includes(p.status)).length
  const [chosen, choose] = useState('')
  const capacity = b.capacity
  const pool = b.workers ?? []
  const current = pool.find((w) => w.runId === chosen) ?? b.current
  const photo = current?.preview
  const ordered = [...rows].sort(
    (a, c) => Number(activeRow(c)) - Number(activeRow(a)) || c.high - a.high || c.findings - a.findings,
  )
  const tests = sum((p) => p.checks)
  const elapsed = clock((b.end ?? now) - b.start)
  const recommendation = b.synthesis
  const readout = current?.request
  return (
    <>
      <section className="panel ecLive">
        <div className="spread wrapLine">
          <div className="ecKicker">
            <Orbit />
            ECOSYSTEM AUDIT
            <Status status={b.status} />
          </div>
          <div className="flex">
            <Timer />
            {elapsed}
          </div>
        </div>
        <div className="spread ecHeading wrapLine">
          <h1>{running ? (current?.name ?? 'Preparing audit…') : 'Demo ecosystem'}</h1>
          <div className="flex wrapLine">
            {running ? (
              <button className="stopAudit" disabled={posting || b.status === 'cancelling'} onClick={cancel}>
                <Square />
                {b.status === 'cancelling' ? 'Cancelling…' : 'Cancel ecosystem audit'}
              </button>
            ) : (
              <>
                <button onClick={() => reset(b.options)}>
                  <RefreshCw />
                  New audit
                </button>
                <a className="btn primary" href={'/api/portfolio/' + b.id + '/report'} download>
                  <Download />
                  Download report
                </a>
              </>
            )}
          </div>
        </div>
        <div className="spread ecUnits">
          <span>
            {done} of {rows.length} targets processed
          </span>
          <span>{b.options.model ? 'Laser Blue · ' + b.options.effort : 'Local only'}</span>
        </div>
        <progress max={rows.length} value={done} />
        {capacity && b.options.parallel === 'auto' && (
          <div className="ecRate">
            <strong>
              <Activity /> Auto · maximum
            </strong>
            {running && (
              <span>
                <b>{capacity.active}</b> in flight
              </span>
            )}
            {running && (
              <span>
                <b>{capacity.limit}</b> current limit
              </span>
            )}
            <span>
              <b>{capacity.peak}</b> peak concurrent requests
            </span>
            <span>
              <b>{capacity.throttles}</b> backoffs
            </span>
            {running && capacity.resumeAt && capacity.resumeAt > now && (
              <span className="amber">Next request in {Math.ceil((capacity.resumeAt - now) / 1000)}s</span>
            )}
          </div>
        )}
        {pool.length > 1 && (
          <div className="ecWorkers" aria-label="Active projects">
            {pool.map((worker) => {
              const q = worker.request
              const detail = q && !q.end ? q.phase + ' · ' + q.status : worker.message
              return (
                <button
                  key={worker.runId}
                  aria-pressed={current?.runId === worker.runId}
                  onClick={() => choose(worker.runId)}
                  title={worker.name + ' · ' + detail}
                >
                  <strong>{worker.name}</strong>
                  <small>{detail}</small>
                </button>
              )
            })}
          </div>
        )}
        <Counts
          items={[
            ['Files mapped', sum((p) => p.files)],
            ['Lines mapped', sum((p) => p.lines)],
            ['Findings', sum((p) => p.findings)],
            ['Verified changes', sum((p) => p.verified)],
            ['Tokens', b.tokens],
            ['Model cost', money(b.cost)],
          ]}
        />
        {b.reserved > 0 && <small>{money(b.reserved)} reserved pending provider usage.</small>}
        {b.error && <p className="amber">{b.error}</p>}
        {b.synthesisError && <p className="amber">{b.synthesisError}</p>}
        {!running && todo.length > 0 && (
          <div className="spread wrapLine">
            <p>{todo.length} targets need another pass.</p>
            <button onClick={() => reset({ ...b.options, keys: todo.map((t) => t.key) })}>
              Prepare remaining targets
            </button>
          </div>
        )}
      </section>
      {current && (
        <section className="panel ecActivity">
          <div>
            <h2>
              <Activity />
              Live activity
            </h2>
            {current.events.slice(-4).map((entry, i) => (
              <div key={i} className="ecLog">
                <span>{new Date(entry.time).toLocaleTimeString('en-GB')}</span> {entry.message}
              </div>
            ))}
            {readout && (
              <div className="ecLog">
                <span>Laser Blue</span>
                {readout.phase} · {readout.status} · {num(readout.answerChars)} answer characters{' '}
                {readout.lastPacket
                  ? ' · last update ' + Math.max(0, Math.floor((now - readout.lastPacket) / 1000)) + 's ago'
                  : ''}
              </div>
            )}
            {current.runId && current.runId !== b.synthesisRun && (
              <button
                className="link"
                onClick={() => {
                  const x = rows.find((r) => r.runId === current.runId)
                  if (x) select(x.projectId, x.runId, 'Live lab')
                }}
              >
                Open Live lab <ArrowUpRight />
              </button>
            )}
          </div>
          {photo && (
            <img src={'/api/runs/' + current.runId + '/evidence/' + photo} alt="Latest browser capture" />
          )}
        </section>
      )}
      {recommendation && (
        <section className="panel ecReadout">
          <div className="ecKicker">
            <img src="/mark.svg" alt="" />
            LASER BLUE
          </div>
          <h2>Cross-project review</h2>
          <p>{recommendation.summary}</p>
          {recommendation.hypotheses.map((h, i) => (
            <details key={i}>
              <summary>
                <span className="ecSeverity">{h.impact} impact</span>
                {h.title}
                <ChevronDown />
              </summary>
              <p>{h.cause}</p>
              <p>{h.recommendation}</p>
            </details>
          ))}
          {recommendation.tests.length > 0 && (
            <details>
              <summary>
                Suggested follow-up tests
                <ChevronDown />
              </summary>
              {recommendation.tests.map((x, i) => (
                <p key={i}>{x}</p>
              ))}
            </details>
          )}
        </section>
      )}
      <section className="panel ecReadout">
        <details open={!running}>
          <summary>
            <Globe2 />
            Shared destinations{' '}
            <small>
              {b.routes.sources} local catalogs · {b.routes.destinations} routes · {b.routes.hosts} hosts
            </small>
            <ChevronDown />
          </summary>
          {b.routes.observations.map((o, i) => (
            <div className="ecObserv" key={i}>
              <strong className={o.state === 'pass' ? 'green' : 'amber'}>{o.state}</strong>
              <div>
                {o.title}
                <small>{o.detail}</small>
              </div>
            </div>
          ))}
        </details>
      </section>
      {!!b.routes.libraries?.length && (
        <section className="panel ecReadout">
          <details>
            <summary>
              <CodeXml />
              Shared libraries <small>{b.routes.libraries.length} across the selected sources</small>
              <ChevronDown />
            </summary>
            <p>Declared dependency ranges from root manifests. Installed versions may differ.</p>
            {b.routes.libraries.map((g) => (
              <div key={g.name} className="ecObserv">
                <b>{g.name}</b>
                <div>{g.targets.map((t) => t.name + ' ' + t.range).join(' · ')}</div>
              </div>
            ))}
          </details>
        </section>
      )}
      <section className="panel ecResults">
        <p className="ecCaveat">
          Local evidence only. Review type diagnostics against your project configuration. Backend requests
          may fail because services are offline.
        </p>
        <div className="ecTools">
          <h2>Project results</h2>
          <label className="ecSearch">
            <Search />
            <input
              aria-label="Filter results"
              placeholder="Filter results"
              type="search"
              value={find}
              onChange={(e) => filter(e.target.value)}
            />
          </label>
        </div>
        <div className="ecResultStats">
          {sum((p) => p.samples)} screen captures · {sum((p) => p.passed)} of {tests} attempted checks passed
          · {sum((p) => p.skipped)} skipped · {sum((p) => p.high)} high severity
        </div>
        {ordered
          .filter((x) => (x.name + ' ' + x.status + ' ' + x.group).toLowerCase().includes(find.toLowerCase()))
          .map((p) => {
            const Icon = icon(p.group)
            return (
              <details key={p.key} className="ecResult">
                <summary>
                  <span className="ecIcon">
                    <Icon />
                  </span>
                  <strong>{p.name}</strong>
                  <span className="ecResultNum">{p.runId ? p.findings + ' findings' : '—'}</span>
                  <Status status={p.status} />
                  <ChevronDown />
                </summary>
                <div className="ecDetails">
                  <small>{p.coverage}</small>
                  {p.note && <p className="amber">{p.note}</p>}
                  {p.partialCoverage && (
                    <p className="amber">
                      Some checks were incomplete. Review coverage before relying on this result.
                    </p>
                  )}
                  {p.runId && (
                    <>
                      <p>
                        {p.files ? num(p.files) + ' files · ' + num(p.lines) + ' lines · ' : ''}
                        {p.passed}/{p.checks} checks passed · {p.skipped} skipped · {p.samples} screens ·{' '}
                        {p.verified}/{p.proposals} proposals verified · {num(p.tokens)} tokens ·{' '}
                        {money(p.cost)}
                      </p>
                      {p.summary && (
                        <p>
                          <strong>Laser Blue</strong> · {p.summary}
                        </p>
                      )}
                      {p.highlights.map((h, i) => (
                        <p key={i}>
                          <strong className={h.severity === 'high' ? 'red' : 'blue'}>{h.severity}</strong> ·{' '}
                          {h.title}
                          <small>{h.detail}</small>
                        </p>
                      ))}
                      <div className="flex wrapLine">
                        <button
                          onClick={() => select(p.projectId, p.runId, activeRow(p) ? 'Live lab' : 'Findings')}
                        >
                          Inspect evidence
                          <ArrowUpRight />
                        </button>
                        {p.proposals > 0 && (
                          <button onClick={() => select(p.projectId, p.runId, 'Experiments')}>
                            Review changes
                            <ChevronRight />
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </details>
            )
          })}
      </section>
    </>
  )
}
function activeRow(p: TargetResult) {
  return p.status === 'running' || p.status === 'queued' || p.status === 'preparing'
}

export function Portfolio() {
  const { state, refresh } = useLab()
  const [catalog, setCatalog] = useState<BatchIndex>(),
    [batch, setBatch] = useState<BatchView>()
  const [id, setId] = useState(''),
    [err, error] = useState(''),
    [posting, busy] = useState(false)
  const [defaults, prepare] = useState<BatchOptions>()
  const initialized = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    api<BatchIndex>('portfolio', undefined, controller.signal)
      .then((c) => {
        setCatalog(c)
        if (!initialized.current || c.current) setId(c.current ?? c.history[0]?.id ?? '')
        initialized.current = true
        error('')
      })
      .catch((e) => {
        if (!controller.signal.aborted) error(e.message)
      })
    return () => controller.abort()
  }, [state.batch])
  useEffect(() => {
    const controller = new AbortController()
    let poll = 0
    if (!id) {
      setBatch(undefined)
      return
    }
    async function update() {
      try {
        const result = await api<BatchView>('portfolio/' + id, undefined, controller.signal)
        if (controller.signal.aborted) return
        setBatch(result)
        error('')
        if (inProgress(result.status)) poll = window.setTimeout(update, 1350)
        else
          setCatalog(
            (old) =>
              old && {
                ...old,
                current: old.current === id ? undefined : old.current,
                history: old.history.map((h) => (h.id === id ? { ...h, status: result.status } : h)),
              },
          )
      } catch (e) {
        if (!controller.signal.aborted) {
          error((e as Error).message)
          poll = window.setTimeout(update, 3000)
        }
      }
    }
    void update()
    return () => {
      clearTimeout(poll)
      controller.abort()
    }
  }, [id, state.batch])
  async function start(plan: BatchOptions) {
    if (posting) return
    busy(true)
    error('')
    try {
      const response = await api<{ id: string }>('portfolio', plan)
      setId(response.id)
      refresh()
      window.scrollTo(0, 0)
    } catch (e) {
      error((e as Error).message)
      window.scrollTo(0, 0)
    } finally {
      busy(false)
    }
  }
  async function stop() {
    if (posting || !id) return
    busy(true)
    error('')
    try {
      await api('portfolio/' + id + '/cancel', {})
      setBatch((prev) => (prev && inProgress(prev.status) ? { ...prev, status: 'cancelling' } : prev))
    } catch (e) {
      error((e as Error).message)
    } finally {
      busy(false)
    }
  }
  return (
    <div className="ecPage">
      {err && (
        <p role="alert" className="notice red">
          {err}
        </p>
      )}
      {catalog && catalog.history.length > 0 && (
        <div className="ecHistory">
          <select
            value={id}
            aria-label="Ecosystem history"
            onChange={(e) => {
              setId(e.target.value)
              prepare(undefined)
            }}
          >
            {!catalog.current && <option value="">Prepare new audit</option>}
            {catalog.history.map((h) => (
              <option key={h.id} value={h.id}>
                {date(h.start)} · {h.status}
              </option>
            ))}
          </select>
        </div>
      )}
      {!catalog || (id && id !== batch?.id) ? (
        <div className="ecLoading">
          <LoaderCircle className="ecSpin" />
          Reading local inventory…
        </div>
      ) : id && batch ? (
        <RunPanel
          key={id}
          b={batch}
          cancel={stop}
          posting={posting}
          reset={(o) => {
            prepare(o)
            setId('')
            window.scrollTo(0, 0)
          }}
        />
      ) : (
        <PlanPanel catalog={catalog} defaults={defaults} posting={posting} onStart={start} />
      )}
    </div>
  )
}
