import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleStop,
  Clock3,
  FileCode2,
  GitFork,
  Hourglass,
  LoaderCircle,
  MessageSquarePlus,
  Pause,
  Play,
  Send,
  Square,
  Undo2,
} from 'lucide-react'
import {
  agentCommandCounts,
  agentFinished as finished,
  type AgentRun,
  type ChatTurn,
  type CodePatch,
  type Conversation,
  type TurnEvent,
} from '../chat'
import { api, useLab } from './context'
import { ToolDetails } from './TurnActivity'
import './agentTree.css'

type Action = 'pause' | 'resume' | 'stop' | 'steer'
type Branch = { run: AgentRun; children: Branch[] }
type Address = { chatId: string; turnId: string }
type Review = {
  renderDiff: (diff: string) => ReactNode
  undo?: (id: string, index: number) => Promise<void>
  pending: boolean
}
const states = {
  queued: [Clock3, 'Queued'],
  running: [LoaderCircle, 'Running'],
  waiting: [Hourglass, 'Waiting'],
  pausing: [CirclePause, 'Pausing'],
  paused: [CirclePause, 'Paused'],
  stopped: [CircleStop, 'Stopped'],
  failed: [CircleAlert, 'Failed'],
  done: [CircleCheck, 'Done'],
  interrupted: [CircleAlert, 'Interrupted'],
} as const
const duration = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return s + 's'
  if (s >= 3600) return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm'
  return Math.floor(s / 60) + 'm ' + (s % 60) + 's'
}

function branches(runs: AgentRun[]) {
  const index = new Map<string, Branch>(runs.map((run) => [run.id, { run, children: [] }]))
  const roots: Branch[] = []
  for (const node of index.values()) {
    const parent = node.run.parent && index.get(node.run.parent)
    // Keep orphaned records visible. Only follow links that increase depth.
    if (parent && parent.run.depth < node.run.depth) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

function AgentActions({
  chatId,
  turnId,
  run,
  hasChildren,
}: Address & { run: AgentRun; hasChildren: boolean }) {
  const [editing, edit] = useState(false)
  const [text, write] = useState('')
  const [pending, setPending] = useState<Action>()
  const [error, report] = useState('')
  const [notice, notify] = useState('')
  const steering = useRef<HTMLButtonElement>(null)
  const pausing = run.status === 'pausing'
  const paused = run.status === 'paused' || pausing

  async function control(action: Action) {
    if (pending || (action === 'steer' && !text.trim())) return
    setPending(action)
    report('')
    notify('')
    try {
      await api('chat/agent', {
        chat: chatId,
        turn: turnId,
        id: run.id,
        action,
        ...(action === 'steer' ? { text: text.trim() } : {}),
      })
      if (action === 'steer') {
        edit(false)
        write('')
        notify('Update submitted for the next step.')
      }
    } catch (e) {
      report(
        e instanceof Error && e.message !== 'locked'
          ? e.message
          : 'Could not update this agent. Check your connection.',
      )
    } finally {
      setPending(undefined)
    }
  }
  return (
    <>
      <div className="agentActions" role="group" aria-label="Agent controls">
        <button
          type="button"
          disabled={!!pending}
          onClick={() => void control(paused ? 'resume' : 'pause')}
          title={paused ? 'Resume this agent' : 'Pause before the next request'}
        >
          {paused ? <Play /> : <Pause />}
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button
          ref={steering}
          type="button"
          aria-expanded={editing}
          disabled={!!pending}
          onClick={() => {
            edit(!editing)
            notify('')
            report('')
          }}
        >
          <MessageSquarePlus />
          Steer
        </button>
        <button
          type="button"
          className="agentStop"
          disabled={!!pending}
          onClick={() => void control('stop')}
          title={hasChildren ? 'Stop this agent and its descendants' : 'Stop this agent'}
        >
          <Square />
          Stop
        </button>
      </div>
      {hasChildren && <small>Stop also ends this agent’s active descendants.</small>}
      {pausing && <small>Pausing before the next model request.</small>}
      {editing && (
        <form
          className="agentEditor"
          onSubmit={(e) => {
            e.preventDefault()
            void control('steer')
          }}
        >
          <textarea
            autoFocus
            aria-label="Steering instruction"
            rows={2}
            maxLength={4000}
            value={text}
            disabled={!!pending}
            onChange={(e) => write(e.target.value)}
            placeholder="Guide this agent’s next step…"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') {
                e.preventDefault()
                edit(false)
                steering.current?.focus()
              }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                void control('steer')
              }
            }}
          />
          <div>
            <small>
              {paused ? 'Resume the agent to deliver your update.' : 'Applies before the next model request.'}
            </small>
            <button type="submit" className="primary" disabled={!!pending || !text.trim()}>
              <Send />
              Send update
            </button>
          </div>
        </form>
      )}
      {notice && <small role="status">{notice}</small>}
      {error && (
        <div className="agentError" role="alert">
          {error}
        </div>
      )}
    </>
  )
}

