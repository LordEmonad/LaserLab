import { useEffect, useState } from 'react'
import { ArrowUpRight, Network, ShieldAlert, ShieldCheck, Target, X } from 'lucide-react'
import type { AgentLimits } from '../chat'
import { Panel } from './context'
import './agentLimits.css'

const defaults: AgentLimits = { depth: 2, total: 8, parallel: 3 }
const key = (workspace: string) => 'laserlab.agentLimits.' + workspace
// Keep changes effective for this session even if the webview rejects storage.
const memory = new Map<string, AgentLimits>()

export function readAgentLimits(workspace?: string): AgentLimits {
  if (!workspace) return defaults
  const temporary = memory.get(workspace)
  if (temporary) return temporary
  try {
    const stored = localStorage.getItem(key(workspace))
    if (stored) {
      const { depth, total, parallel } = JSON.parse(stored)
      if (
        Number.isInteger(depth) &&
        depth >= 0 &&
        depth <= 3 &&
        Number.isInteger(total) &&
        total >= 1 &&
        total <= 12 &&
        Number.isInteger(parallel) &&
        parallel >= 1 &&
        parallel <= Math.min(4, total)
      )
        return { depth, total, parallel }
    }
  } catch {
    // Unavailable storage or an older, incompatible value.
  }
  return defaults
}

export function useLimits(workspace?: string) {
  const [limits, set] = useState(() => readAgentLimits(workspace))
  useEffect(() => {
    set(readAgentLimits(workspace))
    if (!workspace) return
    const reload = (event: StorageEvent) => {
      if (event.key === null || event.key === key(workspace)) set(readAgentLimits(workspace))
    }
    window.addEventListener('storage', reload)
    return () => window.removeEventListener('storage', reload)
  }, [workspace])
  return [limits, set] as const
}

export type AgentAccess = {
  allowAgentEdits?: true
  allowAgentShell?: true
  background?: true
  yolo?: true
  persistent?: true
}

export function AgentJobNotice({
  value,
  blocked,
  clear,
}: {
  value: AgentAccess
  blocked: string
  clear: () => void
}) {
  const modes = [
    value.yolo && 'YOLO on',
    value.persistent && 'Persistent',
    value.background ? 'Background' : 'Current chat',
  ]
    .filter(Boolean)
    .join(' · ')
  const Icon = value.yolo ? ShieldAlert : Target
  return (
    <div className="agentJobNotice" role="status" data-danger={!!value.yolo}>
      <Icon aria-hidden="true" />
      <div>
        <strong>{modes}</strong>
        {value.persistent ? (
          <span>
            No fixed time or request limit. May use substantial credits. Spending limits apply. Use Stop to
            end the job.
          </span>
        ) : (
          <span>Single pass · Spending limits apply. Use Stop to end the job.</span>
        )}
        {value.yolo && (
          <span>
            Direct edits and commands as you, without review. Commands can change any file you can access.
          </span>
        )}
        {blocked && <b>{blocked}</b>}
      </div>
      <button
        type="button"
        className="quiet"
        onClick={clear}
        aria-label="Clear job options"
        title="Clear job options"
      >
        <X aria-hidden="true" />
      </button>
    </div>
  )
}

export function AgentAccessButton({ value, open }: { value: AgentAccess; open: () => void }) {
  const active = [
    value.yolo && 'YOLO',
    value.persistent && 'Persistent',
    !value.yolo && value.allowAgentEdits && 'Edit files',
    !value.yolo && value.allowAgentShell && 'Run commands',
    value.background && 'Background',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <button
      type="button"
      className="quiet agentAccessButton"
      onClick={open}
      aria-label="Agent access"
      aria-haspopup="dialog"
      aria-description={active || 'Set subagent permissions for this message'}
      data-enabled={!!active}
      title={active || 'Subagent permissions and background work'}
    >
      {value.yolo ? <ShieldAlert aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}
      <span>{active || 'Agent access'}</span>
    </button>
  )
}

