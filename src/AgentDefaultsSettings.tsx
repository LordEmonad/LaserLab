import { useState } from 'react'
import { ArrowDown, MessageSquare, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useLab } from './context'
import { removeProjectTrust, setAgentDefault, trustProject, useWorkspaceDefaults } from './agentDefaults'
import './agentDefaults.css'

const modes = [
  [
    'persistent',
    'Persistent by default',
    'Keep working and checking results until done, blocked or stopped. Long jobs can use substantial credits.',
  ],
  [
    'background',
    'Background by default',
    'Start eligible requests in a separate chat so you can keep working here.',
  ],
] as const

export function AgentDefaultsSettings({ workspace }: { workspace: string }) {
  const { state, project } = useLab()
  const prefs = useWorkspaceDefaults(workspace)
  const repositories = state.projects.filter((p) => p.kind === 'repository')
  const [id, select] = useState(project?.kind === 'repository' ? project.id : '')
  const [confirm, ask] = useState('')
  const [message, report] = useState('')
  const [failed, warn] = useState(false)
  const current = repositories.find((p) => p.id === id)
  const identity = current ? JSON.stringify([current.id, current.target]) : ''
  const trusted = !!current && prefs.trusted.some((p) => p.id === current.id && p.target === current.target)
  const web = state.studio?.values.webLimit == null ? undefined : state.studio.values.webDefault
  function saved(ok: boolean) {
    ask('')
    warn(!ok)
    report(
      ok ? 'Saved on this device.' : 'Could not save this change. Check storage permissions and try again.',
    )
  }
  function showWeb() {
    const toggle = document.getElementById('studio-web-search')
    toggle?.focus({ preventScroll: true })
    toggle?.scrollIntoView({ block: 'center' })
  }
  return (
    <section className="studioPanel agentDefaults" aria-label="Chat defaults">
      <div className="studioHead">
        <div>
          <h2>
            <MessageSquare aria-hidden="true" />
            Chat defaults
          </h2>
          <small>
            Saved automatically for this workspace on this device. Override any default before sending.
          </small>
        </div>
      </div>
      {modes.map(([key, title, hint]) => (
        <button
          key={key}
          type="button"
          role="switch"
          aria-label={title}
          aria-describedby={'agent-default-' + key}
          aria-checked={prefs[key]}
          className="studioSwitch"
          onClick={() => saved(setAgentDefault(workspace, key, !prefs[key]))}
        >
          <span>
            {title}
            <small id={'agent-default-' + key}>{hint}</small>
          </span>
          <i aria-hidden="true" />
        </button>
      ))}
      <div className="agentDefaultInfo">
        <small>These modes require subagents. Agent jobs skip hosted Web search.</small>
        {typeof web === 'boolean' && (
          <button type="button" className="quiet" onClick={showWeb}>
            Web default · {web ? 'On' : 'Off'} <ArrowDown aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="studioGroup agentTrust">
        <h3>
          <ShieldAlert aria-hidden="true" />
          YOLO for trusted projects
        </h3>
        <small>
          Only projects you trust here start with YOLO on. Agents can edit files and run commands as you
          without review.
        </small>
        {repositories.length > 0 ? (
          <div className="agentTrustChoice">
            <label>
              YOLO project
              <select
                value={current?.id ?? ''}
                aria-label="YOLO project"
                onChange={(e) => {
                  select(e.target.value)
                  ask('')
                  report('')
                }}
              >
                <option value="">Choose a project</option>
                {repositories.map((p) => (
                  <option key={p.id} value={p.id}>
                    {prefs.trusted.some((entry) => entry.id === p.id && entry.target === p.target)
                      ? 'YOLO on · '
                      : ''}
                    {p.name} · {p.target}
                  </option>
                ))}
              </select>
            </label>
            {current && (
              <code dir="ltr" id="agent-trust-path">
                {current.target}
              </code>
            )}
            {current &&
              (trusted ? (
                <div className="agentTrustActions">
                  <span>
                    <ShieldCheck aria-hidden="true" />
                    YOLO on for this project
                  </span>
                  <button type="button" onClick={() => saved(removeProjectTrust(workspace, current))}>
                    Remove YOLO trust
                  </button>
                </div>
              ) : confirm === identity ? (
                <div className="agentTrustConfirm" role="group" aria-labelledby="agent-trust-title">
                  <strong id="agent-trust-title">Enable YOLO for future requests in {current.name}?</strong>
                  <p id="agent-trust-warning">
                    Commands can change or delete files outside this folder. This permission stays on after
                    restart until you remove it.
                  </p>
                  <div className="agentTrustActions">
                    <button
                      type="button"
                      autoFocus
                      aria-describedby="agent-trust-path agent-trust-warning"
                      onClick={() => ask('')}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="agentTrustEnable"
                      aria-describedby="agent-trust-path agent-trust-warning"
                      onClick={() => saved(trustProject(workspace, current))}
                    >
                      Enable YOLO by default
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    ask(identity)
                    report('')
                  }}
                >
                  Trust this project for YOLO
                </button>
              ))}
          </div>
        ) : (
          <small className="studioNote">Connect a project folder to enable YOLO.</small>
        )}
        {prefs.trusted.length > (trusted ? 1 : 0) && (
          <div className="agentTrustActions">
            <small>
              {prefs.trusted.length === 1 ? '1 trusted project' : prefs.trusted.length + ' trusted projects'}
            </small>
            <button type="button" className="quiet" onClick={() => saved(removeProjectTrust(workspace))}>
              Clear all YOLO trust
            </button>
          </div>
        )}
      </div>
      {message && (
        <small className="studioNote" role={failed ? 'alert' : 'status'}>
          {message}
        </small>
      )}
    </section>
  )
}
