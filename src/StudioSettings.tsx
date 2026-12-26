import { useEffect, useState } from 'react'
import {
  AudioLines,
  Check,
  Clapperboard,
  Cpu,
  Image,
  MessageSquare,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react'
import { studioDefaults, type StudioConfig, type StudioPreferences } from '../shared'
import type { ImgnSettings, Model, Kind, Defaults } from '../imgn'
import type { LocalStatus } from '../localMedia'
import { checkLocalPC } from './localStatus'
import { api, useLab } from './context'
import { Picker } from './ImgnPicker'
import './studioSettings.css'

const routes = [
  ['auto', 'Auto'],
  ['local', 'Local'],
  ['imgn', 'imgnAI'],
  ['ask', 'Ask'],
] as const
const effortNames = { none: 'Instant', low: 'Light', medium: 'Balanced', high: 'Deep', xhigh: 'Maximum' }
const label = { image: 'Image', video: 'Video', text: 'Chat' }
const empty: StudioConfig = { values: studioDefaults, revision: 0 }

export function StudioSettings() {
  const { state, refresh } = useLab()
  const current = state.studio ?? empty
  const chats = state.chatCatalog ?? state.catalog
  const [base, sync] = useState(current)
  const [values, set] = useState(base.values)
  const [models, patch] = useState<Partial<Defaults>>({})
  const [pc, status] = useState<LocalStatus>()
  const [remote, configure] = useState<ImgnSettings>()
  const [list, catalog] = useState<Model[]>([])
  const [retry, check] = useState(0)
  const [network, offline] = useState('')
  const [saved, confirm] = useState(false)
  const [pending, busy] = useState(false)
  const [problem, warn] = useState('')
  const dirty =
    Object.keys(models).length > 0 ||
    Object.entries(values).some(([k, v]) => base.values[k as keyof StudioPreferences] !== v)
  const conflict = base.revision < current.revision
  function reset(s: StudioConfig) {
    sync(s)
    set(s.values)
    patch({})
    warn('')
    confirm(false)
  }
  useEffect(() => {
    if (!conflict || pending) return
    if (!dirty) reset(current)
    // Provider setup also bumps the revision. Rebase only when all workspace
    // values are unchanged and this editor has no pending model ID overrides.
    else if (
      !Object.keys(models).length &&
      Object.entries(base.values).every(([k, v]) => current.values[k as keyof StudioPreferences] === v)
    )
      sync(current)
  }, [current.revision, dirty, pending, conflict, models])
  useEffect(() => {
    const cancel = new AbortController(),
      { signal } = cancel
    status(undefined)
    offline('')
    catalog([])
    configure(undefined)
    void checkLocalPC(signal)
      .then((s) => {
        if (!signal.aborted) status(s)
      })
      .catch((e) => {
        if (!signal.aborted)
          status({ image: false, video: false, music: false, h3Reason: e.message, musicReason: e.message })
      })
    void (async () => {
      try {
        const s = await api<ImgnSettings>('imgn/settings', undefined, signal)
        if (signal.aborted) return
        configure(s)
        if (s.enabled) {
          const models = await api<Model[]>('imgn/models', undefined, signal)
          if (!signal.aborted)
            catalog(
              models
                .filter((m) => !m.disabledReason && !m.requiresReference && !m.videoReference)
                .sort((a, b) => a.name.localeCompare(b.name)),
            )
        }
      } catch (e) {
        if (!signal.aborted) offline((e as Error).message)
      }
    })()
    return () => cancel.abort()
  }, [current.revision, retry])
  function update(p: Partial<StudioPreferences>) {
    confirm(false)
    warn('')
    set({ ...values, ...p })
    // A model picked while exploring another provider should never replace a hidden setting.
    const next = { ...models }
    for (const k of ['image', 'video', 'chat'] as const)
      if (k in p && p[k] !== 'imgn') delete next[k === 'chat' ? 'text' : k]
    patch(next)
  }
  const newOnline = (['image', 'video', 'chat'] as const).filter(
    (k) => values[k] === 'imgn' && base.values[k] !== 'imgn',
  )
  const invalid = newOnline.some((k) => {
    const kind = k === 'chat' ? 'text' : k
    return !list.some((m) => m.kind === kind && m.id === (models[kind] ?? remote?.defaults[kind]))
  })
  const unavailableChat =
    values.chat === 'imgn'
      ? !!state.localOnly
      : values.chat !== 'last' && !chats.some((m) => m.id === values.chat)
  const blocker =
    unavailableChat && values.chat !== base.values.chat
      ? 'Choose an available starting model.'
      : invalid
        ? remote && !remote.enabled
          ? 'Enable imgnAI below to use it as a default.'
          : 'Select an available imgnAI model to continue.'
        : ''
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => confirm(false), 3500)
    return () => clearTimeout(timer)
  }, [saved])
  async function save() {
    if (!dirty || conflict || pending || blocker) return
    busy(true)
    warn('')
    try {
      const r = await api<{ studio: StudioConfig; imgn: ImgnSettings }>('imgn/preferences', {
        revision: base.revision,
        values,
        models,
      })
      reset(r.studio)
      configure(r.imgn)
      confirm(true)
      window.dispatchEvent(new CustomEvent('imgn-settings', { detail: r.imgn }))
      await refresh()
    } catch (e) {
      warn((e as Error).message)
      void refresh()
    } finally {
      busy(false)
    }
  }
  function picker(kind: Kind) {
    const options = list.filter((m) => m.kind === kind)
    const id = models[kind] ?? remote?.defaults[kind] ?? ''
    const active = options.find((m) => m.id === id)
    const placeholder = !remote
      ? 'Checking imgnAI…'
      : !remote.enabled
        ? 'Connect imgnAI below'
        : network
          ? 'Catalog unavailable'
          : !options.length
            ? 'Checking models…'
            : 'Choose an available model'
    return (
      <div className="imgn studioPick">
        <Picker
          kind={kind}
          rows={options}
          value={active?.id ?? placeholder}
          disabled={!options.length}
          label={'imgnAI ' + label[kind].toLowerCase() + ' model'}
          choose={(m) => {
            const next = { ...models }
            if (m.id === remote?.defaults[kind]) delete next[kind]
            else next[kind] = m.id
            patch(next)
            confirm(false)
            warn('')
          }}
        />
        {!remote?.configured && remote?.enabled && <small>Connect your key below to generate.</small>}
      </div>
    )
  }
  function tile(kind: 'image' | 'video') {
    const choice = values[kind]
    const active = list.find((m) => m.kind === kind && m.id === remote?.defaults[kind])
    const Icon = kind === 'image' ? Image : Clapperboard
    return (
      <div className="studioTile" key={kind} data-route={choice}>
        <div className="studioTileHeading">
          <Icon />
          {label[kind]}s
          {choice === 'local' ? (
            <small className={pc?.[kind] ? 'studioReady' : ''}>
              {!pc ? 'Checking…' : pc[kind] ? 'PC ready' : 'PC unavailable'}
            </small>
          ) : choice === 'imgn' ? (
            <small>
              <img alt="" src="/imgnai-mark.png" />
              imgnAI
            </small>
          ) : null}
        </div>
        <div className="studioRoutes" role="group" aria-label={label[kind] + ' provider'}>
          {routes.map(([key, name]) => (
            <button
              key={key}
              type="button"
              aria-pressed={choice === key}
              onClick={() => update({ [kind]: key })}
            >
              {name}
            </button>
          ))}
        </div>
        {choice === 'imgn' ? (
          picker(kind)
        ) : choice === 'local' ? (
          <>
            <div className="studioEngine">
              <Cpu />
              MiniMax H3 {label[kind]}
            </div>
            {pc && !pc[kind] && (
              <small>{pc.h3Reason || 'Install H3 on the host PC to generate locally.'}</small>
            )}
          </>
        ) : (
          <small>
            {choice === 'ask'
              ? 'Choose Local or imgnAI before each review.'
              : remote?.enabled
                ? active
                  ? 'Currently using imgnAI · ' + active.name
                  : 'Uses an available imgnAI model.'
                : remote
                  ? 'Stays in chat until imgnAI is enabled.'
                  : 'Checking availability…'}
          </small>
        )}
      </div>
    )
  }
  function toggle(key: 'music' | 'consistency' | 'montage', title: string, hint: string) {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={values[key]}
        aria-label={title}
        className="studioSwitch"
        onClick={() => update({ [key]: !values[key] })}
      >
        <span>
          {title}
          <small>{hint}</small>
        </span>
        <i aria-hidden="true" />
      </button>
    )
  }
  return (
    <section className="studioPanel" aria-label="Workspace defaults">
      <div className="studioHead">
        <div>
          <h2>
            <SlidersHorizontal />
            Model defaults
          </h2>
          <small>Shared by your phone and PC</small>
        </div>
        <button
          type="button"
          onClick={() => check(retry + 1)}
          aria-label="Refresh model availability"
          title="Refresh model availability"
          disabled={pending}
        >
          <RefreshCw />
        </button>
      </div>
      <fieldset disabled={pending}>
        <div className="preferenceGrid">
          {tile('image')}
          {tile('video')}
        </div>
        <small className="studioNote">
          Applies to chat requests. Choose a model in chat to override. Review before generating.
        </small>
        <div className="studioGroup">
          <h3>
            <MessageSquare />
            New chats
          </h3>
          <div className="preferenceGrid">
            <label>
              Starting model
              <select value={values.chat} onChange={(e) => update({ chat: e.target.value })}>
                <option value="last">Last chat model</option>
                {unavailableChat && values.chat !== 'imgn' && (
                  <option disabled value={values.chat}>
                    {values.chat} · unavailable
                  </option>
                )}
                {chats.map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.name}
                  </option>
                ))}
                <option value="imgn" disabled={state.localOnly}>
                  imgnAI{state.localOnly ? ' · hosted' : ''}
                </option>
              </select>
              {state.localOnly && !chats.length ? (
                <small>Connect Ollama or LM Studio in Providers to start a local chat.</small>
              ) : (
                unavailableChat && (
                  <small>Saved model unavailable. Check Providers or choose another model.</small>
                )
              )}
            </label>
            {values.chat === 'imgn' && !state.localOnly ? (
              <div>
                <span>imgnAI model</span>
                {picker('text')}
              </div>
            ) : !state.localOnly &&
              (values.chat === 'last' || state.catalog.some((m) => m.id === values.chat)) ? (
              <label>
                Reasoning effort
                <select
                  value={values.effort}
                  onChange={(e) => update({ effort: e.target.value as StudioPreferences['effort'] })}
                >
                  {Object.entries(effortNames).map(([k, name]) => (
                    <option key={k} value={k}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
        </div>
        <div className="studioGroup">
          <h3>
            <Sparkles />
            Video direction
          </h3>
          <div className="studioDuration">
            <span>Local H3 length</span>
            <div className="studioRoutes" role="group" aria-label="Local video length">
              {([5, 10] as const).map((n) => (
                <button
                  type="button"
                  aria-pressed={values.seconds === n}
                  key={n}
                  onClick={() => update({ seconds: n })}
                >
                  {n} sec
                </button>
              ))}
            </div>
          </div>
          {toggle('consistency', 'Consistency', 'Keep character details and props consistent across shots.')}
          {toggle('montage', 'Montage', 'Direct a sequence of separate clips in one video.')}
        </div>
        <div className="studioGroup">
          <h3>
            <AudioLines />
            Music
          </h3>
          {toggle(
            'music',
            'Use local Music 3',
            pc && !pc.music
              ? pc.musicReason || 'Music 3 is unavailable on this PC.'
              : 'Open local review for music requests in chat.',
          )}
        </div>
      </fieldset>
      {network && <small role="alert">imgnAI · {network}</small>}
      <div className="studioActions" data-dirty={dirty || saved}>
        <small role="status">
          {problem ||
            blocker ||
            (conflict
              ? 'Defaults changed on another device. Reload to continue.'
              : saved
                ? 'Defaults saved on this workspace.'
                : dirty
                  ? 'Unsaved changes'
                  : 'Existing routines keep their settings.')}
        </small>
        <div>
          {(dirty || conflict) && (
            <button type="button" disabled={pending} onClick={() => reset(current)}>
              {conflict ? 'Reload' : 'Discard'}
            </button>
          )}
          <button
            className="primary"
            type="button"
            onClick={save}
            disabled={!dirty || pending || conflict || !!blocker}
          >
            <Check />
            {pending ? 'Saving…' : 'Save defaults'}
          </button>
        </div>
      </div>
    </section>
  )
}
