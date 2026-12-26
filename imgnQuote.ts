import type { Generate, Model } from './imgn'

type Selection = Pick<
  Generate,
  'kind' | 'model' | 'prompt' | 'history' | 'options' | 'reference' | 'h3References' | 'h3Continuation'
>
type Bound = { credits: number; maxContextTokens?: number }

const positive = (n: number) => Number.isFinite(n) && n > 0
const count = (n: number) => Number.isSafeInteger(n) && n > 0

// The server calls this with its own current catalog immediately before dispatch.
// The browser uses the same calculation for display only. Do not parse price labels.
export function creditBound(model: Model, task: Selection): Bound | undefined {
  if (model.id !== task.model || model.kind !== task.kind || model.disabledReason) return
  if (
    (task.h3References || task.h3Continuation) &&
    (model.id !== 'imgn-h3' || model.kind !== 'video' || task.reference)
  )
    return
  const options = model.options ?? []
  if (Object.keys(task.options ?? {}).some((key) => !options.some((o) => o.key === key))) return
  const selected: Record<string, string> = Object.create(null)
  for (const option of options) {
    const value = task.options?.[option.key] ?? option.default
    if (!value || !option.choices.includes(value)) return
    selected[option.key] = value
  }

  if (model.kind !== 'text') {
    const tier = selected.quality ?? selected.mode ?? ''
    const seconds = model.kind === 'video' ? Number(selected.duration_seconds) : undefined
    const candidates = model.estimates?.filter((e) => e.tier === tier && e.seconds === seconds)
    if (candidates?.length !== 1) return
    const price = candidates[0]
    // The guide exempts continuation from surcharges, but the live H3 catalog
    // describes two billable seconds. Hold the larger amount until settlement.
    const extra = task.h3Continuation ? price.extension : task.reference ? (price.input ?? 0) : 0
    if (extra === undefined) return
    const credits = price.credits + extra
    if (!positive(price.credits) || extra < 0 || !positive(credits)) return
    return { credits }
  }

  const rates = model.maxTextCharge
  if (
    !rates ||
    !count(rates.context) ||
    !count(rates.reply) ||
    !positive(rates.inputRate) ||
    !Number.isFinite(rates.outputRate) ||
    rates.outputRate < 0
  )
    return
  const reply = Number(selected.max_tokens ?? rates.reply)
  if (!count(reply) || reply > rates.reply) return

  // Byte length sizes the working window. The actual bound is max_context_tokens,
  // enforced by Katana for prompt + reply. Include room for chat framing and images.
  const bytes = new TextEncoder().encode(JSON.stringify([task.history ?? [], task.prompt])).length
  const window = Math.ceil((bytes + 1024 + reply + (task.reference ? 8192 : 0)) / 4096) * 4096
  const maxContextTokens = Math.min(rates.context, window)
  // Allow a full window of input plus the reply ceiling at the most expensive published
  // rates. Katana preauthorizes at least 10 credits and settles text in tenths.
  const units = maxContextTokens * rates.inputRate + reply * rates.outputRate
  const credits = Math.max(10, Math.ceil(units / 100000) / 10)
  if (!positive(credits)) return
  return { credits, maxContextTokens }
}

export function estimateCredits(model: Model, task: Selection): number | undefined {
  return creditBound(model, task)?.credits
}
