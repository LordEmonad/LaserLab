import { useEffect, useState, useSyncExternalStore } from 'react'
import { Pin, PinOff, RotateCcw, X } from 'lucide-react'
import type { Note } from '../work'
import { api, useLab } from './context'
import { chatProvider } from '../chatRouting'
import './projectMemory.css'

const changed = 'laserlab-project-notes'

function subscribe(update: () => void) {
  window.addEventListener('storage', update)
  window.addEventListener(changed, update)
  return () => {
    window.removeEventListener('storage', update)
    window.removeEventListener(changed, update)
  }
}

function read(key: string, session = false) {
  if (!key) return ''
  try {
    return (session ? sessionStorage : localStorage).getItem(key) ?? ''
  } catch {
    return null
  }
}

function ids(raw: string | null): string[] {
  if (!raw) return []
  try {
    const list: unknown = JSON.parse(raw)
    if (Array.isArray(list) && list.length <= 20 && list.every((id) => typeof id === 'string'))
      return [...new Set<string>(list)]
  } catch {
    /* A damaged browser preference never grants consent. */
  }
  return []
}

// The workspace owns the note text. Browser preferences contain only IDs.
// One-turn exclusions are tab-specific and survive a reload or a failed send.
function write(key: string, next: string[], session = false) {
  if (!key) return false
  try {
    const storage = session ? sessionStorage : localStorage
    if (next.length) storage.setItem(key, JSON.stringify(next))
    else storage.removeItem(key)
    window.dispatchEvent(new Event(changed))
    return true
  } catch {
    return false
  }
}

