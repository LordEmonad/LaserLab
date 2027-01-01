import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  CircleAlert,
  Coins,
  Copy,
  Dices,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Images,
  LoaderCircle,
  LockKeyhole,
  MessageCircle,
  Paperclip,
  Plus,
  RefreshCw,
  Shuffle,
  Sparkles,
  X,
} from 'lucide-react'
import type { Configure, Defaults, Generate, ImgnJob, ImgnSettings, Kind, Model } from '../imgn'
import { estimateCredits } from '../imgnQuote'
import { imgnOptions, useImgnH3 } from './ImgnChat'
import { api, useLab } from './context'
import { Answer } from './Turn'
import { readAttachment } from './attachments'
import { Picker, labels, icons } from './ImgnPicker'
import { ImgnGallery } from './ImgnGallery'
import { onLiveUpdate } from './liveEvents'

const kinds: Kind[] = ['image', 'video', 'text']
type RefImage = { value: string; name: string }
type Draft = {
  model?: string
  prompt: string
  reference?: RefImage
  video?: string
  options?: Record<string, string>
}
type Item = {
  prompt: string
  job: ImgnJob
  name: string
  unknown?: boolean
  sentAt: number
  checkedAt?: number
}
type Memory = { tab: Kind; drafts: Record<Kind, Draft>; items: Item[]; sending: boolean }
function blank(): Memory {
  return {
    tab: 'image',
    drafts: { image: { prompt: '' }, video: { prompt: '' }, text: { prompt: '' } },
    items: [],
    sending: false,
  }
}
// Keep the open session across dialog closes, without writing prompts, links,
// references or credentials to local storage. Only status reads may repeat.
let memory = blank()
const listeners = new Set<() => void>()
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => {
    listeners.delete(f)
  }
}
function update(change: Partial<Memory>) {
  memory = { ...memory, ...change }
  for (const f of listeners) f()
}
function changeDraft(tab: Kind, change: Partial<Draft>) {
  update({ drafts: { ...memory.drafts, [tab]: { ...memory.drafts[tab], ...change } } })
}
function patch(id: string, change: Partial<Item>) {
  update({ items: memory.items.map((row) => (row.job.id === id ? { ...row, ...change } : row)) })
}
function safeLink(link: string) {
  try {
    const url = new URL(link)
    return url.protocol === 'https:' && !url.username && !url.password ? url : undefined
  } catch {
    return undefined
  }
}
const trusted = (url: URL) => url.hostname === 'imgnai.com' || url.hostname.endsWith('.imgnai.com')
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Unable to reach the local server.')
const current = (m: Memory) => m.items.find((x) => x.job.status === 'pending')
const starterSets = [
  {
    title: 'Lunar tide',
    image:
      'A pearl moon over a violet ocean. Thin ribbons of luminous surf curl around black volcanic rocks. Frame it like a screen-printed travel poster with fine paper grain.',
    video:
      'Glide low over a violet ocean toward a pearl moon. A single wave crests, scattering silver light into the lens as the horizon rises.',
    text: 'Pitch three titles and a one-sentence opening for a short film about a lighthouse keeper who discovers a second moon.',
  },
  {
    title: 'Solar gardens',
    image:
      'A solar greenhouse on the rim of a desert canyon at dawn. Curved bronze arches shelter rows of luminous pink palms. Warm mist catches the first light.',
    video:
      'Follow a drop of dew as it slides down a pink palm leaf. Pull focus to reveal a sweeping glass greenhouse above a canyon at dawn.',
    text: 'Design a cozy exploration game inside a greenhouse suspended over a canyon. Describe the first minute through three decisions the player makes.',
  },
  {
    title: 'After hours',
    image:
      'A tiny jade café under an elevated railway at midnight. Rain turns its apricot lights into watercolor streaks in the road. Wide street-level view, quiet and intimate.',
    video:
      'Track the reflection of a passing train in rainwater. As the ripples settle, tilt up to a glowing café beneath the tracks. Keep it one continuous shot.',
    text: 'Write a scene set at an all-night café after the last train. Give each of two strangers a secret and reveal only one through dialogue.',
  },
  {
    title: 'Ice radio',
    image:
      'An abandoned radio telescope among sapphire glaciers, its dish collecting soft green aurora light. A tiny orange tent gives the scene scale.',
    video:
      'Circle an old telescope on blue ice as an aurora rolls across the sky. Snow lifts from the edge of the dish in the wind.',
    text: 'Invent a strange radio transmission from under a glacier. Give me the transcript and three plausible explanations ranked by how unsettling they are.',
  },
] as const
const accents: Record<Kind, string[][]> = {
  image: [
    ['35 mm', 'Photograph it on 35 mm film with soft grain and warm highlights.'],
    ['Paper cut', 'Build it from stacked paper cutouts with visible edges and soft shadows.'],
    ['Neon', 'Use luminous cyan rim light and saturated magenta reflections.'],
  ],
  video: [
    ['Slow orbit', 'Orbit the subject slowly at a constant distance.'],
    ['Loop', 'Match the last frame to the first for a seamless loop.'],
    ['Dolly in', 'Move the camera gently forward without zooming.'],
  ],
  text: [
    ['Concise', 'Keep your answer under 100 words.'],
    ['Examples', 'Include two concrete examples.'],
    ['Outline', 'Organize the response as an outline with short headings.'],
  ],
}

