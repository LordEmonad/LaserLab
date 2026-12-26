export type ControlTarget = { kind: 'web' | 'project' | 'demo' | 'windows' | 'desk'; value: string }
export type ControlAction =
  | { type: 'click'; id: string }
  | { type: 'point'; x: number; y: number } // fractions of browser viewport, 0..1
  | { type: 'type'; id: string; text: string }
  | { type: 'scroll'; delta: number }
  | { type: 'key'; key: string }
  | { type: 'wait' | 'back' }
export type ControlView = {
  title: string
  text: string
  controls: { id: string; label: string; role: string; canType?: boolean }[]
  image?: string
  url?: string
  errors?: string[]
}
export type Controlled = {
  observe(): Promise<ControlView>
  act(action: ControlAction): Promise<void>
  close(): Promise<void>
}
// A driver may report this only before dispatching any input. Its message
// must be fixed, user-facing text, never page content or driver diagnostics.
export class RejectedControlInput extends Error {}

export type ControlProposal = { action?: ControlAction; summary: string; done: boolean; fromGoal?: true }
// Confirmed steps only. Field values, element IDs and screen coordinates are ephemeral.
export type ControlApproval =
  | { type: 'click' | 'type'; label: string; role: string }
  | { type: 'key'; key: string }
  | { type: 'scroll'; delta: number }
  | { type: 'point' | 'wait' | 'back' }
export type ControlSession = {
  id: string
  revision: number
  target: ControlTarget
  view: ControlView
  log: string[]
  proposal?: ControlProposal
  approved?: ControlApproval[]
}

export function requestsBrowserBack(goal: string) {
  if (/\b(?:do not|don['’]t|never|avoid|without)\s+(?:\w+\s+){0,3}back\b/i.test(goal)) return false
  return /(?:^\s*back[.!?]?\s*$|\b(?:go|navigate|return|step|take me|move|jump|browser|press|click|use)\s+back\b|\b(?:previous|prior|last)\s+(?:web\s*)?(?:page|site|screen)\b|\bback\s+(?:one page|in history|to the previous)\b)/i.test(
    goal,
  )
}

// Split only explicit imperative sequences. Preserve the literal text and
// original casing for comparison with an already approved field entry.
export function controlInstructions(goal: string) {
  return goal
    .replace(/^please\s+/i, '')
    .replace(/[.!?]+$/, '')
    .split(
      /(?:\s*[,;]\s*|[.!?]\s+|\s+(?:and|then)\s+)(?:(?:and|then)\s+)*(?=(?:type|enter|put|write|click|choose|tap|press|select|pick|open|finish|stop|report|describe|tell|check|verify)\b)/i,
    )
    .map((part) => {
      const match =
        /^(?:type|enter|put|write)\s+["“']?(.+?)["”']?\s+(?:into|in)\s+(?:the\s+)?(.+?)(?:\s+(?:field|textbox))?$/i.exec(
          part,
        )
      const entry = match ? { text: match[1].trim(), field: controlLabel(match[2]) } : undefined
      return { part, entry }
    })
}
export function controlLabel(value: string) {
  return value
    .trim()
    .replace(/^["“']|["”']$/g, '')
    .toLowerCase()
}
