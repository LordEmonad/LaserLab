import { useState, useEffect, useLayoutEffect, useRef, type FormEvent } from 'react'
import {
  ArrowLeft,
  GitBranch,
  GitMerge,
  Plus,
  Play,
  Terminal,
  GitCommitHorizontal,
  RefreshCw,
  ChevronRight,
  MessageSquare,
  Clock3,
  Layers3,
  CalendarClock,
  Download,
  ScanLine,
} from 'lucide-react'
import { api, useLab } from './context'
import { Brand, Publisher } from './Landing'
import { download } from './Turn'
import { TrustedCheck, ScriptOutput } from './TrustedCheck'
import type { Task, Review, Command, Scenario, Job } from '../work'
import { Routines, RoutineNotice } from './Routines'
import { LocalRoutineResult, formatName } from './LocalRoutine'
import { primeRoutine } from './routineDraft'
import type { LocalJob } from '../localMedia'
import type { Routine } from '../work'
import './studio.css'
const tabs = ['Branches', 'Checks', 'Replay', 'Routines', 'History'] as const
const runTime = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})
type Tab = (typeof tabs)[number]
type Board = { routines: Routine[]; tasks: Task[]; jobs: Job[]; sample: { before: string; after: string } }
const demo: Scenario = {
  before: '',
  after: '',
  width: 760,
  height: 440,
  steps: 'press ArrowRight\n'.repeat(4).trim(),
  seed: 42,
  selector: '#state',
  expected: 'Docked',
}
function resultName(j: Job) {
  return j.mediaKind ? formatName(j.mediaKind) + ' · ' + j.status : j.result?.verdict || j.status
}
function Evidence({ job }: { job: Job }) {
  const result = job.result!
  const [frame, seek] = useState(result.first ?? result.runs[0].length - 1),
    [repeat, choose] = useState(0)
  const current = result.runs[0][frame]
  return (
    <div className="evidenceView">
      <div className="toolRow">
        <h2>{result.verdict}</h2>
        <span>
          {result.first === undefined ? 'No divergence' : 'First difference · step ' + result.first}
        </span>
        {result.unstable !== undefined && <span>Unstable at {result.unstable}</span>}
      </div>
      <div className="takePair">
        {[0, 2].map((i) => {
          const f = result.runs[i + repeat][frame]
          return (
            <div key={i}>
              <div className="toolRow">
                <strong>{i ? 'Candidate' : 'Original'}</strong>
                <code title={result.hashes[i / 2]}>{result.hashes[i / 2].slice(0, 10)}</code>
              </div>
              <img
                src={'/api/work/frame/' + job.id + '/' + f.image}
                alt={(i ? 'After' : 'Before') + ' ' + f.action}
              />
              <span className={f.pass ? 'good' : ''}>{f.value ?? 'Target unavailable'}</span>
            </div>
          )
        })}
      </div>
      <input
        aria-label="Replay frame"
        type="range"
        min={0}
        max={result.runs[0].length - 1}
        value={frame}
        onChange={(e) => seek(+e.target.value)}
      />
      <div className="toolRow">
        <code>
          {current.at} ms · {current.action}
        </code>
        <button onClick={() => choose(1 - repeat)}>View pass {repeat ? 1 : 2}</button>
      </div>
    </div>
  )
}
function JobCard({
  job,
  run,
  retried,
  reuse,
}: {
  job: Job
  reuse: (job: LocalJob) => void
  run: (s: string, d: object) => void
  retried: boolean
}) {
  const { go } = useLab()
  const live = ['running', 'queued'].includes(job.status)
  return (
    <div className="studioCard">
      <div className="toolRow">
        <h2>{job.title}</h2>
        <span className={'dotStatus ' + job.status}>{job.status}</span>
      </div>
      <small>
        {runTime.format(job.created)} ·{' '}
        {job.command?.trusted
          ? 'Trusted project script'
          : job.mediaKind
            ? formatName(job.mediaKind) + ' · Local GPU'
            : 'Attempt ' + job.attempt + ' / 3'}
        {typeof job.exit === 'number' ? ' · exit ' + job.exit : ''}
      </small>
      {job.media && <LocalRoutineResult media={job.media} reuse={reuse} />}
      {job.conversation && (
        <button
          onClick={() => {
            sessionStorage.setItem('laserlab.conversation', job.conversation!)
            go('Chat')
          }}
        >
          Open routine chat
        </button>
      )}
      {job.result?.runs.length === 4 && job.result.verdict && <Evidence job={job} />}
      {job.command?.trusted ? (
        <ScriptOutput job={job} />
      ) : (
        (job.command || job.scenario) && (
          <details open={!job.scenario}>
            <summary>Inputs & output</summary>
            <pre>{JSON.stringify(job.command ?? job.scenario, null, 2)}</pre>
          </details>
        )
      )}
      {!job.command?.trusted && <pre aria-live="polite">{job.log || 'Waiting in queue…'}</pre>}
      {job.command?.trusted && !live && (
        <small>Return to Checks for a new approval before running again.</small>
      )}
      <div className="toolRow">
        {live ? (
          <button onClick={() => run('stop', { id: job.id })}>Stop</button>
        ) : !job.command?.trusted &&
          !job.routine &&
          job.status !== 'passed' &&
          job.attempt < 3 &&
          !retried ? (
          <button onClick={() => run('retry', { id: job.id })}>
            <RefreshCw />
            Retry with these inputs
          </button>
        ) : null}
        {!live && (
          <button
            onClick={() => download('run-' + job.id.slice(0, 8) + '.json', JSON.stringify(job, null, 2))}
          >
            <Download />
            Save record
          </button>
        )}
      </div>
    </div>
  )
}
export default function Workbench() {
  const { state, go, refresh } = useLab()
  const repos = state.projects.filter((p) => p.kind === 'repository')
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const navigation = useRef<HTMLElement>(null)
  const swipe = useRef<{ x: number; y: number } | undefined>(undefined)
  const request = useRef(0)
  const [routineRevision, renew] = useState(0)
  function reuse(job: LocalJob) {
    if (job.status !== 'complete' || !job.result) return
    primeRoutine({ mode: 'local-media', mediaKind: job.kind, prompt: job.prompt, seconds: job.seconds })
    renew((n) => n + 1)
    show('Routines')
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  const [board, set] = useState<Board>({
    routines: [],
    tasks: [],
    jobs: [],
    sample: { before: '', after: '' },
  })
  const [tab, show] = useState<Tab>(
      () => tabs.find((t) => t === sessionStorage.getItem('llView')) ?? 'Branches',
    ),
    [pending, busy] = useState(false),
    [err, warn] = useState('')
  const [project, select] = useState(sessionStorage.getItem('llProject') || repos[0]?.id || '')
  const [active, pick] = useState(sessionStorage.getItem('llTask') ?? ''),
    [review, view] = useState<Review>(),
    [ids, check] = useState<string[]>([])
  const [mark, name] = useState(''),
    [issue, write] = useState(''),
    [title, label] = useState(''),
    [brief, describe] = useState('')
  const [scenario, change] = useState(demo),
    [jobID, open] = useState(() => (tab === 'History' && sessionStorage.getItem('llJob')) || ''),
    [commands, list] = useState<Command[]>(),
    [index, choose] = useState(0)
  const [confirm, approve] = useState(false)
  const task = board.tasks.find((t) => t.id === active),
    p = repos.find((p) => p.id === project)
  const cmd = commands?.[index],
    job = board.jobs.find((j) => j.id === jobID) ?? board.jobs[0]
  const queued = board.jobs.filter((j) => ['queued', 'running'].includes(j.status)).length
  const running = queued > 0
  function navigate(to: Tab) {
    show(to)
    warn('')
  }
  useLayoutEffect(() => {
    const nav = navigation.current
    if (!nav) return
    const reveal = () => {
      const item = nav.querySelector<HTMLElement>('[aria-current]')
      if (item && nav.scrollWidth > nav.clientWidth)
        nav.scrollLeft = item.offsetLeft - (nav.clientWidth - item.offsetWidth) / 2
    }
    reveal()
    window.scrollTo({ top: 0, behavior: 'instant' })
    const observer = new ResizeObserver(reveal)
    observer.observe(nav)
    return () => observer.disconnect()
  }, [tab, jobID])
  function load() {
    const id = ++request.current
    return api<Board>('work')
      .then((data) => {
        if (id !== request.current) return
        set(data)
        setLoadError('')
        setLoaded(true)
      })
      .catch((e) => {
        if (id === request.current) setLoadError(e.message || 'Unable to load Task studio.')
      })
  }
  useEffect(() => {
    sessionStorage.removeItem('llJob')
    void load()
  }, [])
  useEffect(() => {
    if (!running && !board.routines.length) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      await load()
      if (!stopped) timer = setTimeout(poll, running ? 750 : 7000)
    }
    timer = setTimeout(poll, running ? 750 : 7000)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [running, board.routines.length])
  async function inspect(id: string) {
    pick(id)
    sessionStorage.setItem('llTask', id)
    check([])
    view(undefined)
    approve(false)
    name('')
    if (!id) return
    busy(true)
    warn('')
    try {
      const data = await api<Review>('work/review/' + id)
      if (sessionStorage.getItem('llTask') === id) view(data)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      busy(false)
    }
  }
  useEffect(() => {
    if (active) void inspect(active)
  }, [])
  function changeProject(id: string) {
    select(id)
    sessionStorage.setItem('llProject', id)
    list(undefined)
    choose(0)
  }
  async function run(action: string, d: object) {
    if (pending) return
    busy(true)
    warn('')
    try {
      const result = await api('work/' + action, d)
      await load()
      refresh()
      if (['task', 'merge', 'checkpoint'].includes(action)) await inspect(result.id)
      if (['run', 'trusted-run', 'replay', 'retry'].includes(action)) {
        open(result.id)
        show('History')
      }
    } catch (e) {
      warn((e as Error).message)
    } finally {
      busy(false)
    }
  }
  function chat(t: Task) {
    sessionStorage.setItem('llHandoff', JSON.stringify({ project: t.id, prompt: t.brief || t.title }))
    sessionStorage.removeItem('laserlab.conversation')
    go('Chat')
  }
  async function scan() {
    busy(true)
    warn('')
    list(undefined)
    choose(0)
    try {
      list(await api('work/commands/' + project))
    } catch (e) {
      warn((e as Error).message)
    } finally {
      busy(false)
    }
  }
  const folderPicker = (
    <label>
      Source folder
      <select
        aria-label="Source folder"
        value={p?.id ?? ''}
        onChange={(e) => changeProject(e.target.value)}
        disabled={pending}
      >
        {!p && <option value="">Choose a folder</option>}
        {repos.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      <small>{p?.target || 'Connect a folder in Chat using Open folder.'}</small>
    </label>
  )
  function importIssue() {
    try {
      const data = JSON.parse(issue)
      if (typeof data.title !== 'string' || (data.body && typeof data.body !== 'string')) throw Error()
      label(data.title.slice(0, 80))
      describe((data.body || '').slice(0, 8000))
      warn('')
    } catch {
      warn('Paste an issue JSON object with title and body.')
    }
  }
  function create(e: FormEvent) {
    e.preventDefault()
    void run('task', { project, title, brief, trusted: true })
  }
  async function draft(selected: Task) {
    if (pending) return
    busy(true)
    warn('')
    try {
      // A check can finish between the last poll and the export click.
      const latest = await api<Board>('work')
      const t = latest.tasks.find((entry) => entry.id === selected.id)
      if (!t) throw Error('This branch is no longer available. Refresh Task studio.')
      set(latest)
      const content = [
        '# ' + t.title,
        t.brief,
        '## Changes',
        ...t.marks.map((m) => '- ' + m.name + ' (' + m.hash.slice(0, 10) + ') · ' + m.files.join(', ')),
        '## Checks',
        ...latest.jobs
          .filter((j) => j.project === t.id)
          .map(
            (j) =>
              '- ' + j.title + ' · ' + resultName(j) + (j.command ? ' · ' + j.command.hash.slice(0, 12) : ''),
          ),
        'Confirm checks match the final commit before publishing.',
      ].join('\n\n')
      download('pull-request.md', content)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      busy(false)
    }
  }
  const historyMode = tab === 'History'
  return (
    <main className="workbench">
      <div className="studioTop">
        <Brand />
        <button onClick={() => go('Chat')}>
          <ArrowLeft />
          Back to chat
        </button>
      </div>
      <div className="studioWrap">
        <div
          className="studioHeading"
          onTouchStart={(e) => {
            const finger = e.touches[0]
            swipe.current =
              e.touches.length === 1 && !(e.target as Element).closest('button')
                ? { x: finger.clientX, y: finger.clientY }
                : undefined
          }}
          onTouchCancel={() => {
            swipe.current = undefined
          }}
          onTouchEnd={(e) => {
            const start = swipe.current
            swipe.current = undefined
            if (
              !start ||
              e.touches.length ||
              pending ||
              (tab === 'Routines' && document.querySelector('.workbench .lrForm'))
            )
              return
            const finger = e.changedTouches[0]
            const dx = finger.clientX - start.x
            if (Math.abs(dx) < 55 || Math.abs(dx) < 2 * Math.abs(finger.clientY - start.y)) return
            const next = tabs[tabs.indexOf(tab) + (dx < 0 ? 1 : -1)]
            if (next) navigate(next)
          }}
        >
          <div>
            <small>LASERLAB &nbsp; / &nbsp; LOCAL WORKSPACE</small>
            <h1>Task studio</h1>
          </div>
          <button className={running ? 'queueLive' : ''} onClick={() => navigate('History')}>
            <Clock3 />
            {loaded ? queued + ' in queue' : 'View queue'}
          </button>
        </div>
        <nav aria-label="Task studio sections" ref={navigation}>
          {tabs.map((t, i) => {
            const Icon = [GitBranch, Terminal, ScanLine, CalendarClock, Layers3][i]
            return (
              <button
                key={t}
                aria-current={t === tab ? 'page' : undefined}
                className={t === tab ? 'on' : ''}
                onClick={() => navigate(t)}
              >
                <Icon />
                {t}
              </button>
            )
          })}
        </nav>
        {tab !== 'Routines' && <RoutineNotice data={board.routines} show={() => navigate('Routines')} />}
        {loadError && (
          <div className="studioError toolRow" role="alert">
            <span>
              {loaded && 'Showing the last update. '}
              {loadError}
            </span>
            <button
              onClick={() => {
                setLoadError('')
                void load()
              }}
            >
              <RefreshCw />
              Retry
            </button>
          </div>
        )}
        {!loaded && !loadError && (
          <div className="studioLoading" role="status">
            <RefreshCw />
            Loading {tab.toLowerCase()}…
          </div>
        )}
        {err && (
          <p className="studioError" role="alert">
            {err}
          </p>
        )}
        {loaded && (
          <div className="studioGrid" key={tab} data-view={tab}>
            <aside>
              {tab === 'Branches' && (
                <>
                  <button className="primary" onClick={() => void inspect('')}>
                    <Plus />
                    New branch task
                  </button>
                  <small>WORKTREES</small>
                  {!board.tasks.length && <small>Your independent branches will appear here.</small>}
                  {board.tasks.map((t) => (
                    <button
                      className={active === t.id ? 'on' : ''}
                      key={t.id}
                      onClick={() => void inspect(t.id)}
                    >
                      <GitBranch />
                      <span>
                        {t.title}
                        <small>{t.merged ? 'Merged' : t.marks.length + ' checkpoints'}</small>
                      </span>
                    </button>
                  ))}
                </>
              )}
              {tab !== 'Branches' && (
                <>
                  <small>RECENT RUNS</small>
                  {!board.jobs.length && (
                    <small>New runs are saved locally. You can return to chat while they finish.</small>
                  )}
                  {board.jobs.map((j) => (
                    <button
                      key={j.id}
                      className={historyMode && job?.id === j.id ? 'on' : ''}
                      onClick={() => {
                        open(j.id)
                        show('History')
                      }}
                    >
                      <span>
                        {j.title}
                        <small className={'runLine ' + j.status}>{resultName(j)}</small>
                        <small>{runTime.format(j.created)}</small>
                      </span>
                      <ChevronRight />
                    </button>
                  ))}
                </>
              )}
            </aside>
            <section>
              {tab === 'Routines' && (
                <Routines
                  key={routineRevision}
                  reuse={reuse}
                  data={board.routines}
                  jobs={board.jobs}
                  reload={load}
                  project={project}
                  open={(id) => {
                    open(id)
                    show('History')
                  }}
                />
              )}
              {tab === 'Branches' &&
                (!task ? (
                  <form className="studioCard" onSubmit={create}>
                    <h2>Start an isolated branch</h2>
                    <small>Start at the last commit. Uncommitted work stays in the original folder.</small>
                    {folderPicker}
                    <label>
                      Task name
                      <input
                        value={title}
                        maxLength={80}
                        required
                        onChange={(e) => label(e.target.value)}
                        placeholder="Refine the game over screen"
                      />
                    </label>
                    <label>
                      Brief
                      <textarea
                        maxLength={8000}
                        rows={4}
                        value={brief}
                        onChange={(e) => describe(e.target.value)}
                        placeholder="Keep controls and scoring unchanged…"
                      />
                    </label>
                    <details>
                      <summary>Import a GitHub issue from JSON</summary>
                      <textarea
                        value={issue}
                        onChange={(e) => write(e.target.value)}
                        placeholder="Paste issue JSON here"
                      />
                      <button type="button" onClick={importIssue}>
                        Fill task
                      </button>
                    </details>
                    <label className="inlineCheck">
                      <input type="checkbox" required />I trust this Git repository and its local
                      configuration.
                    </label>
                    <button className="primary" disabled={pending || !p}>
                      <GitBranch />
                      Create worktree
                    </button>
                  </form>
                ) : (
                  <>
                    <div className="studioCard">
                      <div className="toolRow">
                        <h2>{task.title}</h2>
                        <button disabled={pending} onClick={() => void inspect(task.id)}>
                          <RefreshCw />
                          Refresh
                        </button>
                      </div>
                      <code>
                        {task.original} → {task.branch}
                      </code>
                      <small>{task.folder}</small>
                      <div className="toolRow">
                        {!task.merged && (
                          <button className="primary" onClick={() => chat(task)}>
                            <MessageSquare />
                            Chat on branch
                          </button>
                        )}
                        <button
                          onClick={() => {
                            changeProject(task.id)
                            show('Checks')
                          }}
                        >
                          <Terminal />
                          Check branch
                        </button>
                        <button disabled={pending} onClick={() => draft(task)}>
                          <Download />
                          Draft PR
                        </button>
                      </div>
                    </div>
                    {review && (
                      <div className="studioCard">
                        <div className="toolRow">
                          <h2>Working changes · {review.hunks.length}</h2>
                          {!!review.hunks.length && (
                            <button
                              onClick={() =>
                                check(ids.length === review.hunks.length ? [] : review.hunks.map((h) => h.id))
                              }
                            >
                              {ids.length === review.hunks.length ? 'Clear selection' : 'Select all'}
                            </button>
                          )}
                        </div>
                        {review.hunks.map((h) => (
                          <label className="hunkPick" key={h.id}>
                            <span>
                              <input
                                type="checkbox"
                                checked={ids.includes(h.id)}
                                onChange={(e) =>
                                  check(e.target.checked ? [...ids, h.id] : ids.filter((id) => id !== h.id))
                                }
                              />
                              {h.file}
                            </span>
                            <pre>
                              {h.diff.split('\n').map((l, i) => (
                                <span
                                  key={i}
                                  className={l.startsWith('+') ? 'good' : l.startsWith('-') ? 'bad' : ''}
                                >
                                  {l + '\n'}
                                </span>
                              ))}
                            </pre>
                          </label>
                        ))}
                        {!!review.skipped && (
                          <small>{review.skipped} unsupported changes need manual Git review.</small>
                        )}
                        {!!review.hunks.length && !task.merged && (
                          <div className="toolRow">
                            <input
                              placeholder="Name checkpoint"
                              value={mark}
                              maxLength={160}
                              onChange={(e) => name(e.target.value)}
                            />
                            <button
                              disabled={!mark.trim() || !ids.length || pending}
                              className="primary"
                              onClick={() =>
                                run('checkpoint', { id: task.id, name: mark, ids, stamp: review.stamp })
                              }
                            >
                              <GitCommitHorizontal />
                              {ids.length ? 'Checkpoint ' + ids.length : 'Select edits to checkpoint'}
                            </button>
                          </div>
                        )}
                        {task.marks.map((m) => (
                          <span key={m.hash}>
                            <code>{m.hash.slice(0, 9)}</code> {m.name}
                          </span>
                        ))}
                        {review.summary && (
                          <details open>
                            <summary>Changes across checkpoints</summary>
                            <pre>{review.summary}</pre>
                          </details>
                        )}
                        {review.block ? (
                          <small>{review.block}</small>
                        ) : (
                          <>
                            <label className="inlineCheck">
                              <input
                                type="checkbox"
                                checked={confirm}
                                onChange={(e) => approve(e.target.checked)}
                              />
                              Apply all checkpoints to {task.original} in {task.root}
                            </label>
                            <button
                              disabled={!confirm || pending}
                              onClick={() =>
                                run('merge', { id: task.id, stamp: review.stamp, approve: true })
                              }
                            >
                              <GitMerge />
                              Fast-forward original
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </>
                ))}
              {tab === 'Checks' && (
                <div className="studioCard">
                  <h2>Project checks</h2>
                  {folderPicker}
                  <TrustedCheck key={project + p?.target} project={p?.id} pending={pending} run={run}>
                    <button onClick={scan} disabled={!p || pending}>
                      Find available checks
                    </button>
                    {commands && !cmd && (
                      <small>No supported root npm scripts, Python unittest or Go tests were found.</small>
                    )}
                    {cmd && (
                      <>
                        <select
                          aria-label="Approved command"
                          value={index}
                          onChange={(e) => choose(+e.target.value)}
                        >
                          {commands!.map((c, i) => (
                            <option value={i} key={c.task}>
                              {c.task === 'local:verify' ? 'Local checks · no Docker required' : c.task}
                            </option>
                          ))}
                        </select>
                        <pre>
                          {cmd.argv.map((v) => (v.includes(' ') ? JSON.stringify(v) : v)).join(' ')}
                          {cmd.script ? '\n\n' + cmd.script : ''}
                        </pre>
                        <small>
                          {cmd.count} source files · {cmd.excluded} excluded entries · {cmd.hash.slice(0, 12)}
                        </small>
                        {cmd.task === 'local:verify' ? (
                          <small>
                            Runs in memory on filtered source. No network or project writes. Includes
                            supported JavaScript and TypeScript tests. Unavailable tests are flagged.
                          </small>
                        ) : (
                          <small>
                            Docker · /tmp/work · No network or host mounts. Writes disappear on exit.
                            Dependencies are excluded. Output stays in local history. 40 s · 512 MiB.
                          </small>
                        )}
                        <button
                          className="primary"
                          onClick={() =>
                            run('run', { project, task: cmd.task, hash: cmd.hash, approve: true })
                          }
                          disabled={pending}
                        >
                          <Play />
                          Approve & run
                        </button>
                      </>
                    )}
                  </TrustedCheck>
                </div>
              )}
              {tab === 'Replay' && (
                <form
                  className="studioCard"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void run('replay', scenario)
                  }}
                >
                  <div className="toolRow">
                    <h2>Compare two static builds</h2>
                    <button type="button" onClick={() => change({ ...demo, ...board.sample })}>
                      Load flight demo
                    </button>
                  </div>
                  <small>
                    Two runs per build, with matching inputs and a fixed clock. Choose public build folders
                    you trust. Captures stay local.
                  </small>
                  {(['before', 'after'] as const).map((k) => (
                    <label key={k}>
                      {k === 'before' ? 'Original build' : 'Candidate build'}
                      <input
                        value={scenario[k]}
                        required
                        placeholder="Absolute folder containing index.html"
                        onChange={(e) => change({ ...scenario, [k]: e.target.value })}
                      />
                    </label>
                  ))}
                  <div className="toolRow">
                    {(['width', 'height', 'seed'] as const).map((k) => (
                      <label key={k}>
                        {k}
                        <input
                          type="number"
                          required
                          value={scenario[k]}
                          onChange={(e) => change({ ...scenario, [k]: +e.target.value })}
                        />
                      </label>
                    ))}
                  </div>
                  <label>
                    Inputs
                    <textarea
                      required
                      rows={5}
                      value={scenario.steps}
                      onChange={(e) => change({ ...scenario, steps: e.target.value })}
                    />
                    <small>
                      One per line · press ArrowRight · down Space · wait 250 · up Space · click 300 150
                    </small>
                  </label>
                  <div className="toolRow">
                    {(['selector', 'expected'] as const).map((k) => (
                      <label key={k}>
                        {k === 'selector' ? 'Target ID, class or tag' : 'Expected final text'}
                        <input
                          required
                          value={scenario[k]}
                          onChange={(e) => change({ ...scenario, [k]: e.target.value })}
                        />
                      </label>
                    ))}
                  </div>
                  <button className="primary" disabled={pending}>
                    <Play />
                    Run replay
                  </button>
                </form>
              )}
              {historyMode &&
                (job ? (
                  <JobCard
                    key={job.id}
                    job={job}
                    reuse={reuse}
                    run={run}
                    retried={board.jobs.some((j) => j.parent === job.id)}
                  />
                ) : (
                  <div className="studioCard">
                    <h2>No runs yet</h2>
                    <button onClick={() => show('Replay')}>Try a replay</button>
                  </div>
                ))}
              {pending && <small role="status">Working locally…</small>}
            </section>
          </div>
        )}
        <Publisher />
      </div>
    </main>
  )
}