export function AgentAccessSheet({
  value,
  project,
  editBlock,
  backgroundBlock,
  apply,
}: {
  value: AgentAccess
  project?: string
  editBlock: string
  backgroundBlock: string
  apply: (value: AgentAccess) => void
}) {
  const [draft, update] = useState(value)
  const yoloBlock = editBlock || backgroundBlock
  const yolo = !!draft.yolo && !yoloBlock
  const job = yolo || (!!draft.persistent && !backgroundBlock)
  function option(key: keyof AgentAccess, label: string, detail: string, reason: string) {
    // Keep inferred grants out of the draft so turning YOLO off restores only
    // permissions the user explicitly picked for this message.
    const implied = yolo && (key === 'allowAgentEdits' || key === 'allowAgentShell')
    return (
      <label className="llGrant" data-option={key} data-implied={implied}>
        <input
          type="checkbox"
          aria-label={label}
          aria-describedby={key + '-detail'}
          checked={implied || (!reason && !!draft[key])}
          disabled={implied || !!reason}
          onChange={(event) => update({ ...draft, [key]: event.target.checked || undefined })}
        />
        <span>
          <b>
            {label}
            {implied && <i>Included with YOLO</i>}
          </b>
          <small id={key + '-detail'}>{detail}</small>
        </span>
      </label>
    )
  }
  return (
    <section className="llModes agentAccessSheet">
      <p>
        For this message only. Use YOLO and Persistent separately or together. Jobs use only the permissions
        selected here.
      </p>
      {yoloBlock && (
        <p className="accessReason">{[...new Set([editBlock, backgroundBlock].filter(Boolean))].join(' ')}</p>
      )}
      {option(
        'yolo',
        'YOLO',
        'The lead and nested agents can edit directly and run arbitrary commands as you without review, affecting files anywhere. Single pass unless Persistent is on.',
        yoloBlock,
      )}
      {option(
        'persistent',
        'Persistent',
        'Work toward a goal without a fixed number of rounds, calls or minutes. Can pause between checks when monitoring. Grants no extra access.',
        backgroundBlock,
      )}
      <p className="agentCostNote">
        Persistent may use substantial credits. Your spending limits and Stop still apply. Type{' '}
        <code>/goal</code> or <code>/persistent</code> followed by your goal to select it.
      </p>
      {option(
        'allowAgentEdits',
        'Edit files',
        (job ? 'Agents can write directly to ' : 'Subagents can write directly to ') +
          (project || 'the attached project') +
          ' without review.',
        editBlock,
      )}
      {option(
        'allowAgentShell',
        'Run commands',
        (job ? 'Agents' : 'Subagents') +
          ' can run arbitrary commands as you, changing files anywhere even with Edit files off. Undo only covers apply_edits.',
        editBlock,
      )}
      {option(
        'background',
        'Run in background',
        'Start a separate chat without history. Otherwise jobs run here. Web search is off for jobs and background chats.',
        backgroundBlock,
      )}
      <div className="accessActions">
        <button type="button" className="quiet" onClick={() => apply({})}>
          Clear choices
        </button>
        <button
          type="button"
          className="primary"
          onClick={() =>
            apply({
              yolo: yolo || undefined,
              persistent: backgroundBlock ? undefined : draft.persistent,
              allowAgentEdits: editBlock ? undefined : draft.allowAgentEdits,
              allowAgentShell: editBlock ? undefined : draft.allowAgentShell,
              background: backgroundBlock ? undefined : draft.background,
            })
          }
        >
          Apply to this message
        </button>
      </div>
    </section>
  )
}

export function BackgroundNotice({
  title,
  open,
  fresh,
  dismiss,
}: {
  title: string
  open: () => void
  fresh?: () => void
  dismiss: () => void
}) {
  return (
    <div className="agentBackgroundNotice" role="status">
      <span>
        Background chat started<small>{title}</small>
      </span>
      <button type="button" className="quiet" onClick={open} aria-label="Open background chat">
        Open chat <ArrowUpRight aria-hidden="true" />
      </button>
      {fresh && (
        <button type="button" className="quiet" onClick={fresh}>
          New chat
        </button>
      )}
      <button type="button" className="quiet" aria-label="Dismiss background notice" onClick={dismiss}>
        <X aria-hidden="true" />
      </button>
    </div>
  )
}

export function AgentRequestHint({
  limits,
  blocked,
  settings,
}: {
  limits: AgentLimits
  blocked: string
  settings: () => void
}) {
  const { depth, total, parallel } = limits
  return (
    <div className="agentRequestHint">
      <Network size={14} aria-hidden="true" />
      <span>
        {blocked ||
          (depth
            ? 'Up to ' +
              total +
              (total === 1 ? ' subagent' : ' subagents') +
              ' · ' +
              parallel +
              ' at once · ' +
              depth +
              (depth === 1 ? ' level' : ' levels')
            : 'Subagents are off in this workspace')}
      </span>
      <button type="button" className="quiet" onClick={settings}>
        Limits
      </button>
    </div>
  )
}

export function AgentLimitsSettings({ workspace }: { workspace: string }) {
  const [limits, set] = useLimits(workspace)
  const [message, report] = useState('Applies to new turns in this workspace on this device.')
  const { depth, total, parallel } = limits
  function save(change: Partial<AgentLimits>) {
    const next = { ...limits, ...change }
    next.parallel = Math.min(next.parallel, next.total)
    set(next)
    try {
      localStorage.setItem(key(workspace), JSON.stringify(next))
      memory.delete(workspace)
      report('Saved on this device. Applies to your next turn.')
    } catch {
      memory.set(workspace, next)
      report('Storage unavailable. These settings last until you reload.')
    }
  }
  return (
    <Panel
      title="Subagents"
      extra="agentLimits"
      tools={
        <button
          type="button"
          className="quiet"
          onClick={() => save(defaults)}
          disabled={depth === defaults.depth && total === defaults.total && parallel === defaults.parallel}
        >
          Reset defaults
        </button>
      }
    >
      <div className="pad stack">
        <p>
          Ask Fortytwo to “use two subagents to review this project.” They can investigate in parallel and
          report back in chat. Their calls count toward your spending limits.
        </p>
        <div className="agentLimitFields">
          <label>
            Delegation depth
            <select value={depth} onChange={(e) => save({ depth: Number(e.target.value) })}>
              <option value={0}>Off</option>
              <option value={1}>1 level</option>
              <option value={2}>2 levels</option>
              <option value={3}>3 levels</option>
            </select>
          </label>
          <label>
            Subagents per turn
            <select disabled={!depth} value={total} onChange={(e) => save({ total: Number(e.target.value) })}>
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}
                </option>
              ))}
            </select>
          </label>
          <label>
            Concurrent calls
            <select
              disabled={!depth}
              value={parallel}
              onChange={(e) => save({ parallel: Number(e.target.value) })}
            >
              {Array.from({ length: Math.min(4, total) }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="agentLimitNote">
          <Network size={16} aria-hidden="true" />
          <span>
            {depth === 0
              ? 'Subagents are disabled. The separate /team review is still available.'
              : depth === 1 || total === 1
                ? 'Only the main assistant can delegate.'
                : 'Subagents can delegate to other subagents. All levels share the same per-turn limit.'}
          </span>
        </div>
        <small className="muted" role="status">
          {message}
        </small>
      </div>
    </Panel>
  )
}
