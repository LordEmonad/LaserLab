import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Cloud,
  Cpu,
  KeyRound,
  LoaderCircle,
  Monitor,
  Plug,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react'
import { api } from './context'
import { useSheetSwipe } from './useSheetSwipe'
import './providers.css'

type Kind = 'ollama' | 'lmstudio' | 'openai' | 'anthropic' | 'codex'
type Row = {
  kind: Kind
  enabled: boolean
  ready: boolean
  configured: boolean
  storage: 'environment' | 'windows' | 'session' | 'none'
  model: string
  models: string[]
  message: string
  canRemember: boolean
}
type Connections = { localOnly: boolean; providers: Row[] }
type SignIn = { url: string; code?: string }
type Action =
  | { action: 'save'; kind: Kind; enabled: boolean; model?: string; key?: string; remember?: boolean }
  | { action: 'test' | 'remove' | 'login'; kind: Kind }
  | { action: 'privacy'; localOnly: boolean }
  | { action: 'load' }
type Run = (request: Action) => Promise<void>

const names = {
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  openai: 'OpenAI API',
  anthropic: 'Claude API',
  codex: 'Codex',
}
const icons = { ollama: Cpu, lmstudio: Monitor, openai: Cloud, anthropic: KeyRound, codex: Terminal }
const subtitles = {
  ollama: 'Local server · 11434',
  lmstudio: 'Local server · 1234',
  openai: 'GPT-4.1 mini · GPT-4.1',
  anthropic: 'Haiku 4.5 · Sonnet 4.6',
  codex: 'ChatGPT via the Codex CLI',
}
const isLocal = (kind: Kind) => kind === 'ollama' || kind === 'lmstudio'
function status(row: Row, locked: boolean) {
  if (locked) return 'Paused'
  if (row.enabled && row.ready) return 'Ready'
  if (row.kind === 'codex' && row.ready) return 'Signed in'
  if (isLocal(row.kind) && row.models.length && !row.model) return 'Pick model'
  if (row.enabled) return 'Check setup'
  return row.configured ? 'Disabled' : 'Set up'
}

function signInPage(result: SignIn) {
  if (
    result.url !== 'https://auth.openai.com/codex/device' ||
    (result.code && !/^[A-Z0-9-]{4,24}$/.test(result.code))
  ) {
    throw Error('The Codex CLI returned unexpected sign-in details.')
  }
  return result
}

