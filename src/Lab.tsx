import { ActivityProvider } from './Activity'
import { lazy, Suspense, useCallback, useEffect, useState, useRef } from 'react'
import {
  MessageCircle,
  LayoutDashboard,
  FolderOpen,
  Activity,
  ScanSearch,
  ChartSpline,
  Layers2,
  FlaskConical,
  Scale,
  FileText,
  Settings2,
  ChevronRight,
  ChevronsUpDown,
  Play,
  X,
  Menu,
  Plus,
  Radio,
  Square,
  ArrowLeft,
  LockKeyhole,
  History,
  SquarePen,
  Orbit,
} from 'lucide-react'
import { Brand, Publisher } from './Landing'
import { context, api, date, uid, Empty, Status, base } from './context'
import { active, charges, type Device, type ModelPulse, type Run, type State } from '../shared'
import { Overview, Live, Findings, Experiments, Benchmarks, Reports } from './Results'
import { Visual, Performance } from './Compare'
import { applyDirection } from './H3Direction'
import { Forms, Settings, Projects } from './Forms'
import { TaskStart } from './Repo'
import { Portfolio } from './Portfolio'
import { useUiUpdates } from './uiUpdates'
import { useDrawer } from './useDrawer'
import { emitLiveUpdate } from './liveEvents'
import './lab.css'
import './repo.css'
import './live.css'