function Change({
  patch,
  id,
  index,
  review: { renderDiff, undo, pending },
}: {
  patch: CodePatch
  id: string
  index: number
  review: Review
}) {
  const [expanded, show] = useState(false)
  const [confirming, confirm] = useState(false)
  const [error, report] = useState('')
  const region = useId()
  const diff = useMemo(() => expanded && renderDiff(patch.diff), [expanded, renderDiff, patch.diff])
  const applied = patch.state === 'applied'
  const paths = patch.paths.join(' · ')
  const remaining = patch.checks.filter((check) => check.before === 'failed' && check.after === 'failed')
  return (
    <div className="agentChange" data-state={patch.state} role="group" aria-label={paths}>
      <div>
        <button
          type="button"
          className="agentDiffToggle"
          aria-expanded={expanded}
          aria-controls={region}
          title="Review changes"
          onClick={() => show(!expanded)}
        >
          <FileCode2 aria-hidden="true" />
          <span>{paths}</span>
          <small>{applied ? 'Applied' : patch.state === 'undone' ? 'Undone' : 'Proposed'}</small>
          <ChevronDown className="agentChevron" aria-hidden="true" />
        </button>
        {applied && undo && !confirming && (
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              report('')
              show(true)
              confirm(true)
            }}
          >
            <Undo2 aria-hidden="true" /> Undo
          </button>
        )}
      </div>
      {applied && remaining.length > 0 && (
        <p className="agentCheckWarning">
          <CircleAlert aria-hidden="true" />
          <span>Existing check failures remain · {remaining.map((check) => check.name).join(' · ')}</span>
        </p>
      )}
      <div id={region} hidden={!expanded}>
        {diff}
      </div>
      {applied && undo && confirming && (
        <div>
          <span>Undo this change to {paths}?</span>
          <button type="button" autoFocus disabled={pending} onClick={() => confirm(false)}>
            Cancel
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={async () => {
              try {
                await undo(id, index)
              } catch (e) {
                report(e instanceof Error && e.message !== 'locked' ? e.message : 'Unable to undo changes.')
              } finally {
                confirm(false)
              }
            }}
          >
            Confirm undo
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="agentError">
          {error}
        </div>
      )}
    </div>
  )
}

// The server supplies redacted previews. Parse only a display caption and never render
// a tool's structured arguments as React children or executable markup.
function commandText(args: string | undefined) {
  if (typeof args !== 'string') return
  try {
    const command = JSON.parse(args)?.command
    if (typeof command === 'string') return command
  } catch {
    // Redacted and truncated arguments may no longer be valid JSON.
  }
}

function LiveCommand({ entry }: { entry: TurnEvent }) {
  const tail = useRef<HTMLPreElement>(null)
  const follow = useRef(true)
  const command = commandText(entry.args)
  const output = typeof entry.result === 'string' ? entry.result : ''
  useLayoutEffect(() => {
    if (tail.current && follow.current) tail.current.scrollTop = tail.current.scrollHeight
  }, [output])
  return (
    <div className="agentCommand">
      <strong>Running · run_shell</strong>
      {command && <code>$ {command}</code>}
      {output && (
        <pre
          aria-label="Live command output"
          role="region"
          tabIndex={0}
          ref={tail}
          onScroll={({ currentTarget: el }) => {
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8
          }}
        >
          {output}
        </pre>
      )}
    </div>
  )
}