function Details({
  row,
  locked,
  pending,
  login,
  run,
}: {
  row: Row
  locked: boolean
  pending: boolean
  login?: SignIn
  run: Run
}) {
  const { kind, enabled, models, model, configured, storage } = row
  const [choice, select] = useState(model)
  const [remember, keep] = useState(false)
  const [removing, confirm] = useState(false)
  const [replacing, replace] = useState(false)
  const [typed, dirty] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const local = isLocal(kind)
  const keyed = !local && kind !== 'codex'
  const environment = storage === 'environment'
  const stored = keyed && (storage === 'session' || storage === 'windows')
  const test = () => void run({ action: 'test', kind })
  const enable = (enabled: boolean) => void run({ action: 'save', kind, enabled })
  const active = models.includes(choice) ? choice : ''
  const manage = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const field = input.current
    if (!field) return
    let frame = 0
    const reveal = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (document.activeElement === field) field.scrollIntoView({ block: 'nearest' })
      })
    }
    field.addEventListener('focus', reveal)
    window.visualViewport?.addEventListener('resize', reveal)
    if (document.activeElement === field) reveal()
    return () => {
      cancelAnimationFrame(frame)
      field.removeEventListener('focus', reveal)
      window.visualViewport?.removeEventListener('resize', reveal)
    }
  }, [replacing])
  useLayoutEffect(() => {
    if (removing) manage.current?.scrollIntoView({ block: 'nearest' })
    if (replacing) input.current?.focus()
  }, [removing, replacing])
  return (
    <>
      {locked ? (
        <p>Turn off Local models only to connect or test this provider.</p>
      ) : local ? (
        <>
          <p>
            {kind === 'ollama'
              ? 'Start Ollama on this PC and install a chat model. Detection checks the local server.'
              : 'Load a chat model in LM Studio and start its local server on this PC.'}
          </p>
          {!!models.length && (
            <label>
              Model
              <select
                aria-label="Model"
                value={active}
                disabled={pending}
                onChange={(e) => select(e.target.value)}
              >
                <option disabled value="">
                  Choose a model
                </option>
                {models.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="pvActions">
            <button type="button" disabled={pending} onClick={test}>
              <Plug />
              Detect models
            </button>
            {!!models.length && (
              <button
                type="button"
                className="pvPrimary"
                disabled={pending || !active || (enabled && row.ready && active === model)}
                onClick={() => void run({ action: 'save', kind, enabled: true, model: active })}
              >
                <Check />
                Use model
              </button>
            )}
          </div>
        </>
      ) : kind === 'codex' ? (
        <>
          <p>
            Use the Codex CLI on this PC. Your ChatGPT plan and usage limits apply. Never paste account
            cookies or tokens here.
          </p>
          {login && (
            <div className="pvLogin">
              <p>Finish signing in on the official page, then test the connection.</p>
              {login.code && (
                <span>
                  One-time code <code>{login.code}</code>
                </span>
              )}
              <a href={login.url} target="_blank" rel="noopener noreferrer">
                Open sign-in page <ArrowUpRight />
              </a>
            </div>
          )}
          <div className="pvActions">
            {(!configured || !row.ready) && (
              <button
                type="button"
                className={login ? undefined : 'pvPrimary'}
                disabled={pending}
                onClick={() => void run({ action: 'login', kind })}
              >
                {login ? 'Refresh sign-in' : 'Sign in with ChatGPT'}
              </button>
            )}
            {configured && !enabled && (
              <button type="button" disabled={pending} className="pvPrimary" onClick={() => enable(true)}>
                Enable
              </button>
            )}
            <button type="button" disabled={pending} onClick={test}>
              Test connection
            </button>
          </div>
          {enabled && <p>Disabling here leaves the CLI signed in.</p>}
        </>
      ) : (
        <>
          <p>
            {kind === 'openai'
              ? 'OpenAI API billing is separate from ChatGPT.'
              : 'Anthropic API billing is separate from a Claude subscription.'}{' '}
            Testing requests the model list.
          </p>
          {environment && (
            <p>
              This key comes from the server environment. Change it there and restart LaserLab to replace it.
            </p>
          )}
          {!environment && (!configured || replacing) && (
            <form
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault()
                const value = input.current?.value.trim()
                if (!value || pending) return
                input.current!.value = ''
                dirty(false)
                void run({ action: 'save', kind, enabled: true, key: value, remember })
                keep(false)
              }}
            >
              <label>
                {configured ? 'Replacement API key' : 'API key'}
                <input
                  type="password"
                  required
                  spellCheck={false}
                  ref={input}
                  disabled={pending}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  placeholder="Paste an API key"
                  onChange={(e) => dirty(!!e.target.value.trim())}
                />
              </label>
              {row.canRemember && (
                <label className="pvCheck">
                  <input
                    type="checkbox"
                    checked={remember}
                    disabled={pending}
                    onChange={(e) => keep(e.target.checked)}
                  />
                  Remember on this PC
                </label>
              )}
              <p>
                {remember
                  ? 'Windows protects the saved key on this PC.'
                  : 'New keys last until the LaserLab server stops.'}
              </p>
              <div className="pvActions">
                {replacing && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => {
                      replace(false)
                      dirty(false)
                      keep(false)
                    }}
                  >
                    Cancel
                  </button>
                )}
                <button type="submit" className="pvPrimary" disabled={pending || !typed}>
                  Save and enable
                </button>
              </div>
            </form>
          )}
          {configured && !replacing && (
            <div className="pvActions">
              {!enabled && (
                <button type="button" className="pvPrimary" disabled={pending} onClick={() => enable(true)}>
                  Enable
                </button>
              )}
              <button type="button" disabled={pending} onClick={test}>
                Test connection
              </button>
              {!environment && !removing && (
                <button type="button" disabled={pending} onClick={() => replace(true)}>
                  Replace key
                </button>
              )}
            </div>
          )}
        </>
      )}
      {!locked && !replacing && row.message && (!keyed || configured || stored) && (
        <p className="pvMessage" role="status">
          {row.message}
          {kind === 'codex' && row.ready && !enabled && ' Select Enable to use Codex in LaserLab.'}
        </p>
      )}
      {stored && configured && !replacing && (
        <p>{storage === 'windows' ? 'Key saved on this PC.' : 'Key in server memory.'}</p>
      )}
      {!typed && !replacing && (enabled || stored) && (
        <div className="pvManage" ref={manage}>
          {removing ? (
            <>
              <p>Remove the {names[kind]} key from LaserLab? You’ll need to enter it again to reconnect.</p>
              <button type="button" disabled={pending} onClick={() => confirm(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="pvDanger"
                disabled={pending}
                onClick={() => void run({ action: 'remove', kind })}
              >
                Confirm removal
              </button>
            </>
          ) : (
            <>
              {enabled && (
                <button type="button" disabled={pending} onClick={() => enable(false)}>
                  Disable
                </button>
              )}
              {stored && (
                <button type="button" className="pvDanger" disabled={pending} onClick={() => confirm(true)}>
                  Remove key
                </button>
              )}
            </>
          )}
        </div>
      )}
    </>
  )
}

