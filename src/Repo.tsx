import { useEffect, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Boxes,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  CircleDashed,
  FileCode2,
  FolderGit2,
  GitCompareArrows,
  ListChecks,
  LoaderCircle,
  Play,
  ScanSearch,
  SlidersHorizontal,
  Sparkles,
  Wrench,
} from 'lucide-react'
import type { RepoPreview, RepoScan } from '../repository'
import {
  active,
  availableBudget,
  charges,
  issues,
  proofFocus,
  type Plan,
  type Project,
  type Run,
} from '../shared'
import { ProofPanel } from './Proof'
import { quantity } from './auditSummary'
import { api, money, Panel, Select, useLab, workspaceFunds } from './context'
import { AuditForm, TaskModes } from './AuditForm'

const localGoal =
  'Review the codebase for correctness and reliability. Prioritize actionable problems and explain the evidence.'
const exampleGoals = [
  ['Review the repo', localGoal],
  [
    'Trace a bug',
    'Trace the most important failure across the codebase. Identify its cause and the smallest change that addresses it.',
  ],
  [
    'Find bottlenecks',
    'Investigate performance bottlenecks. Show which functions to measure and how to verify an improvement.',
  ],
]
export function TaskStart() {
  const { project, modal, run, go } = useLab()
  useEffect(() => {
    document.title = 'New task · ' + (project ? project.name + ' · ' : '') + 'LaserLab'
    return () => {
      document.title = 'Workspace · LaserLab'
    }
  }, [project?.name])
  const repo = project?.kind === 'repository'
  return (
    <div className="taskStart">
      <div className="taskIntro">
        <div className="taskEyebrow">
          <img src="/mark.svg" width="24" height="24" alt="" />
          LaserLab <span>/</span> Fortytwo Laser Blue
        </div>
        <h1>What should we work on?</h1>
        {project && (
          <div className="flex wrapLine">
            <button className="link" onClick={() => modal('switch')}>
              <FolderGit2 />
              {project.name}
              <ChevronDown />
            </button>
            <span className="muted">
              {repo ? 'Repository' : project.adapter === 'game' ? 'Game replay' : 'Browser'}
            </span>
            {!repo && (
              <button className="link" onClick={() => modal('repo')}>
                Connect source <ArrowUpRight />
              </button>
            )}
          </div>
        )}
      </div>
      {!project ? (
        <button className="primary" onClick={() => modal('new')}>
          Connect a project <ArrowRight />
        </button>
      ) : active(run) ? (
        <button className="notice" onClick={() => go('Live lab')}>
          Watch active task
          <ArrowRight />
        </button>
      ) : (
        <div className="stack">
          {run && proofFocus(run) && !run.proof && (
            <button className="proofShortcut" onClick={() => modal('prove')}>
              <Wrench />
              <span>
                Fix and verify <small>Use a measured finding from the last audit</small>
              </span>
              <ArrowRight />
            </button>
          )}
          <div className="panel taskPanel">
            {repo ? <RepoSetup project={project} /> : <AuditForm project={project} initial="deep" />}
          </div>
        </div>
      )}
    </div>
  )
}

