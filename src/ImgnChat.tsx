import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './context'
import type { GalleryPage } from '../imgnGallery'
import { h3PromptIssue, type H3Reference } from '../imgn'
import { H3Cast, h3Error } from './H3Cast'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Clapperboard,
  Image,
  LoaderCircle,
  MessageSquareText,
  Search,
} from 'lucide-react'
import type { Model, Generate, ImgnSettings } from '../imgn'
import { estimateCredits } from '../imgnQuote'
import { formatH3, isH3Video, isH3Script } from '../h3Prompt'
import { H3Direction, useH3Direction } from './H3Direction'
import './imgnChat.css'

const modes = {
  text: { name: 'Chat', icon: MessageSquareText },
  image: { name: 'Image', icon: Image },
  video: { name: 'Video', icon: Clapperboard },
}
const tabs = ['all', 'text', 'image', 'video'] as const
const amount = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 6 })
function modelLabel(m: Model) {
  const media = m.videoReference
    ? 'Video required'
    : m.requiresReference
      ? 'Image required'
      : m.reference
        ? 'Accepts images'
        : ''
  return [modes[m.kind].name, media, m.premium && 'Premium'].filter(Boolean).join(' · ')
}
function listPrice(m: Model) {
  if (m.price) return m.price
  if (m.estimates?.length)
    return 'From ' + amount(Math.min(...m.estimates.map((t) => t.credits))) + ' credits'
  return 'Variable cost'
}

export function ImgnModels({
  models,
  chosen,
  choose,
}: {
  models: Model[]
  chosen?: Model
  choose: (m: Model) => void
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>(chosen?.kind ?? 'all')
  const [query, setQuery] = useState('')
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = models.filter((m) => {
    if (tab !== 'all' && m.kind !== tab) return false
    const key = [m.id, m.name, m.description, m.kind, modelLabel(m)].join(' ').toLowerCase()
    return terms.every((word) => key.includes(word))
  })
  return (
    <section className="imcPicker" aria-label="imgnAI models">
      <div className="imcBar">
        <img src="/imgnai-wordmark.png" alt="imgnAI" width={95} height={21} />
        <small aria-live="polite">
          {matches.length} {matches.length === 1 ? 'model' : 'models'}
        </small>
      </div>
      <div className="imcTabs" role="group" aria-label="Model type">
        {tabs.map((value) => (
          <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)}>
            {value === 'all' ? 'All' : modes[value].name}
          </button>
        ))}
      </div>
      <div className="imcFind">
        <Search aria-hidden="true" />
        <input
          type="search"
          autoComplete="off"
          aria-label="Search imgnAI models"
          placeholder="Search imgnAI models"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <div className="imcResults" key={tab + query} tabIndex={0} role="region" aria-label="Matching models">
        {matches.map((m) => {
          const Icon = modes[m.kind].icon
          const active = m.id === chosen?.id && m.kind === chosen.kind
          return (
            <button
              className={'imcChoice imc-' + m.kind}
              type="button"
              key={m.kind + ':' + m.id}
              disabled={!!m.disabledReason}
              onClick={() => choose(m)}
              aria-pressed={active}
              title={m.disabledReason || m.description || m.id}
            >
              <span className="imcIcon">
                <Icon aria-hidden="true" />
              </span>
              <span className="imcName">
                <strong>{m.name}</strong>
                <small>{modelLabel(m)}</small>
                {m.disabledReason && <small className="amber">{m.disabledReason}</small>}
              </span>
              <span className="imcRate">{listPrice(m)}</span>
              {active && <Check aria-label="Selected" />}
            </button>
          )
        })}
        {!matches.length && (
          <div className="imcNone">
            {models.length ? (
              <>
                No matching models.
                <button
                  type="button"
                  className="quiet"
                  onClick={() => {
                    setTab('all')
                    setQuery('')
                  }}
                >
                  Show all
                </button>
              </>
            ) : (
              'No imgnAI models available.'
            )}
          </div>
        )}
      </div>
      <small>imgnAI bills separately. Review the cost before sending.</small>
    </section>
  )
}

