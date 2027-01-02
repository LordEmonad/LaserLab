import { useEffect, useState } from 'react'
import { ArrowUpRight, Code2, Network, ShieldAlert, ShieldCheck, Target, X } from 'lucide-react'
import type { AgentLimits } from '../chat'
import { api, Panel } from './context'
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
  continueAgent?: string
  resumeJob?: string
  includeJobResults?: true
  allowAgentEdits?: true
  allowAgentShell?: true
  background?: true
  yolo?: true
  persistent?: true
  swarm?: true
}

export function isAgentJob(value: AgentAccess) {
  return !!(value.yolo || value.persistent || value.swarm || value.continueAgent || value.resumeJob)
}

type Engine = 'opencode' | 'laserlab'
type Support = 'available' | 'checking' | 'missing' | 'unknown'

// Only a routing preference lives here. Each submission uses current grants.
export function useProjectEngine(workspace: string | undefined, project: string | undefined, chat: string) {
  const scope = project && JSON.stringify([workspace, project])
  const key = (id: string) => 'laserlab.projectEngine.' + scope + '.' + id
  const [support, report] = useState<{ scope: string; status: Support }>()
  const [choices, setChoices] = useState<Record<string, Engine>>({})
  useEffect(() => {
    if (!scope || !project) return
    let cancel = () => {}
    const check = async () => {
      cancel()
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 5000)
      let current = true
      cancel = () => {
        current = false
        controller.abort()
        clearTimeout(timer)
      }
      try {
        const { available } = await api<{ available: boolean }>(
          'chat/opencode?project=' + encodeURIComponent(project),
          undefined,
          controller.signal,
        )
        if (current) report({ scope, status: available === true ? 'available' : 'missing' })
      } catch {
        if (current) report({ scope, status: 'unknown' })
      } finally {
        clearTimeout(timer)
      }
    }
    void check()
    window.addEventListener('focus', check)
    return () => {
      cancel()
      window.removeEventListener('focus', check)
    }
  }, [scope, project])
  const status = scope && support?.scope === scope ? support.status : 'checking'
  function read(): Engine {
    if (choices[key(chat)]) return choices[key(chat)]
    try {
      if (chat && localStorage.getItem(key(chat)) === 'laserlab') return 'laserlab'
    } catch {
      // Storage can be disabled in an embedded browser.
    }
    return 'opencode'
  }
  const preferred = read()
  function save(id: string, engine: Engine) {
    if (!scope) return
    setChoices((previous) => {
      const next = { ...previous, [key(id)]: engine }
      if (!chat && id) delete next[key('')]
      return next
    })
    if (!id) return
    try {
      if (engine === 'laserlab') localStorage.setItem(key(id), engine)
      else localStorage.removeItem(key(id))
    } catch {
      // Keep the in-memory choice if storage is unavailable.
    }
  }
  return {
    preferred,
    status,
    choose: (engine: Engine) => save(chat, engine),
    created: (id: string) => {
      if (!chat && choices[key('')]) save(id, preferred)
    },
  }
}

function currentChatOnly(value: AgentAccess) {
  return value.resumeJob
    ? 'Resumed jobs stay in this chat.'
    : value.continueAgent
      ? 'Follow-ups stay in this chat.'
      : ''
}

export function AgentJobNotice({
  value,
  recipient,
  blocked,
  saved,
  unlimited,
  clear,
}: {
  value: AgentAccess
  recipient?: string
  blocked: string
  saved: boolean
  unlimited: boolean
  clear: () => void
}) {
  const modes = [
    value.yolo && 'YOLO on',
    value.persistent && 'Persistent',
    value.swarm && 'Swarm',
    value.background ? 'Background' : 'Current chat',
  ]
    .filter(Boolean)
    .join(' · ')
  const Icon = value.yolo ? ShieldAlert : Target
  const clearLabel = value.resumeJob
    ? 'Cancel resume'
    : value.continueAgent
      ? 'Cancel follow-up'
      : 'Clear job options'
  return (
    <div className="agentJobNotice" role="status" data-danger={!!value.yolo}>
      <Icon aria-hidden="true" />
      <div>
        {recipient && <span className="agentRecipient">Follow up with {recipient}</span>}
        {value.resumeJob && (
          <span className="agentRecipient">
            Resume job {value.resumeJob.slice(0, 8)} ·{' '}
            {value.includeJobResults ? 'Saved worker results requested' : 'Saved worker results off'}
          </span>
        )}
        <strong>{modes}</strong>
        {saved && <small>Saved default</small>}
        <span>
          {value.persistent
            ? 'No fixed time or request limit. May use substantial credits. '
            : 'Single pass · '}
          {unlimited ? (
            <strong>No local spending limit. Provider limits apply.</strong>
          ) : (
            'Spending limits apply.'
          )}{' '}
          Use Stop to end the job.
        </span>
        {value.swarm && (
          <span>Plans parallel tasks first. Workers share your limits and may use extra credits.</span>
        )}
        {value.yolo && (
          <span>
            Direct edits and commands as you, without review. Commands can change any file you can access.
          </span>
        )}
        {blocked && <b>{blocked}</b>}
      </div>
      <button type="button" className="quiet" onClick={clear} aria-label={clearLabel} title={clearLabel}>
        <X aria-hidden="true" />
      </button>
    </div>
  )
}

