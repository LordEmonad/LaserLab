import { useEffect, useState } from 'react'
import type { Attachment, Conversation, ChatTurn } from '../chat'
import type { Generate, ImgnSettings, Kind, Model } from '../imgn'
import { api } from './context'
import { mediaDefaults } from './mediaDefaults'
import type { StudioPreferences } from '../shared'
import { mediaIntent } from './imgnIntent'
import { animateReference } from '../mediaPlan'

// Keep references and explicit model choices with their composer draft, never in localStorage.
export type ImgnChoice =
  | 'fortytwo'
  | {
      kind: Kind
      id: string
      source?: { url: string; video: boolean }
      ignorePrevious?: boolean
      override?: boolean
      restored?: boolean
    }

export function imgnChoice(turn?: ChatTurn, restored = false): ImgnChoice | undefined {
  if (turn?.imgn) return { restored, kind: turn.imgn.kind, id: turn.model.replace(/^imgnai\//, '') }
}

export function imgnHistory(chat?: Conversation): NonNullable<Generate['history']> {
  return (chat?.turns ?? [])
    .filter((t) => t.imgn?.kind === 'text' && t.end && !t.error && t.answer)
    .slice(-20)
    .flatMap((t) => [
      { role: 'user' as const, content: t.prompt },
      { role: 'assistant' as const, content: t.answer },
    ])
}

function compatible(m: Model, reference: boolean, video: boolean) {
  if (video) return !!m.videoReference
  return !m.videoReference && (reference ? !!(m.reference || m.requiresReference) : !m.requiresReference)
}

export function useImgnChat(
  chat: Conversation | undefined,
  prompt: string,
  files: Attachment[],
  initial: ImgnChoice | undefined,
  prefs: StudioPreferences,
  settingsRevision: number | undefined,
  defaultChat: boolean,
  once?: 'local' | 'imgn',
) {
  const [choice, select] = useState(initial)
  const [settings, configure] = useState<ImgnSettings>()
  const [models, catalog] = useState<Model[]>([])
  const [problem, report] = useState('')
  const [loading, load] = useState(true)
  const [revision, reload] = useState(0)
  const retry = () => reload((i) => i + 1)
  useEffect(() => {
    window.addEventListener('imgn-settings', retry)
    return () => window.removeEventListener('imgn-settings', retry)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(true)
    report('')
    void (async () => {
      try {
        const config = await api<ImgnSettings>('imgn/settings', undefined, signal)
        if (signal.aborted) return
        configure(config)
        if (!config.enabled) {
          catalog([])
          return
        }
        const list = await api<Model[]>('imgn/models', undefined, signal)
        if (!signal.aborted) catalog(list)
      } catch (e) {
        if (!signal.aborted) report((e as Error).message)
      } finally {
        if (!signal.aborted) load(false)
      }
    })()
    return () => controller.abort()
  }, [revision, settingsRevision])

  // A completed job releases its hold even when it fails. Read the local meter
  // again without reloading the provider's model catalog.
  const last = chat?.turns.at(-1)
  const settled = last?.imgn && last.end ? last.id : undefined
  useEffect(() => {
    if (!settled) return
    const controller = new AbortController()
    void api<ImgnSettings>('imgn/settings', undefined, controller.signal)
      .then((config) => {
        if (!controller.signal.aborted) configure(config)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [settled, revision, settingsRevision])

  const enabled = !!settings?.enabled
  // A disconnected provider must not turn a draft into a Fortytwo request.
  const selected = choice && choice !== 'fortytwo' ? choice : undefined
  const previous =
    enabled && !selected?.ignorePrevious
      ? chat?.turns.findLast((t) => t.end && !t.error && t.imgn?.kind === 'image' && t.imgn.urls?.[0])?.imgn
          ?.urls?.[0]
      : undefined
  const upload = files[0]?.image
  const image = !!(previous || upload)
  const detected = mediaIntent(prompt, image)
  const source = selected?.source
  const manual = source || (selected && selected.kind !== 'text' && !selected.restored)
  const decision = manual ? {} : mediaDefaults(prompt, prefs, image, once, chat?.turns)
  const intent =
    decision.imgn ??
    (settings?.enabled !== false && (!selected || selected.kind === 'text' || selected.restored)
      ? detected
      : undefined)
  const defaultText = defaultChat && !choice && !decision.local && !decision.ask && !intent
  const checking = !settings && !!(intent || defaultText || (choice && choice !== 'fortytwo'))
  const kind =
    decision.ask || decision.local
      ? undefined
      : (decision.imgn ??
        (source || selected?.override
          ? selected?.kind
          : (intent ?? selected?.kind ?? (defaultText ? 'text' : undefined))))
  const followUp =
    intent === 'video' &&
    (animateReference(prompt) || /\b(?:this|that|last|previous) (?:image|picture|photo)\b/i.test(prompt))
  const reference =
    source?.url ?? upload ?? ((kind ?? decision.ask) === 'video' && followUp ? previous : undefined)
  const candidates = models.filter((m) => m.kind === kind && !m.disabledReason)
  const matching = candidates.filter((m) => compatible(m, !!reference, !!source?.video))
  const explicit = selected && selected.kind === kind && !(decision.imgn && selected.restored)
  const model = explicit
    ? candidates.find((m) => m.id === selected.id)
    : matching.find((m) => m.id === settings?.defaults[m.kind]) ||
      (decision.imgn || defaultText ? undefined : matching[0] || candidates[0])

  function animate(url: string, video: boolean) {
    const usable = models.filter((m) => m.kind === 'video' && !m.disabledReason && compatible(m, true, video))
    const next = usable.find((m) => m.id === settings?.defaults.video) ?? usable[0]
    if (!next) return false
    select({ kind: 'video', id: next.id, source: { url, video } })
    return true
  }
  function removeSource() {
    if (model) select({ kind: model.kind, id: model.id, ignorePrevious: true })
  }
  function choose(m: Model) {
    select({
      kind: m.kind,
      id: m.id,
      override: !!intent && m.kind !== intent,
      source: m.kind === 'video' ? source : undefined,
      ignorePrevious: selected?.ignorePrevious,
    })
  }
  function finish() {
    if (selected?.source) select(undefined)
    else if (selected && !selected.restored) select({ kind: selected.kind, id: selected.id })
  }

  const warning = !enabled
    ? 'Enable imgnAI in Settings before sending.'
    : !settings?.configured
      ? 'Connect imgnAI in Settings before sending.'
      : loading && !model
        ? 'Loading imgnAI models…'
        : !model
          ? problem ||
            (decision.imgn || defaultText
              ? 'Your default imgnAI model is unavailable or incompatible. Choose another model.'
              : 'No available imgnAI model for this request.')
          : files.length > 1 || (files.length && (!upload || source))
            ? 'Choose a single reference image or remove the attachments to continue with imgnAI.'
            : ''
  return {
    settings,
    textChoice:
      selected?.kind === 'text' ? selected.id : defaultChat && !choice ? settings?.defaults.text : undefined,
    manual,
    decision,
    enabled,
    checking,
    loading,
    models,
    problem,
    retry,
    choice,
    select,
    choose,
    finish,
    kind,
    model,
    source,
    reference,
    warning,
    animate,
    removeSource,
    prompt: prompt.trim().replace(/^\/(?:image|video)(?:\s+|$)/i, ''),
  }
}
