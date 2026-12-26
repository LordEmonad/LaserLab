import { useEffect, useState, type FormEvent } from 'react'
import { CalendarClock, Play, Pause, Plus, AlertTriangle } from 'lucide-react'
import { api, useLab, date } from './context'
import { chatProvider, exemptChat, isLocalChat } from '../chatRouting'
import type { Routine, Job } from '../work'
import type { LocalKind, LocalJob } from '../localMedia'
import { takeRoutineDraft, type RoutineRequest } from './routineDraft'
import { H3Direction, useH3Direction } from './H3Direction'
import { formatH3 } from '../h3Prompt'
import { LocalLibraryButton, LocalRoutineFields, formatName } from './LocalRoutine'
import './routineReview.css'

export function needsReview(r: Routine) {
  return !!r.reason && r.reason !== 'Finished' && r.reason !== 'Paused'
}

export function RoutineNotice({ data, show }: { data: Routine[]; show: () => void }) {
  const count = data.filter(needsReview).length
  return count ? (
    <div role="status" className="reviewAlert reviewBanner">
      <AlertTriangle />
      <strong>
        {count} {count === 1 ? 'routine needs' : 'routines need'} attention
      </strong>
      <button onClick={show}>Review routines</button>
    </div>
  ) : null
}

function local(at: number) {
  const t = new Date(at)
  return new Date(at - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
function terms(model?: string) {
  return isLocalChat(model) ? 'Local, no API charge' : 'ChatGPT account limits apply'
}
function RoutinePricing({
  edit,
  id,
  select,
}: {
  edit: Partial<Routine>
  id: string
  select: (value: string) => void
}) {
  const { state } = useLab()
  const catalog = state.chatCatalog ?? state.catalog
  const [limit, setLimit] = useState(String(exemptChat(edit.model) ? 0.5 : (edit.budget ?? 0.5)))
  const model = catalog.find((c) => c.id === id)
  // Same full-context reservation and minimum reply size as scheduledPrompt.
  const minimum = model ? Math.ceil((model.context * model.input + 256 * model.output) / 10000) / 100 : 0
  const tooLow = Number(limit) < minimum
  return (
    <>
      <div className="toolRow">
        <label>
          Model
          <select
            required
            disabled={!catalog.length}
            name="model"
            value={model?.id ?? ''}
            onChange={(e) => select(e.target.value)}
          >
            {!model && (
              <option value="" disabled>
                {id ? id + ' · unavailable' : 'Choose an available model'}
              </option>
            )}
            {catalog.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {model && !exemptChat(id) && (
          <label>
            USD per run
            <input
              type="number"
              step="0.01"
              min={Math.max(0.01, minimum)}
              max="10"
              required
              name="budget"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
          </label>
        )}
      </div>
      {!model ? (
        <small role="status">Check Providers or choose an available chat model.</small>
      ) : exemptChat(id) ? (
        <small role="status">
          {terms(id)}.{' '}
          {isLocalChat(id)
            ? 'Runs on this PC using the configured model.'
            : 'Runs through the signed-in Codex account.'}
        </small>
      ) : (
        <small className={tooLow ? 'lrLowBudget' : ''} role="status">
          {tooLow ? 'This cap is too low. ' : ''}
          {model.name} currently needs at least {'$' + minimum.toFixed(2)} available for the temporary hold.
          The per-run and workspace limits both apply. A short reply can cost less.
        </small>
      )}
    </>
  )
}
export function Routines({
  data,
  jobs,
  project,
  reload,
  open,
  reuse,
}: {
  data: Routine[]
  jobs: Job[]
  project: string
  reload: () => Promise<void>
  open: (id: string) => void
  reuse: (job: LocalJob) => void
}) {
  const { state, go } = useLab(),
    repos = state.projects.filter((p) => p.kind === 'repository')
  const [edit, set] = useState<Partial<Routine> | null>(data.length ? null : {}),
    [err, warn] = useState(''),
    [pending, busy] = useState(false)
  const [mode, pick] = useState<Routine['mode']>('verify'),
    [rate, repeat] = useState<Routine['rate']>('daily')
  const [first, setFirst] = useState(() => local(Date.now() + 600000))
  const [kind, setKind] = useState<LocalKind>('image')
  const [seconds, setSeconds] = useState<5 | 10>(state.studio?.values.seconds ?? 5)
  const scheduledVideo = { local: true, seconds, reference: true } as const
  const [ready, setReady] = useState(false)
  const [acceptedPrompt, approve] = useState<string | null>(null)
  const [reviewOpt, setReview] = useState(false)
  const review = mode === 'verify' && reviewOpt
  const media = mode === 'local-media'
  const promptMode = mode === 'prompt'
  const catalog = state.chatCatalog ?? state.catalog
  const defaultModel = state.studio?.values.chat
  const preset =
    defaultModel && !['last', 'imgn'].includes(defaultModel) ? defaultModel : (catalog[0]?.id ?? '')
  const [modelId, chooseModel] = useState(preset)
  const provider = chatProvider(modelId)
  const exempt = exemptChat(modelId)
  const selectedModel = catalog.find((m) => m.id === modelId)
  const missingModel = !selectedModel
  const folderless = promptMode && modelId === 'codex/chatgpt'
  const [promptProject, chooseProject] = useState('')
  useEffect(() => {
    if (promptMode || review) approve(null)
  }, [selectedModel?.name, promptMode, review])
  const [source, setSource] = useState(false)
  const [notes, setNotes] = useState<string[]>([])
  const [intent, suggest] = useState<Exclude<RoutineRequest, { action: 'create' }>>()
  const matches = intent?.target
    ? data.filter((r) => r.title.trim().toLowerCase() === intent.target.toLowerCase())
    : []
  const target = matches.length === 1 ? matches[0] : undefined
  const operation = intent?.action
  const actionName =
    operation && operation !== 'list'
      ? { run: 'Run now', pause: 'Pause', resume: 'Resume', remove: 'Remove', edit: 'Edit' }[operation]
      : undefined
  const [direction, setDirection] = useH3Direction()
  const [localPrompt, changeLocal] = useState('')
  const [paidPrompt, changePaid] = useState('')
  const video = media && kind === 'video'
  // Freeze the reviewed script in the schedule. Later preference changes cannot alter a run.
  const prompt = video
    ? formatH3(localPrompt, direction, scheduledVideo)
    : media
      ? localPrompt.trim()
      : paidPrompt
  // Direction preferences are also editable in the library while this form stays mounted.
  const consent = acceptedPrompt === prompt
  const limit = media ? 4000 : 8000
  const long = (media || promptMode) && prompt.length > limit
  const cannotSave =
    pending ||
    long ||
    (media && (!ready || !consent)) ||
    ((promptMode || review) && (!consent || missingModel))
  useEffect(() => {
    const seed = takeRoutineDraft()
    if (!seed) return
    if ('action' in seed) {
      if (seed.action !== 'create') {
        set(null)
        suggest(seed)
        return
      }
      const { fields } = seed
      const scenario = seed.latestReplay ? jobs.find((job) => job.scenario)?.scenario : undefined
      const messages = [...seed.notes]
      if (fields.mode === 'replay')
        messages.push(scenario ? 'Using the most recent saved replay.' : 'Select a replay from History.')
      if (fields.mode === 'prompt')
        messages.push(
          'Scheduled prompts start a new chat. No history, uploads or project are included by default.',
        )
      if (fields.mode === 'local-media')
        messages.push('Scheduled renders use only this PC and the reviewed prompt.')
      form({ ...fields, scenario }, !!seed.reuseScript)
      setFirst(fields.next ? local(fields.next) : '')
      setNotes(messages)
    } else form({ ...seed, rate: 'once' })
    setSource(true)
  }, [])
  function form(r: Partial<Routine>, reuseScript = false) {
    chooseModel(r.model ?? preset)
    chooseProject(r.mode === 'prompt' ? (r.project ?? '') : '')
    setReview(!!r.failureReview)
    suggest(undefined)
    setNotes([])
    const asWritten = (!!r.id || reuseScript) && r.mode === 'local-media' && r.mediaKind === 'video'
    if (!!direction.raw !== asWritten) setDirection({ ...direction, raw: asWritten })
    changeLocal(r.mode === 'local-media' ? (r.prompt ?? '') : '')
    changePaid(r.mode === 'prompt' ? (r.prompt ?? '') : '')
    setSource(false)
    setFirst(local(r.next && r.next > Date.now() ? r.next : Date.now() + 600000))
    setKind(r.mediaKind ?? 'image')
    setSeconds(r.seconds ?? (r.id ? 5 : state.studio?.values.seconds) ?? 5)
    setReady(false)
    approve(null)
    set(r)
    pick(r.mode ?? 'verify')
    repeat(r.rate ?? 'daily')
    warn('')
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (cannotSave) return
    const f = Object.fromEntries(new FormData(e.currentTarget))
    if ((media || promptMode) && (!String(f.prompt).trim() || !prompt.trim() || prompt.length > limit)) {
      warn('Enter a prompt up to ' + limit + ' characters.')
      return
    }
    const scenario = jobs.find((j) => j.id === f.replay)?.scenario ?? edit?.scenario
    const input = {
      id: edit?.id,
      revision: edit?.revision,
      title: f.title,
      mode,
      rate,
      next: new Date(String(f.next)).getTime(),
      remaining: Number(f.remaining || 1),
      ...(!media && f.project ? { project: f.project } : {}),
      ...(media
        ? { mediaKind: kind, allowGpu: consent, prompt, ...(video ? { seconds } : {}) }
        : promptMode || review
          ? {
              ...(review ? { failureReview: true } : { prompt }),
              model: modelId,
              ...(exempt ? { approved: consent, budget: 0 } : { paid: consent, budget: Number(f.budget) }),
            }
          : mode === 'replay'
            ? { scenario }
            : {}),
    }
    busy(true)
    warn('')
    try {
      await api('work/routine', input)
      await reload()
      set(null)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      busy(false)
    }
  }
  async function act(r: Routine, action: string) {
    if (action === 'remove' && !confirm('Remove ' + r.title + '? Run history will remain.')) return
    const provider = chatProvider(r.model)
    const exempt = exemptChat(r.model)
    if (
      action === 'run' &&
      r.mode === 'prompt' &&
      !confirm(
        'Start an extra ' +
          provider +
          ' run? ' +
          (exempt ? terms(r.model) + '.' : 'Limit $' + r.budget + '.'),
      )
    )
      return
    const review = r.failureReview && (action === 'run' || action === 'resume')
    if (
      review &&
      !confirm(
        (action === 'run' ? 'Run checks now' : 'Resume scheduled checks') +
          ' for “' +
          r.title +
          '”? If checks fail, ' +
          provider +
          ' receives only diagnostic codes and counts. ' +
          (exempt ? terms(r.model) + '.' : 'Each review costs up to $' + r.budget + '.'),
      )
    )
      return
    const gpu = r.mode === 'local-media' && (action === 'run' || action === 'resume')
    if (
      gpu &&
      !confirm(
        (action === 'run' ? 'Start an extra run' : 'Resume scheduled runs') +
          ' for “' +
          r.title +
          '”? This uses the host PC’s GPU and saves results in the local library.',
      )
    )
      return
    busy(true)
    warn('')
    try {
      const j = await api('work/routine-action', {
        id: r.id,
        revision: r.revision,
        action,
        ...(gpu ? { allowGpu: true } : {}),
        ...(review ? (exempt ? { approved: true } : { paid: true }) : {}),
      })
      await reload()
      suggest(undefined)
      if (action === 'run') open(j.id)
    } catch (e) {
      warn((e as Error).message)
      await reload()
    } finally {
      busy(false)
    }
  }
  return (
    <>
      <div className="studioCard lrHeader">
        <div className="toolRow">
          <h2>
            <CalendarClock /> Routines
          </h2>
          <div className="lrActions">
            <LocalLibraryButton reuse={reuse} />
            {!edit && (
              <button className="primary" onClick={() => form({})}>
                <Plus />
                New routine
              </button>
            )}
          </div>
        </div>
        <small className="lrTime">
          <strong>{Intl.DateTimeFormat().resolvedOptions().timeZone}</strong> · Keep the server running. You
          can close this tab. Runs more than five minutes late are skipped.
        </small>
        {!edit && intent && (
          <div className="lrDraft" role="status">
            {actionName && target ? (
              <>
                <strong>
                  {actionName} · {target.title}
                </strong>
                <small>
                  {(operation === 'pause' && !target.enabled) || (operation === 'resume' && target.enabled)
                    ? 'This routine is already ' + (target.enabled ? 'active.' : 'inactive.')
                    : 'Review the inputs below, then choose ' + actionName + '. Nothing has changed yet.'}
                </small>
              </>
            ) : (
              <strong>
                {!data.length
                  ? 'No saved routines yet.'
                  : !actionName
                    ? data.length + (data.length === 1 ? ' saved routine' : ' saved routines')
                    : !intent.target
                      ? 'Choose which routine to manage.'
                      : matches.length > 1
                        ? 'Multiple routines have that name. Review their inputs to choose one.'
                        : 'No exact match for “' + intent.target + '”. Choose a routine below.'}
              </strong>
            )}
          </div>
        )}
        {!edit && err && (
          <p className="studioError" role="alert">
            {err}
          </p>
        )}
      </div>
      {edit ? (
        <form
          className="studioCard lrForm"
          key={edit.id || (source ? 'draft' : 'new')}
          onSubmit={save}
          onChange={(e) => {
            const field = e.target
            if (field instanceof HTMLInputElement && ['allowGpu', 'paid', 'approved'].includes(field.name))
              return
            approve(null)
          }}
        >
          {source && (
            <div className="lrDraft" role="status">
              <strong>Review your routine draft</strong>
              {notes.map((note) => (
                <small key={note}>{note}</small>
              ))}
              <small>
                {!notes.length &&
                  'Only the prompt and model carry over. Files, chat history and folder access stay behind. '}
                Nothing runs until you save and enable the schedule.
              </small>
            </div>
          )}
          <label className="lrBasics">
            Routine name
            <input
              name="title"
              required
              maxLength={80}
              defaultValue={edit.title}
              placeholder={media ? 'Morning creative session' : 'Morning project review'}
            />
          </label>
          <label className="lrBasics">
            Action
            <select
              value={mode}
              onChange={(e) => {
                const m = e.target.value as Routine['mode']
                chooseProject('')
                if (m === 'local-media') repeat(edit.mode === m ? (edit.rate ?? 'once') : 'once')
                setReady(false)
                approve(null)
                warn('')
                pick(m)
              }}
            >
              <option value="verify">
                {review ? 'Checks + failure review' : 'Check current source · free'}
              </option>
              <option value="replay">Repeat a replay · free</option>
              <option value="prompt">Run a model prompt</option>
              <option value="local-media">Generate local media · GPU</option>
            </select>
          </label>
          {media ? (
            <>
              <LocalRoutineFields
                kind={kind}
                seconds={seconds}
                ready={setReady}
                choose={(k) => {
                  if (k !== kind) {
                    setReady(false)
                    approve(null)
                    setKind(k)
                  }
                }}
                prompt={localPrompt}
                onPrompt={changeLocal}
              />
              {video && (
                <H3Direction
                  options={direction}
                  disabled={pending}
                  onUse={(script) => {
                    changeLocal(script)
                    approve(null)
                  }}
                  onChange={(options) => {
                    approve(null)
                    setDirection(options)
                  }}
                  prompt={localPrompt}
                  {...scheduledVideo}
                  onSeconds={(value) => {
                    if (value !== seconds) approve(null)
                    setSeconds(value)
                  }}
                />
              )}
            </>
          ) : mode === 'replay' ? (
            <label>
              Saved inputs
              <select required name="replay" defaultValue={edit.scenario ? 'prior' : ''}>
                <option disabled value="">
                  Run a replay first
                </option>
                {edit.scenario && <option value="prior">Current replay</option>}
                {jobs
                  .filter((j) => j.scenario)
                  .map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.title} · {date(j.created)}
                    </option>
                  ))}
              </select>
            </label>
          ) : folderless ? (
            <small>Scheduled Codex prompts run without folder access.</small>
          ) : (
            <label>
              Project
              <select
                name="project"
                required={mode === 'verify'}
                key={mode}
                {...(promptMode
                  ? {
                      value: promptProject,
                      onChange: (e: React.ChangeEvent<HTMLSelectElement>) => chooseProject(e.target.value),
                    }
                  : {
                      defaultValue:
                        mode === edit.mode
                          ? (edit.project ?? '')
                          : mode === 'verify' && !source
                            ? project
                            : '',
                    })}
              >
                <option value="">{mode === 'verify' ? 'Select folder' : 'No folder access'}</option>
                {repos.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.target}
                  </option>
                ))}
              </select>
            </label>
          )}
          {mode === 'verify' && (
            <div className="lrReview">
              <label className="inlineCheck">
                <input
                  type="checkbox"
                  name="failureReview"
                  checked={review}
                  onChange={(e) => setReview(e.target.checked)}
                />
                Add an AI review if checks fail
              </label>
              <small>
                {review
                  ? 'Checks run locally first. Only on failure, the selected model gets diagnostic codes and counts to suggest fixes in a new chat. Source, file names, logs and test names stay local. The schedule pauses after a failure.'
                  : 'Run local diagnostics and supported unit tests. Leave this off to keep all results on this PC.'}
              </small>
            </div>
          )}
          {promptMode && (
            <label>
              Prompt
              <textarea
                name="prompt"
                rows={4}
                maxLength={8000}
                value={paidPrompt}
                onChange={(e) => changePaid(e.target.value)}
                required
                placeholder="Review recent source for regressions and propose a small fix."
              />
            </label>
          )}
          {(promptMode || review) && (
            <RoutinePricing
              edit={edit}
              id={modelId}
              select={(id) => {
                if (id === 'codex/chatgpt') chooseProject('')
                chooseModel(id)
              }}
            />
          )}
          <div className="toolRow">
            <label>
              First run
              <input type="datetime-local" required name="next" defaultValue={first} />
            </label>
            <label>
              Repeat
              <select value={rate} onChange={(e) => repeat(e.target.value as Routine['rate'])}>
                {['once', 'hourly', 'daily', 'weekdays', 'weekly'].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            {rate !== 'once' && (
              <label>
                {media ? 'Runs · up to 30' : 'Runs'}
                <input
                  type="number"
                  name="remaining"
                  required
                  min={1}
                  max={media ? 30 : 100}
                  defaultValue={media ? Math.min(edit.remaining || 3, 30) : edit.remaining || 7}
                />
              </label>
            )}
          </div>
          {(promptMode || review) && !missingModel && (
            <label className="inlineCheck lrConsent">
              <input
                type="checkbox"
                name={exempt ? 'approved' : 'paid'}
                required
                checked={consent}
                onChange={(e) => approve(e.target.checked ? prompt : null)}
              />
              {'I approve ' +
                (exempt ? '' : 'paid ') +
                provider +
                (review
                  ? ' reviews of the diagnostic codes and counts from failed checks.'
                  : folderless || !promptProject
                    ? ' calls with this prompt only. No folder access.'
                    : ' calls with this prompt and eligible source from the selected folder. Drafts require review.')}
            </label>
          )}
          {media && (
            <label className="inlineCheck lrConsent">
              <input
                type="checkbox"
                required
                name="allowGpu"
                checked={consent}
                disabled={!ready || pending || long}
                onChange={(e) => approve(e.target.checked ? prompt : null)}
              />
              <span>
                I allow {formatName(kind)} to use the host PC’s GPU{' '}
                {rate === 'once' ? 'for this run' : 'on this schedule'}, even with the tab closed. Results go
                to the local library.
              </span>
            </label>
          )}
          {long && !video && (
            <p className="studioError" role="alert">
              Shorten your prompt to {limit} characters or fewer before saving.
            </p>
          )}
          {err && (
            <p className="studioError" role="alert">
              {err}
            </p>
          )}
          <div className="toolRow">
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                warn('')
                set(null)
              }}
            >
              Cancel
            </button>
            <button className="primary" disabled={cannotSave}>
              Save and enable
            </button>
          </div>
        </form>
      ) : (
        (target
          ? [target, ...data.filter((r) => r.id !== target.id)]
          : [...data].sort((a, b) => Number(needsReview(b)) - Number(needsReview(a)))
        ).map((r) => {
          const selected = target?.id === r.id ? operation : undefined
          const last = jobs.find((j) => j.routine === r.id)
          const local = r.mode === 'local-media'
          const model = catalog.find((m) => m.id === r.model)
          const blocked = !!(r.mode === 'prompt' || r.failureReview) && !model
          const billing = exemptChat(r.model)
            ? terms(r.model)
            : '$' + r.budget + ' max per ' + (r.failureReview ? 'review' : 'run')
          const exhausted =
            !r.enabled &&
            (!r.remaining || r.next <= Date.now() || r.reason === 'Time zone changed. Review schedule.')
          const live = last?.status === 'running' || last?.status === 'queued'
          const notice = needsReview(r)
          function editRoutine() {
            form(r)
            window.scrollTo({ top: 0, behavior: 'instant' })
          }
          return (
            <div className="studioCard lrSaved" key={r.id} data-selected={!!selected}>
              <div className="toolRow">
                <h2>{r.title}</h2>
                <span className={'dotStatus ' + (r.enabled ? 'good' : '')}>
                  {r.enabled
                    ? 'Active'
                    : notice && r.missedAt
                      ? 'Missed'
                      : notice && last?.status === 'failed'
                        ? 'Failed'
                        : !r.remaining
                          ? 'Finished'
                          : 'Paused'}
                </span>
              </div>
              <small>
                {r.mode === 'prompt'
                  ? (model?.name ?? r.model) + ' · ' + billing
                  : local && r.mediaKind
                    ? formatName(r.mediaKind) +
                      (r.mediaKind === 'video' ? ' · ' + (r.seconds ?? 5) + ' s' : '') +
                      ' · Local GPU'
                    : r.mode === 'verify'
                      ? r.failureReview
                        ? 'Local checks · ' + (model?.name ?? r.model) + ' on failure · ' + billing
                        : 'Local checks'
                      : 'Replay'}{' '}
                · {r.rate} · {r.remaining} left · {r.missed} skipped
              </small>
              {blocked && (
                <small role="status">
                  Model unavailable. Check Providers or edit this routine before running it.
                </small>
              )}
              {r.enabled && <strong>Next · {date(r.next)}</strong>}
              {notice && (
                <div className="reviewAlert" role="status">
                  <AlertTriangle />
                  <div>
                    <strong>{r.reason}</strong>
                    {r.missedAt && (
                      <small>
                        {date(r.missedAt)} · No automatic retry.{' '}
                        {r.enabled ? 'The next run is still scheduled.' : 'Set a new time to try again.'}
                      </small>
                    )}
                    {r.failureReview && last?.conversation && (
                      <small>The review chat is linked in History.</small>
                    )}
                  </div>
                  {exhausted && !live && (
                    <button disabled={pending} onClick={editRoutine}>
                      Set a new time
                    </button>
                  )}
                </div>
              )}
              <details open={selected ? true : undefined}>
                <summary>Review inputs</summary>
                <pre>
                  {[
                    r.target,
                    r.prompt,
                    r.failureReview &&
                      'On failure only · ' +
                        chatProvider(r.model) +
                        ' receives diagnostic codes and counts. No source, file names or logs.',
                    r.scenario && JSON.stringify(r.scenario, null, 2),
                  ]
                    .filter(Boolean)
                    .join('\n')}
                </pre>
              </details>
              {last && (
                <div className="lrActions">
                  <button onClick={() => open(last.id)}>
                    Latest · {last.status} · {date(last.created)}
                  </button>
                  {r.failureReview && last.conversation && (
                    <button
                      onClick={() => {
                        sessionStorage.setItem('laserlab.conversation', last.conversation!)
                        go('Chat')
                      }}
                    >
                      Open review chat
                    </button>
                  )}
                  {last.media && <LocalLibraryButton id={last.media.id} reuse={reuse} />}
                </div>
              )}
              {exhausted && !notice && <small>Edit the schedule to set another run.</small>}
              <div className="toolRow">
                <button
                  className={selected === 'run' ? 'primary' : undefined}
                  disabled={pending || live || blocked}
                  onClick={() => act(r, 'run')}
                >
                  <Play />
                  Run now
                </button>
                <button
                  className={selected === (r.enabled ? 'pause' : 'resume') ? 'primary' : undefined}
                  disabled={pending || exhausted || (!r.enabled && blocked)}
                  onClick={() => act(r, r.enabled ? 'pause' : 'resume')}
                >
                  {r.enabled ? <Pause /> : <Play />}
                  {r.enabled ? 'Pause' : 'Resume'}
                </button>
                <button
                  className={selected === 'edit' ? 'primary' : undefined}
                  disabled={pending || live}
                  onClick={editRoutine}
                >
                  Edit
                </button>
                <button
                  className={selected === 'remove' ? 'primary' : undefined}
                  disabled={pending || live}
                  onClick={() => act(r, 'remove')}
                >
                  Remove
                </button>
              </div>
            </div>
          )
        })
      )}
    </>
  )
}
