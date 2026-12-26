import { useEffect, useState } from 'react'
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Play,
  ScanLine,
  SlidersHorizontal,
  Sparkles,
  ScanSearch,
  Wrench,
  Zap,
} from 'lucide-react'
import { availableBudget, devices, issues, type Plan, type Project, type State } from '../shared'
import { api, devIcons, money, Select, useLab, workspaceFunds } from './context'
import './audit.css'

const presets = [
  { id: 'quick', title: 'Quick scan', icon: Zap },
  { id: 'deep', title: 'Deep audit', icon: ScanLine },
  { id: 'benchmark', title: 'Benchmark', icon: ArrowLeftRight },
] as const
type Preset = (typeof presets)[number]['id']

export function auditPlan(preset: Preset, local: boolean, catalog: State['catalog']): Plan {
  const ai = preset !== 'quick'
  return {
    devices: [...devices],
    repeats: ai ? 3 : 1,
    models: ai ? catalog.slice(0, preset === 'deep' ? 1 : undefined).map((m) => m.id) : [],
    effort: ai ? 'high' : 'medium',
    optimize: local && ai,
    source: local && ai,
    vision: ai,
  }
}

export function TaskModes({ auto, onChange }: { auto: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="taskModes" role="group" aria-label="How to work">
      <button type="button" aria-pressed={!auto} onClick={() => onChange(false)}>
        <ScanSearch />
        Audit only
      </button>
      <button type="button" aria-pressed={auto} onClick={() => onChange(true)}>
        <Wrench />
        Autopilot
      </button>
    </div>
  )
}