type QuickMode = 'yolo' | 'persistent' | 'swarm' | 'background'
export function AgentAccessButton({
  value,
  commandBlock,
  backgroundBlock,
  swarmBlock,
  toggle,
  open,
}: {
  value: AgentAccess
  commandBlock: string
  backgroundBlock: string
  swarmBlock: string
  toggle: (mode: QuickMode) => void
  open: () => void
}) {
  const grants = [
    !value.yolo && value.allowAgentEdits && 'Edit files',
    !value.yolo && value.allowAgentShell && 'Run commands',
  ]
    .filter(Boolean)
    .join(' · ')
  function mode(key: QuickMode, label: string, detail: string) {
    const active = !!value[key]
    const reason =
      key === 'background'
        ? currentChatOnly(value) || backgroundBlock
        : key === 'yolo'
          ? commandBlock || backgroundBlock
          : key === 'swarm'
            ? swarmBlock
            : backgroundBlock
    return (
      <button
        type="button"
        className="agentMode"
        key={key}
        data-mode={key}
        aria-label={label}
        aria-pressed={active}
        title={(!active && reason) || detail}
        disabled={!!reason && !active}
        onClick={() => toggle(key)}
      >
        <span>{label}</span>
      </button>
    )
  }
  return (
    <div className="agentQuickModes" role="group" aria-label="Agent options for this message">
      {mode('yolo', 'YOLO', 'Allow edits and arbitrary commands as you for this message')}
      {mode('persistent', 'Persistent', 'Keep working toward this goal until complete or stopped')}
      {mode(
        'swarm',
        'Swarm',
        'Plan and start parallel workers first. Uses your existing permissions and limits.',
      )}
      {mode('background', 'Background', 'Run this message in a separate chat with Web off')}
      <button
        type="button"
        className="agentAccessButton"
        onClick={open}
        aria-label="Agent access"
        aria-haspopup="dialog"
        aria-description={grants || 'Set subagent permissions for this message'}
        data-enabled={!!grants}
        title={grants || 'Agent access for this message'}
      >
        {value.yolo ? <ShieldAlert aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}
        <span>Agent access</span>
      </button>
    </div>
  )
}