function ActivityItem({
  entry,
  start,
  now,
  end,
}: {
  entry: TurnEvent
  start: number
  now: number
  end?: number
}) {
  const [open, setOpen] = useState(false)
  const args = typeof entry.args === 'string' ? entry.args : undefined
  const result = typeof entry.result === 'string' ? entry.result : undefined
  const inspect = args !== undefined || result !== undefined
  const tool = entry.tool
  const ms = Math.max(0, (entry.end ?? end ?? now) - entry.at)
  const state = entry.end !== undefined ? (entry.problem ? 'Error' : 'Done') : end ? 'Interrupted' : 'Running'
  const hint = entry.detail || (tool === 'run_shell' && commandText(args))
  const heading = (
    <>
      <time title={new Date(entry.at).toLocaleString()}>{duration(entry.at - start)}</time>
      <span>
        {entry.label}
        {typeof hint === 'string' && <span className="agentHint">{hint}</span>}
      </span>
      {(tool || entry.end !== undefined) && (
        <small>
          {tool && state + ' · '}
          {entry.end !== undefined && ms < 1000 ? ms + 'ms' : duration(ms)}
        </small>
      )}
      {inspect && <ChevronDown />}
    </>
  )
  return (
    <li data-problem={entry.problem || undefined}>
      {inspect ? (
        <details onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>{heading}</summary>
          {open && <ToolDetails args={args} result={result} />}
        </details>
      ) : (
        <div className="agentEvent">{heading}</div>
      )}
    </li>
  )
}

function appliedPaths(run: AgentRun) {
  return run.changes?.flatMap((change) => (change.state === 'applied' ? change.paths : [])) ?? []
}

