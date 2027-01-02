import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleStop,
  Clock3,
  CornerUpLeft,
  Layers,
  LoaderCircle,
  Square,
} from 'lucide-react'
import type { BackgroundRef, ChatTurn, Conversation } from '../chat'
import { api } from './context'
import './backgroundAgents.css'

type Parent = Pick<BackgroundRef, 'chat' | 'turn'>
type OpenChat = { onOpenChat?: (id: string) => void }

function validLink(link: ChatTurn['background'], current: string): link is BackgroundRef {
  return (
    !!link?.chat &&
    !!link.turn &&
    link.chat !== current &&
    /^[\w-]{1,160}$/.test(link.chat) &&
    /^[\w-]{1,160}$/.test(link.turn)
  )
}

function state(turn: ChatTurn): 'running' | 'paused' | 'stopped' | 'failed' | 'done' {
  const root = turn.agents?.[0]
  if (!turn.end) return root?.status === 'paused' || root?.status === 'pausing' ? 'paused' : 'running'
  if (turn.status === 'Stopped') return 'stopped'
  if (turn.error || turn.status === 'Failed' || turn.status === 'Interrupted') return 'failed'
  return 'done'
}

function statusLabel(turn: ChatTurn) {
  const status = turn.agents?.[0]?.status
  return turn.end || !status ? turn.status : status[0].toUpperCase() + status.slice(1)
}

function snapshot(turn: ChatTurn) {
  // The first worker is the assignment itself. Its descendants share this turn.
  const count = Math.max(0, (turn.agents?.length ?? 0) - 1)
  let event = turn.activity?.at(-1)
  for (const run of turn.agents ?? []) {
    const step = run.activity.at(-1)
    if (step && (!event || (step.end ?? step.at) >= (event.end ?? event.at))) event = step
  }
  const detail = turn.end
    ? turn.error || turn.answer
    : [event?.label, event?.detail].filter(Boolean).join(' · ')
  const progress = [
    count && count + (count === 1 ? ' subagent' : ' subagents'),
    detail !== turn.status && detail?.slice(0, 300),
  ]
    .filter(Boolean)
    .join(' · ')
  const seconds = Math.max(0, Math.floor(((turn.end || Date.now()) - turn.start) / 1000))
  const time = (seconds >= 60 ? Math.floor(seconds / 60) + 'm ' : '') + (seconds % 60) + 's'
  return { status: statusLabel(turn), phase: state(turn), time, progress }
}

const marks = {
  running: LoaderCircle,
  paused: CirclePause,
  done: CircleCheck,
  failed: CircleAlert,
  stopped: CircleStop,
  loading: Clock3,
}