export function AgentAccessSheet({
  value,
  recipient,
  hasJobResults,
  project,
  unlimited,
  editBlock,
  commandBlock,
  engine,
  backgroundBlock,
  swarmBlock,
  apply,
}: {
  value: AgentAccess
  recipient?: string
  hasJobResults: boolean
  project?: string
  unlimited: boolean
  editBlock: string
  commandBlock: string
  engine?: ReturnType<typeof useProjectEngine>
  backgroundBlock: string
  swarmBlock: string
  apply: (value: AgentAccess) => void
}) {
  const [draft, update] = useState(value)
  const yoloBlock = commandBlock || backgroundBlock
  const yolo = !!draft.yolo && !yoloBlock
  const here = currentChatOnly(value)
  const openCode =
    !here && !draft.background && engine?.status === 'available' && engine.preferred === 'opencode'
  const job =
    !!value.resumeJob ||
    !!value.continueAgent ||
    yolo ||
    (!!draft.persistent && !backgroundBlock) ||
    (!!draft.swarm && !swarmBlock)
  const actors = openCode ? 'Agents, including the OpenCode lead,' : job ? 'Agents' : 'Subagents'
  function option(
    key: Exclude<keyof AgentAccess, 'resumeJob' | 'continueAgent'>,
    label: string,
    detail: string,
    reason: string,
  ) {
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
      {!here && engine && (
        <section className="projectEngine">
          <label>
            <span>
              <Code2 aria-hidden="true" />
              Coding engine
            </span>
            <select
              aria-label="Coding engine"
              value={engine.status === 'available' ? engine.preferred : 'laserlab'}
              onChange={(event) => engine.choose(event.target.value === 'opencode' ? 'opencode' : 'laserlab')}
            >
              <option value="opencode" disabled={engine.status !== 'available'}>
                OpenCode
              </option>
              <option value="laserlab">LaserLab</option>
            </select>
          </label>
          <small>
            {engine.status === 'checking'
              ? 'Checking for OpenCode…'
              : engine.status === 'missing'
                ? 'Using LaserLab. OpenCode 2.4.3 must be installed on this computer.'
                : engine.status === 'unknown'
                  ? 'Using LaserLab. Could not check for OpenCode.'
                  : 'Saved immediately for this project chat. OpenCode uses Fortytwo credits for eligible coding requests. Turn Web off to use it. Other messages use LaserLab.'}
          </small>
        </section>
      )}
      {recipient && (
        <p>
          <span className="agentRecipient">Follow up with {recipient}</span>
          The agent can use its saved context. Earlier permissions do not carry over. Review access, then
          write your follow-up in this chat.
        </p>
      )}
      {value.resumeJob && (
        <>
          <p>
            <span className="agentRecipient">Resume job {value.resumeJob.slice(0, 8)}</span>
            Choose fresh permissions. Turn on Swarm to split the remaining work again.
          </p>
          {option(
            'includeJobResults',
            'Include saved worker results',
            hasJobResults
              ? 'Share finished direct workers’ answers, applied paths and command counts with the model as reference. Some results may be shortened or omitted.'
              : 'No completed worker reports, applied paths or command counts are available.',
            hasJobResults ? backgroundBlock : 'No saved worker results.',
          )}
        </>
      )}
      <p>
        Permissions below apply to this message only. Set defaults in Settings to reuse them. Jobs use only
        the permissions selected here.
      </p>
      {yoloBlock && (
        <p className="accessReason">
          {[...new Set([commandBlock, backgroundBlock].filter(Boolean))].join(' ')}
        </p>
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
      {option(
        'swarm',
        'Swarm',
        swarmBlock ||
          'The lead splits this message into parallel assignments before doing other work. ' +
            (openCode
              ? ''
              : 'Laser Blue skips extended reasoning for planning and routine worker steps, and uses your chosen effort for lead integration and review. ') +
            'Workers share your limits and get only the access selected here.',
        swarmBlock,
      )}
      <p className="agentCostNote">
        Persistent may use substantial credits.{' '}
        {unlimited ? 'No local spending limit. Provider limits apply.' : 'Spending limits apply.'} Use Stop to
        end the job. Type <code>/goal</code> or <code>/persistent</code> followed by your goal to select it.
      </p>
      {option(
        'allowAgentEdits',
        'Edit files',
        actors + ' can write directly to ' + (project || 'the attached project') + ' without review.',
        editBlock,
      )}
      {option(
        'allowAgentShell',
        'Run commands',
        actors +
          ' can run arbitrary commands as you, changing files anywhere even with Edit files off. Undo only covers apply_edits.',
        commandBlock,
      )}
      {option(
        'background',
        'Run in background',
        here ||
          'Start a separate chat without history. Otherwise jobs run here. Web search is off for jobs and background chats.',
        here || backgroundBlock,
      )}
      <div className="accessActions">
        <button type="button" className="quiet" onClick={() => apply({})}>
          {value.resumeJob ? 'Cancel resume' : value.continueAgent ? 'Cancel follow-up' : 'Clear choices'}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() =>
            apply({
              continueAgent: value.continueAgent,
              resumeJob: value.resumeJob,
              includeJobResults:
                value.resumeJob && hasJobResults && !backgroundBlock ? draft.includeJobResults : undefined,
              yolo: yolo || undefined,
              persistent: backgroundBlock ? undefined : draft.persistent,
              swarm: swarmBlock ? undefined : draft.swarm,
              allowAgentEdits: editBlock ? undefined : draft.allowAgentEdits,
              allowAgentShell: commandBlock ? undefined : draft.allowAgentShell,
              background: here || backgroundBlock ? undefined : draft.background,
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
                ? 'Only the main assistant can delegate. A job lead counts as the first level.'
                : 'All levels share the same per-turn limit. A job lead counts as level one. Choose three levels for a worker under another worker.'}
          </span>
        </div>
        <small className="muted" role="status">
          {message}
        </small>
      </div>
    </Panel>
  )
}
