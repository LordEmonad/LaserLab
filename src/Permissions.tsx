import { useState } from 'react'
import { ShieldCheck, Zap, Play, CheckCircle2, CircleAlert, RotateCcw } from 'lucide-react'
import type { ChatTurn } from '../chat'
import { searchCost, maxWebSearches, type Project } from '../shared'
import './permissions.css'

export type Permissions = {
  checks: boolean
  edits: string
  renders: boolean
  browser: boolean
  web: boolean
  shell?: boolean
  webLimit?: number
  credits: number
}
const defaults: Permissions = {
  checks: true,
  edits: '',
  renders: true,
  browser: false,
  web: false,
  shell: false,
  credits: 0,
}

export function usePermissions(workspace?: string) {
  const key = 'laserlab.permissions.v1.' + workspace
  const [mode, set] = useState<Permissions | undefined>(() => {
    try {
      if (!workspace) return
      const v = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (
        v &&
        ['checks', 'renders', 'browser', 'web'].every((k) => typeof v[k] === 'boolean') &&
        typeof v.edits === 'string' &&
        (v.webLimit === undefined ||
          (Number.isInteger(v.webLimit) && v.webLimit >= 1 && v.webLimit <= maxWebSearches)) &&
        Number.isFinite(v.credits) &&
        v.credits >= 0
      )
        return { ...v, shell: v.shell === true }
    } catch {}
  })
  function save(next?: Permissions) {
    try {
      if (!workspace) {
        set(next)
        return
      }
      if (next) localStorage.setItem(key, JSON.stringify(next))
      else localStorage.removeItem(key)
    } catch {}
    set(next)
  }
  return { mode, save }
}
type Choice = ReturnType<typeof usePermissions>
export function PermissionButton({ active, open }: { active: boolean; open: () => void }) {
  return (
    <button
      className="quiet llPermission"
      aria-label="Permissions"
      title={active ? 'Hands-free enabled · Permissions' : 'Review first · Permissions'}
      aria-pressed={active}
      onClick={open}
    >
      {active ? <Zap /> : <ShieldCheck />}
      <span>{active ? 'Hands-free' : 'Review'}</span>
    </button>
  )
}
export function PermissionSheet({
  mode,
  save,
  project,
  cloud,
  webLimit,
}: {
  webLimit: number
  mode: Choice['mode']
  save: Choice['save']
  project?: Project
  cloud: boolean
}) {
  const [draft, update] = useState<Permissions>(mode ?? defaults)
  const [allowPaid, setPaid] = useState(!!mode?.credits)
  const editHere = !!project && draft.edits === project.id
  const valid =
    draft.checks ||
    draft.renders ||
    draft.web ||
    draft.browser ||
    draft.shell ||
    editHere ||
    draft.credits > 0
  function option(
    label: string,
    detail: string,
    checked: boolean,
    change: (enabled: boolean) => void,
    disabled = false,
  ) {
    return (
      <label className="llGrant">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => change(e.target.checked)}
        />
        <span>
          <b>{label}</b>
          <small>{detail}</small>
        </span>
      </label>
    )
  }
  return (
    <section className="llModes">
      <button type="button" className="llReview" onClick={() => save()}>
        <ShieldCheck />
        <span>
          <b>Review first</b>
          <small>
            {mode
              ? 'Turn off automatic actions for future messages.'
              : 'Active · Check proposed actions before they run.'}
          </small>
        </span>
      </button>
      <h3>
        <Zap size={17} />
        Hands-free
      </h3>
      <p>
        New requests in this workspace can run without asking. Turn it off or switch to Review first to
        approve each action. Stop active runs separately.
      </p>
      {option(
        'Run local checks',
        'Scan saved source and run supported tests in isolation.',
        draft.checks,
        (v) => update({ ...draft, checks: v }),
      )}
      {option(
        'Apply checked edits',
        project
          ? 'Only in ' + project.name + '. Recheck saved files and keep Undo.'
          : 'Connect a folder to authorize changes to that project.',
        editHere,
        (v) => update({ ...draft, edits: v ? project!.id : '' }),
        !project,
      )}
      {option(
        'Generate on this PC',
        'Render prepared briefs on your GPU. Image edits can reuse the last still.',
        draft.renders,
        (v) => update({ ...draft, renders: v }),
      )}
      {option(
        'Run isolated browser tasks',
        'Practice or connected project only. Up to 6 steps and $0.06. Fortytwo receives the goal and filtered controls and text. Screenshots stay local.',
        draft.browser,
        (v) => update({ ...draft, browser: v }),
      )}
      {option(
        'Run shell commands',
        'Let the model run commands in the connected project folder with your user rights (PowerShell/cmd on Windows, sh elsewhere). Commands are not reviewed one by one, so enable only for projects you trust.',
        !!draft.shell,
        (v) => update({ ...draft, shell: v }),
      )}
      {option(
        'Search the web',
        'Explicit search requests only. Up to ' +
          webLimit +
          ' external ' +
          (webLimit === 1 ? 'query' : 'queries') +
          ' and ' +
          searchCost(webLimit) +
          ' extra per turn.',
        draft.web,
        (v) => update({ ...draft, web: v }),
      )}
      {cloud &&
        option(
          'Use imgnAI credits',
          'One prepared generation per request with known pricing. Uploads and references still need review.',
          allowPaid,
          (v) => {
            setPaid(v)
            update({ ...draft, credits: v ? 1 : 0 })
          },
        )}
      {cloud && allowPaid && (
        <label className="llCredit">
          Maximum credits per request
          <input
            type="number"
            min={0.01}
            step={0.01}
            max={10000}
            defaultValue={draft.credits}
            onChange={(e) => update({ ...draft, credits: e.target.valueAsNumber })}
          />
        </label>
      )}
      <small>
        Workspace limits and private requests still apply. Desktop control, external sites, project scripts
        and schedules keep their own approval steps.
      </small>
      <button
        type="button"
        className="primary"
        disabled={
          !valid ||
          !Number.isFinite(draft.credits) ||
          (allowPaid && draft.credits < 0.01) ||
          draft.credits > 10000
        }
        onClick={() =>
          save({
            ...draft,
            webLimit: draft.web ? webLimit : undefined,
            edits: editHere ? draft.edits : '',
            credits: cloud ? draft.credits : 0,
          })
        }
      >
        <Zap />
        {mode ? 'Save permissions' : 'Enable hands-free'}
      </button>
    </section>
  )
}