const Workbench = lazy(() => import('./Workbench'))
const Chat = lazy(() => import('./Chat'))
const connectionError = 'Connection lost. Check the LaserLab server.'
const pages = [
  ['Overview', LayoutDashboard, Overview],
  ['Projects', FolderOpen, Projects],
  ['Live lab', Activity, Live],
  ['Findings', ScanSearch, Findings],
  ['Performance', ChartSpline, Performance],
  ['Visual tests', Layers2, Visual],
  ['Experiments', FlaskConical, Experiments],
  ['Benchmarks', Scale, Benchmarks],
  ['Reports', FileText, Reports],
  ['Settings', Settings2, Settings],
  ['New task', SquarePen, TaskStart],
] as const
function Unlock({ unlock }: { unlock: (key: string) => void }) {
  const [key, set] = useState('')
  return (
    <div className="center">
      <form
        className="panel auth stack"
        onSubmit={(e) => {
          e.preventDefault()
          unlock(key.trim())
        }}
      >
        <Brand />
        <LockKeyhole className="blue" />
        <h1>Private workspace</h1>
        <p>
          Open <strong>LaserLab.cmd</strong> to sign in on this computer, or enter the access code from{' '}
          <code>.data/workspace/access.txt</code>.
        </p>
        <input
          type="password"
          aria-label="Workspace access code"
          autoComplete="current-password"
          placeholder="Workspace access code"
          required
          value={key}
          onChange={(e) => set(e.target.value)}
        />
        <button className="primary">Unlock lab</button>
        <a className="link" href="/">
          <ArrowLeft />
          Back to LaserLab
        </a>
      </form>
    </div>
  )
}
export default function Lab() {
  const [state, setState] = useState<State>(),
    [run, setRun] = useState<Run>(),
    [locked, lock] = useState(false),
    [online, connect] = useState(true)
  const [pid, setPid] = useState(''),
    [id, setId] = useState(''),
    [view, show] = useState('Overview'),
    [device, setDevice] = useState<Device>('desktop')
  const [dialog, modal] = useState(''),
    [err, error] = useState('')
  const chatting = view === 'Tasks' || view === 'Chat' || view === 'Discuss audit'
  const {
    sidebar: mobile,
    toggle: menu,
    rootRef,
    drawerProps,
    triggerProps,
  } = useDrawer('workspace', !!state && !locked && !chatting)
  const updateReady = useUiUpdates(!!state && !locked && online)
  const [selection, pick] = useState('')
  const [streamVersion, restartStream] = useState(0)
  const [pendingCancel, setPendingCancel] = useState('')
  // A link can select a project and open a draft. Only the start button queues it.
  const draft = useRef(new URLSearchParams(location.search))
  const req = useRef(0)
  const firstOpen = useRef(true)
  const refresh = useCallback(async () => {
    const n = ++req.current
    try {
      const s = await api<State>('state')
      const preset = draft.current.get('audit')
      const prepared =
        preset && ['quick', 'deep', 'benchmark', 'task', 'review', 'prove'].includes(preset)
          ? s.projects.find((item) => item.id === draft.current.get('project'))
          : undefined
      const running = s.history.find((r) => active(r) && !r.plan.rollup)
      const p =
        pid || prepared?.id || running?.project.id || s.projects[0]?.id || s.history[0]?.project.id || ''
      const rid = id || s.history.find((r) => r.project.id === p)?.id || ''
      const r = rid ? await api<Run>('runs/' + rid) : undefined
      if (n !== req.current) return
      applyDirection(s.studio)
      setState(s)
      setPid(p)
      setId(rid)
      setRun(r)
      if (firstOpen.current && !preset && s.batch) show('Ecosystem')
      else if (firstOpen.current && !preset) show(running && !draft.current.has('chat') ? 'Live lab' : 'Chat')
      firstOpen.current = false
      if (draft.current.has('audit')) {
        draft.current = new URLSearchParams()
        history.replaceState(null, '', preset === 'ecosystem' ? '/lab?audit=ecosystem' : '/lab')
        if (preset === 'ecosystem') show('Ecosystem')
        else if (prepared && preset === 'task') show('New task')
        else if (prepared && preset && !active(r)) modal(preset === 'quick' ? 'audit' : preset)
        else
          error(
            prepared
              ? 'An audit is already active for this project.'
              : 'Could not open the requested audit setup.',
          )
      }
      lock(false)
      connect(true)
      error((message) => (message === connectionError ? '' : message))
      if (r) setDevice((d) => (r.plan.devices.includes(d) ? d : r.plan.devices[0]))
    } catch (e) {
      if (n !== req.current) return
      if ((e as Error).message === 'locked') {
        window.dispatchEvent(new Event('laserlab-lock'))
        lock(true)
      } else {
        connect(false)
        error(connectionError)
      }
    }
  }, [pid, id])
  async function cancelAudit(r: Run) {
    if (!active(r) || pendingCancel === r.id || r.cancelRequestedAt) return
    setPendingCancel(r.id)
    try {
      await api(base(r) + '/cancel', {}, AbortSignal.timeout(8000))
      setRun((current) =>
        current?.id === r.id && active(current)
          ? { ...current, cancelRequestedAt: current.cancelRequestedAt ?? Date.now() }
          : current,
      )
    } catch (e) {
      error(
        (e as Error).name === 'TimeoutError'
          ? 'Cancellation was not confirmed. Check the connection and try again.'
          : (e as Error).message,
      )
    } finally {
      setPendingCancel('')
      if (activeSelection.current === r.id) void refresh()
    }
  }
  const activeSelection = useRef(id)
  activeSelection.current = id
  useEffect(() => {
    if (!run?.cancelRequestedAt || !active(run)) return
    const timer = setInterval(refresh, 1500)
    return () => clearInterval(timer)
  }, [run?.cancelRequestedAt, run?.status, refresh])
  const unlock = async (key: string) => {
    try {
      await api('/session', { key })
      error('')
      await refresh()
    } catch {
      lock(true)
      error('Workspace code was not accepted.')
    }
  }
  useEffect(() => {
    if (!document.querySelector('.auditDialog, .taskStart')) document.title = 'Workspace · LaserLab'
    const key = new URLSearchParams(location.hash.slice(1)).get('access')
    if (key) {
      history.replaceState(null, '', '/lab')
      void unlock(key)
    } else if (!locked) void refresh()
  }, [refresh])
  useEffect(() => {
    if (!state || locked) return
    let timer: number | undefined
    let retry: number | undefined
    const stream = new EventSource('/api/events')
    stream.addEventListener('pulse', (event) => {
      const { id, model, index, stats }: ModelPulse = JSON.parse(event.data)
      setRun((current) => {
        if (current?.id !== id || !active(current) || current.cancelRequestedAt) return current
        const result = current.results.find((m) => m.model === model)
        const request = result?.requests?.[index]
        if (!request || request.end || (request.lastPacket ?? 0) > (stats.lastPacket ?? 0)) return current
        const requests = result!.requests!.map((r, i) => (i === index ? { ...r, ...stats } : r))
        return { ...current, results: current.results.map((m) => (m === result ? { ...m, requests } : m)) }
      })
    })
    stream.onmessage = () => {
      emitLiveUpdate()
      if (!timer)
        timer = window.setTimeout(() => {
          timer = undefined
          void refresh()
        }, 150)
    }
    stream.onerror = () => {
      connect(false)
      void refresh()
      // A non-200 gateway reply can permanently close EventSource. Reopen only
      // closed streams. The browser reconnects transient failures on its own.
      if (stream.readyState === EventSource.CLOSED)
        retry = window.setTimeout(() => restartStream((n) => n + 1), 5000)
    }
    window.addEventListener('online', refresh)
    return () => {
      window.removeEventListener('online', refresh)
      stream.close()
      clearTimeout(timer)
      clearTimeout(retry)
    }
  }, [!!state, locked, refresh, streamVersion])
  useEffect(() => {
    if (!err) return
    const t = setTimeout(() => error(''), 6500)
    return () => clearTimeout(t)
  }, [err])
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        modal('')
      }
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [])
  function go(v: string) {
    if (v === 'Ecosystem' || view === 'Ecosystem')
      history.replaceState(null, '', v === 'Ecosystem' ? '/lab?audit=ecosystem' : '/lab')
    show(v)
    menu(false)
    modal('')
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  function select(p: string, rid = '', v = 'Overview') {
    if (pid !== p || rid !== id) setRun(undefined)
    setPid(p)
    pick('')
    setId(rid)
    go(v)
    if (pid === p && rid === id) void refresh()
  }
  const toast = err && (
    <button className="toast" onClick={() => error('')}>
      {err}
      <X />
    </button>
  )
  if (locked)
    return (
      <>
        <Unlock unlock={unlock} />
        {toast}
      </>
    )
  if (!state)
    return (
      <div className="center">
        <Brand />
        {toast}
        {!online && <button onClick={refresh}>Reconnect</button>}
      </div>
    )
  const project = state.projects.find((p) => p.id === pid)
  const historyList = state.history.filter((s) => s.project.id === pid)
  const portfolio = view === 'Ecosystem'
  const Page = portfolio ? Portfolio : (pages.find((p) => p[0] === view)?.[2] ?? Overview)
  const busy = state.history.filter((r) => active(r) && !r.plan.rollup)
  const starting = view === 'New task'
  const stopping = !!run && active(run) && (pendingCancel === run.id || !!run.cancelRequestedAt)
  const repoOnly = project?.kind === 'repository' && !run?.plan.browserChecks && !run?.baseline.length
  return (
    <context.Provider
      value={{
        selection,
        pick,
        project,
        state,
        run,
        device,
        setDevice,
        view,
        go,
        select,
        modal,
        refresh,
        error,
      }}
    >
      <ActivityProvider key={state.workspaceId}>
        <div className="app" ref={rootRef}>
          {chatting ? (
            <Suspense fallback={<div className="center">Opening chat…</div>}>
              {view === 'Tasks' ? <Workbench /> : <Chat updateReady={updateReady} />}
            </Suspense>
          ) : (
            <>
              {mobile && <div className="dim" onClick={() => menu(false)} />}
              <aside className={mobile ? 'visible' : ''} {...drawerProps}>
                <Brand />
                <button
                  type="button"
                  className="drawerClose"
                  data-close-drawer
                  aria-label="Close navigation"
                  onClick={() => menu(false)}
                >
                  <X />
                </button>
                {portfolio ? (
                  <button className="projectPick" onClick={() => modal('switch')}>
                    <span className="avatar">
                      <Orbit />
                    </span>
                    <span>All projects</span>
                    <ChevronsUpDown />
                  </button>
                ) : (
                  <button className="projectPick" onClick={() => modal('switch')}>
                    <span className="avatar">{project?.name.slice(0, 1) ?? '+'}</span>
                    <span>{project?.name || 'Add project'}</span>
                    <ChevronsUpDown />
                  </button>
                )}
                <nav>
                  <button onClick={() => go('Chat')}>
                    <MessageCircle />
                    Chat
                  </button>
                  <button className={starting ? 'chosen' : ''} onClick={() => go('New task')}>
                    <SquarePen />
                    New task
                  </button>
                  {(state.ecosystem.length > 0 || portfolio) && (
                    <button className={portfolio ? 'chosen' : ''} onClick={() => go('Ecosystem')}>
                      <Orbit />
                      Ecosystem{state.batch && <span className="dot" />}
                    </button>
                  )}
                  {pages.slice(0, -1).map(([v, I], i) =>
                    repoOnly && (v === 'Performance' || v === 'Visual tests') ? null : (
                      <div key={v}>
                        {i === 2 && <div className="group">Analysis</div>}
                        {i === 7 && <div className="group">Workspace</div>}
                        <button className={view === v ? 'chosen' : ''} onClick={() => go(v)}>
                          <I />
                          {v}
                          {v === 'Live lab' && busy.length > 0 && <span className="dot" />}
                        </button>
                      </div>
                    ),
                  )}
                </nav>
                <Publisher />
                <div className="sideFoot">
                  <Radio />
                  <div>
                    <strong>{online ? 'Local engine' : 'Reconnecting'}</strong>
                    <small>
                      {busy.length
                        ? busy.length + ' in queue or running'
                        : state.ready
                          ? 'Fortytwo key set'
                          : 'Browser tests ready'}
                    </small>
                  </div>
                </div>
              </aside>
              <div className="main">
                <header className="crumb spread">
                  <div className="flex">
                    <button
                      {...triggerProps}
                      aria-label="Open navigation"
                      className="hamb"
                      onClick={() => menu(true)}
                    >
                      <Menu />
                    </button>
                    <span>
                      {portfolio || view === 'Settings' ? 'Workspace' : project?.name || 'Workspace'}
                    </span>
                    <ChevronRight />
                    {view}
                  </div>
                  {portfolio || view === 'Settings' ? (
                    <span className="muted">The Emonad Foundation</span>
                  ) : starting ? (
                    <button className="link" onClick={() => modal('new')}>
                      <Plus />
                      Add project
                    </button>
                  ) : (
                    historyList.length > 0 && (
                      <label className="runPicker">
                        <History />
                        <select
                          aria-label="Audit history"
                          value={id}
                          onChange={(e) => select(pid, e.target.value, view)}
                        >
                          {historyList.map((h) => (
                            <option key={h.id} value={h.id}>
                              {uid(h.id)} · {date(h.start)}
                              {active(h) ? ' · ' + h.status : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                    )
                  )}
                </header>
                <main className="body">
                  {portfolio ? (
                    <Portfolio />
                  ) : (
                    <>
                      {!starting && (
                        <div className="titlebar spread">
                          <div>
                            <h1>{view === 'Overview' ? 'Audit overview' : view}</h1>
                            {run && !['Projects', 'Settings'].includes(view) && (
                              <div className="byline flex">
                                <Status status={stopping ? 'cancelling' : run.status} />
                                <span>{run.project.environment}</span>
                                <span className="mono">{run.hash?.slice(0, 9) || uid(run.id)}</span>
                              </div>
                            )}
                          </div>
                          {view === 'Settings' ? (
                            <button onClick={() => go('Chat')}>Back to chat</button>
                          ) : view === 'Projects' || !project ? (
                            <button className="primary" onClick={() => modal('new')}>
                              <Plus />
                              Add project
                            </button>
                          ) : active(run) ? (
                            <button
                              className="stopAudit"
                              disabled={stopping}
                              onClick={() => cancelAudit(run!)}
                            >
                              <Square />
                              {stopping ? 'Cancelling…' : 'Cancel audit'}
                            </button>
                          ) : (
                            <button
                              className="primary"
                              onClick={() => modal(view === 'Benchmarks' ? 'benchmark' : 'audit')}
                            >
                              <Play />{' '}
                              {view === 'Benchmarks'
                                ? 'Compare models'
                                : project.kind === 'repository'
                                  ? 'New task'
                                  : 'New audit'}
                            </button>
                          )}
                        </div>
                      )}
                      {state.batch && (
                        <button className="notice" onClick={() => go('Ecosystem')}>
                          <Orbit />
                          View ecosystem audit
                          <ChevronRight />
                        </button>
                      )}
                      {busy.length > 0 && (!active(run) || starting) && (
                        <button
                          className="notice"
                          onClick={() => select(busy[0].project.id, busy[0].id, 'Live lab')}
                        >
                          <Activity />
                          View active audit · {busy[0].project.name}
                          <ChevronRight />
                        </button>
                      )}
                      {!starting && view !== 'Settings' && run?.error && (
                        <div className="notice red">{run.error}</div>
                      )}
                      {!starting && stopping && (
                        <div role="status" className="notice">
                          {run?.cancelRequestedAt
                            ? 'Stopping the worker and saving completed evidence…'
                            : 'Sending cancellation request…'}
                        </div>
                      )}
                      {!starting &&
                        run?.status === 'cancelled' &&
                        !['Projects', 'Settings'].includes(view) && (
                          <div role="status" className="notice wrapLine">
                            <span>
                              Audit cancelled.{' '}
                              {run.results.some((m) => m.reviews?.length)
                                ? 'Completed reviews are in Findings. '
                                : ''}
                              {charges(run.results).reserved > 0 &&
                                'Final usage is unavailable. The outstanding amount is a budget hold. Check Fortytwo for the actual charge.'}
                            </span>
                            {project?.kind === 'repository' && !run.plan.verifyFrom && (
                              <button onClick={() => modal('retry')}>Prepare rerun</button>
                            )}
                          </div>
                        )}
                      {!starting && run?.status === 'partial' && !['Projects', 'Settings'].includes(view) && (
                        <div className="notice amber wrapLine" role="status">
                          <span>
                            Model analysis incomplete. Local evidence is saved.{' '}
                            {run.results.find((m) => m.error)?.error}
                          </span>
                          {project?.kind === 'repository' && (
                            <button onClick={() => modal('retry')}>Prepare rerun</button>
                          )}
                        </div>
                      )}
                      {run || ['Projects', 'Settings', 'New task'].includes(view) ? (
                        <Page key={starting ? pid : run?.id || view} />
                      ) : (
                        <div className="panel">
                          <Empty title={project ? 'Ready for the first audit' : 'Connect your first project'}>
                            <p>
                              {project
                                ? project.kind === 'repository'
                                  ? 'Set a goal to inspect this repository.'
                                  : 'Start a new audit to collect browser evidence.'
                                : 'Choose a repository, static build folder or authorized HTTPS address.'}
                            </p>
                            <button onClick={() => modal(project ? 'audit' : 'new')}>
                              {project ? 'Configure audit' : 'Add project'}
                            </button>
                          </Empty>
                        </div>
                      )}
                    </>
                  )}
                </main>
              </div>
            </>
          )}
          {dialog && <Forms dialog={dialog} />}
          {toast}
        </div>
      </ActivityProvider>
    </context.Provider>
  )
}
