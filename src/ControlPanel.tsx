import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  AppWindow,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  CircleAlert,
  Download,
  Eye,
  Paperclip,
  Play,
  Square,
  Globe2,
  Keyboard,
  LoaderCircle,
  Monitor,
  MousePointer2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react'
import type { ControlAction, ControlSession, ControlTarget, ControlView } from '../control'
import { availableBudget } from '../shared'
import { api, money, useLab, workspaceFunds } from './context'
import {
  browserMission,
  browserStepCap,
  browserSteps,
  controlPreset,
  type ControlLaunch,
} from './controlIntent'
import './controlPanel.css'

type Kind = ControlTarget['kind']
type WindowInfo = { id: string; name: string }
type Tab = 'Controls' | 'Laser Blue' | 'Activity'
type Running = 'open' | 'windows' | 'view' | 'act' | 'plan' | 'approve' | 'close' | 'test'
type Perform = (action: ControlAction) => void
const keys = [
  'Enter',
  'Escape',
  'Tab',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'w',
  'a',
  's',
  'd',
]
const native = (kind: Kind) => kind === 'windows' || kind === 'desk'
const token = ({ id, revision }: ControlSession) => ({ id, revision })
const disconnect = (session: ControlSession) => api('control/close', token(session))
const isolated = (kind: Kind) => kind === 'project' || kind === 'demo'
const demoGoal =
  'Type Nova into Pilot name, select Europa, click Launch mission and report the mission status.'