export function TaskReceipt({ turn, jobs }: { turn: ChatTurn; jobs: import('../localMedia').LocalJob[] }) {
  const task =
    turn.patch?.state === 'undone' && turn.auto?.stage === 'applied'
      ? { ...turn.auto, stage: 'rolled-back' as const, detail: 'The applied change was undone.' }
      : turn.auto
  if (!task) return null
  const linked = jobs.filter((j) => task.jobs?.includes(j.id))
  const complete = linked.filter((j) => j.status === 'complete').length
  const error = linked.filter((j) => j.status === 'cancelled' || j.status === 'failed').length
  const expected = task.jobs?.length
  const state =
    expected && task.stage === 'queued'
      ? complete === expected
        ? 'Render complete'
        : error
          ? 'Render stopped'
          : linked.length < expected
            ? 'Check local library'
            : linked.some((j) => j.status === 'running')
              ? 'Rendering locally'
              : 'Sent to local queue'
      : undefined
  const info = state
    ? complete +
      ' of ' +
      expected +
      ' complete' +
      (error ? ' · ' + error + ' stopped' : '') +
      (linked.some((j) => j.referenceId) ? ' · Previous still attached' : '')
    : task.detail
  const states = {
    planning: task.kind === 'edit' ? 'Preparing changes' : 'Preparing a creative brief',
    checking: 'Verifying changes',
    applied: 'Changes applied',
    queued: 'Sent to local queue',
    review: 'Review needed',
    'rolled-back': 'Restored original files',
    interrupted: 'Interrupted',
  }
  const Icon = error
    ? CircleAlert
    : state && state !== 'Render complete'
      ? Play
      : task.stage === 'applied' || task.stage === 'queued'
        ? CheckCircle2
        : task.stage === 'review' || task.stage === 'interrupted'
          ? CircleAlert
          : task.stage === 'rolled-back'
            ? RotateCcw
            : Play
  return (
    <div className="llReceipt" data-stage={task.stage} role="status">
      <Icon />
      <span>
        <b>Hands-free · {state ?? states[task.stage]}</b>
        {info && <small>{info}</small>}
      </span>
    </div>
  )
}
