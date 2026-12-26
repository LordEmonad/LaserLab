import { useEffect, useState } from 'react'
import { Activity, AlertTriangle, Check, ChevronDown, CircleHelp, Minus, RefreshCw } from 'lucide-react'
import type { Conversation } from '../chat'
import { chatProvider, isLocalChat } from '../chatRouting'
import { api, useLab } from './context'
import {
  amount,
  chatAllowance,
  chatIssues,
  inspectableModels,
  modelFeatures,
  providerIssue,
  type Connections,
  type Diagnostic,
  type ModelContext,
} from './modelHealth'
import './modelDiagnostics.css'

type Props = ModelContext & {
  model: string
  chat?: Conversation
  openProviders: () => void
  openSettings: () => void
  openSetup?: () => void
}

type CheckResult = { connections: Connections; time: number } | { problem: string }

// Read the authenticated host's configuration only. An explicit Test connection
// in Manage providers is required to contact the actual provider.
function useHostCheck(open: boolean) {
  const [result, setResult] = useState<CheckResult>()
  const [attempt, recheck] = useState(0)
  useEffect(() => {
    setResult(undefined)
    if (!open) return
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 7000)
    let cancelled = false
    api<Connections>('providers', undefined, controller.signal)
      .then((connections) => {
        if (!Array.isArray(connections.providers)) throw Error()
        if (!cancelled) setResult({ connections, time: Date.now() })
      })
      .catch((error) => {
        if (!cancelled)
          setResult({
            problem:
              error?.message === 'locked'
                ? 'Session locked. Reopen the workspace from the host.'
                : 'Cannot read provider settings. Check that LaserLab is running and this device can reach it.',
          })
      })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      cancelled = true
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [open, attempt])
  return { result, retry: () => recheck((n) => n + 1) }
}

export function ModelDiagnostics(props: Props) {
  const { state, refresh } = useLab()
  const { model, chat, openProviders, openSettings, openSetup } = props
  const [open, expand] = useState(false)
  const [preview, inspect] = useState<string>()
  const [now, tick] = useState(Date.now)
  const { result, retry } = useHostCheck(open)
  const last = chat?.turns.at(-1)
  const pending = !!last && !last.end
  useEffect(() => {
    if (!pending) return
    tick(Date.now())
    const timer = window.setInterval(() => tick(Date.now()), 5000)
    return () => window.clearInterval(timer)
  }, [pending, last?.id])

  const choices = inspectableModels(state)
  const id = open ? (preview ?? model) : model
  const item = choices.find((c) => c.id === id)
  const local = isLocalChat(id)
  const connections = result && 'connections' in result ? result.connections : undefined
  const issue = providerIssue(state, id, connections)
  const allowance = item && chatAllowance(state, item, props.web)
  const issues: Diagnostic[] = []
  if (issue) issues.push(issue)
  if (allowance?.blocked)
    issues.push({
      title: 'Below the minimum hold',
      detail:
        (allowance.web ? 'Turn off Web or check' : 'Check') +
        ' the workspace and per-turn limits, or choose a lower-cost model.',
      action: 'settings',
    })
  issues.push(...chatIssues(chat, now))
  const actions = {
    providers: ['Open connections', openProviders],
    settings: ['Review limits', openSettings],
    setup: ['Fortytwo setup', openSetup ?? openProviders],
  } as const
  const alert = issues[0]?.title ?? (result && 'problem' in result ? 'Host check failed' : '')
  return (
    <section className="modelHealth" aria-label="Model diagnostics">
      <button
        type="button"
        className="pickLine"
        aria-expanded={open}
        aria-label="Model diagnostics"
        onClick={() => {
          inspect(undefined)
          expand(!open)
        }}
      >
        <Activity />
        <span>
          Model diagnostics
          <small className={alert ? 'mhWarning' : ''}>
            {alert || 'Capabilities, connection and spending'}
          </small>
        </span>
        <ChevronDown className="mhArrow" />
      </button>
      {open && (
        <div className="mhBody">
          <label>
            Inspect a model without switching
            <select
              aria-label="Inspect a model"
              value={id}
              disabled={!choices.length}
              onChange={(event) => inspect(event.target.value)}
            >
              {!item && (
                <option value={id}>{id ? chatProvider(id) + ' unavailable' : 'No models connected'}</option>
              )}
              {choices.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {model === m.id ? ' · Current' : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="mhHost">
            <div role="status">
              {!result ? (
                'Checking LaserLab…'
              ) : 'problem' in result ? (
                <span className="mhWarning">{result.problem}</span>
              ) : (
                <>
                  <strong>
                    Host reachable ·{' '}
                    {new Date(result.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </strong>
                  <div>Local check only. No model request.</div>
                </>
              )}
            </div>
            <button
              type="button"
              disabled={!result}
              onClick={() => {
                retry()
                refresh()
              }}
            >
              <RefreshCw /> Recheck
            </button>
          </div>
          {issues.map(({ title, detail, action }, index) => (
            <div className="mhNotice" key={title}>
              <strong>
                <AlertTriangle />
                {title}
              </strong>
              {detail}
              {action && issues.findIndex((row) => row.action === action) === index && (
                <button type="button" onClick={actions[action][1]}>
                  {actions[action][0]}
                </button>
              )}
            </div>
          ))}
          {item && (
            <>
              <div className="mhCosts">
                <strong>
                  {chatProvider(id)} · {local ? 'On this PC' : 'Hosted'}
                </strong>
                {allowance ? (
                  <>
                    <div>
                      Minimum hold{allowance.web ? ' with Web' : ''} · {amount(allowance.minimum)}
                    </div>
                    <div>
                      {Number.isFinite(allowance.available)
                        ? amount(allowance.available) + ' available for a new turn'
                        : 'No workspace or per-turn limit'}
                    </div>
                    {state.reserved > 0 && <div>{amount(state.reserved)} reserved across the workspace</div>}
                    <div>Holds can exceed final charges. Provider balance is separate.</div>
                  </>
                ) : local ? (
                  'No hosted chat charge.'
                ) : (
                  'ChatGPT plan and usage limits apply.'
                )}
              </div>
              <table aria-label="Chat model capabilities">
                <caption>Capabilities in LaserLab</caption>
                <tbody>
                  {modelFeatures(state, item, props).map(([name, text, available]) => {
                    const Icon = available === undefined ? CircleHelp : available ? Check : Minus
                    return (
                      <tr key={name}>
                        <th scope="row">{name}</th>
                        <td className={available ? 'mhYes' : ''}>
                          <span>
                            <Icon aria-hidden="true" />
                            {text}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {local && (
                <div>
                  Tool calls depend on the loaded local model.{' '}
                  {item.vision
                    ? 'Ollama confirmed image input for this selection.'
                    : id === 'ollama/local'
                      ? 'Use Test connection in Manage providers to check image support after a restart or model change.'
                      : 'Images stay out of chat input for this connection.'}
                </div>
              )}
              {item.tools && state.playtesting && (
                <div>
                  Ask to playtest a static web draft. The model receives findings as text.
                  {item.vision && ' Share screenshots only if you opt in for that turn.'}
                </div>
              )}
              {item.tools && <div>Media renders use the selected generator and its own limits.</div>}
            </>
          )}
        </div>
      )}
    </section>
  )
}