function BackgroundRow({ link, parent, onOpenChat }: OpenChat & { link: BackgroundRef; parent: Parent }) {
  const row = useRef<HTMLLIElement>(null)
  const [info, show] = useState<ReturnType<typeof snapshot>>()
  const [failure, report] = useState('')
  const [attempt, retry] = useState(0)
  const [stopping, stopPending] = useState(false)
  const [stopError, warn] = useState('')
  const { chat, turn, description } = link
  const path = 'chat/' + chat

  useEffect(() => {
    if (!validLink(link, parent.chat)) {
      report('Invalid background link')
      return
    }
    let nearby = typeof IntersectionObserver === 'undefined'
    let timer: number | undefined
    let request: AbortController | undefined
    let finished = false
    let failures = 0
    const poll = async () => {
      const controller = new AbortController()
      request = controller
      const { signal } = controller
      try {
        let child: ChatTurn | undefined = await api<ChatTurn>(path + '/live', undefined, signal)
        if (signal.aborted) return
        // /live follows the newest reply. A follow-up must never replace this assignment.
        if (child.id !== turn) {
          const history = await api<Conversation>(path, undefined, signal)
          if (signal.aborted) return
          child = history.id === chat ? history.turns.find((t) => t.id === turn && t.end) : undefined
        }
        if (child?.background?.chat !== parent.chat || child.background.turn !== parent.turn) {
          finished = true
          report('Background assignment unavailable')
          return
        }
        failures = 0
        show(snapshot(child))
        finished = !!child.end
        if (!finished) timer = window.setTimeout(poll, 1000)
      } catch (error) {
        if (signal.aborted) return
        if (++failures < 3) timer = window.setTimeout(poll, failures * 1000)
        else {
          finished = true
          report((error as Error).message || 'Could not load background status')
        }
      }
    }
    function pause() {
      window.clearTimeout(timer)
      request?.abort()
      request = undefined
    }
    function sync() {
      if (!nearby || document.hidden) pause()
      else if (!request && !finished) void poll()
    }
    const observer = nearby
      ? undefined
      : new IntersectionObserver(
          ([entry]) => {
            nearby = entry.isIntersecting
            sync()
          },
          { rootMargin: '240px' },
        )
    observer?.observe(row.current!)
    document.addEventListener('visibilitychange', sync)
    sync()
    return () => {
      finished = true
      pause()
      observer?.disconnect()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [chat, path, turn, parent.chat, parent.turn, attempt])

  async function stop() {
    stopPending(true)
    warn('')
    try {
      await api(path + '/stop', { turn })
    } catch (error) {
      warn((error as Error).message)
      stopPending(false)
    }
  }
  const phase = failure ? 'failed' : (info?.phase ?? 'loading')
  const Mark = marks[phase]
  const running = phase === 'running' || phase === 'paused'
  const progress = failure || info?.progress
  return (
    <li ref={row} data-phase={phase}>
      <button
        type="button"
        className="bgOpen"
        disabled={!onOpenChat || !info || !!failure}
        onClick={() => onOpenChat?.(chat)}
        aria-label={'Open background agent · ' + description}
      >
        <Mark aria-hidden="true" />
        <span className="bgInfo">
          <span className="bgTitle" title={description}>
            {description}
          </span>
          <span className="bgStats">
            <span className="bgStatus" role="status">
              {failure ? 'Unavailable' : stopping && running ? 'Stopping…' : (info?.status ?? 'Checking…')}
            </span>
            {info && !failure && <time>{info.time}</time>}
            {progress && (
              <span className="bgProgress" title={progress}>
                {progress}
              </span>
            )}
          </span>
        </span>
        {info && !failure && <ArrowUpRight aria-hidden="true" />}
      </button>
      {running && (
        <button
          className="bgStop"
          type="button"
          aria-label={'Stop background agent · ' + description}
          title="Stop background agent"
          disabled={stopping}
          onClick={() => void stop()}
        >
          <Square aria-hidden="true" />
        </button>
      )}
      {failure && validLink(link, parent.chat) && (
        <button
          className="bgRetry"
          type="button"
          onClick={() => {
            show(undefined)
            report('')
            retry((n) => n + 1)
          }}
        >
          Retry
        </button>
      )}
      {stopError && running && <span role="alert">{stopError}</span>}
    </li>
  )
}

export function BackgroundAgents({
  turn,
  chatId,
  onOpenChat,
}: OpenChat & { turn: ChatTurn; chatId: string }) {
  const { background, backgrounds } = turn
  const count = backgrounds?.length
  return (
    <div className="bgAgents">
      {background && (
        <section aria-label="Background agent" className="bgChild" data-phase={state(turn)}>
          <Layers aria-hidden="true" />
          <div>
            <strong>Background agent</strong>
            <span className="bgStatus">{statusLabel(turn)}</span>
            <div>{background.description}</div>
          </div>
          {onOpenChat && validLink(background, chatId) && (
            <button type="button" onClick={() => onOpenChat(background.chat)}>
              <CornerUpLeft aria-hidden="true" />
              Parent chat
            </button>
          )}
        </section>
      )}
      {!!count && (
        <section aria-label="Background agents">
          <div className="bgHeading">
            <Layers aria-hidden="true" />
            {count} {count === 1 ? 'background agent' : 'background agents'}
          </div>
          <ul role="list">
            {backgrounds.map((link) => (
              <BackgroundRow
                key={[chatId, turn.id, link.chat, link.turn].join(':')}
                link={link}
                parent={{ chat: chatId, turn: turn.id }}
                onOpenChat={onOpenChat}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