function Sky({ index }: { index: number }) {
  const id = useId()
  const [top, glow, light, base] = [
    ['#261442', '#a370fc', '#ffc6ea', '#201446'],
    ['#720f55', '#ff7469', '#ffd9a1', '#542058'],
    ['#000b21', '#097b8c', '#fbcf8c', '#081230'],
    ['#10113c', '#098ec6', '#91ffce', '#09215c'],
  ][index]
  return (
    <svg
      className="igSky"
      viewBox="0 0 600 255"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      key={index}
    >
      <defs>
        <linearGradient id={id + 'sky'} x2="0%" y2="100%">
          <stop stopColor={top} />
          <stop offset="70%" stopColor={glow} />
          <stop offset="100%" stopColor={light} />
        </linearGradient>
        <radialGradient id={id + 'halo'}>
          <stop stopColor="#fff" />
          <stop offset="42%" stopColor={light} />
          <stop offset="100%" stopColor={light} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + 'water'} x2="0%" y2="100%">
          <stop stopColor={glow} />
          <stop offset="100%" stopColor={base} />
        </linearGradient>
      </defs>
      <path fill={'url(#' + id + 'sky)'} d="M0 0h600v255H0z" />
      {Array.from({ length: 52 }, (_, n) => (
        <circle
          key={n}
          cx={(n * 253) % 601}
          cy={(n * 41) % 133}
          r={n % 13 === 0 ? 1.7 : 0.8}
          fill="#fff"
          opacity={0.3 + 0.09 * (n % 7)}
        />
      ))}
      <g className="igSun">
        <circle cx="378" cy="114" r="123" fill={'url(#' + id + 'halo)'} opacity=".74" />
        <circle cx="378" cy="114" r="59" fill="#fff6e8" />
        <ellipse
          cx="378"
          cy="114"
          rx="113"
          ry="19"
          transform="rotate(-19 378 114)"
          fill="none"
          stroke={light}
          strokeWidth="1.8"
        />
      </g>
      <path
        d="M0 67 58 90 114 104 127 100 202 142 227 135 295 166 343 164 451 155 484 133 511 126 545 101 560 112 600 78V200H0Z"
        fill={base}
        opacity=".5"
      />
      <path
        d="M0 103 45 97 98 132 131 136 195 159 241 168 263 180 425 180 480 162 516 160 552 128 569 131 600 113V198H0Z"
        fill={base}
      />
      <path fill={'url(#' + id + 'water)'} d="M0 181h600v74H0z" />
      <g className="igLight" fill={light}>
        {Array.from({ length: 39 }, (_, n) => (
          <rect
            key={n}
            x={328 + ((n * 39) % 94) - n * 0.8}
            y={182 + n * 1.85}
            width={(n % 5) * 11 + 11}
            height={0.8 + (n % 3) * 0.6}
            rx="1"
            opacity={0.92 - n * 0.019}
          />
        ))}
      </g>
      <path
        d="M0 124 70 159 93 196 140 204 175 222 190 220 239 245 305 255H0ZM600 134 578 156 528 182 490 230 451 244 440 255H600Z"
        fill="#090c22"
      />
    </svg>
  )
}
function Elapsed({ start }: { start: number }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  return (
    <span className="igElapsed" aria-hidden="true">
      {Math.floor(seconds / 60)} : {String(seconds % 60).padStart(2, '0')}
    </span>
  )
}
function CopyPrompt({ text }: { text: string }) {
  const [state, set] = useState('')
  useEffect(() => {
    if (state) {
      const timer = window.setTimeout(() => set(''), 2300)
      return () => window.clearTimeout(timer)
    }
  }, [state])
  return (
    <button
      type="button"
      className="quiet"
      aria-label="Copy prompt"
      title="Copy prompt"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set('Copied')
        } catch {
          set('Select text to copy')
        }
      }}
    >
      {state || <Copy />}
    </button>
  )
}
const messages = (items: Item[]) =>
  items
    .filter((x) => x.job.kind === 'text' && x.job.status === 'complete' && x.job.text)
    .reverse()
    .flatMap((x) => [
      { role: 'user' as const, content: x.prompt },
      { role: 'assistant' as const, content: x.job.text! },
    ])
