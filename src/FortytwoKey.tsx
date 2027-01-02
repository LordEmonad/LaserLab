import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, CheckCircle2, KeyRound } from 'lucide-react'
import { api } from './context'
import './fortytwoKey.css'

type Info = {
  platform: 'mac' | 'windows' | null
  storage: 'mac' | 'windows' | 'environment' | 'session' | 'none'
  localOnly: boolean
  unavailable: boolean
}
type Action = 'save' | 'test' | 'remove'
export function FortytwoKey({ refresh, locked }: { refresh: () => void; locked?: boolean }) {
  const field = useRef<HTMLInputElement>(null)
  const remote = location.hostname !== '127.0.0.1'
  const [info, setInfo] = useState<Info>()
  const [remember, keep] = useState(false)
  const [busy, pending] = useState<Action>()
  const [problem, error] = useState('')
  const [note, report] = useState('')
  const [editing, edit] = useState(false)
  const [deleting, ask] = useState(false)
  const [attempt, retry] = useState(0)
  const [filled, dirty] = useState(false)
  useEffect(() => {
    if (remote) return
    const ctrl = new AbortController()
    api<Info>('fortytwo', undefined, ctrl.signal)
      .then((next) => {
        setInfo(next)
        keep(!!next.platform && !next.unavailable)
        error('')
      })
      .catch(() => {
        if (!ctrl.signal.aborted) error('Could not load Fortytwo settings.')
      })
    return () => ctrl.abort()
  }, [attempt, remote])
  if (remote)
    return <small>To manage your Fortytwo API key, open Settings in LaserLab on the host computer.</small>
  const configured = !!info && info.storage !== 'none'
  const outside = info?.storage === 'environment'
  const device = info?.platform === 'mac' ? 'Mac' : 'PC'
  const saved = info?.storage === 'mac' || info?.storage === 'windows'
  function reset() {
    edit(false)
    ask(false)
    dirty(false)
    error('')
    report('')
    keep(!!info?.platform && !info.unavailable)
  }
  async function run(action: Action) {
    if (busy) return
    const key = field.current?.value.trim()
    if (action === 'save' && !key) return
    pending(action)
    error('')
    report('')
    if (field.current) field.current.value = ''
    dirty(false)
    try {
      const next = await api<Info>('fortytwo', action === 'save' ? { action, key, remember } : { action })
      setInfo(next)
      reset()
      report(
        action === 'test'
          ? 'Connected to Fortytwo. Model list received.'
          : action === 'remove'
            ? 'Key removed from LaserLab.'
            : next.localOnly
              ? 'Key saved. Hosted models are paused.'
              : 'Key saved. You can use it now.',
      )
      refresh()
    } catch (e) {
      error(e instanceof Error ? e.message : 'Please try again.')
    } finally {
      pending(undefined)
    }
  }
  return (
    <section className="fortytwoKey" aria-label="Fortytwo key setup">
      <div className="ftTop">
        <strong>
          {configured && !editing ? <CheckCircle2 size={16} /> : <KeyRound size={16} />}Fortytwo API key
        </strong>
        {(!configured || editing) && (
          <a href="https://platform.fortytwo.network" target="_blank" rel="noreferrer">
            Get a key <ArrowUpRight size={14} />
          </a>
        )}
      </div>
      {!info ? (
        problem ? (
          <button type="button" onClick={() => retry(attempt + 1)}>
            Retry
          </button>
        ) : (
          <small>Checking key status…</small>
        )
      ) : (
        <>
          {info.unavailable && (
            <small role="alert">
              Couldn’t read the saved key. Check access or use a key for this session.
            </small>
          )}
          {configured && !editing ? (
            <>
              <small>
                {outside
                  ? 'Managed by the server environment.'
                  : saved
                    ? info.storage === 'mac'
                      ? 'Saved in Mac Keychain.'
                      : 'Saved for your Windows account.'
                    : 'In use until you quit LaserLab.'}
                {locked ? ' Hosted models are paused.' : ''}
              </small>
              {deleting ? (
                <>
                  <small>Remove the key from LaserLab on this computer?</small>
                  <div className="ftActions">
                    <button type="button" disabled={!!busy} onClick={() => void run('remove')}>
                      Confirm removal
                    </button>
                    <button type="button" disabled={!!busy} onClick={reset}>
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <div className="ftActions">
                  <button type="button" disabled={!!busy || locked} onClick={() => void run('test')}>
                    {busy === 'test' ? 'Testing…' : 'Test connection'}
                  </button>
                  {!outside && (
                    <>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => {
                          reset()
                          edit(true)
                        }}
                      >
                        Replace key
                      </button>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => {
                          reset()
                          ask(true)
                        }}
                      >
                        Remove key
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          ) : (
            <form
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault()
                void run('save')
              }}
            >
              <div className="ftActions">
                <input
                  ref={field}
                  aria-label="Fortytwo API key"
                  type="password"
                  autoComplete="new-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  required
                  maxLength={1024}
                  placeholder="Paste your Fortytwo API key"
                  disabled={!!busy}
                  onChange={(e) => {
                    dirty(!!e.currentTarget.value.trim())
                    error('')
                    report('')
                  }}
                />
                <button type="submit" className="ftSave" disabled={!filled || !!busy}>
                  {busy ? 'Saving…' : 'Save key'}
                </button>
                {editing && (
                  <button type="button" onClick={reset} disabled={!!busy}>
                    Cancel
                  </button>
                )}
              </div>
              {info.platform && (
                <label>
                  <input
                    type="checkbox"
                    checked={remember}
                    disabled={!!busy}
                    onChange={(e) => keep(e.target.checked)}
                  />
                  Remember on this {device}
                </label>
              )}
              <small>
                {remember
                  ? info.platform === 'mac'
                    ? 'Stored in Mac Keychain.'
                    : 'Protected by your Windows account.'
                  : saved
                    ? 'Saving for this session removes the previous saved key.'
                    : 'Available until you quit LaserLab.'}{' '}
                {locked ? 'Hosted models are paused.' : 'Saving a key leaves spending limits unchanged.'}
              </small>
            </form>
          )}
        </>
      )}
      {problem && <small role="alert">{problem}</small>}
      {note && <small role="status">{note}</small>}
    </section>
  )
}