function AgentBranch({
  node,
  chatId,
  turnId,
  now,
  ended,
  review,
}: Address & { node: Branch; now: number; ended?: number; review: Review }) {
  const { run, children } = node
  const [expanded, show] = useState<boolean>()
  const detailId = useId()
  const status = (ended || run.end) && !finished(run) ? 'interrupted' : run.status
  const [Icon, label] = states[status]
  const live = !ended && !run.end && !finished(run)
  const tool = live ? run.activity.findLast((entry) => entry.tool && !entry.problem && !entry.end) : undefined
  const changed = new Set(appliedPaths(run)).size
  const elapsed = (run.end ?? ended ?? (live ? now : run.start)) - run.start
  const u = run.usage
  return (
    <li className="agentBranch" data-agent-id={run.id} data-status={status}>
      <button
        type="button"
        className="agentRow"
        aria-expanded={!!expanded}
        aria-controls={detailId}
        onClick={() => show(!expanded)}
        title={run.description}
      >
        <Icon className="agentMark" aria-hidden="true" />
        <span className="agentTitle">
          <span className="agentName">{run.description}</span>
          {!!changed && (
            <small>
              <FileCode2 aria-hidden="true" /> {changed} {changed === 1 ? 'file' : 'files'}
            </small>
          )}
        </span>
        <span className="agentState">
          {label}
          {tool && status === 'running' && typeof tool.tool === 'string' && ' · ' + tool.tool}
        </span>
        <time title={'Started ' + new Date(run.start).toLocaleString()}>{duration(elapsed)}</time>
        <ChevronDown className="agentChevron" aria-hidden="true" />
      </button>
      <div className="agentDetail" hidden={!expanded} id={detailId}>
        {expanded !== undefined && (
          <>
            <div className="agentFacts">
              <strong>{run.agent}</strong>
              <span>{run.model}</span>
              <span>
                {u.calls} {u.calls === 1 ? 'call' : 'calls'}
              </span>
              <span>
                {u.input.toLocaleString()} tokens in · {u.output.toLocaleString()} out
              </span>
              {!!u.cached && <span>{u.cached.toLocaleString()} cached</span>}
              {!!u.searches && (
                <span>
                  {u.searches} {u.searches === 1 ? 'search' : 'searches'}
                </span>
              )}
              <span>${u.cost.toFixed(6)} est.</span>
            </div>
            {live && (
              <AgentActions run={run} chatId={chatId} turnId={turnId} hasChildren={children.length > 0} />
            )}
            {run.error && <div className="agentError">{run.error}</div>}
            {tool?.tool === 'run_shell' && <LiveCommand entry={tool} key={tool.at} />}
            {!!run.changes?.length && (
              <div className="agentBlock">
                <b>File changes</b>
                {run.changes.map((patch, index) => (
                  <Change key={index} patch={patch} id={run.id} index={index} review={review} />
                ))}
                {changed > 0 && !review.undo && <small>Undo is available when this chat is idle.</small>}
              </div>
            )}
            <div className="agentBlock">
              <b>Assignment</b>
              <p>{run.prompt}</p>
            </div>
            {run.activity.length > 0 && (
              <div className="agentBlock">
                <b>Activity</b>
                <ol className="agentEvents" role="list">
                  {run.activity.map((entry, i) => (
                    <ActivityItem
                      key={entry.at + '-' + i}
                      entry={entry}
                      start={run.start}
                      now={now}
                      end={run.end ?? ended}
                    />
                  ))}
                </ol>
              </div>
            )}
            {run.answer && (
              <div className="agentBlock">
                <b>{live ? 'Live output' : 'Output'}</b>
                <p>{run.answer}</p>
              </div>
            )}
          </>
        )}
      </div>
      {!!children.length && (
        <ul role="list">
          {children.map((child) => (
            <AgentBranch
              key={child.run.id}
              node={child}
              now={now}
              ended={ended}
              chatId={chatId}
              turnId={turnId}
              review={review}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

export function AgentTree({
  turn,
  chatId,
  busy = false,
  onChange,
  renderDiff,
}: {
  turn: ChatTurn
  chatId: string
  busy?: boolean
  onChange: (chat: Conversation) => void
  renderDiff: Review['renderDiff']
}) {
  const { refresh } = useLab()
  const [pending, setPending] = useState(false)
  async function undo(id: string, index: number) {
    setPending(true)
    try {
      const data = await api<{ ok: true; conversation: Conversation }>('chat/agent/undo', {
        chat: chatId,
        turn: turn.id,
        id,
        index,
      })
      onChange(data.conversation)
      refresh()
    } finally {
      setPending(false)
    }
  }
  const review = { renderDiff, pending, undo: turn.end && !busy ? undo : undefined }
  // Live trees start open. A deliberate collapse or an in-progress edit survives streaming updates.
  const [expanded, show] = useState<boolean | undefined>(turn.end ? undefined : true)
  const [now, tick] = useState(Date.now)
  const panel = useId()
  const runs = turn.agents ?? []
  const active = turn.end ? 0 : runs.filter((run) => !run.end && !finished(run)).length
  const ticking = !!expanded && !!active
  useEffect(() => {
    if (!ticking) return
    tick(Date.now())
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [ticking])
  if (!runs.length) return null
  const paused = active ? runs.filter((run) => !run.end && run.status === 'paused').length : 0
  const failures = runs.filter((run) => run.status === 'failed').length
  const changed = new Set(runs.flatMap(appliedPaths)).size
  const stopped = runs.filter(
    (run) => run.status === 'stopped' || ((turn.end || run.end) && !finished(run)),
  ).length
  const commands = agentCommandCounts(turn)
  const commandDetail = [
    commands.running && commands.running + ' running',
    commands.failed && commands.failed + ' failed',
    commands.interrupted && commands.interrupted + ' interrupted',
  ]
    .filter(Boolean)
    .join(', ')
  const summary = [
    active - paused && active - paused + ' active',
    paused && paused + ' paused',
    failures && failures + ' failed',
    stopped && stopped + ' stopped',
    changed && changed + (changed === 1 ? ' file changed' : ' files changed'),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <section className="agentTree" aria-label="Subagents">
      <div className="agentTreeTop">
        <button
          type="button"
          className="agentTreeToggle"
          aria-expanded={!!expanded}
          aria-controls={panel}
          onClick={() => show(!expanded)}
        >
          <GitFork aria-hidden="true" />
          {runs.length} {runs.length === 1 ? 'subagent' : 'subagents'}
          <ChevronDown className="agentChevron" aria-hidden="true" />
        </button>
        <span
          role="status"
          className="agentSummary"
          data-state={
            failures ? 'failed' : paused ? 'paused' : active ? 'running' : stopped ? 'stopped' : 'done'
          }
        >
          {summary || (!commands.total && 'All done')}
          {commands.total > 0 && (
            <span className="agentCommandCounts" data-warning={!!(commands.failed || commands.interrupted)}>
              {summary && ' · '}
              {commands.total} {commands.total === 1 ? 'command' : 'commands'}
              {commandDetail && ' (' + commandDetail + ')'}
            </span>
          )}
        </span>
      </div>
      <div className="agentPanel" hidden={!expanded} id={panel}>
        {expanded !== undefined && (
          <ul role="list">
            {branches(runs).map((node) => (
              <AgentBranch
                key={node.run.id}
                node={node}
                chatId={chatId}
                turnId={turn.id}
                now={now}
                ended={turn.end}
                review={review}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
