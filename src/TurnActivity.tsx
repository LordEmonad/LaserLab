import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock3,
  LoaderCircle,
  ArrowDownToLine,
} from 'lucide-react'
import { chatProvider, exemptChat } from '../chatRouting'
import { runSummary, type ChatTurn, type TurnEvent } from '../chat'
import './turnActivity.css'

function elapsed(milliseconds: number) {
  const seconds = Math.max(0, milliseconds) / 1000
  return seconds < 60
    ? seconds.toFixed(1) + 's'
    : Math.floor(seconds / 60) + 'm ' + Math.floor(seconds % 60) + 's'
}

function toolDuration(ms: number) {
  return ms < 1000 ? Math.max(0, ms) + 'ms' : elapsed(ms)
}

// Keep plaintext intact, including line breaks from commands and truncated output.
function formatPayload(value: string) {
  if (/^\s*[\[{]/.test(value)) {
    try {
      const data = JSON.parse(value)
      if ('exitCode' in data && typeof data.stdout === 'string' && typeof data.stderr === 'string') {
        const { stdout, stderr, ...status } = data
        return [JSON.stringify(status, null, 2), stdout && 'stdout\n' + stdout, stderr && 'stderr\n' + stderr]
          .filter(Boolean)
          .join('\n\n')
      }
      return JSON.stringify(data, null, 2)
    } catch {
      return value
    }
  }
  return value || '(empty)'
}

export function ToolDetails({ args, result }: Pick<TurnEvent, 'args' | 'result'>) {
  return (
    <div className="turnToolDetails">
      {args !== undefined && (
        <div>
          <strong>Arguments</strong>
          <pre dir="auto">{formatPayload(args)}</pre>
        </div>
      )}
      {result !== undefined && (
        <div>
          <strong>Result</strong>
          <pre dir="auto">{formatPayload(result)}</pre>
        </div>
      )}
    </div>
  )
}

function toolName(event: TurnEvent) {
  return event.tool || (event.label.startsWith('Tool · ') ? event.label.slice(7) : undefined)
}

// Only use the same public arguments available in the detail panel.
function toolCaption(row: TurnEvent) {
  if (row.detail) return row.detail
  if (!row.args) return
  try {
    const args = JSON.parse(row.args)
    const label = args.path ?? args.command ?? args.description ?? args.file ?? args.pattern ?? args.query
    if (typeof label === 'string') return label.length > 128 ? label.slice(0, 127) + '…' : label
  } catch {
    // Private and truncated argument previews may not be JSON.
  }
}

function ToolEvent({
  row,
  turnEnd,
  now,
  inspect,
}: {
  row: TurnEvent
  turnEnd?: number
  now: number
  inspect: () => void
}) {
  const [open, setOpen] = useState(false)
  const details = useId()
  const item = useRef<HTMLDivElement>(null)
  const caption = toolCaption(row)
  useLayoutEffect(() => {
    if (!open) return
    const el = item.current
    const body = el?.closest('.traceBody')
    if (!el || !body) return
    // Reveal the details without moving the conversation or losing the row header.
    const bounds = el.getBoundingClientRect()
    const visible = body.getBoundingClientRect()
    body.scrollTop += Math.min(bounds.top - visible.top, Math.max(0, bounds.bottom - visible.bottom))
  }, [open])
  const active = !turnEnd && !row.problem && row.end == null
  const state = row.problem ? 'Error' : active ? 'Running' : row.end != null ? 'Done' : 'Interrupted'
  const Icon = row.problem ? CircleAlert : active ? LoaderCircle : row.end != null ? Check : Clock3
  const expandable = row.args !== undefined || row.result !== undefined
  const content = (
    <>
      <Icon className="activityStateIcon" aria-hidden />
      <b>{row.tool}</b>
      <span className="activityElapsed">
        {state} · {toolDuration((row.end ?? turnEnd ?? now) - row.at)}
      </span>
      {expandable && <ChevronRight className="activityMore" aria-hidden />}
    </>
  )
  return (
    <div className="activityTool" data-state={state} ref={item}>
      {expandable ? (
        <button
          type="button"
          className="activityOperation"
          aria-expanded={open}
          aria-controls={open ? details : undefined}
          onClick={() => {
            if (!open) inspect()
            setOpen(!open)
          }}
        >
          {content}
        </button>
      ) : (
        <div className="activityOperation">{content}</div>
      )}
      {caption && caption !== row.result && caption !== row.args && <small>{caption}</small>}
      {open && (
        <div id={details}>
          <ToolDetails args={row.args} result={row.result} />
        </div>
      )}
    </div>
  )
}

type Filter = 'All' | 'Tools' | 'Issues'
function EventLog({
  t,
  now,
  tools,
  issues,
  children,
}: {
  t: ChatTurn
  now: number
  tools: number
  issues: number
  children: React.ReactNode
}) {
  const [filter, setFilter] = useState<Filter>('All')
  const [following, follow] = useState(true)
  const scroll = useRef<HTMLDivElement>(null)
  const events = t.activity ?? []
  const live = !t.end
  const usage = t.usage
  const filters: [Filter, number][] = [
    ['All', events.length],
    ['Tools', tools],
    ['Issues', issues],
  ]
  const active = filters.some(([name, count]) => name === filter && count) ? filter : 'All'
  useEffect(() => {
    const el = scroll.current
    if (el && following && live) el.scrollTop = el.scrollHeight
  }, [events, following, live, active])
  function choose(choice: Filter) {
    setFilter(choice)
    if (scroll.current) scroll.current.scrollTop = 0
    follow(choice === 'All')
  }
  return (
    <>
      {(!!tools || !!issues || (live && !following)) && (
        <div className="activityFilters" role="group" aria-label="Activity filters">
          {filters.map(
            ([name, count]) =>
              !!count && (
                <button type="button" key={name} aria-pressed={active === name} onClick={() => choose(name)}>
                  {name} <span>{count}</span>
                </button>
              ),
          )}
          {live && !following && (
            <button
              type="button"
              className="activityLatest"
              aria-label="Follow latest activity"
              title="Follow latest activity"
              onClick={() => choose('All')}
            >
              <ArrowDownToLine aria-hidden />
            </button>
          )}
        </div>
      )}
      <div
        className="traceBody"
        ref={scroll}
        tabIndex={0}
        role="region"
        aria-label="Turn activity"
        onScroll={(e) => {
          const el = e.currentTarget
          if (live && following && el.scrollHeight - el.clientHeight - el.scrollTop > 36) follow(false)
        }}
      >
        <div className="traceIntro">
          {t.imgn
            ? 'Local activity and imgnAI status updates.'
            : 'Local activity and ' +
              chatProvider(t.model) +
              ' updates. Private model reasoning is unavailable.'}
        </div>
        {live && !t.imgn && (!!usage.input || !!usage.output || !!usage.hold || !!usage.cost) && (
          <div className="activityUsage" aria-label="Live usage">
            {!!usage.input && <span>{usage.input.toLocaleString()} input</span>}
            {!!usage.cached && <span>{usage.cached.toLocaleString()} cached</span>}
            {!!usage.output && <span>{usage.output.toLocaleString()} output</span>}
            {!!usage.searches && (
              <span>
                {usage.searches} {usage.searches === 1 ? 'search' : 'searches'}
              </span>
            )}
            {!exemptChat(t.model) && usage.cost > 0 && <span>${usage.cost.toFixed(6)} est.</span>}
            {usage.hold > 0 && <span>${usage.hold.toFixed(6)} reserved</span>}
          </div>
        )}
        {events.map((row, i) => {
          if ((active === 'Tools' && !toolName(row)) || (active === 'Issues' && !row.problem)) return null
          return (
            <div className={'traceRow' + (row.problem ? ' problem' : '')} key={i}>
              <time title={new Date(row.at).toLocaleString()}>{elapsed(row.at - t.start)}</time>
              {row.tool ? (
                <ToolEvent row={row} turnEnd={t.end} now={now} inspect={() => follow(false)} />
              ) : (
                <div>
                  <b>{row.label}</b>
                  {row.detail && <small>{row.detail}</small>}
                </div>
              )}
            </div>
          )
        })}
        {active === 'All' && children}
      </div>
    </>
  )
}

export function TurnActivity({ t, status }: { t: ChatTurn; status: string }) {
  const [now, tick] = useState(Date.now)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (t.end) return
    const timer = window.setInterval(() => tick(Date.now()), 500)
    return () => clearInterval(timer)
  }, [t.end])
  const events = t.activity ?? []
  const span = (at: number) => elapsed(at - t.start)
  const latest = events.at(-1)
  const tools = events.filter(toolName)
  const issues = events.filter((e) => e.problem).length
  const running = t.end ? [] : tools.filter((e) => e.tool && e.end == null && !e.problem)
  const current = running[0]
  const caption = current && toolCaption(current)
  const provider = chatProvider(t.model)
  // Keepalives can arrive for minutes before the first model update. Measure
  // silence from this request, even after a tool call earlier in the turn.
  const streaming =
    !t.end &&
    !t.imgn &&
    !current &&
    [
      'Waiting for output',
      'Model processing',
      'Preparing response',
      'Receiving tool call',
      'Writing reply',
    ].includes(t.status)
  const since = streaming
    ? (t.lastOutput ??
      (t.status === 'Waiting for output'
        ? events.findLast((row) => row.label === 'Stream connected')?.at
        : undefined))
    : undefined
  const seconds = since === undefined ? 0 : Math.max(0, Math.floor((now - since) / 1000))
  const quiet = seconds >= 45
  const lastUpdate = Math.max(
    latest?.at ?? t.start,
    streaming ? (t.lastOutput ?? (t.status === 'Waiting for output' ? 0 : (t.lastPacket ?? 0))) : 0,
  )
  const recentPacket = !!t.lastPacket && now - t.lastPacket < 30000
  const duration = (seconds >= 60 ? Math.floor(seconds / 60) + 'm ' : '') + (seconds % 60) + 's'
  const progress = runSummary(t)
  const stage =
    current && progress.stage === 'Running ' + current.tool
      ? current.tool === 'run_shell'
        ? 'Running command'
        : 'Running tool'
      : progress.stage
  const age = t.lastOutput ? Math.max(0, Math.floor((now - t.lastOutput) / 1000)) : undefined
  const live = !t.end && !t.imgn && !t.team
  return (
    <>
      {live && (
        <section aria-label="Live progress" className={'liveRun' + (quiet ? ' stillRun' : '')}>
          <div className="liveRunTitle">
            <span className="liveDot" />
            <b>{quiet ? 'Waiting for output' : stage}</b>
            <time>{span(now)}</time>
          </div>
          <div className="liveRunFacts">
            <span>
              {t.agents?.length
                ? t.usage.calls + (t.usage.calls === 1 ? ' model call' : ' model calls')
                : 'Request ' + Math.max(1, t.usage.calls)}
            </span>
            {t.liveSteer && <span>Live steering available</span>}
            {progress.metric && <span>{progress.metric}</span>}
            {age !== undefined && streaming && (
              <span>{age < 2 ? 'Updated just now' : 'Last update ' + age + 's ago'}</span>
            )}
          </div>
          {quiet ? (
            <p>
              {recentPacket
                ? 'Connected, but the model has paused sending output.'
                : 'No recent connection activity. You can wait or stop this run.'}
            </p>
          ) : current ? (
            <p className="activityLiveTool">
              <b>{current.tool}</b>
              {caption && <span>{caption}</span>}
              {running.length > 1 && <small>+{running.length - 1} more</small>}
            </p>
          ) : (
            progress.detail && <p>{progress.detail}</p>
          )}
          {current?.tool === 'run_shell' && current.result && !open && (
            <pre className="activityTerminal" aria-label="Recent terminal output">
              {current.result.trimEnd().split('\n').slice(-3).join('\n')}
            </pre>
          )}
          {!!progress.queued && (
            <p className="runQueue">
              {progress.queued} {progress.queued === 1 ? 'change' : 'changes'} queued for the next request.
              The current response will finish first.
            </p>
          )}
        </section>
      )}
      <details
        className={'trace turnActivity' + (quiet ? ' traceQuiet' : '')}
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        <summary>
          <span className={t.end || quiet ? '' : 'liveDot'} />
          <b>
            {live && !quiet
              ? 'Activity'
              : quiet
                ? 'No new output for ' + duration
                : t.end
                  ? t.status === 'Complete'
                    ? 'Activity'
                    : 'Activity · ' + status
                  : t.status}
          </b>
          <span>
            {quiet ? (
              recentPacket ? (
                'Packets only'
              ) : (
                'Stream quiet'
              )
            ) : (
              <>
                {!!issues && (
                  <em>
                    {issues} {issues === 1 ? 'issue' : 'issues'} ·{' '}
                  </em>
                )}
                {tools.length
                  ? tools.length + (tools.length === 1 ? ' tool call' : ' tool calls')
                  : events.length + ' events'}
                {!live && ' · ' + span(t.end ?? now)}
              </>
            )}
          </span>
          <ChevronDown />
        </summary>
        {open && (
          <EventLog t={t} now={now} tools={tools.length} issues={issues}>
            {quiet && (
              <div className="traceWait">
                {recentPacket
                  ? 'Connection data is arriving from ' + provider + ', but there are no new model updates.'
                  : 'No recent data from ' + provider + '. The connection may have stalled.'}
                {' You can keep waiting or stop the reply.'}
                {t.usage.hold > 0 && ' If you stop, check provider usage before retrying.'}
              </div>
            )}
            {!quiet && !current && !t.end && latest && now - lastUpdate > 3000 && (
              <small>
                {t.imgn
                  ? 'Waiting for imgnAI to report the next update…'
                  : t.status === 'Waiting for output'
                    ? provider +
                      ' has not returned text or a tool call yet. ' +
                      (t.lastPacket
                        ? 'Last stream packet ' +
                          Math.max(0, Math.floor((now - t.lastPacket) / 1000)) +
                          's ago.'
                        : '')
                    : t.status === 'Connecting'
                      ? 'Contacting ' + provider + '…'
                      : t.status.includes('Checking')
                        ? 'Running local checks…'
                        : 'Waiting for another update…'}
              </small>
            )}
            {t.end && t.status === 'Interrupted' && <small>Interrupted · Check usage before retrying.</small>}
          </EventLog>
        )}
      </details>
    </>
  )
}
