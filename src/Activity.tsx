import './activityCenter.css'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AlarmClock,
  Bell,
  BellRing,
  ChevronRight,
  CircleAlert,
  Clapperboard,
  FlaskConical,
  Inbox,
  MessagesSquare,
  RefreshCw,
  Users,
  X,
} from 'lucide-react'
import type { ChatList } from '../chat'
import type { WorkItem, WorkSnapshot } from '../server/activity'
import { api, useLab } from './context'
import { useSheetSwipe } from './useSheetSwipe'

const keyOf = (w: WorkItem) => w.source + '-' + w.id
const running = (w: WorkItem) => !w.end
function read(key: string, tab = false) {
  try {
    return (tab ? sessionStorage : localStorage).getItem(key)
  } catch {
    return null
  }
}
function save(key: string, value: string, tab = false) {
  try {
    ;(tab ? sessionStorage : localStorage).setItem(key, value)
  } catch {
    /* Storage can be disabled. */
  }
}
function supported() {
  return (
    window.isSecureContext &&
    typeof Notification === 'function' &&
    typeof Notification.requestPermission === 'function'
  )
}

// Share delivery receipts across tabs on this origin. No chat name, content,
// workspace identifier or navigation token goes to the notification service.
async function announce(prefix: string, finished: WorkItem[], signal: AbortSignal) {
  const notify = () => {
    if (
      signal.aborted ||
      !document.hidden ||
      !supported() ||
      Notification.permission !== 'granted' ||
      read(prefix) !== 'on'
    )
      return
    const delivered = (read(prefix + '.delivered') || '').split('|')
    const fresh = finished.map(keyOf).filter((id) => !delivered.includes(id))
    if (!fresh.length) return
    try {
      const notice = new Notification('LaserLab', {
        body: 'Background work finished. Open Activity to review.',
        tag: 'laserlab-work',
        silent: true,
      })
      save(prefix + '.delivered', [...fresh, ...delivered].slice(0, 60).join('|'))
      notice.onclick = () => {
        notice.close()
        window.focus()
        if (!signal.aborted) window.dispatchEvent(new Event('laserlab-activity-open'))
      }
      const close = () => notice.close()
      notice.onclose = () => signal.removeEventListener('abort', close)
      signal.addEventListener('abort', close, { once: true })
    } catch {
      // Some phone browsers only implement notifications through service workers.
      save(prefix, 'unavailable')
    }
  }
  if (navigator.locks) await navigator.locks.request(prefix, notify)
  else notify()
}

type Feed = {
  rows: WorkItem[]
  unread: Set<string>
  retry: () => void
  offline: boolean
  prefix: string
  loaded: boolean
  reading: { current: string }
  mark: (item?: WorkItem) => void
}
const Context = createContext<Feed | null>(null)