export function Providers({ close, refresh }: { close: () => void; refresh: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const busy = useRef(false)
  const [data, setData] = useState<Connections>()
  const [selected, expand] = useState<Kind>()
  const [pending, wait] = useState(false)
  const [error, problem] = useState('')
  const [login, signIn] = useState<SignIn>()
  const [result, report] = useState('')
  const [saved, reset] = useState(0)
  const active = useRef(true)
  useSheetSwipe(dialog, pending)
  const locked = !!data?.localOnly
  const localReady = data?.providers.some((row) => isLocal(row.kind) && row.enabled && row.ready)
  async function run(request: Action) {
    if (busy.current) return
    busy.current = true
    wait(true)
    problem('')
    report('')
    try {
      if (request.action === 'login') {
        const target = await api<SignIn | { signedIn: true }>('providers/codex/login', {})
        if (!active.current) return
        signIn('signedIn' in target ? undefined : signInPage(target))
      }
      const next = await api<Connections>(
        'providers',
        request.action === 'load' || request.action === 'login' ? undefined : request,
      )
      if (!active.current) return
      setData(next)
      reset((n) => n + 1)
      if (next.localOnly || next.providers.some((row) => row.kind === 'codex' && (row.ready || !row.enabled)))
        signIn(undefined)
      if (request.action !== 'load') {
        refresh()
        if (request.action === 'save')
          report(request.enabled ? 'Enabled. Choose the model in chat.' : 'Provider disabled.')
        if (request.action === 'remove') report('Key removed.')
      }
    } catch (err) {
      if (!active.current) return
      const message = err instanceof Error ? err.message : ''
      problem(
        message === 'locked'
          ? 'Session expired. Unlock LaserLab and try again.'
          : request.action === 'save' && request.key
            ? 'Could not save the key. Check it and try again.'
            : message || 'Could not reach LaserLab. Try again.',
      )
    } finally {
      busy.current = false
      if (active.current) wait(false)
    }
  }
  useEffect(() => {
    const el = dialog.current!
    active.current = true
    el.showModal()
    void run({ action: 'load' })
    return () => {
      active.current = false
      el.close()
    }
  }, [])
  useLayoutEffect(() => {
    if (selected) dialog.current?.querySelector('#pv-' + selected)?.scrollIntoView({ block: 'nearest' })
  }, [selected, saved, error, login])
  const group = (title: string, kinds: Kind[]) => (
    <section className="pvGroup">
      <h3>{title}</h3>
      <div className="pvList">
        {kinds.map((kind) => {
          const row = data!.providers.find((item) => item.kind === kind)
          if (!row) return null
          const open = selected === kind
          const paused = locked && !isLocal(kind)
          const Icon = icons[kind]
          const state = status(row, paused)
          return (
            <div className="pvItem" key={kind} id={'pv-' + kind} data-open={open}>
              <button
                type="button"
                className="pvRow"
                disabled={pending}
                aria-label={names[kind]}
                aria-expanded={open}
                aria-controls={open ? 'pv-fields-' + kind : undefined}
                onClick={() => {
                  expand(open ? undefined : kind)
                  problem('')
                  report('')
                }}
              >
                <span className="pvIcon" data-provider={kind}>
                  <Icon />
                </span>
                <span className="pvName">
                  <b>{names[kind]}</b>
                  <small>{isLocal(kind) && row.model ? row.model : subtitles[kind]}</small>
                </span>
                <span className="pvState" data-ready={state === 'Ready'}>
                  {open && pending ? <LoaderCircle /> : state}
                </span>
                <ChevronDown />
              </button>
              {open && (
                <div id={'pv-fields-' + kind} className="pvFields">
                  <Details key={saved} row={row} pending={pending} locked={paused} login={login} run={run} />
                  {result && (
                    <p className="pvResult" role="status">
                      {result}
                    </p>
                  )}
                  {error && <p role="alert">{error}</p>}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
  return createPortal(
    <dialog
      className="providerSheet"
      aria-labelledby="pv-title"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(event) => {
        if (event.target === dialog.current && !pending) close()
      }}
    >
      <header data-sheet-handle="">
        <h2 id="pv-title">Model providers</h2>
        <button type="button" aria-label="Close" onClick={close}>
          <X />
        </button>
      </header>
      <div className="pvBody" aria-busy={pending}>
        {!data ? (
          error ? (
            <div className="pvInitial">
              <p role="alert">{error}</p>
              <button type="button" onClick={() => void run({ action: 'load' })}>
                Try again
              </button>
            </div>
          ) : (
            <p className="pvInitial" role="status">
              Checking providers…
            </p>
          )
        ) : (
          <>
            <div className="pvPrivacy" data-locked={locked}>
              <button
                type="button"
                role="switch"
                aria-label="Local models only"
                aria-checked={locked}
                disabled={pending}
                onClick={() => {
                  expand(undefined)
                  void run({ action: 'privacy', localOnly: !locked })
                }}
              >
                <ShieldCheck />
                <b>Local models only</b>
                <i />
              </button>
              <p>
                {locked
                  ? localReady
                    ? 'Hosted chat models are paused.'
                    : 'Connect a local model below to start chatting.'
                  : 'Turn on to block hosted chat models.'}{' '}
                Media settings are separate.
              </p>
            </div>
            {!selected && error && <p role="alert">{error}</p>}
            {group('On this PC', ['ollama', 'lmstudio'])}
            <section className="pvGroup">
              <h3>Hosted providers</h3>
              <div className="pvDefault">
                <img src="/mark.svg" width="23" height="23" alt="" />
                <div className="pvName">
                  <b>Fortytwo</b>
                  <small>Set LaserLab Key.cmd or FORTYTWO_API_KEY</small>
                </div>
                <span className="pvState">{locked ? 'Paused' : 'Default'}</span>
              </div>
              <p>Other providers bill separately. Enable a provider, then choose its model in chat.</p>
            </section>
            {group('Other accounts', ['openai', 'anthropic', 'codex'])}
          </>
        )}
      </div>
    </dialog>,
    document.body,
  )
}