function remoteMedia(value: string) {
  if (!value || value.length > 8192 || /[\s\\]/.test(value)) return
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname === 'imgnai.com' || url.hostname.endsWith('.imgnai.com'))
    )
      return url
  } catch {
    /* Unusable links stay out of the request. */
  }
}

// The studio and chat use the same selection for pricing, preview and submission.
export function imgnOptions(model: Model, input?: Record<string, string>) {
  const h3 = model.kind === 'video' && isH3Video(model.id)
  return Object.fromEntries(
    (model.options ?? []).map((o) => {
      const preferred = h3
        ? o.key === 'duration_seconds'
          ? '15'
          : o.key === 'aspect_ratio'
            ? '9:16'
            : undefined
        : undefined
      const value = input?.[o.key] ?? (preferred && o.choices.includes(preferred) ? preferred : o.default)
      return [o.key, value && o.choices.includes(value) ? value : o.choices[0]]
    }),
  )
}
function Continuation({
  value,
  change,
  disabled,
}: {
  value: string
  change: (value: string) => void
  disabled: boolean
}) {
  const [clips, list] = useState<{ url: string; label: string }[]>()
  const [error, warn] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void api<GalleryPage>('imgn/gallery?kind=video&limit=60', undefined, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted)
          list(
            items.flatMap((item) =>
              item.urls.flatMap((url, i) =>
                remoteMedia(url)
                  ? [
                      {
                        url,
                        label: [
                          new Date(item.created).toLocaleDateString(),
                          item.model,
                          item.prompt.slice(0, 64),
                          item.urls.length > 1 ? '#' + (i + 1) : '',
                        ]
                          .filter(Boolean)
                          .join(' · '),
                      },
                    ]
                  : [],
              ),
            ),
          )
      })
      .catch(() => {
        if (!controller.signal.aborted) warn('Unable to load the video gallery.')
      })
    return () => controller.abort()
  }, [])
  return (
    <div className="ihContinuation">
      {clips?.length ? (
        <label>
          Recent video
          <select
            disabled={disabled}
            value={clips.findIndex((c) => c.url === value)}
            onChange={(e) => change(clips[Number(e.target.value)]?.url ?? '')}
          >
            <option value="-1">Choose from gallery</option>
            {clips.map((clip, i) => (
              <option value={i} key={i}>
                {clip.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <small>{error || (clips ? 'No recent video links.' : 'Looking for videos…')}</small>
      )}
      <label>
        Continuation URL
        <input
          type="url"
          spellCheck={false}
          disabled={disabled}
          autoComplete="off"
          placeholder="https://…imgnai.com/…"
          maxLength={8192}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <small>
        Use a video generated in this workspace with the same imgnAI account. Signed links may expire.
      </small>
    </div>
  )
}
export function useImgnH3(
  model: Model | undefined,
  options: Record<string, string>,
  prompt: string,
  reference?: string,
  plan?: import('../mediaPlan').MediaPlan,
) {
  const [direction, setDirection] = useH3Direction(plan ? { ...plan, raw: true } : undefined)
  const [cast, setCast] = useState<H3Reference[]>([])
  const castIssue = useMemo(() => h3Error(cast), [cast])
  const [reading, read] = useState(false)
  const [silent, mute] = useState(false)
  const [extension, extend] = useState<string>()
  const h3 = model?.kind === 'video' && isH3Video(model.id)
  const supportsCast = h3 && model.id === 'imgn-h3' && model.reference
  const references = supportsCast ? cast : []
  const continuation = h3 && model.id === 'imgn-h3' ? extension?.trim() : undefined
  const extended = continuation !== undefined
  const context = {
    local: false,
    seconds: Number(options.duration_seconds) || undefined,
    reference: !!reference,
    aspect: options.aspect_ratio,
    silent,
    references: references.map(({ name, role }) => ({ name, role })),
    continuation: extended,
  }
  const compiled = h3 ? formatH3(prompt.trim(), direction, context) : prompt.trim()
  const canContinue =
    h3 && model.id === 'imgn-h3' && model.estimates?.some((price) => price.extension !== undefined)
  const surcharge =
    h3 && model.id === 'imgn-h3'
      ? model.estimates?.find((e) => e.seconds === context.seconds && e.tier === (options.mode ?? ''))
          ?.extension
      : undefined
  const extras: Pick<Generate, 'h3References' | 'h3Continuation'> = {
    ...(references.length ? { h3References: references } : {}),
    ...(continuation ? { h3Continuation: continuation } : {}),
  }
  const blockFrame = !!references.length || extended
  function issue() {
    if (!h3) return
    if (reading) return 'Preparing reference images…'
    if (reference && blockFrame) return 'Remove the first frame to use a cast or continuation.'
    if (extended && surcharge === undefined) return 'Choose a supported size and duration for continuation.'
    if (extended) {
      const url = remoteMedia(continuation)
      if (!url || /\.(?:png|jpe?g|webp|gif|avif)$/i.test(url.pathname))
        return 'Select a prior video or enter its imgnAI link.'
    }
    if (
      /@audio\d+/i.test(compiled) ||
      [...compiled.matchAll(/@video[\w]*/gi)].some((m) => !extended || m[0] !== '@Video1')
    )
      return 'Use @Video1 only for continuation. Audio references are unsupported.'
    return castIssue || (compiled.trim() ? h3PromptIssue(compiled, references.length) : undefined)
  }
  const problem = issue()
  function reset() {
    setCast([])
    extend(undefined)
    mute(false)
    if (direction.raw) setDirection({ ...direction, raw: false })
  }
  function controls(disabled: boolean, onUse: (value: string) => void, openPreview = false) {
    if (!h3) return null
    return (
      <div className="ihControls">
        {reference ? (
          <small>
            Using the reference as the first frame. Remove it to use cast images or continue a video.
          </small>
        ) : (
          <>
            {supportsCast && <H3Cast value={cast} onChange={setCast} disabled={disabled} onBusy={read} />}
            {(canContinue || extended) && (
              <label className="ihToggle">
                <input
                  type="checkbox"
                  aria-label="Continue a video"
                  checked={extended}
                  disabled={disabled || (!extended && surcharge === undefined)}
                  onChange={(e) => extend(e.target.checked ? '' : undefined)}
                />
                Continue a video{' '}
                <small>
                  {surcharge === undefined
                    ? 'Select a supported mode'
                    : 'Up to ' + surcharge + ' extra credits'}
                </small>
              </label>
            )}
            {extended && <Continuation value={extension ?? ''} change={extend} disabled={disabled} />}
          </>
        )}
        <label className="ihToggle">
          <input
            type="checkbox"
            checked={silent}
            disabled={disabled || direction.raw || isH3Script(prompt)}
            onChange={(e) => mute(e.target.checked)}
          />
          Request silence in the prompt
        </label>
        <H3Direction
          options={direction}
          onChange={setDirection}
          prompt={prompt.trim()}
          disabled={disabled}
          onUse={onUse}
          openPreview={openPreview}
          {...context}
        />
      </div>
    )
  }
  return { enabled: h3, compiled, extras, reading, blockFrame, problem, reset, controls }
}

type ReviewProps = {
  autoCredits?: number
  consumeGrant?: () => void
  plan?: import('../mediaPlan').MediaPlan
  approvalId?: string
  models: Model[]
  model: Model
  prompt: string
  reference?: string
  history: NonNullable<Generate['history']>
  settings: ImgnSettings
  submit: (task: Generate) => void
  busy: boolean
  change: (m: Model) => void
}

export function ImgnReview({
  autoCredits,
  consumeGrant,
  plan,
  approvalId,
  models,
  model,
  prompt,
  reference,
  history,
  settings,
  submit,
  busy,
  change,
}: ReviewProps) {
  const [include, setInclude] = useState(true)
  const [edited, edit] = useState<string>()
  const editor = useRef<HTMLTextAreaElement>(null)
  const [input, setInput] = useState<Record<string, string>>(
    plan?.seconds ? { duration_seconds: String(plan.seconds) } : {},
  )
  // Repeated clicks on the same review must resolve to the same submission.
  const [id] = useState(() => approvalId ?? crypto.randomUUID())
  const [revision] = useState(settings.revision)
  const url = remoteMedia(reference ?? '')
  const [video] = useState(
    () =>
      !!url &&
      (/\.(?:mp4|webm|mov|m4v)$/i.test(url.pathname) ||
        (!!model.videoReference && !/\.(?:png|jpe?g|webp|gif)$/i.test(url.pathname))),
  )
  const upload = !!reference && /^data:image\/(?:png|jpeg|webp);base64,/.test(reference)
  const required = !!(model.requiresReference || model.videoReference)
  const accepted = video
    ? !!model.videoReference
    : !model.videoReference && !!(model.requiresReference || model.reference)
  const activeRef = include && reference && accepted && (upload || url) ? reference : undefined
  const available = models.filter((m) => m.kind === model.kind)
  const options = imgnOptions(model, input)
  const text = model.kind === 'text'
  const draft = edited ?? prompt
  const h3 = useImgnH3(model, options, draft, activeRef, plan)
  const task: Generate = {
    id,
    revision,
    kind: model.kind,
    model: model.id,
    prompt: h3.compiled,
    ...h3.extras,
    paid: true,
    ...(activeRef ? { reference: activeRef } : {}),
    ...(text && history.length ? { history } : {}),
    ...(model.options?.length ? { options } : {}),
  }
  const estimate = estimateCredits(model, task)
  const { spent = 0, reserved = 0, creditLimit } = settings
  const left = creditLimit == null ? undefined : Math.max(0, creditLimit - spent - reserved)
  const label = video ? 'video' : 'image'
  function issue() {
    if (revision !== settings.revision) return 'imgnAI settings changed. Close and review this request again.'
    if (!settings.enabled || !settings.configured) return 'Connect imgnAI in Settings before sending.'
    if (model.disabledReason) return model.disabledReason
    if (!draft.trim() || !task.prompt) return 'Add a prompt before sending.'
    if (h3.problem) return h3.problem
    if (task.prompt.length > 32000)
      return h3.enabled
        ? 'Shorten the prompt or reduce direction. The final prompt must fit within 32,000 characters.'
        : 'Shorten the prompt to 32,000 characters.'
    if (
      text &&
      (history.length > 40 || history.reduce((n, v) => n + v.content.length, task.prompt.length) > 128000)
    )
      return 'Start a new chat to continue. The imgnAI history limit was reached.'
    if (include && reference && !upload && !url) return 'Use an image upload or a media link from imgnAI.'
    if (include && reference && !accepted && !required)
      return 'Choose a model that accepts this ' + label + ' or turn off the reference.'
    if (required && !activeRef)
      return model.videoReference
        ? 'This model needs a video from imgnAI. Choose a different model or add a video.'
        : 'Attach a reference image in chat or choose a different model.'
    if (left !== undefined) {
      if (estimate === undefined)
        return 'No reliable estimate is available under your credit cap. Choose a model with published pricing.'
      if (estimate > left + 1e-8)
        return 'This request exceeds your remaining imgnAI credits. Adjust the options or credit cap.'
    }
  }
  const warning = issue()
  const tried = useRef(false)
  useEffect(() => {
    if (!autoCredits || tried.current) return
    tried.current = true
    consumeGrant?.()
    if (
      !plan ||
      plan.via !== 'imgn' ||
      !approvalId ||
      !['image', 'video'].includes(model.kind) ||
      model.id !== settings.defaults[model.kind] ||
      document.hidden ||
      busy ||
      reference ||
      task.h3References?.length ||
      task.h3Continuation ||
      warning ||
      estimate === undefined ||
      !Number.isFinite(estimate) ||
      estimate > autoCredits ||
      edited !== undefined
    )
      return
    submit({ ...task, autoCredits })
  }, [autoCredits])
  const sends = new Intl.ListFormat('en').format([
    'your prompt',
    ...(activeRef ? ['the reference ' + label] : []),
    ...(task.h3References
      ? [task.h3References.length + ' cast ' + (task.h3References.length === 1 ? 'image' : 'images')]
      : []),
    ...(task.h3Continuation ? ['the continuation video URL'] : []),
    ...(task.history ? ['earlier imgnAI messages'] : []),
  ])
  return (
    <section className="imcReview" aria-label="Review imgnAI request">
      <div className="imcBody" tabIndex={0} role="region" aria-label="Request details">
        <div className="imcSelect">
          <img src="/imgnai-mark.png" width={46} height={46} alt="imgnAI" />
          <label>
            imgnAI · {modes[model.kind].name}
            <select
              aria-label="imgnAI model"
              disabled={busy || h3.reading}
              value={model.id}
              onChange={(e) => {
                const next = available.find((m) => m.id === e.currentTarget.value)
                if (next) {
                  setInput(plan?.seconds ? { duration_seconds: String(plan.seconds) } : {})
                  h3.reset()
                  edit(undefined)
                  change(next)
                }
              }}
            >
              {available.map((m) => (
                <option key={m.id} disabled={!!m.disabledReason} value={m.id}>
                  {m.name}
                  {m.premium ? ' · Premium' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="imcBrief">
          {h3.enabled || (plan && !text) ? (
            <label>
              {h3.enabled ? 'H3 prompt' : 'Creative brief'}
              <textarea
                rows={4}
                maxLength={32000}
                className="ihEditor"
                ref={editor}
                value={draft}
                onChange={(e) => edit(e.target.value)}
                readOnly={busy}
              />
            </label>
          ) : (
            <>
              <small>Prompt</small>
              <div className="imcScroll" tabIndex={0} role="region" aria-label="Prompt">
                {task.prompt}
              </div>
            </>
          )}
          {text && !!history.length && (
            <details>
              <summary>
                {history.length} earlier imgnAI {history.length === 1 ? 'message' : 'messages'} included{' '}
                <ChevronDown />
              </summary>
              <div className="imcScroll" tabIndex={0}>
                {history.map((m, i) => (
                  <div key={i}>
                    <small>{m.role === 'assistant' ? 'imgnAI' : 'You'}</small>
                    {m.content}
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
        {!!reference && (
          <div className="imcMedia">
            {upload ? <img src={reference} alt="Reference image" /> : video ? <Clapperboard /> : <Image />}
            <label>
              <input
                type="checkbox"
                checked={include}
                aria-label={'Include reference ' + label}
                disabled={busy || h3.reading || h3.blockFrame}
                onChange={(e) => setInclude(e.target.checked)}
              />
              Include reference {label}
              {h3.enabled && !video ? ' as first frame' : ''}
            </label>
            {url && (
              <a href={url.href} target="_blank" rel="noreferrer noopener">
                Open {label} <ArrowUpRight />
              </a>
            )}
          </div>
        )}
        {!!model.options?.length && (
          <div className="imcOptions">
            {model.options.map((o) => (
              <label key={o.key}>
                {o.label}
                <select
                  value={options[o.key]}
                  disabled={busy}
                  onChange={(e) => setInput({ ...input, [o.key]: e.target.value })}
                >
                  {o.choices.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
        {h3.controls(
          busy,
          (value) => {
            edit(value)
            requestAnimationFrame(() => {
              editor.current?.focus()
              editor.current?.scrollIntoView({ block: 'center' })
            })
          },
          true,
        )}
        <small className="imcDisclosure">
          imgnAI receives {sends}. LaserLab excludes project context and Fortytwo history.
        </small>
        <div className="imcUsage">
          <span>{amount(spent)} spent</span>
          {!!reserved && <span>{amount(reserved)} reserved</span>}
          <span>
            {creditLimit == null ? 'No local credit cap' : amount(creditLimit) + ' local credit cap'}
          </span>
          {left !== undefined && <span>{amount(left)} left</span>}
        </div>
      </div>
      <div className="imcConfirm">
        {!!warning && (
          <small className="amber" role="alert">
            {warning}
          </small>
        )}
        <div className="imcBill">
          <div role="status">
            <small>
              {estimate === undefined
                ? 'Provider rate'
                : text || model.videoReference
                  ? 'Maximum hold'
                  : 'Estimated cost'}
            </small>
            <strong>{estimate === undefined ? listPrice(model) : amount(estimate) + ' credits'}</strong>
            {text && estimate !== undefined && <small>Actual usage may be lower.</small>}
          </div>
          <button
            className="imcSend"
            type="button"
            aria-label="Use credits"
            disabled={busy || !!warning}
            onClick={() => {
              if (!busy && !warning) submit(task)
            }}
          >
            {busy ? (
              <>
                <LoaderCircle />
                Sending…
              </>
            ) : (
              <>
                Use credits <ArrowRight />
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  )
}