const isWeb = (value: string) => {
  try {
    const url = new URL(value)
    return (
      /^https:\/\//i.test(value) &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^[\w.-]+\.[a-z]{2,}$/i.test(url.hostname) &&
      !/[?#\\\s]/.test(value)
    )
  } catch {
    return false
  }
}
const actionLabels = (a: ControlAction, view: ControlView) => {
  if (a.type === 'point')
    return (
      'Tap canvas at ' +
      Math.round(a.x * 100) +
      '% from the left and ' +
      Math.round(a.y * 100) +
      '% from the top'
    )
  if (a.type === 'click' || a.type === 'type') {
    const control = view.controls.find((item) => item.id === a.id)
    const label = control?.label || control?.role || a.id
    return a.type === 'click' ? 'Click “' + label + '”' : 'Replace text in “' + label + '”'
  }
  if (a.type === 'key') return 'Press ' + a.key
  if (a.type === 'scroll') return 'Scroll ' + (a.delta < 0 ? 'up ' : 'down ') + Math.abs(a.delta) + ' pixels'
  return a.type === 'back' ? 'Go back' : 'Wait for the page'
}

function ControlList({
  view,
  act,
  computer,
  busy,
}: {
  view: ControlView
  act: Perform
  computer: boolean
  busy: boolean
}) {
  const [search, find] = useState('')
  const [drafts, edit] = useState<Record<string, string>>({})
  const fields = view.controls.filter((c) =>
    (c.role + ' ' + c.label).toLowerCase().includes(search.trim().toLowerCase()),
  )
  return (
    <div className="ctlControls">
      {view.controls.length > 8 && (
        <input
          aria-label="Find controls"
          type="search"
          placeholder="Find a button or field"
          value={search}
          onChange={(e) => find(e.target.value)}
        />
      )}
      {!fields.length && (
        <small>
          {search ? 'No matching controls.' : 'No supported controls. Refresh after the view changes.'}
        </small>
      )}
      {fields.map((c) => {
        const name = c.label || c.role
        const value = drafts[c.id] ?? ''
        return c.canType ? (
          <form
            className="ctlField"
            key={c.id}
            onSubmit={(e) => {
              e.preventDefault()
              if (value.trim()) act({ type: 'type', id: c.id, text: value })
            }}
          >
            <label>
              {name}
              <input
                aria-label={name}
                disabled={busy}
                autoComplete="off"
                placeholder="Replace text"
                maxLength={computer ? 256 : 500}
                value={value}
                onChange={(e) => edit({ ...drafts, [c.id]: e.target.value })}
              />
            </label>
            <button type="submit" disabled={busy || !value.trim()}>
              Type
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="ctlClick"
            key={c.id}
            aria-label={name}
            disabled={busy}
            onClick={() => act({ type: 'click', id: c.id })}
          >
            <MousePointer2 aria-hidden="true" />
            <span>
              {name}
              <small>{c.role}</small>
            </span>
            <ArrowRight />
          </button>
        )
      })}
      {computer && (
        <small>
          Only the listed controls can be used. Enter plain text without passwords, paths or links.
        </small>
      )}
    </div>
  )
}

function Viewer({
  point,
  view,
  act,
  computer,
  busy,
}: {
  view: ControlView
  act: Perform
  computer: boolean
  busy: boolean
  point?: { x: number; y: number }
}) {
  const [key, pick] = useState(keys[0])
  const [ready, loaded] = useState(false)
  const tappable = view.controls.some((c) => c.role === 'canvas')
  const hasFrame = !computer && !!view.image?.startsWith('data:image/')
  return (
    <div className="ctlViewer">
      <div className="ctlWindow">
        {computer ? <AppWindow /> : <Globe2 />}
        <div>
          <bdi>{view.title || 'Untitled'}</bdi>
          {view.url && (
            <small>
              <bdi>{view.url}</bdi>
            </small>
          )}
        </div>
      </div>
      {hasFrame ? (
        <>
          <button
            className="ctlFrame"
            type="button"
            aria-label="Tap visible canvas"
            title="Tap only a visible canvas. For buttons and fields, use Controls."
            disabled={!ready || busy || !tappable}
            onClick={(e) => {
              const img = e.currentTarget.querySelector('img')!
              if (!img.complete || !img.naturalWidth || !tappable) return
              const box = img.getBoundingClientRect()
              const x = e.detail ? (e.clientX - box.left) / box.width : 0.5
              const y = e.detail ? (e.clientY - box.top) / box.height : 0.5
              if (x < 0 || x > 1 || y < 0 || y > 1) return
              act({ type: 'point', x, y })
            }}
          >
            <span>
              <img
                src={view.image}
                alt="Current browser view"
                draggable={false}
                onLoad={() => loaded(true)}
              />
              {point && <i style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }} />}
            </span>
          </button>
          <small className="ctlHint">
            <MousePointer2 />
            {tappable
              ? 'Tap a visible canvas only. Use Controls for buttons and fields.'
              : 'Use Controls for buttons and fields. Only visible canvases accept taps.'}
          </small>
        </>
      ) : (
        <div className="ctlTranscript" role="region" aria-label="Window text" tabIndex={0}>
          <span>{computer ? 'Window text' : 'Page text'}</span>
          <bdi>{view.text || 'No readable text in this view.'}</bdi>
        </div>
      )}
      {!computer && (
        <div className="ctlToolbar">
          <button disabled={busy} title="Go back" aria-label="Go back" onClick={() => act({ type: 'back' })}>
            <ArrowLeft />
          </button>
          <button
            disabled={busy}
            title="Scroll up"
            aria-label="Scroll up"
            onClick={() => act({ type: 'scroll', delta: -540 })}
          >
            <ArrowUp />
          </button>
          <button
            disabled={busy}
            title="Scroll down"
            aria-label="Scroll down"
            onClick={() => act({ type: 'scroll', delta: 540 })}
          >
            <ArrowDown />
          </button>
          <div className="ctlKeys">
            <select
              aria-label="Browser key"
              disabled={busy}
              value={key}
              onChange={(e) => pick(e.target.value)}
            >
              {keys.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <button disabled={busy} aria-label="Send key" onClick={() => act({ type: 'key', key })}>
              <Keyboard />
              <span>Send key</span>
            </button>
          </div>
        </div>
      )}
      {!!view.errors?.length && (
        <details className="ctlWarnings">
          <summary>
            <CircleAlert />
            {view.errors.length} browser {view.errors.length === 1 ? 'error' : 'errors'}
            <ChevronDown />
          </summary>
          {view.errors.map((v, i) => (
            <small key={i}>{v}</small>
          ))}
        </details>
      )}
    </div>
  )
}

