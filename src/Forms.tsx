import { Providers } from './Providers'
import { FortytwoKey } from './FortytwoKey'
import { AgentLimitsSettings } from './AgentLimits'
import { AgentDefaultsSettings } from './AgentDefaultsSettings'
import { useState, useRef, useEffect, type FormEvent } from 'react'
import { ArrowUpRight, Wallet, Check, ChevronRight, Plus, X, Pencil } from 'lucide-react'
import type { Project, Settings as Config } from '../shared'
import { api, useLab, Panel, date, Status, uid, money } from './context'
import { AuditForm } from './AuditForm'
import { RepoSetup } from './Repo'
import { ProofSetup } from './Proof'

export function Projects() {
  const { project, state, modal, select } = useLab()
  return (
    <div className="stack">
      {state.projects.map((p) => {
        const rows = state.history.filter((h) => h.project.id === p.id)
        return (
          <Panel
            key={p.id}
            title={p.name}
            tools={
              project?.id === p.id ? (
                <button onClick={() => modal('edit')}>
                  <Pencil /> Edit
                </button>
              ) : (
                <button onClick={() => select(p.id)}>
                  Select <ChevronRight />
                </button>
              )
            }
          >
            <div className="pad stack">
              <div className="flex">
                <span className="tag">{p.environment}</span>
                <span className="mono muted wrap">{p.target}</span>
              </div>
              <p>{p.goals || 'No goals set'}</p>
              {rows.map((h) => (
                <button key={h.id} className="row" onClick={() => select(p.id, h.id)}>
                  <code>{uid(h.id)}</code>
                  <span>{date(h.start)}</span>
                  <span>{h.issues} findings</span>
                  <Status status={h.status} />
                  <ChevronRight />
                </button>
              ))}
            </div>
          </Panel>
        )
      })}
      {!state.projects.length && <p>Connect a repository, static build or public HTTPS page to begin.</p>}
    </div>
  )
}
import { StudioSettings } from './StudioSettings'
import { TabDraftSettings } from './tabDrafts'
import { ImgnEntry } from './ImgnEntry'
export function Settings() {
  const { state, refresh, error } = useLab()
  const [providers, manageProviders] = useState(false)
  const [draft, set] = useState<typeof state.settings>(),
    [saved, done] = useState<number | false>(false),
    [pending, busy] = useState(false)
  const values = draft ?? state.settings
  const lastLimits = useRef<Pick<typeof values, 'budget' | 'perRun' | 'revision'>>(undefined)
  const unlimited = values.budget === null && values.perRun === null
  function toggleLimit() {
    if (unlimited) {
      const previous = lastLimits.current
      const caps = previous && previous.revision === state.settings.revision ? previous : state.settings
      set({
        ...values,
        budget: caps.budget === null && caps.perRun === null ? 0 : caps.budget,
        perRun: caps.perRun,
      })
    } else {
      lastLimits.current = { budget: values.budget, perRun: values.perRun, revision: values.revision }
      set({ ...values, budget: null, perRun: null })
    }
    done(false)
  }
  const conflict = !pending && values.revision !== state.settings.revision
  const labels: [Exclude<keyof Config, 'perRun' | 'budget'>, string, number, number, number][] = [
    ['timeout', 'Seconds per sample', 10, 180, 1],
    ['maxRequests', 'Requests per sample', 25, 1000, 1],
    ['maxMB', 'Maximum snapshot (MiB)', 10, 2048, 1],
  ]
  return (
    <div className="stack">
      <Panel
        title="Model providers"
        tools={
          <button className="primary" onClick={() => manageProviders(true)}>
            Manage providers
          </button>
        }
      >
        <div className="pad stack">
          {!providers && <FortytwoKey refresh={refresh} locked={state.localOnly} />}
          <p>
            {state.localOnly
              ? 'Local-only chat is on. Hosted models are paused.'
              : 'Use Fortytwo, connect OpenAI or Claude, sign in through Codex, or run a model locally.'}
          </p>
          {providers && <Providers refresh={refresh} close={() => manageProviders(false)} />}
        </div>
      </Panel>
      {state.workspaceId && (
        <AgentDefaultsSettings key={'defaults-' + state.workspaceId} workspace={state.workspaceId} />
      )}
      <section className="studioPanel spendingPanel" aria-label="Spending and resource limits">
        <h2>
          <Wallet aria-hidden="true" />
          Spending and resource limits
        </h2>
        <form
          className="stack"
          inert={pending}
          onSubmit={async (e) => {
            e.preventDefault()
            if (pending || conflict) return
            busy(true)
            try {
              const result = await api<{ settings: { revision: number } }>('settings', values)
              set(undefined)
              done(result.settings.revision)
            } catch (e) {
              error((e as Error).message)
            } finally {
              refresh()
              busy(false)
            }
          }}
        >
          <button
            type="button"
            className="studioSwitch"
            role="switch"
            aria-label="No spending limit"
            aria-checked={unlimited}
            aria-describedby="budget-scope"
            onClick={toggleLimit}
          >
            <span>
              No spending limit
              <small id="budget-scope">
                Remove both dollar limits for this workspace. Agent jobs can spend all available credits.
                Provider limits still apply.
              </small>
            </span>
            <i aria-hidden="true" />
          </button>
          <small className="budgetTotals">
            {money(state.spent)} estimated usage · {money(state.reserved)} reserved for active or unconfirmed
            calls
          </small>
          {!unlimited && (
            <>
              <small>
                A limit of $0 pauses paid requests. A turn includes the lead and all its subagents.
              </small>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={values.budget !== null}
                  onChange={(e) => {
                    set({ ...values, budget: e.target.checked ? (state.settings.budget ?? 0) : null })
                    done(false)
                  }}
                />
                Set a workspace spending limit
              </label>
              {values.budget !== null && (
                <label>
                  Workspace lifetime limit ($)
                  <input
                    type="number"
                    required
                    min={0}
                    max={1000}
                    step={0.01}
                    value={values.budget}
                    onChange={(e) => {
                      set({ ...values, budget: Number(e.target.value) })
                      done(false)
                    }}
                  />
                </label>
              )}
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={values.perRun !== null}
                  onChange={(e) => {
                    set({
                      ...values,
                      perRun: e.target.checked
                        ? (state.settings.perRun ?? Math.min(100, values.budget ?? 0))
                        : null,
                    })
                    done(false)
                  }}
                />
                Set a separate limit per audit or chat turn
              </label>
              {values.perRun !== null && (
                <label>
                  Limit per audit or chat turn ($)
                  <input
                    type="number"
                    required
                    min={0}
                    max={100}
                    step={0.01}
                    value={values.perRun}
                    onChange={(e) => {
                      set({ ...values, perRun: Number(e.target.value) })
                      done(false)
                    }}
                  />
                </label>
              )}
            </>
          )}
          <details>
            <summary>Browser audit resources</summary>
            <div className="fields">
              {labels.map(([k, label, min, max, step]) => (
                <label key={k}>
                  {label}
                  <input
                    required
                    type="number"
                    min={min}
                    max={max}
                    step={step}
                    value={values[k]}
                    onChange={(e) => {
                      set({ ...values, [k]: Number(e.target.value) })
                      done(false)
                    }}
                  />
                </label>
              ))}
            </div>
          </details>
          {conflict && (
            <p className="amber" role="alert">
              Limits changed on another device. Reload the saved limits before editing.
            </p>
          )}
          <div className="flex">
            {conflict && (
              <button type="button" onClick={() => set(undefined)}>
                Reload limits
              </button>
            )}
            <button className="primary" disabled={pending || conflict}>
              Save limits
            </button>
            {saved === state.settings.revision && (
              <span role="status" className="green">
                Limits saved
              </span>
            )}
            {draft && !pending && !conflict && <small role="status">Unsaved changes</small>}
          </div>
        </form>
      </section>
      {state.workspaceId && <AgentLimitsSettings key={state.workspaceId} workspace={state.workspaceId} />}
      <StudioSettings />
      <TabDraftSettings workspace={state.workspaceId} />
      <ImgnEntry settings />
      <Panel
        title="Fortytwo models"
        tools={
          <span className="tag">
            {state.localOnly ? 'Paused' : state.ready ? 'Key configured' : 'Key missing'}
          </span>
        }
      >
        <div className="pad stack">
          <p>
            Manage your key in Model providers above. Use a dedicated key with its own spending limit.
            Browser-only runs stay local.
          </p>
          <div className="scroll">
            <table className="modelPrices">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Input</th>
                  <th>Cached</th>
                  <th>Output</th>
                </tr>
              </thead>
              <tbody>
                {state.catalog.map((m) => (
                  <tr key={m.id}>
                    <td>{m.name}</td>
                    <td>${m.input}</td>
                    <td>${m.cached}</td>
                    <td>${m.output}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            List prices in USD per million tokens, checked Dec 23, 2026.{' '}
            <a
              className="link"
              href="https://docs.fortytwo.network/docs/pricing"
              target="_blank"
              rel="noreferrer"
            >
              Check prices <ArrowUpRight />
            </a>
          </p>
        </div>
      </Panel>
    </div>
  )
}
export function Forms({ dialog }: { dialog: string }) {
  const { project, state, modal, select, run, view } = useLab()
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialogRef.current?.showModal()
    return () => dialogRef.current?.close()
  }, [])
  const create = dialog === 'new' || dialog === 'edit' || dialog === 'repo'
  const match = /^fix-(browser|source)-(\d+)$/.exec(dialog)
  const focus =
    match && run
      ? { run: run.id, type: match[1] as 'browser' | 'source', index: Number(match[2]) }
      : undefined
  const startFrom =
    dialog === 'repo' ? state.ecosystem.find((item) => item.path === project?.target) : undefined
  const [p, set] = useState<Omit<Project, 'id'> & { id?: string }>(
    dialog === 'edit' && project
      ? project
      : dialog === 'repo'
        ? {
            kind: 'repository',
            name: startFrom ? startFrom.name + ' · Source' : '',
            adapter: project?.adapter ?? 'web',
            environment: 'Repository',
            target: startFrom?.repository ?? '',
            browserBuild: startFrom?.path,
            goals: '',
          }
        : { name: '', adapter: 'web', environment: 'Local build', target: '', goals: '' },
  )
  const repo = p.kind === 'repository'
  const auditing = !create && dialog !== 'switch'
  const [fail, warning] = useState(''),
    [sending, busy] = useState(false)
  const name =
    dialog === 'switch'
      ? 'Switch project'
      : create
        ? dialog !== 'edit'
          ? 'Add project'
          : 'Edit project'
        : dialog === 'prove' || dialog.startsWith('prove-')
          ? 'Fix and verify'
          : focus
            ? 'Work on this finding'
            : dialog === 'review' || dialog === 'retry'
              ? 'Rerun audit'
              : project?.kind === 'repository'
                ? 'New task'
                : 'New audit'
  async function submit(e: FormEvent) {
    e.preventDefault()
    busy(true)
    warning('')
    try {
      const { id } = await api('project', { ...p, authorized: true })
      select(id, '', repo ? 'New task' : 'Overview')
    } catch (e) {
      warning((e as Error).message)
      busy(false)
    }
  }
  const ecosystem = state.ecosystem.find((item) => (repo ? item.repository : item.path) === p.target)
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="lab-modal-title"
      className={auditing ? 'auditDialog' : undefined}
      onCancel={() => modal('')}
      onClick={(e) => {
        if (e.target === dialogRef.current) modal('')
      }}
    >
      <div>
        <div className="panelhead spread">
          <h2 id="lab-modal-title">{name}</h2>
          <button aria-label="Close" className="icon" onClick={() => modal('')}>
            <X />
          </button>
        </div>
        {dialog === 'switch' ? (
          <div className="pad stack">
            {state.projects.map((item) => (
              <button
                key={item.id}
                className="row"
                onClick={() =>
                  select(
                    item.id,
                    '',
                    view === 'New task' || item.kind === 'repository' ? 'New task' : 'Overview',
                  )
                }
              >
                {item.name} <span className="tag">{item.kind === 'repository' ? 'Repo' : item.adapter}</span>
                {project?.id === item.id ? <Check /> : <ChevronRight />}
              </button>
            ))}
            <button onClick={() => modal('new')}>
              <Plus />
              Add project
            </button>
          </div>
        ) : dialog === 'prove' || dialog.startsWith('prove-') ? (
          <ProofSetup dialog={dialog} />
        ) : auditing ? (
          project?.kind === 'repository' ? (
            <RepoSetup
              project={project}
              focus={focus}
              benchmark={dialog === 'benchmark'}
              previous={dialog === 'review' || dialog === 'retry' ? run?.plan : undefined}
              fullReview={dialog === 'review'}
            />
          ) : (
            project && (
              <AuditForm
                key={project.id}
                project={project}
                focus={focus}
                initial={dialog === 'benchmark' ? 'benchmark' : dialog === 'deep' || focus ? 'deep' : 'quick'}
              />
            )
          )
        ) : (
          <form className="pad stack" onSubmit={submit}>
            <div className="taskModes" role="group" aria-label="Project type">
              {(['browser', 'repository'] as const).map((kind) => (
                <button
                  type="button"
                  key={kind}
                  disabled={dialog === 'edit'}
                  aria-pressed={(p.kind ?? 'browser') === kind}
                  onClick={() =>
                    set({
                      ...p,
                      kind,
                      environment: kind === 'repository' ? 'Repository' : 'Local build',
                      target: '',
                      browserBuild: undefined,
                    })
                  }
                >
                  {kind === 'repository' ? 'Repository' : 'Website or game'}
                </button>
              ))}
            </div>
            {state.ecosystem.length > 0 && (
              <label>
                Start from an existing project
                <select
                  value={ecosystem?.path ?? ''}
                  onChange={(e) => {
                    const opt = state.ecosystem.find((i) => i.path === e.target.value)
                    set({
                      ...p,
                      name: opt ? opt.name + (repo ? ' · Source' : '') : '',
                      target: (repo ? opt?.repository : opt?.path) ?? '',
                      browserBuild: repo ? opt?.path : undefined,
                      adapter: opt?.name.includes('Foundation')
                        ? 'foundation'
                        : /Pinball|Snake|Rover/.test(opt?.name ?? '')
                          ? 'game'
                          : 'web',
                      environment: repo ? 'Repository' : 'Local build',
                    })
                  }}
                >
                  <option value="">Custom project</option>
                  {state.ecosystem.map((item) => (
                    <option key={item.path} value={item.path}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {ecosystem && !repo && <p>{ecosystem.note}</p>}
            <label>
              Name
              <input
                required
                maxLength={80}
                placeholder="Project name"
                value={p.name}
                onChange={(e) => set({ ...p, name: e.target.value })}
              />
            </label>
            <label>
              {repo ? 'Repository folder' : 'Build folder or HTTPS URL'}
              <input
                required
                value={p.target}
                placeholder={
                  repo ? 'Absolute path to the project root' : 'Absolute path to dist or https://example.com'
                }
                onChange={(e) =>
                  set({
                    ...p,
                    target: e.target.value,
                    environment: repo
                      ? 'Repository'
                      : e.target.value.startsWith('https:')
                        ? 'Website'
                        : 'Local build',
                    browserBuild: undefined,
                  })
                }
              />
            </label>
            {repo && (
              <label>
                Browser build (optional)
                <input
                  placeholder="Absolute path to an existing public build"
                  value={p.browserBuild ?? ''}
                  onChange={(e) => set({ ...p, browserBuild: e.target.value })}
                />
              </label>
            )}
            <div className="fields">
              <label>
                Environment
                <input
                  required
                  value={p.environment}
                  maxLength={70}
                  onChange={(e) => set({ ...p, environment: e.target.value })}
                />
              </label>
              <label>
                Adapter
                <select
                  value={p.adapter}
                  onChange={(e) => set({ ...p, adapter: e.target.value as Project['adapter'] })}
                >
                  <option value="web">Website</option>
                  <option value="foundation">Foundation flows</option>
                  <option value="game">Game replay</option>
                </select>
              </label>
            </div>
            <label>
              Goals
              <textarea
                value={p.goals}
                maxLength={500}
                onChange={(e) => set({ ...p, goals: e.target.value })}
                placeholder="Which interactions or performance targets matter?"
              />
            </label>
            <label className="toggle">
              <input required type="checkbox" />I have permission to test this project.{' '}
              {repo
                ? 'Any attached browser build contains only public assets.'
                : 'The build contains only public assets.'}
            </label>
            {fail && <p className="red">{fail}</p>}
            <button disabled={sending} className="primary">
              Save project
            </button>
          </form>
        )}
      </div>
    </dialog>
  )
}
