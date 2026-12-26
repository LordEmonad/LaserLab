import {
  animateReference,
  creativeHint,
  directBrief,
  mediaTarget,
  privateBrief,
  textOnly,
} from '../mediaPlan'
import { musicRoute } from '../musicBrief'
import type { ChatTurn } from '../chat'
import type { StudioPreferences } from '../shared'
import type { LocalRoute } from '../localHandoff'
import { localImagePlan } from '../localImages'
import { mediaIntent } from './imgnIntent'

export type ProviderDecision = {
  local?: LocalRoute
  ask?: 'image' | 'video'
  imgn?: 'image' | 'video'
  needsReference?: boolean
}
const online = /\b(?:imgnai|imgn)\b/i
const leading = /^(?:please\s+)?(?:use|using|via|with|on)\s+imgn(?:ai)?(?:\s+(?:to|and))?[\s,:-]+/i
const command = /^\s*\/(?:local|video|image|music|song)\b/i

// Explicit local handoffs and manual picker choices are handled by the composer first.
// This function only decides which review to display. It never queues work.
export function mediaDefaults(
  raw: string,
  prefs: StudioPreferences,
  hasImage = false,
  once?: 'local' | 'imgn',
  turns?: readonly ChatTurn[],
): ProviderDecision {
  const text = raw
    .trim()
    .replace(leading, '')
    .replace(/^imgn(?:ai)?[,:-]?\s+/i, '')
  if (!command.test(text) && textOnly(text)) return {}
  const cloud = online.test(raw) && !privateBrief(raw)
  const detected = mediaIntent(text, hasImage)
  if (!detected) {
    const song = musicRoute(raw, turns, prefs.music)
    if (song) return { local: song }
    if (!cloud && prefs.image === 'local') {
      const plan = localImagePlan(text, true)
      if (plan && !/\b(?:prompts?|ideas?)\b/i.test(text)) return { local: { kind: 'image', ...plan } }
    }
  }
  const kind = detected ?? creativeHint(text, turns)
  if (!kind) return {}
  if (kind === 'music') return prefs.music && !cloud ? { local: { kind } } : {}
  const route = privateBrief(raw) ? 'local' : cloud ? 'imgn' : (once ?? prefs[kind])
  if (route === 'local')
    return {
      local: { kind, brief: text.replace(/^\/(?:image|video)\s*/i, '') },
      needsReference:
        kind === 'video' &&
        (animateReference(text) ||
          (hasImage && /\b(?:this|that|last|previous) (?:image|photo|picture)\b/i.test(text))),
    }
  if (route === 'ask') return { ask: kind }
  if (route === 'imgn') return { imgn: kind }
  return {}
}

// Keep planner and renderer selection independent. Existing direct draft,
// private and slash paths deliberately bypass online brief writing.
export function chatMedia(
  raw: string,
  prefs: StudioPreferences,
  options: {
    turns?: readonly ChatTurn[]
    local?: LocalRoute
    decision: ProviderDecision
    manual: boolean
    online: boolean
    plannerReady: boolean
    codexImages?: boolean
    once?: 'local' | 'imgn'
    keepPrivate?: boolean
    detected?: 'image' | 'video'
  },
) {
  const { turns, manual, decision, once } = options
  const explicit = options.local ?? decision.local
  // The legacy local detector can spot a medium inside a quote, routine or code
  // request. Keep direct scripts and deliberate local drafts, not incidental hits.
  if (
    !manual &&
    !command.test(raw) &&
    !explicit?.draft &&
    !explicit?.batch &&
    !explicit?.source &&
    textOnly(raw)
  )
    return {}
  const hint = manual ? undefined : creativeHint(raw, turns)
  const kind =
    explicit?.kind ?? decision.ask ?? decision.imgn ?? hint ?? (!manual ? options.detected : undefined)
  const local =
    !!explicit || privateBrief(raw) || /\b(?:locally|on (?:this|my) (?:pc|computer|gpu))\b/i.test(raw)
  if (!kind || (kind === 'music' && !prefs.music && !local)) return {}
  const destination = local || kind === 'music' ? 'local' : online.test(raw) ? 'imgn' : (once ?? prefs[kind])
  const via = destination === 'auto' ? (options.online ? 'imgn' : undefined) : destination
  const ask = !manual && destination === 'ask' && kind !== 'music' ? kind : undefined
  const shouldPlan =
    !manual &&
    !directBrief(raw) &&
    !textOnly(raw) &&
    !explicit?.draft &&
    !explicit?.problem &&
    (!explicit?.source ||
      explicit.source === 'missing' ||
      (kind === 'music' && explicit.source === 'script')) &&
    !options.keepPrivate &&
    options.plannerReady
  if (shouldPlan && options.codexImages && !once && !options.local && !explicit?.batch && kind === 'image')
    return { kind, target: mediaTarget('image', 'codex', raw, prefs) }
  const target = shouldPlan && via ? mediaTarget(kind, via, raw, prefs, explicit?.batch?.length) : undefined
  const route: LocalRoute | undefined = target
    ? undefined
    : via === 'local' && kind === 'video' && !manual && !command.test(raw) && animateReference(raw)
      ? {
          kind,
          problem:
            'Local H3 cannot use an image as the first frame. Choose imgnAI or describe a text-only scene.',
        }
      : (explicit ?? (via === 'local' ? { kind } : undefined))
  return { kind, ask, target, route }
}