// Export one local, script-free snapshot. Page content must never become active HTML.
function downloadReport(view: ControlView, log: string[]) {
  const html = document.implementation.createHTMLDocument('LaserLab · Session report')
  const encoding = html.createElement('meta')
  encoding.setAttribute('charset', 'utf-8')
  html.head.prepend(encoding)
  const policy = html.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
  html.head.append(policy)
  const style = html.createElement('style')
  style.textContent =
    'body{max-width:920px;margin:4vh auto;background:#0e1520;color:#eef6ff;padding:20px;font:16px/1.5 system-ui;overflow-wrap:anywhere}img{max-width:100%;border-radius:10px}h2{color:#9ed5ff;font-size:18px}pre{white-space:pre-wrap}small{color:#b8cde7}'
  html.head.append(style)
  const add = (tag: string, text: string) => {
    const node = html.createElement(tag)
    node.textContent = text
    html.body.append(node)
  }
  add('small', 'LaserLab · Session report · ' + new Date().toISOString())
  add('h1', view.title || 'Untitled')
  if (view.url) add('p', view.url)
  if (view.image && /^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+=*$/.test(view.image)) {
    const img = html.createElement('img')
    img.src = view.image
    img.alt = 'Last observed browser view'
    html.body.append(img)
  }
  add('h2', 'Observed text')
  add('pre', view.text || 'No readable text.')
  if (view.errors?.length) {
    add('h2', 'Browser errors')
    add('pre', view.errors.join('\n'))
  }
  add('h2', 'Session activity')
  add('pre', log.join('\n'))
  const url = URL.createObjectURL(
    new Blob(['<!doctype html>', html.documentElement.outerHTML], { type: 'text/html;charset=utf-8' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = 'laserlab-session-' + Date.now() + '.html'
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}

type Props = ControlLaunch & {
  prompt?: string
  close: () => void
  onAttach?: (view: ControlView, log: string[]) => void | Promise<void>
}
export function ControlPanel({ project, prompt, request, targetKind, handsFree, close, onAttach }: Props) {
  const { state, refresh } = useLab()
  const repos = state.projects.filter((p) => p.kind === 'repository')
  const selected = repos.find((p) => p.id === project)
  const [task] = useState(() =>
    request && targetKind ? controlPreset(request, targetKind, !!selected) : undefined,
  )
  const funds = availableBudget(state.settings, state.spent, state.reserved)
  const [mission] = useState(() => {
    if (!handsFree || targetKind !== 'browser' || !request || !state.ready) return
    const launch = browserMission(request, selected?.id)
    const steps = browserSteps(funds)
    return launch && steps ? { ...launch, steps } : undefined
  })
  const [kind, setKind] = useState<Kind>(task?.kind ?? (selected ? 'project' : 'demo'))
  const [site, address] = useState(task?.site ?? '')
  const [repo, choose] = useState(selected?.id ?? (task ? '' : (repos[0]?.id ?? '')))
  const [windowId, pickWindow] = useState('')
  const [windows, setWindows] = useState<WindowInfo[]>()
  const [tab, switchTo] = useState<Tab>('Controls')
  const [goal, setGoal] = useState(task?.goal ?? (prompt && prompt.length <= 1000 ? prompt : ''))
  const [vision, share] = useState(false)
  const [manual, setManual] = useState(false)
  const [test, testMode] = useState(false)
  const [limit, setLimit] = useState(3)
  const [progress, status] = useState('')
  const [stopping, setStopping] = useState(false)
  const stopped = useRef(false)
  const review = useRef<HTMLDivElement>(null)
  const split = useRef<HTMLDivElement>(null)
  const report = useRef<HTMLDivElement>(null)
  const [session, display] = useState<ControlSession>()
  const [ignored, dismiss] = useState<number>()
  const [running, setRunning] = useState<Running>()
  const [automatic, setAutomatic] = useState(!!mission)
  const [error, warn] = useState('')
  const live = useRef<ControlSession | undefined>(undefined)
  const pending = useRef(false)
  const disposed = useRef(false)
  const computer = native(session?.target.kind ?? kind)
  const busy = !!running
  const instruction = goal.trim().replace(/[\t\r\n]+/g, ' ')
  const value = kind === 'web' ? site.trim() : kind === 'project' ? repo : kind === 'windows' ? windowId : ''
  const canOpen = kind === 'web' ? isWeb(value) : (kind !== 'windows' && kind !== 'project') || !!value
  useEffect(() => {
    disposed.current = false
    return () => {
      disposed.current = true
      stopped.current = true
      const last = live.current
      live.current = undefined
      if (last) void disconnect(last).catch(() => {})
    }
  }, [])

  // Consume the launch once, even under React's development effect replay.
  // A target change, retry or budget increase must never start another run.
  useEffect(() => {
    if (!mission) return
    let active = true
    queueMicrotask(() => {
      if (active) void runTest(mission)
    })
    return () => {
      active = false
    }
  }, [])

  function select(next: Kind) {
    setKind(next)
    setWindows(undefined)
    pickWindow('')
    warn('')
  }
  async function run(op: Exclude<Running, 'test'>, action?: ControlAction) {
    if (pending.current || disposed.current) return
    const previous = live.current
    if (!previous && op !== 'open' && op !== 'windows') return
    pending.current = true
    setRunning(op)
    warn('')
    status('')
    if (op === 'plan') dismiss(previous?.revision)
    try {
      if (op === 'windows') {
        const list = await api<WindowInfo[]>('control/windows')
        if (!disposed.current) {
          pickWindow('')
          setWindows(list)
        }
        return
      }
      if (op === 'close' && previous) {
        await disconnect(previous)
        live.current = undefined
        if (!disposed.current) {
          display(undefined)
          share(false)
          testMode(false)
          setManual(false)
          status('')
          dismiss(undefined)
          switchTo('Controls')
          if (!task) setGoal('')
          select(kind)
        }
        return
      }
      const body =
        op === 'open'
          ? { target: { kind, value } }
          : {
              ...token(previous!),
              ...(op === 'act' ? { action } : {}),
              ...(op === 'plan' ? { goal: instruction, vision: includeImage } : {}),
            }
      const next = await api<ControlSession>('control/' + op, body)
      if (disposed.current) {
        if (op === 'open') void disconnect(next).catch(() => {})
        return
      }
      live.current = next
      display(next)
      dismiss(undefined)
      setManual(op === 'act')
      if (op === 'act' || op === 'plan') {
        switchTo(op === 'act' ? 'Controls' : 'Laser Blue')
        testMode(false)
      }
      if (op === 'open') {
        if (!goal && !task)
          setGoal(
            next.target.kind === 'demo'
              ? demoGoal
              : next.target.kind === 'desk'
                ? 'Type Hello into Message and click Show message.'
                : '',
          )
        switchTo(task && instruction ? 'Laser Blue' : 'Controls')
      }
    } catch (e) {
      if (!disposed.current) {
        if (op === 'approve' || op === 'view') dismiss(previous?.revision)
        warn((e as Error).message)
      }
    } finally {
      pending.current = false
      if (!disposed.current) {
        setRunning(undefined)
        if (op === 'plan') refresh()
      }
    }
  }
  const act = (action: ControlAction) => void run('act', action)
  const proposal = session?.proposal && ignored !== session.revision ? session.proposal : undefined
  const canTest = !!session && isolated(session.target.kind)
  const includeImage = !computer && vision && !!session?.view.image
  const cap = includeImage ? 0.04 : browserStepCap
  const total = cap * (automatic && mission ? mission.steps : test && canTest ? limit : 1)
  const hasBudget = funds + 1e-9 >= total
  const allowed = state.ready && hasBudget && !!instruction
  const evidence = session
    ? [
        ...session.log,
        ...(progress && running !== 'test' ? [progress] : []),
        ...(proposal?.done ? ['Laser Blue reported “' + proposal.summary + '”'] : []),
      ]
    : []

  useEffect(() => {
    const summary = review.current ?? report.current
    summary?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }, [proposal, tab, running])

  async function runTest(launch?: NonNullable<typeof mission>) {
    if (
      pending.current ||
      disposed.current ||
      !allowed ||
      (launch
        ? live.current ||
          launch.goal !== instruction ||
          launch.target.kind !== kind ||
          launch.target.value !== value
        : !test || !session || live.current !== session || !isolated(session.target.kind))
    )
      return
    pending.current = true
    stopped.current = false
    setStopping(false)
    split.current?.scrollTo({ top: 0, behavior: 'instant' })
    setRunning('test')
    setManual(false)
    warn('')
    dismiss(session?.revision)
    const steps = launch?.steps ?? limit
    const title = launch ? 'Hands-free task' : 'Test'
    let current = session
    let requests = 0
    let applied = 0
    let result = 'Step limit reached.'
    const update = (next: ControlSession) => {
      if (
        !current ||
        next.id !== current.id ||
        next.target.kind !== current.target.kind ||
        next.target.value !== current.target.value ||
        next.revision <= current.revision
      )
        throw Error('The test view changed. Reopen the session.')
      current = next
      live.current = next
      display(next)
    }
    try {
      if (launch) {
        status('Opening isolated browser…')
        const opened = await api<ControlSession>('control/open', { target: launch.target })
        if (
          disposed.current ||
          opened.target.kind !== launch.target.kind ||
          opened.target.value !== launch.target.value
        ) {
          void disconnect(opened).catch(() => {})
          if (disposed.current) return
          throw Error('The browser target changed. Open it manually to review.')
        }
        live.current = current = opened
        display(opened)
        switchTo('Laser Blue')
      }
      if (!current) return
      for (let i = 1; i <= steps && !stopped.current && !disposed.current; i++) {
        status('Step ' + i + ' of ' + steps + ' · Asking Laser Blue…')
        requests++
        const planned = await api<ControlSession>('control/plan', {
          ...token(current),
          goal: instruction,
          vision: launch ? false : includeImage,
        })
        if (disposed.current) return
        update(planned)
        if (stopped.current) break
        const p = planned.proposal
        if (!p) throw Error('No step received. Check the view.')
        if (p.fromGoal) {
          result = title + ' paused. Review the exact step from your request.'
          dismiss(undefined)
          switchTo('Laser Blue')
          break
        }
        if (p.done || !p.action) {
          result = p.done ? 'Laser Blue reported completion.' : 'No action suggested.'
          dismiss(undefined)
          switchTo('Laser Blue')
          break
        }
        status('Step ' + i + ' of ' + steps + ' · ' + actionLabels(p.action, planned.view))
        const next = await api<ControlSession>('control/approve', token(planned))
        if (disposed.current) return
        update(next)
        applied++
      }
    } catch (e) {
      result = title + ' paused.'
      if (!disposed.current) warn((e as Error).message)
    } finally {
      pending.current = false
      if (!disposed.current) {
        if (current && (stopped.current || (current.proposal?.action && !current.proposal.fromGoal)))
          dismiss(current.revision)
        const receipt = launch
          ? ' · ' + requests + '/' + steps + ' steps · ' + money(steps * browserStepCap) + ' cap'
          : '.'
        status(
          (stopped.current ? title + ' stopped.' : result) +
            ' ' +
            applied +
            (applied === 1 ? ' action applied' : ' actions applied') +
            receipt,
        )
        setAutomatic(false)
        setRunning(undefined)
        refresh()
      }
    }
  }

  const card = session && proposal && running !== 'test' && (
    <div className="ctlProposal" role="status" ref={review}>
      <strong>
        {manual
          ? 'Review action'
          : proposal.fromGoal
            ? 'From your request · Review needed'
            : proposal.done
              ? 'Laser Blue’s report'
              : proposal.action
                ? 'Suggested action'
                : 'No action suggested'}
      </strong>
      {!manual && (
        <p>
          <bdi>{proposal.summary}</bdi>
        </p>
      )}
      {proposal.action && !proposal.done && (
        <>
          <div className="ctlIntent">
            <bdi>{actionLabels(proposal.action, session.view)}</bdi>
            {proposal.action.type === 'type' && <code>{proposal.action.text}</code>}
          </div>
          <div className="ctlDecision">
            <button disabled={busy} onClick={() => dismiss(session.revision)}>
              Dismiss
            </button>
            <button className="primary" disabled={busy} onClick={() => void run('approve')}>
              <Check />
              Approve step
            </button>
          </div>
        </>
      )}
    </div>
  )
  const WindowIcon = computer ? Monitor : Globe2
  return (
    <div className={'ctlPanel ' + (session ? 'ctlLive' : 'ctlSetup')} onKeyDown={(e) => e.stopPropagation()}>
      <header className="ctlHead">
        <div className="ctlLogo">
          <WindowIcon />
        </div>
        <h2>{session ? (computer ? 'Computer control' : 'Browser control') : 'Browser & computer'}</h2>
        {session && (
          <button className="ctlSwitch" disabled={busy} onClick={() => void run('close')}>
            Change target
          </button>
        )}
        <button aria-label="Close control panel" className="ctlClose" onClick={close}>
          <X />
        </button>
      </header>
      {running === 'test' && (
        <div className="ctlProgress">
          <LoaderCircle />
          <span role="status">
            {automatic && 'Hands-free · ' + money(total) + ' cap · '}
            {stopping ? 'Stopping after the pending request…' : progress}
          </span>
          <button
            disabled={stopping}
            onClick={() => {
              stopped.current = true
              setStopping(true)
            }}
          >
            <Square />
            Stop
          </button>
        </div>
      )}
      {error && (
        <div className="ctlError" role="alert">
          <CircleAlert />
          <span>{error}</span>
          <button aria-label="Dismiss error" onClick={() => warn('')}>
            <X />
          </button>
        </div>
      )}
      {!session ? (
        <div className="ctlLaunch">
          {handsFree && task && !automatic && (
            <small role="status">
              {progress ||
                (!state.ready || funds < browserStepCap
                  ? 'Hands-free paused. Check the Fortytwo connection and allow at least $0.01 per step.'
                  : 'Review this target first. Hands-free runs only in browser practice or a selected project.')}
            </small>
          )}
          <div className="ctlModes" role="group" aria-label="Control mode">
            <button disabled={busy} aria-pressed={!computer} onClick={() => select('demo')}>
              <Globe2 />
              Browser
            </button>
            <button disabled={busy} aria-pressed={computer} onClick={() => select('desk')}>
              <Monitor />
              Computer
            </button>
          </div>
          <div className="ctlTargets" role="group" aria-label="Target">
            {(computer ? (['desk', 'windows'] as const) : (['demo', 'web', 'project'] as const)).map((k) => (
              <button key={k} disabled={busy} aria-pressed={k === kind} onClick={() => select(k)}>
                {k === 'web'
                  ? 'Web'
                  : k === 'project'
                    ? 'Project'
                    : k === 'windows'
                      ? 'Open windows'
                      : 'Practice'}
              </button>
            ))}
          </div>
          {kind === 'demo' && (
            <div className="ctlPractice">
              <div className="ctlOrbit" aria-hidden="true">
                <i />
                <i />
              </div>
              <strong>Mission control</strong>
              <p>
                {task
                  ? 'Use the offline simulator to set a pilot, choose a destination and launch.'
                  : demoGoal}
              </p>
            </div>
          )}
          {kind === 'desk' && (
            <div className="ctlPractice">
              <div className="ctlOrbit" aria-hidden="true">
                <i />
                <i />
              </div>
              <strong>Practice on Windows</strong>
              <p>
                Open a temporary practice window on the host PC. Type into Message and press Show message.
                Closing this session closes the practice window.
              </p>
            </div>
          )}
          {kind === 'web' && (
            <>
              <label>
                Public HTTPS address
                <input
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://example.org/"
                  value={site}
                  disabled={busy}
                  onChange={(e) => address(e.target.value)}
                />
              </label>
              {!!site.trim() && !isWeb(site.trim()) && (
                <small className="amber">
                  Enter a public HTTPS domain without credentials, custom ports, a query or a fragment.
                </small>
              )}
              <p>
                A separate browser loads the site on the host PC. Same-origin reads only. Sign-ins, form
                submissions and downloads are blocked.
              </p>
            </>
          )}
          {kind === 'project' && (
            <>
              {repos.length ? (
                <label>
                  Repository
                  <select disabled={busy} value={repo} onChange={(e) => choose(e.target.value)}>
                    {!repo && (
                      <option value="" disabled>
                        Choose a project
                      </option>
                    )}
                    {repos.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p>Connect a folder in chat to use its browser preview.</p>
              )}
              <p>
                Open an isolated snapshot of the files on disk. Your preview session stays unchanged. The
                project needs an index.html at its root.
              </p>
            </>
          )}
          {kind === 'windows' && (
            <>
              <p>
                Connect to one supported app on the host PC. Only named buttons, blank fields and limited
                status text are available. Sensitive, system, browser, terminal and elevated windows, dialogs
                and passwords are excluded. Existing apps stay open.
              </p>
              <button disabled={busy} onClick={() => void run('windows')}>
                <AppWindow />
                {running === 'windows' ? 'Listing…' : 'List open windows'}
              </button>
              {windows?.length ? (
                <label>
                  Window
                  <select disabled={busy} value={windowId} onChange={(e) => pickWindow(e.target.value)}>
                    <option value="" disabled>
                      Choose a window
                    </option>
                    {windows.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                windows && (
                  <small role="status">
                    No supported windows found. Open Calculator on the host PC and list windows again.
                  </small>
                )
              )}
            </>
          )}
          {task && (
            <label className="ctlTask">
              Goal from chat
              <textarea
                aria-label="Goal from chat"
                value={goal}
                rows={3}
                maxLength={1000}
                placeholder={
                  computer ? 'Describe a button or field to try…' : 'What should Laser Blue check?'
                }
                disabled={busy}
                onChange={(e) => setGoal(e.target.value)}
              />
            </label>
          )}
          <small>
            {computer
              ? 'Use buttons and text fields in one window. No desktop capture.'
              : 'Use a browser snapshot and a list of controls.'}{' '}
            {task
              ? 'Opening the view and reviewing manual actions is free. Laser Blue suggestions use credits.'
              : 'Review each manual action for free. Model assistance is optional.'}
          </small>
          <button className="primary" disabled={busy || !canOpen} onClick={() => void run('open')}>
            {running === 'open' ? (
              <>
                <LoaderCircle />
                Opening…
              </>
            ) : (
              <>
                {kind === 'desk'
                  ? 'Open practice window'
                  : kind === 'windows'
                    ? 'Connect window'
                    : 'Open browser'}
                <ArrowRight />
              </>
            )}
          </button>
        </div>
      ) : (
        <div className="ctlSplit" ref={split}>
          <Viewer
            point={proposal?.action?.type === 'point' ? proposal.action : undefined}
            view={session.view}
            computer={computer}
            act={act}
            busy={busy}
          />
          <div className="ctlRail">
            <div className="ctlRefresh">
              <span role="status">
                <i />
                {busy
                  ? running === 'plan'
                    ? 'Asking Laser Blue…'
                    : 'Updating…'
                  : 'View ' + session.revision}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run('view')}
                aria-label="Refresh view"
              >
                <RefreshCw />
                Refresh
              </button>
            </div>
            <div className="ctlTargets" role="group" aria-label="Session tools">
              {(['Controls', 'Laser Blue', 'Activity'] as const).map((value) => (
                <button key={value} aria-pressed={tab === value} onClick={() => switchTo(value)}>
                  {value}
                </button>
              ))}
            </div>
            <div className="ctlTools" key={tab}>
              {tab === 'Controls' && (
                <>
                  {manual && card}
                  {session.target.kind === 'demo' && !task && <small>{demoGoal}</small>}
                  <small>Choose an action to review before it runs.</small>
                  <ControlList
                    key={session.revision}
                    view={session.view}
                    computer={computer}
                    busy={busy}
                    act={act}
                  />
                </>
              )}
              {tab === 'Laser Blue' && (
                <>
                  {!manual && card}
                  {canTest && !automatic && (
                    <div className="ctlModes" role="group" aria-label="Suggestion mode">
                      <button
                        disabled={busy}
                        aria-pressed={!test}
                        onClick={() => {
                          testMode(false)
                          dismiss(session.revision)
                          status('')
                        }}
                      >
                        Step by step
                      </button>
                      <button
                        disabled={busy}
                        aria-pressed={test}
                        onClick={() => {
                          testMode(true)
                          dismiss(session.revision)
                          status('')
                        }}
                      >
                        Test mode
                      </button>
                    </div>
                  )}
                  {!!progress && running !== 'test' && (
                    <div className="ctlLog" role="status" ref={report}>
                      <Activity />
                      {progress}
                    </div>
                  )}
                  <label>
                    Goal
                    <textarea
                      aria-label="Goal"
                      rows={3}
                      maxLength={1000}
                      placeholder="What should Laser Blue do next?"
                      value={goal}
                      disabled={busy}
                      onChange={(e) => {
                        setGoal(e.target.value)
                        dismiss(session.revision)
                      }}
                    />
                  </label>
                  {!computer && !!session.view.image && (
                    <label className="ctlVision">
                      <input
                        type="checkbox"
                        checked={vision}
                        disabled={busy}
                        onChange={(e) => share(e.target.checked)}
                      />
                      <Eye />
                      Include screenshot
                    </label>
                  )}
                  <small>
                    Fortytwo receives your goal, filtered observations and controls
                    {includeImage ? ', plus the displayed screenshot' : ''}
                    {test || automatic ? ' at each step.' : '.'} Keep private information out.
                  </small>
                  <details className="ctlRead">
                    <summary>
                      Review text and controls <ChevronDown />
                    </summary>
                    <div>{session.view.title}</div>
                    <div>{session.view.text}</div>
                    {session.view.controls.map((c) => (
                      <div key={c.id}>
                        {c.role} · <bdi>{c.label}</bdi>
                      </div>
                    ))}
                  </details>
                  {test && canTest && (
                    <label className="ctlLimit">
                      Step limit
                      <select
                        aria-label="Step limit"
                        disabled={busy}
                        value={limit}
                        onChange={(e) => setLimit(Number(e.target.value))}
                      >
                        {[3, 4, 5, 6].map((n) => (
                          <option key={n} value={n}>
                            {n} steps
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="ctlQuote">
                    <strong>
                      {canTest && (test || automatic)
                        ? 'Up to ' + money(total) + ' · ' + money(cap) + ' per step'
                        : 'One paid request · up to ' + money(cap)}
                    </strong>
                    <small>
                      {!state.ready
                        ? 'Connect Fortytwo in Settings.'
                        : !hasBudget && running !== 'test'
                          ? 'The workspace or per-run limit is too low.'
                          : workspaceFunds(state)}
                    </small>
                    <small>
                      {automatic
                        ? 'Hands-free runs in this isolated preview only. Stop prevents further requests.'
                        : test && canTest
                          ? 'Run test automatically approves up to ' +
                            limit +
                            ' steps in this isolated preview. Stop prevents further requests.'
                          : 'Each suggestion needs approval before it runs.'}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !allowed}
                    onClick={() => (test && canTest ? void runTest() : void run('plan'))}
                  >
                    {test && canTest ? (
                      <>
                        <Play />
                        Run test
                      </>
                    ) : running === 'plan' ? (
                      <>
                        <LoaderCircle />
                        Asking Laser Blue…
                      </>
                    ) : (
                      <>
                        <Sparkles />
                        Suggest next step
                      </>
                    )}
                  </button>
                </>
              )}
              {tab === 'Activity' && (
                <>
                  <div className="ctlLog">
                    <Activity />
                    <strong>Session activity</strong>
                  </div>
                  <small>
                    Download the current {session.view.image ? 'screenshot, ' : ''}text and activity.
                    {onAttach &&
                      ' Attaching adds ' +
                        (session.view.image ? 'the screenshot and ' : '') +
                        'a summary to your chat draft.'}{' '}
                    Check for private information first.
                  </small>
                  <div className="ctlSave">
                    <button disabled={busy} onClick={() => downloadReport(session.view, evidence)}>
                      <Download />
                      Download report
                    </button>
                    {onAttach && (
                      <button
                        disabled={busy}
                        onClick={async () => {
                          try {
                            await onAttach(session.view, evidence)
                          } catch (e) {
                            warn((e as Error).message)
                          }
                        }}
                      >
                        <Paperclip />
                        Attach to chat
                      </button>
                    )}
                  </div>
                  {!evidence.length && <small>No actions yet.</small>}
                  <ol>
                    {evidence.map((line, i) => (
                      <li key={i}>
                        <bdi>{line}</bdi>
                      </li>
                    ))}
                  </ol>
                  {!computer && session.view.text && (
                    <details className="ctlRead">
                      <summary>
                        Page text <ChevronDown />
                      </summary>
                      <div>{session.view.text}</div>
                    </details>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