export function useProjectMemory(
  workspace: string | undefined,
  project: string,
  chat: string,
  manual: Note[],
  pick: (items: Note[]) => void,
  enabled: boolean,
  inspecting: boolean,
  model: string,
) {
  const { state } = useLab()
  const provider = chatProvider(model)
  const selectedModel = (state.chatCatalog ?? state.catalog).find((m) => m.id === model)
  const destination = selectedModel
    ? selectedModel.name + (selectedModel.name.includes(provider) ? '' : ' · ' + provider)
    : ''
  const prefix = workspace && project ? 'laserlab.pins.' + workspace + '.' + project : ''
  // Older browser pins were explicitly labeled Fortytwo. Preserve them only
  // on the original default, never on a different provider or model.
  const key = prefix && destination ? prefix + (model === 'fortytwo/laser-blue' ? '' : '.model.' + model) : ''
  const pauseKey = key && key + '.skip.' + (chat || 'new')
  const pinsRaw = useSyncExternalStore(subscribe, () => read(key))
  const pauseRaw = useSyncExternalStore(subscribe, () => read(pauseKey, true))
  const pins = ids(pinsRaw)
  const paused = ids(pauseRaw).filter((id) => pins.includes(id))
  const [version, revision] = useState(0)
  const [registry, setRegistry] = useState<{ project: string; key: string; saved: Note[]; error?: string }>()
  const [failure, warn] = useState<{ key: string; message: string }>()
  const message = failure?.key === pauseKey ? failure.message : ''
  const reload = () => revision((v) => v + 1)
  const scope = registry?.project === project && registry.key === key ? registry : undefined
  const saved = scope?.saved ?? []
  const selected = manual.filter(
    (item) => !!key && item.project === project && 'approvedFor' in item && item.approvedFor === key,
  )
  const pinned = saved.filter((item) => pins.includes(item.id))
  const included = pinned.filter((item) => enabled && !paused.includes(item.id))
  const wanted = !!project && (inspecting || !!pins.length)

  useEffect(() => {
    if (!wanted) return
    const request = new AbortController()
    api<Note[]>('work/notes/' + project, undefined, request.signal)
      .then((response) => {
        if (request.signal.aborted) return
        const saved = response.filter((n) => n.project === project)
        setRegistry({ project, key, saved })
        // Prune deleted IDs only if no other tab changed the selection meanwhile.
        const current = ids(pinsRaw)
        const valid = current.filter((id) => saved.some((n) => n.id === id && !n.protected))
        if (valid.length !== current.length && read(key) === pinsRaw) write(key, valid)
      })
      .catch((e) => {
        if (!request.signal.aborted) setRegistry({ project, key, saved: [], error: e.message })
      })
    return () => request.abort()
  }, [project, key, pinsRaw, wanted, inspecting, version])

  // A selection from a previous model cannot become consent in a new one,
  // including during the render before this effect runs.
  useEffect(() => {
    if (selected.length !== manual.length) pick(selected)
  }, [manual, project, key, pick])

  // A note deleted by a second browser must also leave the manual selection.
  useEffect(() => {
    if (!scope || scope.error || !inspecting) return
    const next = selected.filter((n) => scope.saved.some((s) => s.id === n.id && !s.protected))
    if (next.length !== manual.length) pick(next)
  }, [manual, project, scope, inspecting, pick])

  function pause(next: string[]) {
    if (!write(pauseKey, next, true)) {
      warn({
        key: pauseKey,
        message: 'Could not save your change. Try again or unpin the note before sending.',
      })
      return false
    }
    warn(undefined)
    return true
  }

  function pin(note: Note, on: boolean) {
    if (
      !key ||
      note.protected ||
      note.project !== project ||
      !saved.some((n) => n.id === note.id && !n.protected)
    )
      return
    const live = ids(read(key))
    const rest = live.filter((id) => id !== note.id)
    if (!write(key, on ? [...rest, note.id] : rest)) {
      warn({
        key: pauseKey,
        message: 'This browser could not update pins. Try again or clear browser storage space.',
      })
      return
    }
    warn(undefined)
    pick(selected.filter((n) => n.id !== note.id))
    if (paused.includes(note.id)) pause(paused.filter((id) => id !== note.id))
  }

  function toggle(note: Note, on: boolean) {
    if (!key || note.protected || note.project !== project) return
    const rest = selected.filter((n) => n.id !== note.id)
    if (pins.includes(note.id)) {
      if (!pause(on ? paused.filter((id) => id !== note.id) : [...new Set([...paused, note.id])])) return
      pick(rest)
    } else {
      const approved = { ...note, approvedFor: key }
      pick(on ? [...rest, approved] : rest)
    }
  }

  function noteIds() {
    const manualIds = selected.map((n) => n.id)
    if (!enabled || !key) return []
    if (pinsRaw !== read(key) || pauseRaw !== read(pauseKey, true))
      throw Error('Your note selection changed. Review project notes before sending.')
    if (
      pins.length &&
      (!scope || scope.error || message || pinned.length !== pins.length || pauseRaw === null)
    )
      throw Error('Check pinned notes in Project map & notes before sending.')
    return [...new Set([...manualIds, ...included.map((n) => n.id)])]
  }

  return {
    enabled: enabled && !!key,
    destination,
    saved,
    pinned,
    included,
    pinCount: pins.length,
    canPin: !!key && pinsRaw !== null && pauseRaw !== null,
    checked: (n: Note) => selected.some((x) => x.id === n.id) || included.some((x) => x.id === n.id),
    pin,
    toggle,
    reload,
    forget: (removed: string[]) => {
      const keep = (id: string) => !removed.includes(id)
      pick(selected.filter((n) => keep(n.id)))
      const live = ids(read(key))
      if (live.some((id) => removed.includes(id))) write(key, live.filter(keep))
      const skips = ids(read(pauseKey, true))
      if (skips.some((id) => removed.includes(id))) write(pauseKey, skips.filter(keep), true)
    },
    pauseAll: () => {
      if (pause(pins)) pick(selected.filter((n) => !pins.includes(n.id)))
    },
    resume: () => pause([]),
    sent: () => {
      if (enabled && pauseRaw) write(pauseKey, [], true)
    },
    noteIds,
    message: message || scope?.error,
    failed: !!scope?.error,
    loading: wanted && !scope,
  }
}

export type ProjectMemory = ReturnType<typeof useProjectMemory>

export function MemoryBadge({ memory, open }: { memory: ProjectMemory; open: () => void }) {
  if (!memory.pinCount) return null
  const count = memory.included.length
  const pending = !!memory.message || memory.loading || memory.pinCount !== memory.pinned.length
  const active = memory.enabled && !pending
  const label = !memory.enabled
    ? 'Pins off'
    : pending
      ? memory.loading
        ? 'Loading pins…'
        : 'Review pins'
      : count === 0
        ? 'Pins skipped'
        : count === memory.pinCount
          ? count + ' pinned'
          : count + ' of ' + memory.pinCount + ' pinned'
  return (
    <span className={'memoryBadge' + (active && count ? ' active' : '')}>
      <button
        type="button"
        aria-label="Review pinned notes"
        onClick={() => {
          open()
          requestAnimationFrame(() =>
            document.getElementById('projectNotes')?.scrollIntoView({ block: 'start' }),
          )
        }}
      >
        {active && count ? <Pin /> : <PinOff />} {label}
      </button>
      {active && (
        <button
          type="button"
          aria-label={count ? 'Skip pinned notes once' : 'Include pinned notes again'}
          title={count ? 'Skip pinned notes once' : 'Include pinned notes again'}
          onClick={count ? memory.pauseAll : memory.resume}
        >
          {count ? <X /> : <RotateCcw />}
        </button>
      )}
    </span>
  )
}