const creditsLabel = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 6 })
function Budget({ config }: { config: ImgnSettings }) {
  const spent = config.spent ?? 0,
    reserved = config.reserved ?? 0,
    limit = config.creditLimit
  return (
    <div className="igBudget">
      <div className="igTop">
        <strong>
          {limit == null
            ? 'No workspace cap'
            : creditsLabel(Math.max(0, limit - spent - reserved)) + ' credits available under cap'}
        </strong>
        <small>
          {creditsLabel(spent)} spent · {creditsLabel(reserved)} reserved
        </small>
      </div>
      {limit != null && (
        <div aria-hidden="true" className="igGauge">
          <i style={{ width: Math.min(100, limit ? (spent / limit) * 100 : 100) + '%' }} />
          <i style={{ width: Math.min(100, limit ? (reserved / limit) * 100 : 0) + '%' }} />
        </div>
      )}
    </div>
  )
}
function Balance({ disabled }: { disabled: boolean }) {
  const [loading, setLoading] = useState(false)
  const [credits, setCredits] = useState('')
  const [error, setError] = useState('')
  const check = async () => {
    setLoading(true)
    setError('')
    setCredits('')
    try {
      setCredits((await api<{ credits: string }>('imgn/balance')).credits)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }
  return (
    <div className="igRow">
      <button
        type="button"
        disabled={loading || disabled}
        onClick={check}
        aria-label="Check balance"
        title="Check balance"
      >
        {loading ? <LoaderCircle className="igSpin" /> : <Coins />}
        {credits ? (
          credits + ' credits'
        ) : (
          <span className="igBalanceText">
            {loading ? (
              'Checking…'
            ) : (
              <>
                <span>Check </span>balance
              </>
            )}
          </span>
        )}
      </button>
      {error && (
        <small role="alert" className="amber">
          {error}
        </small>
      )}
    </div>
  )
}

function Welcome() {
  return (
    <div className="igWelcome">
      <div className="igArtwork" aria-hidden="true">
        <div className="igPhoto">
          <i />
          <i />
          <i />
        </div>
        <div className="igFrame">
          <div />
        </div>
        <div className="igLines">
          <MessageCircle />
          <span />
          <span />
        </div>
      </div>
      <div className="igStory">
        <strong>
          Make a still.
          <br />
          Make it move.
        </strong>
        <p>Take an image straight into video, or start a separate chat.</p>
        <small>Enable and save to explore models without a key. Studio asks before each paid render.</small>
      </div>
    </div>
  )
}

function Connection({
  config,
  models,
  onSave,
  pending,
}: {
  config: ImgnSettings
  models: Model[]
  onSave: (c: Configure) => Promise<void>
  pending: boolean
}) {
  const [enabled, toggle] = useState(config.enabled),
    [defaults, select] = useState<Defaults>(config.defaults)
  const [key, setKey] = useState(''),
    [secret, setSecret] = useState(''),
    [remember, persist] = useState(false)
  const [forget, ask] = useState(false)
  const [cap, limit] = useState(config.creditLimit == null ? '' : String(config.creditLimit))
  const badLimit = cap !== '' && (!/^\d+(?:\.\d{1,6})?$/.test(cap) || Number(cap) > 1e9)
  const env = config.storage === 'environment'
  const invalid =
    !!(key.trim() || secret.trim()) &&
    (!/^[!-9;-~]{1,1024}$/.test(key.trim()) || !/^[!-9;-~]{1,1024}$/.test(secret.trim()))
  async function save(remove = false) {
    if (pending) return
    await onSave(
      remove
        ? { revision: config.revision, enabled: false, forget: true }
        : {
            revision: config.revision,
            enabled,
            defaults,
            creditLimit: cap === '' ? null : Number(cap),
            ...(enabled && key.trim() ? { key: key.trim(), secret: secret.trim(), remember } : {}),
          },
    )
    setKey('')
    setSecret('')
    persist(false)
    ask(false)
  }
  return (
    <div className="igSettings">
      {!config.enabled && !config.configured && <Welcome />}
      <label className="igToggle">
        <span>
          <strong>Enable imgnAI</strong>
          <small>Use Katana for images, video and text. Each generation uses your imgnAI account.</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={enabled}
          onChange={(e) => toggle(e.target.checked)}
          disabled={pending}
        />
      </label>
      {enabled && (
        <div className="igCard">
          <div className="igRow">
            <LockKeyhole />
            <strong>Katana credentials</strong>
          </div>
          <small>
            {env
              ? 'Credentials come from the server environment.'
              : config.configured
                ? (config.storage === 'windows'
                    ? 'Saved with Windows protection.'
                    : 'Connected for this server session.') +
                  ' Leave both fields blank to keep the current credentials.'
                : 'Enter your API key and secret together. You can also enable the catalog first.'}
          </small>
          {!env && (
            <>
              <div className="igGrid">
                <label>
                  API key
                  <input
                    type="password"
                    value={key}
                    disabled={pending}
                    maxLength={1024}
                    autoComplete="new-password"
                    spellCheck={false}
                    onChange={(e) => setKey(e.target.value)}
                  />
                </label>
                <label>
                  API secret
                  <input
                    type="password"
                    value={secret}
                    disabled={pending}
                    maxLength={1024}
                    autoComplete="new-password"
                    spellCheck={false}
                    onChange={(e) => setSecret(e.target.value)}
                  />
                </label>
              </div>
              {config.canRemember && (
                <label className="igInline">
                  <input
                    type="checkbox"
                    disabled={pending}
                    checked={remember}
                    onChange={(e) => persist(e.target.checked)}
                  />
                  Save new credentials on this Windows PC
                </label>
              )}
              {invalid && (
                <small className="amber">
                  Enter both fields using printable ASCII without spaces or colons.
                </small>
              )}
            </>
          )}
        </div>
      )}
      {enabled && (
        <div className="igCard">
          <Budget config={config} />
          <label>
            imgnAI credit limit
            <input
              aria-label="imgnAI credit limit"
              disabled={pending}
              inputMode="decimal"
              placeholder="Unlimited"
              value={cap}
              onChange={(e) => limit(e.target.value.trim())}
            />
          </label>
          {badLimit ? (
            <small className="amber">Enter 0 to 1 billion credits with up to six decimal places.</small>
          ) : (
            <small>
              Optional workspace total across imgnAI connections. Leave blank for unlimited or use 0 to pause
              paid requests. A cap blocks requests without a cost estimate. Chat can spend automatically only
              with your permission.
            </small>
          )}
        </div>
      )}
      {enabled && !!models.length && (
        <div className="igCard">
          <strong>Default models</strong>
          {kinds.map((k) => (
            <div key={k} className="igDefault">
              <span>{labels[k]}</span>
              <Picker
                rows={models}
                kind={k}
                label={labels[k] + ' default model'}
                disabled={pending}
                value={defaults[k]}
                choose={(m) => select({ ...defaults, [k]: m.id })}
              />
            </div>
          ))}
        </div>
      )}
      <div className="igRow">
        <button
          type="button"
          className="primary"
          onClick={() => void save()}
          disabled={pending || badLimit || (enabled && invalid)}
        >
          {pending ? <LoaderCircle className="igSpin" /> : <Check />}Save settings
        </button>
        {!env && config.configured && (
          <button type="button" disabled={pending} className="quiet" onClick={() => ask(!forget)}>
            Forget credentials
          </button>
        )}
      </div>
      {forget && (
        <div className="igConfirm">
          <p>
            Remove the Katana connection and clear this tab’s results? Gallery entries and saved media stay in
            this workspace.
          </p>
          <div className="igRow">
            <button type="button" disabled={pending} onClick={() => ask(false)}>
              Cancel
            </button>
            <button type="button" disabled={pending} className="red" onClick={() => void save(true)}>
              Remove connection
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
function Media({
  link,
  kind,
  index,
  use,
}: {
  link: string
  kind: Kind
  index: number
  use?: (image: string) => void
}) {
  const [open, show] = useState(false),
    [failed, fail] = useState(false)
  const url = safeLink(link)
  if (!url) return <small>Unsupported result link.</small>
  return (
    <div className="igMedia">
      {open &&
        !failed &&
        (kind === 'video' ? (
          <video controls playsInline preload="metadata" src={url.href} onError={() => fail(true)} />
        ) : (
          <img
            alt={'Generated image ' + (index + 1)}
            src={url.href}
            referrerPolicy="no-referrer"
            onError={() => fail(true)}
          />
        ))}
      {failed && <small>Preview unavailable. Open the original link to check whether it expired.</small>}
      <div className="igRow">
        {trusted(url) && !failed && (
          <button type="button" onClick={() => show(!open)}>
            {open ? 'Hide preview' : 'Preview ' + (index + 1)}
          </button>
        )}
        <a className="btn" href={url.href} target="_blank" rel="noopener noreferrer">
          <ExternalLink />
          Open
        </a>
        <a className="btn" href={url.href} download target="_blank" rel="noopener noreferrer">
          <Download />
          Download
        </a>
        {use && trusted(url) && (
          <button type="button" onClick={() => use(link)}>
            <Film />
            {kind === 'video' ? 'Reuse video' : 'Use for video'}
          </button>
        )}
      </div>
    </div>
  )
}
export function Imgn({ settings, initialGallery = false }: { settings: boolean; initialGallery?: boolean }) {
  const lab = useLab()
  const m = useSyncExternalStore(subscribe, () => memory)
  const [config, setConfig] = useState<ImgnSettings>(),
    [models, list] = useState<Model[]>([])
  const [error, warn] = useState(''),
    [notice, report] = useState(''),
    [revision, refresh] = useState(0)
  const [loading, load] = useState(true),
    [saving, save] = useState(false),
    [reading, read] = useState(false)
  const [gallery, showGallery] = useState(initialGallery)
  const [review, approve] = useState<Generate>(),
    [clear, askClear] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [pick, spin] = useState(0)
  const idea = starterSets[pick]
  const resultsRef = useRef<HTMLDivElement>(null)
  const randomPick = () =>
    (pick + 1 + Math.floor(Math.random() * (starterSets.length - 1))) % starterSets.length
  const tab = m.tab,
    draft = m.drafts[tab],
    pending = current(m)
  const candidates = models.filter((x) => x.kind === tab)
  const chosen = candidates.find((x) => x.id === (draft.model || config?.defaults[tab]))
  const model = chosen ?? candidates.find((x) => !x.disabledReason)
  const rows = m.items.filter((x) => x.job.kind === tab)
  const previous = messages(rows)
  const busy = !!pending || reading || m.sending
  const ready = config?.enabled && config.configured
  const connected = !!ready && !settings
  const conflict = (config?.revision ?? 0) < (lab.state.studio?.revision ?? 0)
  const canRef = !model?.videoReference && !!(model?.reference || model?.requiresReference)
  const sourceVideo = safeLink(draft.video?.trim() ?? '')
  const needsVideo =
    model?.videoReference &&
    (!sourceVideo ||
      !trusted(sourceVideo) ||
      !!sourceVideo.port ||
      /\.(?:png|jpe?g|webp|gif)$/i.test(sourceVideo.pathname))
  const v2v = models.find((x) => x.kind === 'video' && !x.disabledReason && x.videoReference)
  const video = models.find(
    (x) =>
      x.kind === 'video' && !x.disabledReason && !x.videoReference && (x.reference || x.requiresReference),
  )
  const historyFull =
    tab === 'text' &&
    (previous.length > 40 ||
      previous.reduce((n, x) => n + x.content.length, 0) + draft.prompt.length > 128000)
  const options = model ? imgnOptions(model, draft.options) : {}
  const reference = model?.videoReference ? draft.video?.trim() : canRef ? draft.reference?.value : undefined
  const h3 = useImgnH3(model, options, draft.prompt, reference)
  const prompt = h3.compiled
  const tooLong = prompt.length > 32000
  const hold = model
    ? estimateCredits(
        model,
        review ?? {
          kind: tab,
          model: model.id,
          prompt,
          history: tab === 'text' ? previous : undefined,
          reference,
          options,
          ...h3.extras,
        },
      )
    : undefined
  const remaining =
    config?.creditLimit == null
      ? undefined
      : Math.max(0, config.creditLimit - (config.spent ?? 0) - (config.reserved ?? 0))
  const exceeds = remaining !== undefined && (hold === undefined || hold > remaining + 1e-8)
  useEffect(() => {
    const controller = new AbortController()
    async function reload() {
      try {
        load(true)
        const next = await api<ImgnSettings>('imgn/settings', undefined, controller.signal)
        setConfig(next)
        if (next.enabled) list(await api<Model[]>('imgn/models', undefined, controller.signal))
        else list([])
      } catch (e) {
        if (!controller.signal.aborted) warn(errorText(e))
      } finally {
        if (!controller.signal.aborted) load(false)
      }
    }
    void reload()
    return () => controller.abort()
  }, [revision])
  async function configure(input: Configure) {
    save(true)
    warn('')
    report('')
    try {
      const value = await api<ImgnSettings>('imgn/settings', input)
      if (!input.enabled || input.forget || input.key) update(blank())
      else if (input.defaults) for (const k of kinds) changeDraft(k, { model: undefined, options: undefined })
      setConfig(value)
      window.dispatchEvent(new CustomEvent('imgn-settings', { detail: value }))
      refresh((x) => x + 1)
      report(input.forget ? 'Connection removed.' : 'Settings saved.')
    } catch (e) {
      warn(errorText(e))
      lab.refresh()
    } finally {
      save(false)
    }
  }
  async function check(id: string) {
    if (memory.sending) return
    update({ sending: true })
    try {
      const job = await api<ImgnJob>('imgn/jobs/' + id)
      patch(id, { job, unknown: false, checkedAt: Date.now() })
    } catch {
      patch(id, { unknown: true })
    } finally {
      update({ sending: false })
    }
  }
  useEffect(() => {
    if (!pending || m.sending || pending.unknown || !ready) return
    const id = pending.job.id
    let timer: number | undefined
    let burst: number | undefined
    const schedule = () => {
      timer = window.setTimeout(() => void check(id), 1000 * Math.max(3, pending.job.pollAfterSeconds || 3))
    }
    schedule()
    const off = onLiveUpdate(() => {
      if (burst) return
      burst = window.setTimeout(() => {
        burst = undefined
        window.clearTimeout(timer)
        void check(id)
      }, 200)
    })
    return () => {
      off()
      window.clearTimeout(timer)
      window.clearTimeout(burst)
    }
  }, [pending, m.sending, ready])
  const latest = m.items[0]
  useEffect(() => {
    if (!latest || !ready || settings || m.sending) return
    const controller = new AbortController()
    void api<ImgnSettings>('imgn/settings', undefined, controller.signal)
      .then(setConfig)
      .catch(() => {})
    return () => controller.abort()
  }, [latest?.job.status, latest?.job.id, ready, settings, m.sending])
  useEffect(() => {
    if (resultsRef.current) resultsRef.current.scrollTop = 0
  }, [rows[0]?.job.id])
  function addLine(text: string) {
    const value = draft.prompt.trim() ? draft.prompt.trimEnd() + '\n' + text : text
    if (value.length > 32000) return warn('Shorten the prompt before adding another idea.')
    edit({ prompt: value })
    requestAnimationFrame(() => {
      editor.current?.focus()
      editor.current?.setSelectionRange(value.length, value.length)
    })
  }
  function select(k: Kind) {
    showGallery(false)
    approve(undefined)
    warn('')
    report('')
    askClear(false)
    update({ tab: k })
  }
  function edit(d: Partial<Draft>) {
    approve(undefined)
    warn('')
    report('')
    changeDraft(tab, d)
  }
  function choose(next: Model) {
    if (tab === 'video' && next.id !== model?.id) h3.reset()
    edit({
      model: next.id,
      options: undefined,
      reference:
        !next.videoReference && (next.reference || next.requiresReference) ? draft.reference : undefined,
      video: next.videoReference ? draft.video : undefined,
    })
  }
  async function attach(file: File) {
    read(true)
    try {
      if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) throw Error('Choose a PNG, JPEG or WebP file.')
      const { image } = await readAttachment(file)
      if (!image || !file.size) throw Error('Cannot read this image.')
      edit({ reference: { value: image, name: file.name } })
    } catch (e) {
      warn(errorText(e))
    } finally {
      read(false)
    }
  }
  function useVideo(image: string) {
    if (!video || busy) return
    h3.reset()
    const selected =
      models.find(
        (x) =>
          x.kind === 'video' &&
          x.id === (m.drafts.video.model || config?.defaults.video) &&
          !x.disabledReason &&
          !x.videoReference &&
          (x.reference || x.requiresReference),
      ) ?? video
    changeDraft('video', {
      model: selected.id,
      reference: { value: image, name: 'Generated image' },
      video: undefined,
      options: undefined,
    })
    select('video')
    requestAnimationFrame(() => editor.current?.focus())
  }
  function reuseVideo(link: string) {
    if (!v2v || busy) return
    h3.reset()
    changeDraft('video', { model: v2v.id, video: link, reference: undefined, options: undefined })
    select('video')
    requestAnimationFrame(() => editor.current?.focus())
  }
  function prepare() {
    if (conflict || !config) return
    if (needsVideo || exceeds || tooLong || !prompt || review || h3.problem) return
    if (!model || busy || !draft.prompt.trim() || historyFull || !connected) return
    approve({
      id: crypto.randomUUID(),
      revision: config.revision,
      kind: tab,
      model: model.id,
      prompt,
      paid: true,
      ...(tab === 'text' ? { history: previous } : {}),
      ...(reference ? { reference } : {}),
      ...h3.extras,
      ...(model.options?.length ? { options } : {}),
    })
  }
  async function generate() {
    if (
      !review ||
      conflict ||
      review.revision !== config?.revision ||
      !model ||
      !review.prompt ||
      review.prompt.length > 32000 ||
      model.id !== review.model ||
      current(memory) ||
      memory.sending ||
      !connected ||
      exceeds
    )
      return
    const { id, prompt, kind } = review
    const item: Item = {
      job: { id, kind, model: model.id, status: 'pending' },
      prompt,
      name: model.name,
      sentAt: Date.now(),
    }
    update({ sending: true, items: [item, ...memory.items] })
    approve(undefined)
    warn('')
    report('')
    changeDraft(kind, { prompt: '' })
    if (kind === 'video') h3.reset()
    try {
      const job = await api<ImgnJob>('imgn/generate', review)
      patch(id, { job })
    } catch (e) {
      patch(id, { unknown: true })
      warn(errorText(e))
    } finally {
      update({ sending: false })
    }
  }
  return (
    <section className="imgn" aria-label="imgnAI">
      <div className="igTop igBrand">
        <a className="igBy" href="https://x.com/emonadmeme" target="_blank" rel="noopener noreferrer">
          <img alt="" src="/foundation.webp" width="39" height="39" />
          <div>
            <strong>The Emonad Foundation</strong>
            <small>
              {ready
                ? 'Katana · Credentials configured'
                : config?.enabled
                  ? 'Catalog enabled'
                  : 'Optional imgnAI connection'}
            </small>
          </div>
        </a>
        <div className="igRow">
          {ready && <Balance key={revision + ':' + m.items.length} disabled={loading || saving || busy} />}
          <button
            type="button"
            className="quiet"
            aria-label="Refresh Katana catalog"
            title="Refresh Katana catalog"
            disabled={loading || saving || !!review}
            onClick={() => {
              warn('')
              refresh((x) => x + 1)
            }}
          >
            <RefreshCw className={loading ? 'igSpin' : ''} />
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="igAlert">
          <CircleAlert />
          {error}
        </p>
      )}
      {notice && (
        <small role="status" className="green">
          {notice}
        </small>
      )}
      {!config && loading && <small role="status">Checking connection…</small>}
      {config && !settings && (
        <div
          className={'igTabs igWithGallery' + (connected ? '' : ' igOffline')}
          role="group"
          aria-label="Choose imgnAI tool"
        >
          {connected ? (
            kinds.map((k) => {
              const Icon = icons[k]
              return (
                <button
                  type="button"
                  key={k}
                  aria-pressed={!gallery && k === tab}
                  disabled={reading || h3.reading}
                  onClick={() => select(k)}
                >
                  <Icon />
                  {labels[k]}
                  {pending?.job.kind === k && <LoaderCircle className="igSpin" />}
                </button>
              )
            })
          ) : (
            <button type="button" aria-pressed={!gallery} onClick={() => showGallery(false)}>
              <LockKeyhole /> Connection
            </button>
          )}
          <button
            type="button"
            aria-pressed={gallery}
            disabled={reading || saving || h3.reading}
            onClick={() => {
              approve(undefined)
              askClear(false)
              showGallery(true)
            }}
          >
            <Images /> Gallery
          </button>
        </div>
      )}
      {config && !connected && (
        <div hidden={gallery}>
          <Connection
            key={revision + ':' + config.revision}
            config={config}
            models={models}
            onSave={configure}
            pending={loading || saving || m.sending || conflict}
          />
          {conflict && !loading && !saving && (
            <div className="igRow" role="alert">
              <small className="amber">Settings changed on another device. Reload before editing.</small>
              <button
                type="button"
                onClick={() => {
                  warn('')
                  report('')
                  refresh((x) => x + 1)
                }}
              >
                Reload settings
              </button>
            </div>
          )}
        </div>
      )}
      {config && gallery && (
        <ImgnGallery
          connected={connected}
          busy={busy || loading}
          latest={latest?.job.status === 'complete' ? latest.job.id : ''}
          reuse={(kind, prompt) => {
            if (kind === 'video') h3.reset()
            changeDraft(kind, { prompt })
            select(kind)
            requestAnimationFrame(() => editor.current?.focus())
          }}
          useImage={video ? useVideo : undefined}
          useMovie={v2v ? reuseVideo : undefined}
        />
      )}
      {connected && !gallery && (
        <>
          {config?.creditLimit != null && <Budget config={config} />}
          {pending && (
            <div className={'igConfirm' + (pending.unknown ? '' : ' igRunning')} role="status">
              <div className="igRow">
                {pending.unknown ? <CircleAlert /> : <LoaderCircle className="igSpin" />}
                <strong>
                  {pending.name} ·{' '}
                  {pending.unknown ? 'Status unknown' : m.sending ? 'Contacting Katana' : 'Generating'}
                </strong>
                <Elapsed start={pending.sentAt} />
              </div>
              {pending.unknown ? (
                <>
                  <small>Check the existing request before starting another. It may still use credits.</small>
                  <div className="igRow">
                    <button type="button" disabled={m.sending} onClick={() => void check(pending.job.id)}>
                      Check status
                    </button>
                    <button
                      type="button"
                      disabled={m.sending}
                      onClick={() => {
                        if (
                          confirm('Stop checking this request? Katana may still complete it and use credits.')
                        )
                          patch(pending.job.id, {
                            job: {
                              ...pending.job,
                              status: 'failed',
                              error: 'Status unavailable. Check your imgnAI account before submitting again.',
                            },
                          })
                      }}
                    >
                      Stop tracking
                    </button>
                  </div>
                </>
              ) : (
                <small>
                  {pending.checkedAt &&
                    'Status checked at ' + new Date(pending.checkedAt).toLocaleTimeString() + '. '}
                  Closing this panel pauses updates and leaves the request running.
                </small>
              )}
            </div>
          )}
          <div className="igStudio">
            <div className="igInputs">
              <div>
                <span className="igCaption">{labels[tab]} model</span>
                <Picker
                  key={tab}
                  kind={tab}
                  label={'Choose ' + labels[tab].toLowerCase() + ' model'}
                  rows={models}
                  value={model?.id ?? ''}
                  choose={choose}
                  disabled={!!review || loading || reading || h3.reading}
                />
              </div>
              {model ? (
                <>
                  <small>
                    {model.disabledReason ||
                      [model.premium ? 'Premium' : '', model.description].filter(Boolean).join(' · ')}
                  </small>
                  {!!model.options?.length && (
                    <div className="igGrid">
                      {model.options.map((o) => (
                        <label key={o.key}>
                          {o.label}
                          <select
                            disabled={!!review}
                            value={options[o.key]}
                            onChange={(e) => edit({ options: { ...draft.options, [o.key]: e.target.value } })}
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
                </>
              ) : (
                !loading && (
                  <small>No compatible models available. Refresh the catalog or try another tool.</small>
                )
              )}
              <div className="igTop igPromptBar">
                <label htmlFor="igDraft">
                  {tab === 'text' ? 'Message' : h3.enabled && review ? 'Final prompt' : 'Prompt'}
                </label>
                <div className="igRow">
                  {!!draft.prompt && <CopyPrompt text={review?.prompt ?? draft.prompt} />}
                  <button
                    type="button"
                    disabled={!!review}
                    onClick={() => {
                      const n = randomPick()
                      spin(n)
                      addLine(starterSets[n][tab])
                    }}
                    title="Add a random idea to your draft"
                  >
                    <Dices />
                    {draft.prompt.trim() ? 'Add idea' : 'Inspire me'}
                  </button>
                </div>
              </div>
              <textarea
                id="igDraft"
                ref={editor}
                value={review?.prompt ?? draft.prompt}
                rows={review && h3.enabled ? 7 : 4}
                maxLength={32000}
                readOnly={!!review}
                placeholder={
                  tab === 'text'
                    ? 'Ask a question or continue the chat…'
                    : tab === 'image'
                      ? 'Describe a subject, setting, lighting and style…'
                      : 'Describe the scene, motion and camera…'
                }
                onChange={(e) => edit({ prompt: e.target.value })}
              />
              <div className="igChips" role="group" aria-label="Prompt details">
                {accents[tab].map(([title, text]) => {
                  const used = draft.prompt.split('\n').includes(text)
                  return (
                    <button
                      type="button"
                      key={title}
                      disabled={!!review}
                      title={text}
                      aria-pressed={used}
                      onClick={() =>
                        used
                          ? edit({
                              prompt: draft.prompt
                                .split('\n')
                                .filter((x) => x !== text)
                                .join('\n'),
                            })
                          : addLine(text)
                      }
                    >
                      {used ? <Check /> : <Plus />}
                      {title}
                    </button>
                  )
                })}
              </div>
              {model?.videoReference && (
                <label>
                  Source video URL
                  <input
                    type="url"
                    autoComplete="off"
                    spellCheck={false}
                    readOnly={!!review}
                    maxLength={16384}
                    placeholder="https://…imgnai.com/…"
                    value={draft.video ?? ''}
                    onChange={(e) => edit({ video: e.target.value })}
                  />
                  <small className={draft.video && needsVideo ? 'amber' : ''}>
                    Use an HTTPS link to a 3–10 second video hosted on imgnAI. You can also reuse a video from
                    Results.
                  </small>
                </label>
              )}
              {canRef && !h3.blockFrame && (
                <>
                  {draft.reference ? (
                    <div className="igRow igRef">
                      {draft.reference.value.startsWith('data:image/') ? (
                        <img src={draft.reference.value} alt="Reference" />
                      ) : (
                        <ImageIcon />
                      )}
                      <span>{draft.reference.name}</span>
                      <button
                        type="button"
                        aria-label="Remove reference image"
                        className="quiet"
                        disabled={!!review}
                        onClick={() => edit({ reference: undefined })}
                      >
                        <X />
                      </button>
                    </div>
                  ) : (
                    <label className="igUpload">
                      <Paperclip />
                      {reading
                        ? 'Opening image…'
                        : model?.requiresReference
                          ? 'Add required image'
                          : h3.enabled
                            ? 'Add first frame'
                            : 'Add reference image'}
                      <input
                        type="file"
                        aria-label="Reference image"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={reading || !!review || h3.reading}
                        onChange={(e) => {
                          const f = e.target.files?.[0]
                          e.target.value = ''
                          if (f) void attach(f)
                        }}
                      />
                    </label>
                  )}
                  <small>PNG, JPEG or WebP · Up to 8 MiB</small>
                </>
              )}
              {!review &&
                h3.controls(reading, (value) => {
                  edit({ prompt: value })
                  requestAnimationFrame(() => {
                    editor.current?.focus()
                    editor.current?.scrollIntoView({ block: 'center' })
                  })
                })}
              {!review && h3.problem && !tooLong && (
                <small className="amber" role="alert">
                  {h3.problem}
                </small>
              )}
              {historyFull && (
                <small className="amber">
                  This chat has reached the history limit. Start a new chat to continue.
                </small>
              )}
              <div className="igPrice">
                {hold === undefined
                  ? model?.price || 'Variable credit cost'
                  : 'Up to ' + creditsLabel(hold) + ' credits estimated'}
                <small>
                  imgnAI bills separately from Fortytwo.{' '}
                  {tab === 'text'
                    ? 'Chat reserves at least 10 credits. Final usage can be lower.'
                    : 'The final cost depends on the options and references.'}
                </small>
                {exceeds && (
                  <small role="alert" className="amber">
                    {hold === undefined
                      ? 'Choose a model with a known cost to stay under the credit cap.'
                      : 'This request exceeds the available workspace credits. Review options or change the cap in settings.'}
                  </small>
                )}
              </div>
              {conflict && (
                <div className="igRow" role="alert">
                  <small className="amber">
                    Settings changed on another device. Review again before spending credits.
                  </small>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      approve(undefined)
                      refresh((x) => x + 1)
                    }}
                  >
                    Reload settings
                  </button>
                </div>
              )}
              {review ? (
                <div className="igConfirm">
                  <strong>Approve one paid request</strong>
                  {!!review.h3References?.length && (
                    <div className="ihVerified">
                      {review.h3References.map((item, i) => (
                        <div key={i}>
                          {item.source.startsWith('data:image/') && <img alt="" src={item.source} />}
                          <div>
                            <strong>
                              @Image{i + 1} · {item.name}
                            </strong>
                            <small>{item.role}</small>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <small>
                    Send this {tab === 'text' ? 'message' : 'prompt'}
                    {review.reference ? (model?.videoReference ? ' and video URL' : ' and image') : ''}
                    {review.h3References
                      ? ' with ' +
                        review.h3References.length +
                        ' cast ' +
                        (review.h3References.length === 1 ? 'image' : 'images')
                      : ''}
                    {review.h3Continuation ? ' and the continuation video URL' : ''}
                    {previous.length === 2
                      ? ' with 1 earlier turn'
                      : previous.length
                        ? ' with ' + previous.length / 2 + ' earlier turns'
                        : ''}{' '}
                    to {model?.name} through imgnAI. This uses imgnAI credits.
                  </small>
                  <div className="igRow">
                    <button type="button" onClick={() => approve(undefined)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || exceeds || conflict || review.revision !== config?.revision}
                      onClick={() => void generate()}
                    >
                      Use credits <ArrowRight />
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="primary igAction"
                  disabled={
                    !model ||
                    conflict ||
                    exceeds ||
                    !!model.disabledReason ||
                    busy ||
                    !draft.prompt.trim() ||
                    !prompt ||
                    tooLong ||
                    !!h3.problem ||
                    historyFull ||
                    !!needsVideo ||
                    !!(!model.videoReference && model.requiresReference && !draft.reference)
                  }
                  onClick={prepare}
                >
                  {tab === 'text' ? <ArrowUp /> : <Sparkles />}Review{' '}
                  {tab === 'text' ? 'message' : 'generation'}
                </button>
              )}
              {!!rows.length && !review && (
                <button
                  type="button"
                  className="igJump quiet"
                  onClick={() => resultsRef.current?.scrollIntoView({ block: 'center' })}
                >
                  {tab === 'text' ? 'View conversation' : 'View results'} <ChevronDown />
                </button>
              )}
            </div>
            <div className="igResults">
              <div className="igTop">
                <strong>{tab === 'text' ? 'Conversation' : 'Results'}</strong>
                {!!rows.length && (
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy || !!review}
                    onClick={() => askClear(!clear)}
                  >
                    {tab === 'text' ? (
                      <>
                        <Plus />
                        New chat
                      </>
                    ) : (
                      'Clear results'
                    )}
                  </button>
                )}
              </div>
              {clear && (
                <div className="igConfirm">
                  <small>
                    Clear this tab’s {labels[tab].toLowerCase()} history? Gallery entries and saved media stay
                    available.
                  </small>
                  <div className="igRow">
                    <button type="button" onClick={() => askClear(false)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy || !!review}
                      onClick={() => {
                        update({ items: memory.items.filter((x) => x.job.kind !== tab) })
                        askClear(false)
                      }}
                    >
                      Clear history
                    </button>
                  </div>
                </div>
              )}
              {!rows.length ? (
                <div className="igDeck">
                  <div className="igCover">
                    <Sky index={pick} />
                    <div>
                      <span>Prompt idea · 0{pick + 1}</span>
                      <strong>{idea.title}</strong>
                    </div>
                  </div>
                  {tab === 'text' && <strong>Start a conversation</strong>}
                  <p>{idea[tab]}</p>
                  <div className="igRow">
                    <button type="button" disabled={!!review} onClick={() => addLine(idea[tab])}>
                      <Plus />
                      {draft.prompt.trim() ? 'Append to draft' : 'Use prompt'}
                    </button>
                    <button type="button" className="quiet" onClick={() => spin(randomPick())}>
                      <Shuffle />
                      Shuffle
                    </button>
                  </div>
                  <small>
                    {tab === 'image'
                      ? 'An image you generate here can become the first frame of a video.'
                      : tab === 'video'
                        ? 'Try a generated image as a starting frame on a compatible model.'
                        : 'Each follow-up includes the earlier turns from this conversation.'}
                  </small>
                </div>
              ) : (
                <div className="igHistory" key={tab} ref={resultsRef}>
                  {rows.map(({ job, name, prompt, sentAt }) => (
                    <article key={job.id}>
                      <div className="igTop">
                        <strong>{name}</strong>
                        <small>
                          {new Date(sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </small>
                      </div>
                      <p className="igPrompt">{prompt}</p>
                      {job.error && (
                        <small role="alert" className="amber">
                          {job.error}
                        </small>
                      )}
                      {job.status === 'pending' && <small>Awaiting result</small>}
                      {job.text && <Answer text={job.text} />}
                      {job.urls?.map((url, i) => (
                        <Media
                          key={i}
                          link={url}
                          index={i}
                          kind={job.kind}
                          use={
                            busy || review
                              ? undefined
                              : tab === 'image' && video
                                ? useVideo
                                : tab === 'video' && v2v
                                  ? reuseVideo
                                  : undefined
                          }
                        />
                      ))}
                      <div className="igTop">
                        <small>
                          {job.credits !== undefined
                            ? job.credits + ' credits'
                            : job.status === 'complete'
                              ? 'Complete'
                              : ''}
                        </small>
                        <CopyPrompt text={prompt} />
                        <button
                          type="button"
                          className="quiet"
                          disabled={!!review}
                          onClick={() => {
                            if (tab === 'video') h3.reset()
                            edit({ prompt })
                            editor.current?.focus()
                          }}
                        >
                          Reuse prompt
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
              <small>This list resets on reload. Open Gallery to save media before links expire.</small>
            </div>
          </div>
        </>
      )}
    </section>
  )
}