export function ActivityProvider({ children }: { children: ReactNode }) {
  const { state, refresh } = useLab()
  const prefix = 'laserlab.activity.' + state.workspaceId
  const [snapshot, set] = useState<WorkSnapshot>()
  const [offline, lost] = useState(false)
  const [unread, change] = useState<Set<string>>(
    () => new Set((read(prefix + '.new', true) || '').split('|').filter(Boolean)),
  )
  const reading = useRef('')
  const retry = useRef(() => {})
  const history = useRef(state.history)
  history.current = state.history
  useEffect(() => save(prefix + '.new', [...unread].join('|'), true), [unread, prefix])
  useEffect(() => {
    const lifetime = new AbortController()
    let last = Number(read(prefix + '.at', true)) || 0
    let previous = new Set((read(prefix + '.watch', true) || '').split('|'))
    let timer = 0
    let waiting = false
    let errors = 0
    async function poll() {
      if (waiting || lifetime.signal.aborted) return
      clearTimeout(timer)
      waiting = true
      try {
        const data = await api<WorkSnapshot>(
          'activity',
          undefined,
          AbortSignal.any([lifetime.signal, AbortSignal.timeout(8500)]),
        )
        if (lifetime.signal.aborted) return
        for (const run of history.current) {
          if (run.plan.rollup) continue
          data.items.push({
            source: 'audit',
            kind: 'Audit',
            id: run.id,
            start: run.start,
            end: run.end,
            status:
              run.status === 'running'
                ? 'Running'
                : run.status === 'queued'
                  ? 'Queued'
                  : run.status === 'cancelled'
                    ? 'Stopped'
                    : run.status === 'partial'
                      ? 'Review'
                      : run.status === 'interrupted'
                        ? 'Interrupted'
                        : run.status === 'failed'
                          ? 'Failed'
                          : 'Complete',
          })
        }
        const active = data.items.filter(running).sort((a, b) => b.start - a.start)
        const done = data.items
          .filter((w) => !!w.end)
          .sort((a, b) => b.end! - a.end!)
          .slice(0, 24)
        const completed = done.filter((w) => previous.has(keyOf(w)) || (last > 0 && w.end! > last))
        previous = new Set(active.map(keyOf))
        last = data.at
        save(prefix + '.at', String(last), true)
        save(prefix + '.watch', [...previous].join('|'), true)
        if (completed.length && state.workspaceId && document.hidden)
          void announce(prefix, completed, lifetime.signal).catch(() => {})
        change((old) => {
          const added = new Set(completed.map(keyOf))
          return new Set(
            done
              .filter(
                (w) =>
                  (old.has(keyOf(w)) || added.has(keyOf(w))) &&
                  (!reading.current || document.hidden || reading.current !== w.chat),
              )
              .map(keyOf),
          )
        })
        set({ at: data.at, items: [...active, ...done] })
        lost(false)
        errors = 0
      } catch (e) {
        if (lifetime.signal.aborted) return
        if ((e as Error).message === 'locked') refresh()
        errors++
        lost(true)
      } finally {
        waiting = false
        if (!lifetime.signal.aborted)
          timer = window.setTimeout(
            poll,
            errors ? Math.min(30000, 3000 * errors) : document.hidden ? 10000 : previous.size ? 2500 : 6000,
          )
      }
    }
    const resume = () => {
      if (!document.hidden) void poll()
    }
    const disconnect = () => lost(true)
    retry.current = () => void poll()
    void poll()
    window.addEventListener('online', resume)
    window.addEventListener('pageshow', resume)
    window.addEventListener('offline', disconnect)
    document.addEventListener('visibilitychange', resume)
    return () => {
      lifetime.abort()
      clearTimeout(timer)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', disconnect)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [prefix, refresh, state.workspaceId])
  return (
    <Context.Provider
      value={{
        rows: snapshot?.items ?? [],
        loaded: !!snapshot,
        offline,
        reading,
        prefix,
        unread,
        mark: (item) =>
          change((old) => (item ? new Set([...old].filter((id) => id !== keyOf(item))) : new Set())),
        retry: retry.current,
      }}
    >
      {children}
    </Context.Provider>
  )
}

function Preferences({ prefix }: { prefix: string }) {
  const [busy, setBusy] = useState(false)
  const [problem, warn] = useState(() =>
    read(prefix) === 'unavailable' ? 'The browser could not show an alert. Activity still updates here.' : '',
  )
  const [enabled, enable] = useState(
    () => supported() && Notification.permission === 'granted' && read(prefix) === 'on',
  )
  useEffect(() => {
    const sync = () => enable(supported() && Notification.permission === 'granted' && read(prefix) === 'on')
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [prefix])
  if (!supported())
    return (
      <small>
        Activity updates here while LaserLab is open. Browser alerts are unavailable on this device.
      </small>
    )
  const blocked = Notification.permission === 'denied'
  async function toggle() {
    setBusy(true)
    warn('')
    try {
      const next = !enabled
      if (
        next &&
        Notification.permission !== 'granted' &&
        (await Notification.requestPermission()) !== 'granted'
      ) {
        warn('Alerts remain off. Check browser permissions.')
        return
      }
      localStorage.setItem(prefix, next ? 'on' : 'off')
      enable(next)
    } catch {
      warn('This browser could not change alerts.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="llAlerts">
      <label>
        <input type="checkbox" checked={enabled} onChange={toggle} disabled={busy || blocked} />
        Browser alerts
      </label>
      <small>
        {problem ||
          (blocked
            ? 'Blocked in this browser. Activity still updates here.'
            : 'While this tab is open in the background. No names, prompts or results.')}
      </small>
    </div>
  )
}

type ButtonProps = {
  chatId: string
  list: ChatList
  openChat: (id: string) => void
  openLibrary: (id: string) => void
  navigate: (view: string) => void
  saveDraft: () => void
  hasNewDraft?: boolean
  pending: boolean
}
export function ActivityButton(props: ButtonProps) {
  const feed = useContext(Context)
  const { state, select } = useLab()
  const [open, show] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const reading = feed?.reading
  useEffect(() => {
    if (!reading) return
    reading.current = props.chatId
    const reveal = () => {
      if (!document.querySelector('dialog[open]')) show(true)
    }
    window.addEventListener('laserlab-activity-open', reveal)
    return () => {
      reading.current = ''
      window.removeEventListener('laserlab-activity-open', reveal)
    }
  }, [props.chatId, reading])
  useSheetSwipe(dialog, !open)
  useEffect(() => {
    const el = dialog.current
    if (!open || !el) return
    el.showModal()
    feed?.retry()
    return () => el.close()
  }, [open])
  if (!feed) return null
  const { rows, offline, unread } = feed
  const active = rows.filter(running)
  const done = rows.filter((w) => w.end)
  const titles = new Map(props.list.map((c) => [c.id, c.title]))
  const count = unread.size || active.length
  function visit(w: WorkItem) {
    if (props.pending) return
    feed?.mark(w)
    show(false)
    if (w.source === 'chat' && w.chat) props.openChat(w.chat)
    else if (w.source === 'media') props.openLibrary(w.id)
    else if (w.source === 'audit') {
      const run = state.history.find((r) => r.id === w.id)
      if (run) {
        props.saveDraft()
        select(run.project.id, run.id, w.end ? 'Overview' : 'Live lab')
      }
    } else {
      sessionStorage.setItem('llJob', w.id)
      sessionStorage.setItem('llView', 'History')
      props.navigate('Tasks')
    }
  }
  function row(w: WorkItem) {
    const Icon =
      w.source === 'audit'
        ? FlaskConical
        : w.source === 'media'
          ? Clapperboard
          : w.source === 'task'
            ? AlarmClock
            : w.kind === 'Team'
              ? Users
              : MessagesSquare
    const fresh = unread.has(keyOf(w))
    const title =
      (w.chat && titles.get(w.chat)) ||
      (w.source === 'audit' && state.history.find((r) => r.id === w.id)?.project.name) ||
      w.kind
    const time = new Date(w.end || w.start)
    const today = time.toDateString() === new Date().toDateString()
    const when = time.toLocaleString([], {
      ...(today ? {} : { month: 'short', day: 'numeric' }),
      hour: '2-digit',
      minute: '2-digit',
    })
    return (
      <button
        key={keyOf(w)}
        className="llWorkRow"
        type="button"
        onClick={() => visit(w)}
        disabled={props.pending}
      >
        <Icon />
        <span>
          <strong>{title}</strong>
          <small title={time.toLocaleString()}>
            {title !== w.kind && w.kind + ' · '}
            <b data-state={w.status}>{w.status}</b> · {w.end ? '' : 'Since '}
            {when}
          </small>
        </span>
        {fresh && <em>New</em>}
        <ChevronRight />
      </button>
    )
  }
  const Icon = offline ? CircleAlert : unread.size ? BellRing : Bell
  return (
    <>
      <button
        ref={anchor}
        className="quiet llActivityButton"
        type="button"
        aria-haspopup="dialog"
        aria-label="Background activity"
        aria-description={offline ? 'Reconnecting' : active.length + ' active, ' + unread.size + ' new'}
        aria-expanded={open}
        title={'Background activity · ' + active.length + ' active · ' + unread.size + ' new'}
        onClick={() => show(true)}
      >
        <Icon />
        {!!count && <b data-new={!!unread.size}>{count > 9 ? '9+' : count}</b>}
      </button>
      {open &&
        createPortal(
          <dialog
            ref={dialog}
            className="chatSheet llActivitySheet"
            aria-label="Background activity"
            onCancel={() => show(false)}
            onClick={(e) => {
              if (e.target === dialog.current) show(false)
            }}
          >
            <div>
              <div className="spread" data-sheet-handle="">
                <h2>Activity</h2>
                <button
                  type="button"
                  className="quiet"
                  aria-label="Close activity"
                  onClick={() => show(false)}
                >
                  <X />
                </button>
              </div>
              <div className="llActivityBar">
                <span role="status">
                  {offline
                    ? 'Reconnecting · Last known status'
                    : !feed.loaded
                      ? 'Checking for work…'
                      : active.length + ' active · ' + unread.size + ' new'}
                </span>
                {offline ? (
                  <button onClick={feed.retry}>
                    <RefreshCw />
                    Retry
                  </button>
                ) : (
                  !!unread.size && <button onClick={() => feed.mark()}>Mark all read</button>
                )}
              </div>
              <section className="llActivityList">
                {props.hasNewDraft && (
                  <button
                    type="button"
                    disabled={props.pending}
                    className="llWorkRow"
                    onClick={() => {
                      show(false)
                      props.openChat('')
                    }}
                  >
                    <MessagesSquare />
                    <span>
                      <strong>Resume unsent draft</strong>
                      <small>New conversation · This tab</small>
                    </span>
                    <ChevronRight />
                  </button>
                )}
                {!!active.length && (
                  <>
                    <h3>In progress</h3>
                    {active.map(row)}
                  </>
                )}
                {!!done.length && (
                  <>
                    <h3>Recently finished</h3>
                    {done.map(row)}
                  </>
                )}
                {!rows.length && feed.loaded && (
                  <p>
                    <Inbox />
                    Replies, media, checks and audits will appear here. You can switch chats while they run.
                  </p>
                )}
              </section>
              <Preferences prefix={feed.prefix} />
            </div>
          </dialog>,
          anchor.current?.closest('.studio') ?? document.body,
        )}
    </>
  )
}