export function AuditForm({
  project,
  initial,
  focus,
}: {
  project: Project
  initial: Preset
  focus?: Plan['focus']
}) {
  const { state, go, select, run } = useLab()
  const issue = focus && run ? issues(run.baseline)[focus.index] : undefined
  const [goal, setGoal] = useState(
    issue
      ? 'Focus only on ' +
          issue.title +
          ' ' +
          (issue.selector || issue.code) +
          '. Explain the cause and test the smallest eligible fix.'
      : project.goals,
  )
  const local = !project.target.startsWith('https://')
  const defaults = (id: Preset) => auditPlan(id, local, state.catalog)
  const [preset, setPreset] = useState(initial)
  const [plan, setPlan] = useState(() => defaults(initial))
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const ai = preset !== 'quick'
  const { settings, spent, reserved } = state
  const can = state.ready && availableBudget(settings, spent, reserved) >= 0.244
  const unavailable = ai && !can
  const samples = plan.repeats * plan.devices.length
  const invalid = !samples
    ? 'Choose at least one screen size.'
    : preset === 'benchmark' && plan.models.length < 2
      ? 'Choose at least one comparison model.'
      : ''
  const modified = JSON.stringify(plan) !== JSON.stringify(defaults(preset))
  const descriptions = {
    quick: 'Browser checks only. No AI usage.',
    deep: local
      ? 'Laser Blue reviews findings and suggests fixes.'
      : 'Laser Blue reviews findings and recommends tests.',
    benchmark: 'Compare Laser Blue with DeepSeek and Qwen.',
  }
  const title = presets.find((p) => p.id === preset)!.title
  useEffect(() => {
    document.title = title + ' · ' + project.name + ' · LaserLab'
    return () => {
      document.title = 'Workspace · LaserLab'
    }
  }, [title, project.name])
  function choose(id: Preset) {
    setPreset(id)
    setPlan(defaults(id))
    setError('')
  }
  function edit(changes: Partial<Plan>) {
    setPlan({ ...plan, ...changes })
    setError('')
  }
  async function start() {
    if (sending || unavailable || invalid) return
    setSending(true)
    setError('')
    try {
      const { id } = await api('run', {
        ...plan,
        project: project.id,
        goal: ai ? goal.trim() : undefined,
        focus,
      })
      select(project.id, id, 'Live lab')
    } catch (err) {
      setError((err as Error).message)
      setSending(false)
    }
  }
  const evidence = [
    'goals',
    'browser results',
    ...(plan.source ? ['a filtered HTML excerpt'] : []),
    ...(plan.vision ? ['the first viewport screenshot'] : []),
  ]
  return (
    <div className="auditSetup">
      <div className="auditBody">
        <div className="auditTarget">
          <h3>{project.name}</h3>
          <span>
            {project.environment} ·{' '}
            {project.adapter === 'game'
              ? 'Game replay'
              : project.adapter === 'foundation'
                ? 'Foundation flows'
                : 'Website'}
          </span>
        </div>
        {ai && (
          <textarea
            className="goalBox"
            rows={2}
            value={goal}
            aria-label="Task goal"
            placeholder="What should Laser Blue investigate?"
            onChange={(e) => setGoal(e.target.value)}
          />
        )}
        <fieldset className="auditPresets" aria-label="Audit preset" disabled={sending}>
          {presets.map(({ id, title, icon: Icon }) => (
            <label key={id} className="auditPreset">
              <input
                type="radio"
                name="auditPreset"
                aria-label={title}
                checked={preset === id}
                onChange={() => choose(id)}
              />
              <span className="presetIcon">
                <Icon />
              </span>
              <span className="presetCopy">
                <strong>{title}</strong>
                <small>{descriptions[id]}</small>
              </span>
              <span className="presetRadio" aria-hidden="true">
                {preset === id && <Check />}
              </span>
            </label>
          ))}
        </fieldset>
        <div className="auditScope" aria-live="polite">
          <div className="auditDevices">
            {plan.devices.map((device) => {
              const Icon = devIcons[device]
              return (
                <span key={device}>
                  <Icon />
                  {device}
                </span>
              )
            })}
          </div>
          <span>
            {samples} {samples === 1 ? 'sample' : 'samples'}
            {ai ? ' · ' + plan.effort + ' reasoning' : ''}
          </span>
        </div>
        {ai && local && <TaskModes auto={plan.optimize} onChange={(optimize) => edit({ optimize })} />}
        <details className="auditOptions">
          <summary>
            <SlidersHorizontal /> Advanced settings
            {modified && <small>Customized</small>}
            <ChevronDown />
          </summary>
          <fieldset className="stack" disabled={sending}>
            <div className="choices" role="group" aria-label="Screen sizes">
              {devices.map((d) => {
                const Icon = devIcons[d]
                const selected = plan.devices.includes(d)
                return (
                  <button
                    type="button"
                    key={d}
                    aria-pressed={selected}
                    onClick={() =>
                      edit({
                        devices: devices.filter((v) => (v === d ? !selected : plan.devices.includes(v))),
                      })
                    }
                  >
                    <Icon />
                    {d}
                  </button>
                )
              })}
            </div>
            <div className={ai ? 'fields' : ''}>
              <label>
                Samples per viewport
                <select value={plan.repeats} onChange={(e) => edit({ repeats: Number(e.target.value) })}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              {ai && (
                <label>
                  Reasoning effort
                  <Select
                    label="Reasoning effort"
                    values={state.efforts}
                    value={plan.effort}
                    onChange={(effort) => edit({ effort })}
                  />
                </label>
              )}
            </div>
            {preset === 'benchmark' &&
              state.catalog.slice(1).map((m) => (
                <label key={m.id} className="toggle">
                  <input
                    type="checkbox"
                    checked={plan.models.includes(m.id)}
                    onChange={(e) =>
                      edit({
                        models: state.catalog
                          .filter((other) =>
                            other.id === m.id ? e.target.checked : plan.models.includes(other.id),
                          )
                          .map((other) => other.id),
                      })
                    }
                  />
                  Compare with {m.name}
                </label>
              ))}
            {local && (
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={plan.optimize}
                  onChange={(e) => edit({ optimize: e.target.checked })}
                />
                Test eligible changes in isolated copies
              </label>
            )}
            {ai && local && (
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={plan.source}
                  onChange={(e) => edit({ source: e.target.checked })}
                />
                Include HTML excerpt for patch generation
              </label>
            )}
            {ai && (
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={plan.vision}
                  onChange={(e) => edit({ vision: e.target.checked })}
                />
                Include the first viewport screenshot
              </label>
            )}
            {modified && (
              <button type="button" className="link" onClick={() => choose(preset)}>
                Restore preset
              </button>
            )}
          </fieldset>
        </details>
        {unavailable ? (
          <p>
            Laser Blue needs a configured key and available budget.{' '}
            <button type="button" className="link" onClick={() => go('Settings')}>
              Open Settings
            </button>
          </p>
        ) : (
          <div className="auditNotice">
            {ai && <p>Starting sends {new Intl.ListFormat('en').format(evidence)} to Fortytwo.</p>}
            {plan.optimize && <p>Eligible fixes are tested on isolated copies.</p>}
            {!plan.optimize && ai && local && <p>Review the findings before trying a change.</p>}
            {!local && <p>Website checks are read-only.</p>}
          </div>
        )}
        {(invalid || error) && (
          <p role="alert" className="red">
            {invalid || error}
          </p>
        )}
      </div>
      <div className="auditFooter">
        <div className="auditCost">
          <span>
            {ai ? <Sparkles /> : <Zap />}
            {ai ? (preset === 'deep' ? 'Laser Blue' : plan.models.length + ' models') : 'Browser only'}
          </span>
          <small>
            {ai
              ? settings.perRun === null
                ? workspaceFunds(state)
                : money(settings.perRun) + ' per audit limit'
              : 'No model cost'}
          </small>
        </div>
        <button
          type="button"
          className="primary"
          disabled={sending || unavailable || !!invalid}
          onClick={start}
        >
          <Play />
          {sending ? 'Starting…' : 'Start audit'}
        </button>
      </div>
    </div>
  )
}
