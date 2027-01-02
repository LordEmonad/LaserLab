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
import { activeAgentRequest, requestMetrics, requestTimings, ToolDetails } from './TurnActivity'
import './agentTree.css'

type MessageAction = 'steer' | 'followup'
type Action = 'pause' | 'resume' | 'stop' | MessageAction
type Branch = { run: AgentRun; children: Branch[]; followup?: boolean; continueJob?: () => void }
type Address = { chatId: string; turnId: string }
type Review = {
  openCode: boolean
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

export const outputCutoff = (error?: string) => !!error && /\boutput (?:token )?limit\b/i.test(error)

function branches(runs: AgentRun[], activeJob: boolean, onFollowAgent?: (id: string) => void) {
  const index = new Map<string, Branch>(runs.map((run) => [run.id, { run, children: [] }]))
  const roots: Branch[] = []
  for (const node of index.values()) {
    const parent = node.run.parent && index.get(node.run.parent)
    // Keep orphaned records visible. Only follow links that increase depth.
    if (parent && parent.run.depth < node.run.depth) {
      parent.children.push(node)
      if (node.run.status === 'done' || node.run.status === 'failed') {
        node.followup = activeJob && !parent.run.end && !finished(parent.run)
        if (onFollowAgent && parent.run === runs[0]) node.continueJob = () => onFollowAgent(node.run.id)
      }
    } else roots.push(node)
  }
  return roots
}

function AgentActions({
  chatId,
  turnId,
  run,
  hasChildren,
  followup,
}: Address & { run: AgentRun; hasChildren: boolean; followup?: boolean }) {
  const message = followup ? 'followup' : 'steer'
  // If the worker finishes while the user is typing, keep the draft but
  // require them to explicitly open Follow up before restarting the worker.
  const [editor, edit] = useState<MessageAction>()
  const editing = editor === message
  const editorID = useId()
  const [text, write] = useState('')
  const [pending, setPending] = useState<Action>()
  const [error, report] = useState('')
  const [notice, notify] = useState('')
  const [sent, markSent] = useState<number>()
  const steering = useRef<HTMLButtonElement>(null)
  const pausing = run.status === 'pausing'
  const paused = run.status === 'paused' || pausing

  async function control(action: Action) {
    const sending = action === 'steer' || action === 'followup'
    if (pending || (sending && (!editing || !text.trim()))) return
    setPending(action)
    report('')
    notify('')
    try {
      await api('chat/agent', {
        chat: chatId,
        turn: turnId,
        id: run.id,
        action,
        ...(sending ? { text: text.trim() } : {}),
      })
      if (sending) {
        edit(undefined)
        write('')
        if (action === 'followup') markSent(run.end)
        notify(action === 'followup' ? 'Follow-up sent.' : 'Update submitted for the next step.')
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
        {!followup && (
          <button
            type="button"
            disabled={!!pending}
            onClick={() => void control(paused ? 'resume' : 'pause')}
            title={paused ? 'Resume this agent' : 'Pause before the next request'}
          >
            {paused ? <Play /> : <Pause />}
            {paused ? 'Resume' : 'Pause'}
          </button>
        )}
        <button
          ref={steering}
          type="button"
          aria-expanded={editing}
          aria-controls={editing ? editorID : undefined}
          disabled={!!pending || (followup && sent !== undefined && sent === run.end)}
          onClick={() => {
            edit(editing ? undefined : message)
            notify('')
            report('')
          }}
        >
          <MessageSquarePlus />
          {followup ? 'Follow up' : 'Steer'}
        </button>
        {!followup && (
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
        )}
      </div>
      {!followup && hasChildren && <small>Stop also ends this agent’s active descendants.</small>}
      {pausing && <small>Pausing before the next model request.</small>}
      {editing && (
        <form
          id={editorID}
          className="agentEditor"
          onSubmit={(e) => {
            e.preventDefault()
            void control(message)
          }}
        >
          <textarea
            autoFocus
            aria-label={followup ? 'Follow-up message' : 'Steering instruction'}
            aria-describedby={editorID + '-hint'}
            rows={2}
            maxLength={4000}
            value={text}
            disabled={!!pending}
            onChange={(e) => write(e.target.value)}
            placeholder={followup ? 'Continue with this agent…' : 'Guide this agent’s next step…'}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') {
                e.preventDefault()
                edit(undefined)
                steering.current?.focus()
              }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                void control(message)
              }
            }}
          />
          <div>
            <small id={editorID + '-hint'}>
              {followup
                ? 'Continues with this agent’s history and may use credits.'
                : paused
                  ? 'Resume the agent to deliver your update.'
                  : 'Applies before the next model request.'}
            </small>
            <button type="submit" className="primary" disabled={!!pending || !text.trim()}>
              <Send />
              {followup ? 'Send follow-up' : 'Send update'}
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
  const request = /^Subagent request \d+$/.test(entry.label)
  const timings = request && (end || entry.end) ? requestTimings(entry) : ''
  const args = !request && typeof entry.args === 'string' ? entry.args : undefined
  const result = !request && typeof entry.result === 'string' ? entry.result : undefined
  const inspect = !!timings || args !== undefined || result !== undefined
  const tool = entry.tool
  const ms = Math.max(0, (entry.end ?? end ?? now) - entry.at)
  const state = entry.end !== undefined ? (entry.problem ? 'Error' : 'Done') : end ? 'Interrupted' : 'Running'
  const hint = request
    ? entry.end && /^\d+ in · \d+ cached · \d+ out · \$[\d.]+ est\.$/.test(entry.detail ?? '')
      ? entry.detail
      : requestMetrics(entry).metrics
    : entry.detail || (tool === 'run_shell' && commandText(args))
  const heading = (
    <>
      <time title={new Date(entry.at).toLocaleString()}>{duration(entry.at - start)}</time>
      <span>
        {entry.label}
        {typeof hint === 'string' && hint && <span className="agentHint">{hint}</span>}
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
          {open &&
            (timings ? (
              <div className="agentRequestInfo">
                <span>{requestMetrics(entry).metrics}</span>
                <span>{timings}</span>
              </div>
            ) : (
              <ToolDetails args={args} result={result} />
            ))}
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

function workerStatus(run: AgentRun, ended?: number) {
  return (ended || run.end) && !finished(run) ? 'interrupted' : run.status
}

function waitReason({ run, children }: Branch, tool?: string) {
  const event = run.activity.findLast(
    (e) =>
      e.label === 'Waiting for workers' ||
      e.label === 'Resting' ||
      e.label === 'Follow-up started' ||
      e.label.startsWith('Subagent request '),
  )
  if (tool === 'wait_for_update' || event?.label === 'Resting') return 'Next monitoring check'
  if (event?.label === 'Waiting for workers') {
    const child = children.find(({ run }) => run.id === event.detail)
    return child ? 'Report from ' + child.run.description : 'Next worker report'
  }
  if (tool === 'wait_for_agents' || children.some(({ run }) => !run.end && !finished(run)))
    return 'Worker reports'
}

function agentCost(run: AgentRun, pending: boolean) {
  const amount = '$' + run.usage.cost.toFixed(6)
  if (run.activity.some((event) => event.label === 'Usage unconfirmed'))
    return run.usage.cost ? amount + ' est. so far · Usage unconfirmed' : 'Usage unconfirmed'
  if (pending) return run.usage.cost ? amount + ' est. so far' : 'Cost pending'
  return amount + ' est.'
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
  const status = workerStatus(run, ended)
  const [Icon, label] = states[status]
  const live = !ended && !run.end && !finished(run)
  const tool = live ? run.activity.findLast((entry) => entry.tool && !entry.problem && !entry.end) : undefined
  const request = live && !tool ? activeAgentRequest(run, now) : undefined
  // Pause takes effect before the next request. A command already in progress
  // can still be running until its result arrives.
  const reason =
    status === 'waiting'
      ? waitReason(node, tool?.tool)
      : (status === 'paused' || status === 'pausing') && tool?.tool === 'run_shell'
        ? 'Command still running'
        : undefined
  const cutoff = status === 'failed' && outputCutoff(run.error)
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
        title={reason ? run.description + ' · ' + reason : run.description}
      >
        <Icon className="agentMark" aria-hidden="true" />
        <span className="agentTitle">
          <span className="agentIdentity">
            <span className="agentName">{run.description}</span>
            {reason && <span className="agentReason">{reason}</span>}
            {request && (
              <span className="agentRequest" data-quiet={request.quiet || undefined}>
                Request {request.number} · {duration(now - request.at)} · {request.stage}
                {request.packetLabel && ' · ' + request.packetLabel}
                {request.retry && ' · ' + request.retry}
              </span>
            )}
            {cutoff && <span className="agentCutoff">Reply reached its output limit</span>}
          </span>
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
              {!!run.resumes && (
                <span>
                  {run.resumes} {run.resumes === 1 ? 'follow-up' : 'follow-ups'}
                </span>
              )}
              {review.openCode ? (
                <span>Usage shown for the whole turn</span>
              ) : (
                <>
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
                  <span>{agentCost(run, !!request)}</span>
                </>
              )}
            </div>
            {request && (
              <div className="agentRequestInfo" data-quiet={request.quiet || undefined}>
                <b>
                  Request {request.number} · {request.stage} · {duration(now - request.at)}
                </b>
                {request.packetLabel && (
                  <span>
                    {request.packetLabel}
                    {request.outputLabel
                      ? ' · ' + request.outputLabel
                      : request.quiet
                        ? ' · No model output yet'
                        : ''}
                  </span>
                )}
                {request.latency && <span>{request.latency}</span>}
                {request.metrics && <span>{request.metrics}</span>}
                {request.retry && (
                  <span>{request.retry} after the previous reply reached its output limit.</span>
                )}
              </div>
            )}
            {!review.openCode && (live || node.followup) && (
              <AgentActions
                run={run}
                chatId={chatId}
                turnId={turnId}
                hasChildren={children.length > 0}
                followup={node.followup}
              />
            )}
            {node.continueJob && (
              <div className="agentActions">
                <button
                  type="button"
                  aria-label={'Follow up with ' + run.description}
                  title="Prepare a follow-up in the chat editor"
                  onClick={node.continueJob}
                >
                  <MessageSquarePlus aria-hidden="true" /> Follow up
                </button>
              </div>
            )}
            {run.error && (
              <div className="agentError">
                {cutoff && (
                  <p>One model reply was cut short. Check earlier edits and commands before continuing.</p>
                )}
                {run.error}
              </div>
            )}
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
            {run.followup && (
              <div className="agentBlock">
                <b>Latest follow-up</b>
                <p>{run.followup}</p>
              </div>
            )}
            {!!run.history?.length && (
              <details className="agentHistory">
                <summary>Previous replies ({run.history.length})</summary>
                {run.history.map((entry, index) => (
                  <div className="agentBlock" key={index}>
                    {index > 0 && <p>{entry.prompt}</p>}
                    {entry.steering && <p>{entry.steering}</p>}
                    <b>{index ? 'Follow-up ' + index : 'Original reply'}</b>
                    <p>{entry.answer}</p>
                  </div>
                ))}
              </details>
            )}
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
  onFollowAgent,
  renderDiff,
}: {
  turn: ChatTurn
  chatId: string
  busy?: boolean
  onChange: (chat: Conversation) => void
  onFollowAgent?: (id: string) => void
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
  const openCode = turn.engine === 'opencode'
  const review = { renderDiff, pending, openCode, undo: turn.end && !busy ? undo : undefined }
  // Live trees start open. A deliberate collapse or an in-progress edit survives streaming updates.
  const [expanded, show] = useState<boolean | undefined>(turn.end ? undefined : true)
  const [now, tick] = useState(Date.now)
  const panel = useId()
  const runs = turn.agents ?? []
  const activeJob = !turn.end && !!turn.job && ['working', 'reviewing', 'resting'].includes(turn.job.state)
  const continueAgent = turn.job && turn.end && !busy && !openCode ? onFollowAgent : undefined
  const counts = {
    running: 0,
    queued: 0,
    waiting: 0,
    pausing: 0,
    paused: 0,
    stopped: 0,
    failed: 0,
    interrupted: 0,
    done: 0,
  }
  for (const run of runs) counts[workerStatus(run, turn.end)]++
  const { running, queued, waiting, pausing, paused, failed, stopped, interrupted } = counts
  const ticking = !!expanded && !!(running || queued || waiting || pausing || paused)
  useEffect(() => {
    if (!ticking) return
    tick(Date.now())
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [ticking])
  if (!runs.length) return null
  const changed = new Set(runs.flatMap(appliedPaths)).size
  const commands = agentCommandCounts(turn)
  const commandDetail = [
    commands.running && commands.running + ' running',
    commands.failed && commands.failed + ' failed',
    commands.interrupted && commands.interrupted + ' interrupted',
  ]
    .filter(Boolean)
    .join(', ')
  const summary = [
    running && running + ' running',
    waiting && waiting + ' waiting',
    queued && queued + ' queued',
    pausing && pausing + ' pausing',
    paused && paused + ' paused',
    failed && failed + ' failed',
    stopped && stopped + ' stopped',
    interrupted && interrupted + ' interrupted',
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
            failed || interrupted
              ? 'failed'
              : running || commands.running
                ? 'running'
                : paused || pausing
                  ? 'paused'
                  : waiting || queued
                    ? 'waiting'
                    : stopped
                      ? 'stopped'
                      : 'done'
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
            {branches(runs, activeJob, continueAgent).map((node) => (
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