export function RepoSetup({
  project,
  focus,
  benchmark = false,
  previous,
  fullReview = false,
}: {
  project: Project
  focus?: Plan['focus']
  benchmark?: boolean
  previous?: Plan
  fullReview?: boolean
}) {
  const { state, select, run, go } = useLab()
  useEffect(() => {
    if (!previous) return
    const title = document.title
    document.title = 'Rerun audit · ' + project.name + ' · LaserLab'
    return () => {
      document.title = title
    }
  }, [project.name, !!previous])
  const selected = focus?.type === 'source' ? run?.repository?.findings[focus.index] : undefined
  const browser = focus?.type === 'browser' && run ? issues(run.baseline)[focus.index] : undefined
  const [goal, setGoal] = useState(
    selected
      ? 'Fix ' + selected.title + ' in ' + selected.file + ':' + selected.line + '. Check for regressions.'
      : browser
        ? 'Investigate ' +
          browser.title +
          ' ' +
          (browser.selector || browser.code) +
          ' and propose a source fix.'
        : (previous?.goal ?? project.goals),
  )
  const [info, setInfo] = useState<RepoPreview>(),
    [fail, error] = useState(''),
    [busy, send] = useState(false)
  const [auto, mode] = useState(previous?.optimize ?? (!!focus || benchmark)),
    [source, share] = useState(previous?.source ?? (!!focus || benchmark)),
    [ai, useAI] = useState(state.ready)
  const [checks, choose] = useState<string[]>([]),
    [units, setUnits] = useState(previous?.runUnits ?? true),
    [web, setWeb] = useState(!!browser || !!(previous?.browserChecks && project.browserBuild)),
    [detailed, setDetailed] = useState(fullReview || !!previous?.comprehensive),
    [vision, setVision] = useState(fullReview || !!previous?.vision)
  const [scope, limit] = useState<string[]>(previous?.scope ?? []),
    [filter, search] = useState(''),
    [effort, reason] = useState(previous?.effort ?? 'high')
  const [reload, retry] = useState(0)
  const can = availableBudget(state.settings, state.spent, state.reserved) >= 0.244
  useEffect(() => {
    let closed = false
    setInfo(undefined)
    error('')
    choose([])
    limit(previous?.scope ?? [])
    api<RepoPreview>('repository/' + project.id)
      .then((i) => {
        if (!closed) setInfo(i)
      })
      .catch((e) => {
        if (!closed) error(e.message)
      })
    return () => {
      closed = true
    }
  }, [project.id, reload])
  async function start() {
    if (!info || busy || !!(ai && !can)) return
    const plan: Plan = {
      goal: goal.trim() || localGoal,
      repoHash: info.map.hash,
      repoTasks: checks,
      focus,
      runUnits: units,
      browserChecks: web,
      scope: ai && source ? scope : [],
      models: ai ? state.catalog.slice(0, benchmark ? undefined : 1).map((m) => m.id) : [],
      source: ai && source,
      comprehensive: ai && detailed,
      vision: ai && web && detailed && vision,
      optimize: auto,
      effort,
      devices: ['desktop', 'tablet', 'mobile'],
      repeats: 1,
    }
    send(true)
    error('')
    try {
      const result = await api('run', { project: project.id, ...plan })
      select(project.id, result.id, 'Live lab')
    } catch (e) {
      error((e as Error).message)
      send(false)
    }
  }
  const files = info?.names.filter((n) => n.toLowerCase().includes(filter.trim().toLowerCase())) ?? []
  const needed = info?.tasks.filter((t) => !info.runner.tasks.includes(t)) ?? []
  return (
    <div className="auditSetup">
      <div className="auditBody repoControls">
        <div className="repoSummary">
          {info ? (
            <>
              <FileCode2 /> {quantity(info.map.files, 'file')} <i /> {quantity(info.map.lines, 'line')} <i />{' '}
              {quantity(info.map.languages.length, 'language')} <i /> {quantity(info.map.tests, 'test file')}
            </>
          ) : fail ? (
            'Repository unavailable'
          ) : (
            <>
              <LoaderCircle />
              Reading project structure locally…
            </>
          )}
        </div>
        {previous && (
          <div className="spread wrapLine">
            <strong>{project.name}</strong>
            <span className="tag">{effort} reasoning</span>
          </div>
        )}
        <textarea
          className="goalBox"
          value={goal}
          rows={previous ? 4 : 3}
          aria-label="Task goal"
          placeholder="Describe a goal, a bug or a question. Leave blank for a full review."
          onChange={(e) => setGoal(e.target.value)}
        />
        {!focus && !previous && (
          <div className="taskHints">
            {exampleGoals.map(([label, value]) => (
              <button type="button" key={label} onClick={() => setGoal(value)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <TaskModes
          auto={auto}
          onChange={(v) => {
            mode(v)
            if (v && ai) share(true)
          }}
        />
        <p className="modeNote">
          {auto
            ? 'Try eligible fixes in isolated copies and repeat the checks. Original files stay untouched.'
            : 'Find and explain problems. Choose a finding to work on after the audit.'}
        </p>
        {ai && (
          <label className="toggle">
            <input type="checkbox" checked={source} onChange={(e) => share(e.target.checked)} />
            Let Laser Blue inspect relevant source excerpts
          </label>
        )}
        {project.browserBuild && (
          <label className="toggle">
            <input
              type="checkbox"
              disabled={!!browser}
              checked={web}
              onChange={(e) => setWeb(e.target.checked)}
            />
            {project.adapter === 'game'
              ? 'Replay the existing game build'
              : 'Check the existing browser build'}{' '}
            on 3 screen sizes
          </label>
        )}
        {ai && (
          <label className="toggle">
            <input type="checkbox" checked={detailed} onChange={(e) => setDetailed(e.target.checked)} />
            Comprehensive review · engineering, design and roadmap
          </label>
        )}
        {ai && detailed && web && (
          <label className="toggle">
            <input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} />
            Include the initial screenshot from each screen size
          </label>
        )}
        <details className="auditOptions">
          <summary>
            <SlidersHorizontal />
            Checks and access
            <ChevronDown />
          </summary>
          <fieldset className="stack" disabled={busy}>
            <label className="toggle">
              <input
                type="checkbox"
                checked={ai}
                disabled={!state.ready || benchmark}
                onChange={(e) => useAI(e.target.checked)}
              />{' '}
              {benchmark ? 'Compare all three models' : 'Analyze with Fortytwo Laser Blue'}
            </label>
            {ai && (
              <label>
                Reasoning effort
                <Select values={state.efforts} value={effort} onChange={reason} label="Reasoning effort" />
              </label>
            )}
            <label className="toggle">
              <input type="checkbox" checked={units} onChange={(e) => setUnits(e.target.checked)} />
              Run supported JS and TS unit tests in memory
            </label>
            <small>
              Type, syntax, JSON and import checks run locally where supported. Other languages are mapped for
              review. No host scripts run.
            </small>
            {info && info.tasks.length > 0 && (
              <div className="stack">
                <h3>Project commands</h3>
                {info.tasks.map((task) => (
                  <label className="toggle" key={task}>
                    <input
                      type="checkbox"
                      disabled={needed.includes(task)}
                      checked={checks.includes(task)}
                      onChange={(e) =>
                        choose(e.target.checked ? [...checks, task] : checks.filter((c) => c !== task))
                      }
                    />
                    {task} {needed.includes(task) ? '· unavailable' : ''}
                  </label>
                ))}
                <small>
                  {info.runner.detail} Offline containers get filtered source without installed dependencies.
                  No installs or network access.
                </small>
              </div>
            )}
            {info && (
              <details className="repoList">
                <summary>
                  <FolderGit2 />
                  Source files{' '}
                  <small>{scope.length ? scope.length + ' selected' : 'Automatic selection'}</small>
                  <ChevronDown />
                </summary>
                <small>
                  Filter the file list and select files to restrict excerpts and model edits. Diagnostics
                  still cover the repository. Up to 16 selections.
                </small>
                <input
                  placeholder="Filter by filename"
                  aria-label="Filter by filename"
                  value={filter}
                  onChange={(e) => search(e.target.value)}
                />
                <div>
                  {files.slice(0, 80).map((file) => (
                    <label className="toggle" key={file}>
                      <input
                        type="checkbox"
                        checked={scope.includes(file)}
                        disabled={!ai || !source || (scope.length >= 16 && !scope.includes(file))}
                        onChange={(e) =>
                          limit(e.target.checked ? [...scope, file] : scope.filter((f) => f !== file))
                        }
                      />
                      <code>{file}</code>
                    </label>
                  ))}
                </div>
                <small>
                  Showing {Math.min(80, files.length)} of {files.length} matches.{' '}
                  {!source && 'Enable source excerpts to select files.'}
                </small>
                {scope.length > 0 && (
                  <button className="link" onClick={() => limit([])}>
                    Clear selection
                  </button>
                )}
              </details>
            )}
          </fieldset>
        </details>
        <div className="auditNotice">
          <p>
            {ai
              ? 'Starting sends ' +
                new Intl.ListFormat('en').format([
                  'your goal',
                  'project structure',
                  'diagnostics',
                  ...(web ? ['browser results'] : []),
                  ...(source
                    ? [
                        detailed
                          ? 'up to eight filtered source files or excerpts'
                          : 'up to eight filtered code excerpts',
                      ]
                    : []),
                  ...(web && vision && detailed ? ['three screenshots'] : []),
                ]) +
                ' to Fortytwo.'
              : 'Local checks only. No data sent to Fortytwo.'}
          </p>
          {ai && detailed && (
            <p>
              Three analysis passes per model{source ? ' plus source selection' : ''}. You can cancel during
              the run.
            </p>
          )}
          {web && (
            <p>
              Browser evidence covers the existing build. Rebuild before measuring a source change in the
              browser.
            </p>
          )}
          {ai && auto && !source && <p>Source access is off. Only local rules can attempt a change.</p>}
          {ai && !can && (
            <button className="link" onClick={() => go('Settings')}>
              Check available budget
            </button>
          )}
        </div>
        {fail && (
          <div role="alert" className="red">
            {fail}{' '}
            <button className="link" onClick={() => retry(reload + 1)}>
              Refresh
            </button>
          </div>
        )}
      </div>
      <div className="auditFooter">
        <div className="auditCost">
          <span>
            <Sparkles />
            {ai ? (benchmark ? '3 models' : 'Laser Blue') : 'Local checks'}
          </span>
          <small>
            {ai
              ? state.settings.perRun === null
                ? workspaceFunds(state)
                : money(state.settings.perRun) + ' per audit limit'
              : 'No model cost'}
          </small>
        </div>
        <button className="primary" disabled={busy || !info || (ai && !can)} onClick={start}>
          <Play />
          {busy ? 'Starting…' : auto ? 'Start autopilot' : 'Start audit'}
        </button>
      </div>
    </div>
  )
}

export function CheckList({ scan }: { scan: RepoScan }) {
  return (
    <div className="repoChecks">
      {scan.checks.map((c, i) => {
        const Icon =
          c.status === 'skipped' ? CircleDashed : c.status === 'failed' ? CircleAlert : CheckCircle2
        return (
          <div key={i}>
            <Icon className={c.status === 'skipped' ? 'muted' : c.status === 'failed' ? 'amber' : 'green'} />
            <div>
              <strong>{c.name}</strong> · {c.status}
              <p>{c.detail}</p>
            </div>
          </div>
        )
      })}
      {scan.truncated && (
        <p className="amber">Coverage was limited. Verification requires a complete comparison.</p>
      )}
    </div>
  )
}
export function RepoCheckPanel({ r }: { r: Run }) {
  const data = r.repository
  return (
    <Panel title="Repository checks" tools={<ListChecks />}>
      <div className="pad stack">
        {data ? (
          <>
            <div className="repoSummary">
              {quantity(data.files, 'file')} <i /> {quantity(data.lines, 'line')} <i />{' '}
              {quantity(data.tests, 'test file')}
            </div>
            <CheckList scan={data} />
            {!data.checks.length && <p>{active(r) ? 'Checking source…' : 'No completed checks.'}</p>}
            <details>
              <summary>
                Languages and packages <ChevronDown />
              </summary>
              {data.languages.map((l) => (
                <p key={l.name}>
                  {l.name} · {quantity(l.files, 'file')} · {quantity(l.lines, 'line')}
                </p>
              ))}
              {data.packages.map((p) => (
                <p key={p.file} className="wrap">
                  {p.file} · {p.dependencies} dependencies · {p.scripts.join(', ') || 'No scripts'}
                </p>
              ))}
              <small>{data.excluded} file or folder entries excluded.</small>
            </details>
          </>
        ) : (
          <p>Waiting for repository evidence.</p>
        )}
      </div>
    </Panel>
  )
}
export function RepoFindings({ r }: { r: Run }) {
  const { modal } = useLab()
  const [q, filter] = useState('')
  const data = r.repository
  const rows = data?.findings
    .map((f, index) => ({ f, index }))
    .filter(({ f }) => (f.file + ' ' + f.code + ' ' + f.title).toLowerCase().includes(q.toLowerCase()))
  return (
    <Panel title="Source findings" tools={<span className="mono">{data?.findings.length ?? '—'}</span>}>
      {!!data?.findings.length && (
        <div className="pad">
          <input
            aria-label="Filter findings"
            placeholder="Filter by file, rule or title"
            value={q}
            onChange={(e) => filter(e.target.value)}
          />
        </div>
      )}
      {rows?.map(({ f, index }) => (
        <details className="finding" key={index}>
          <summary>
            <i className={'level ' + f.severity} />
            <div>
              {f.title}
              <small className="wrap">
                {f.file}:{f.line}
                {f.column ? ':' + f.column : ''} · {f.code}
              </small>
            </div>
            <ChevronDown />
          </summary>
          <div className="explainIssue stack">
            <p>{f.detail}</p>
            {r.status === 'completed' && r.hash && (
              <button className="primary" onClick={() => modal('prove-source-' + index)}>
                Fix and verify <ArrowRight />
              </button>
            )}
            <button disabled={active(r)} onClick={() => modal('fix-source-' + index)}>
              <Wrench />
              Work on this finding
            </button>
          </div>
        </details>
      ))}
      {!rows?.length && (
        <p className="pad">
          {active(r)
            ? 'Analysis in progress…'
            : q
              ? 'No matching findings.'
              : data?.checks.some((c) => c.status !== 'skipped')
                ? 'No source findings from completed checks.'
                : 'No completed source checks.'}
        </p>
      )}
    </Panel>
  )
}
export function RepoOverview({ r, compact = false }: { r: Run; compact?: boolean }) {
  const { go, modal } = useLab()
  const data = r.repository,
    checks = data?.checks ?? [],
    count = data ? data.findings.length + issues(r.baseline).length : '—'
  const tiles = [
    [Boxes, 'Mapped files', data?.files ?? '—', 'Live lab'],
    [
      ListChecks,
      'Checks passed',
      checks.filter((c) => c.status === 'passed').length +
        ' / ' +
        checks.filter((c) => c.status !== 'skipped').length,
      'Live lab',
    ],
    [ScanSearch, 'Findings', count, 'Findings'],
    [
      GitCompareArrows,
      'Verified fixes',
      r.proposals.filter((p) => p.verdict?.verified).length,
      'Experiments',
    ],
  ] as const
  return (
    <div className="stack">
      {!compact && r.proof && <ProofPanel run={r} />}
      <Panel
        title={
          r.plan.prove
            ? 'Fix and verify'
            : r.plan.verifyFrom
              ? 'Local verification'
              : r.plan.optimize
                ? 'Autopilot'
                : 'Audit only'
        }
        tools={<span className="mono muted">{money(charges(r.results).cost)}</span>}
      >
        <div className="pad stack">
          <h3 className="wrap">{r.plan.goal}</h3>
          {r.results.map((m) => (
            <div key={m.model}>
              <small>{m.model}</small>
              <p className="wrap">
                {m.error || m.analysis?.summary || (active(r) ? 'Analyzing…' : 'No final answer saved.')}
              </p>
            </div>
          ))}
          <div className="flex wrapLine">
            <button className="link" onClick={() => go(active(r) ? 'Live lab' : 'Findings')}>
              {active(r) ? 'Watch task' : 'Review findings'}
              <ArrowRight />
            </button>
            {!!r.proposals.length && (
              <button className="link" onClick={() => go('Experiments')}>
                Review changes
                <ArrowRight />
              </button>
            )}
            {!r.proof && proofFocus(r) && (
              <button className="primary" onClick={() => modal('prove')}>
                Fix and verify <ArrowRight />
              </button>
            )}
          </div>
        </div>
      </Panel>
      <div className="metrics">
        {tiles.map(([Icon, label, value, view]) => (
          <button key={label} onClick={() => go(view)}>
            <span>
              <Icon />
              {label}
            </span>
            <strong>{value}</strong>
            <small>{view}</small>
          </button>
        ))}
      </div>
      {!compact && (
        <div className="split">
          <RepoCheckPanel r={r} />
          <RepoFindings r={r} />
        </div>
      )}
    </div>
  )
}
