import { h3PromptIssue, h3ReferenceIssue } from '../imgn'
import type { Generate, KatanaAuth, Kind, Model, Output } from '../imgn'
import { creditBound } from '../imgnQuote'
export { estimateCredits } from '../imgnQuote'

export class KatanaError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly mayBeBilled = false,
  ) {
    super(message)
    this.name = 'KatanaError'
  }
}

type Row = Record<string, unknown>
const row = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {})
const rows = (v: unknown) => (Array.isArray(v) ? v.map(row) : [])
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const strings = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : [])
const amount = (v: unknown) => {
  const n = typeof v === 'number' || str(v) ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

const ambiguous =
  'Katana may have accepted this generation. Check your imgnAI history before submitting again.'
async function request(path: string, auth?: KatanaAuth, body?: Row): Promise<Row> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (auth) {
    if (
      ![auth.key, auth.secret].every((s) => typeof s === 'string' && /^[\x21-\x39\x3b-\x7e]{1,1024}$/.test(s))
    )
      throw new KatanaError('Enter both imgnAI credentials.')
    headers.Authorization = 'Bearer ' + auth.key + ':' + auth.secret
  }
  if (body) headers['Content-Type'] = 'application/json'
  try {
    const res = await fetch('https://kat.imgnai.com/v1/' + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(body ? 45000 : 20000),
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      const messages: Record<number, string> = {
        400: 'Katana declined the request. Check your prompt, model options and reference.',
        401: 'Katana rejected the saved credentials.',
        402: 'Check your imgnAI credit balance before generating.',
        403: 'This imgnAI account cannot access that model or request.',
        404: 'Katana could not find the requested model or job.',
        413: 'Katana could not accept this upload size.',
        422: 'Katana could not validate the input for this model.',
        429: 'Katana is rate limiting requests. Wait before trying again.',
      }
      throw new KatanaError(
        messages[res.status] ?? (body ? ambiguous : 'Katana is unavailable.'),
        messages[res.status] ? res.status : 502,
        !!body && ![400, 401, 402, 403, 413, 422].includes(res.status),
      )
    }
    const chunks: Uint8Array[] = []
    let length = 0
    if (!res.body) throw new Error()
    const reader = res.body.getReader()
    while (true) {
      const { done, value: chunk } = await reader.read()
      if (done) break
      length += chunk.byteLength
      if (length > 20 * 1024 * 1024) {
        await reader.cancel()
        throw new Error()
      }
      chunks.push(chunk)
    }
    const data = row(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    if (!Object.keys(data).length) throw new Error()
    return data
  } catch (error) {
    if (error instanceof KatanaError) throw error
    throw new KatanaError(body ? ambiguous : 'Could not read Katana. Check your connection.', 502, !!body)
  }
}

// Each picker choice translates to a fixed set of provider fields. Never spread caller values upstream.
type Fields = Record<string, string | boolean | number>
type Entry = { model: Model; choices: Map<string, Map<string, Fields>>; firstFrame: boolean }

function textRates(raw: Row, pricing: Row): Model['maxTextCharge'] {
  const context = amount(raw.context_length)
  const reply = amount(raw.max_output_tokens)
  if (!context || !reply || (pricing.pricing_tiers !== undefined && !Array.isArray(pricing.pricing_tiers)))
    return
  if ((amount(pricing.minimum_credits_per_call) ?? 0.1) > 10) return
  let inputRate = 0,
    outputRate = 0
  // Long-context price tiers may use either total or prompt tokens. The maximum
  // rate from each column covers either basis, including higher cache write rates.
  for (const tier of [pricing, ...rows(pricing.pricing_tiers)]) {
    const input = amount(tier.prompt_credits_per_million_tokens)
    const output = amount(tier.completion_credits_per_million_tokens)
    if (input === undefined || output === undefined) return
    inputRate = Math.max(inputRate, input)
    outputRate = Math.max(outputRate, output)
    for (const key of ['cache_read', 'cache_write']) {
      const rate = amount(tier[key + '_credits_per_million_tokens'])
      if (rate === undefined && tier[key + '_usd_per_million_tokens'] !== undefined) return
      inputRate = Math.max(inputRate, rate ?? 0)
    }
  }
  return { context, reply, inputRate, outputRate }
}

function discover(kind: Kind, raw: Row): Entry | undefined {
  const id = str(raw.public_model_name) || str(raw.model_key)
  if (!id || id.length > 180) return
  const model: Model = {
    id,
    name: str(raw.display_name) || id,
    kind,
    description: str(raw.description).slice(0, 500),
    premium: raw.premium_only === true,
    options: [],
  }
  const choices: Entry['choices'] = new Map()
  const add = (key: string, label: string, values: Map<string, Fields>, preferred?: string) => {
    if (!values.size) return
    const names = [...values.keys()]
    model.options!.push({
      key,
      label,
      choices: names,
      default: preferred && values.has(preferred) ? preferred : names[0],
    })
    choices.set(key, values)
  }
  const simple = (key: string, label: string, names: string[], preferred?: string) =>
    add(key, label, new Map(names.map((name) => [name, { [key]: name }])), preferred)
  const h3 = kind === 'video' && id === 'imgn-h3'
  const defaults = row(raw.generation_defaults)
  const modes = Object.entries(row(raw.modes)).map(([key, v]) => [key, row(v)] as const)
  if (kind === 'text') {
    model.reference =
      raw.supports_vision === true &&
      (!raw.supported_input_types || strings(raw.supported_input_types).includes('image'))
    const pricing = row(raw.pricing)
    model.maxTextCharge = textRates(raw, pricing)
    const input = amount(pricing.prompt_usd_per_million_tokens)
    const output = amount(pricing.completion_usd_per_million_tokens)
    if (input !== undefined && output !== undefined)
      model.price = '$' + input + ' in / $' + output + ' out per 1M tokens'
    const params = strings(raw.supported_parameters)
    const cap = params.includes('max_completion_tokens')
      ? 'max_completion_tokens'
      : params.includes('max_tokens')
        ? 'max_tokens'
        : ''
    if (cap && raw.max_tokens_semantics !== 'total') {
      const max = Math.min(amount(raw.max_output_tokens) || 8192, 32768)
      const sizes = [...new Set([1024, 4096, 8192, 16384, 32768, max].filter((n) => n <= max))].sort(
        (a, b) => a - b,
      )
      add(
        'max_tokens',
        'Reply tokens',
        new Map(sizes.map((n) => [String(n), { [cap]: n }])),
        String(Math.min(max, 4096)),
      )
    }
    if (params.includes('reasoning_effort'))
      simple(
        'reasoning_effort',
        'Reasoning',
        strings(raw.reasoning_levels),
        str(row(raw.defaults).reasoning_effort),
      )
  } else {
    model.requiresReference = raw.requires_image_input === true || raw.requires_input_image === true
    model.reference =
      model.requiresReference ||
      raw.supports_reference_images === true ||
      raw.supports_first_frame === true ||
      raw.is_edit_model === true
    const aspects = strings(raw.supported_aspect_ratios ?? raw.supported_aspects)
    simple('aspect_ratio', 'Aspect ratio', aspects, kind === 'image' ? '1:1' : h3 ? '9:16' : '16:9')
    if (!aspects.length) model.disabledReason = 'Katana did not publish supported aspect ratios.'
    if (kind === 'image') {
      const base = amount(raw.cost_credits)
      const surcharge = amount(raw.cost_per_input_image)
      if (base !== undefined)
        model.price =
          base +
          ' credits' +
          (modes.length ? ' default' : '') +
          (surcharge ? ' + ' + surcharge + ' per input' : '')
      const tiers = new Map<string, Fields>()
      let preferred: string | undefined
      for (const [key, mode] of modes) {
        for (const [quality, leaf] of Object.entries(mode)) {
          const cost = amount(row(leaf).cost_credits)
          if (cost === undefined) continue
          const label =
            (modes.length > 1 ? (str(mode.mode_name) || key) + ' · ' : '') + quality + ' · ' + cost + ' cr'
          ;(model.estimates ??= []).push({ tier: label, credits: cost, input: surcharge })
          tiers.set(label, { ...(modes.length > 1 ? { mode: key } : {}), quality })
          if (
            row(leaf).is_default === true ||
            (defaults.quality === quality && (!defaults.mode || defaults.mode === key))
          )
            preferred = label
        }
      }
      if (!modes.length && (raw.supports_fast || raw.supports_uhd)) {
        tiers.set('Standard', {})
        if (raw.supports_fast) tiers.set('Fast', { is_fast: true })
        if (raw.supports_uhd) tiers.set('Enhanced', { is_uhd: true })
      }
      add('quality', 'Quality', tiers, preferred)
      if (!modes.length && base !== undefined) {
        const outputs = amount(raw.max_output_images)
        const each = amount(raw.cost_per_output_image)
        if (raw.prompt_style === 'layersplit' || each) {
          if (outputs && each !== undefined) {
            const reserve = base + outputs * each
            model.price = 'Up to ' + reserve + ' credits reserved'
            model.estimates = [{ tier: '', credits: reserve, input: surcharge }]
          }
        } else {
          // Fast is cheaper but has no published multiplier. Hold the standard rate.
          model.estimates = (tiers.size ? [...tiers.keys()] : ['']).map((tier) => ({
            tier,
            credits: base * (tiers.get(tier)?.is_uhd ? 2 : 1),
            input: surcharge,
          }))
        }
      }
    } else {
      if (strings(raw.custom_rules).includes('video_required')) {
        model.reference = true
        model.requiresReference = true
        model.videoReference = true
      }
      const min = amount(raw.minimum_time_s) ?? 0,
        max = amount(raw.maximum_time_s) ?? 0
      const slider = min > 0 && min <= max && max <= 600 && Number.isInteger(min) && Number.isInteger(max)
      const tiers = new Map<string, Fields>()
      const costs: number[] = []
      let durations: number[] | undefined, preferred: string | undefined
      for (const [key, mode] of modes.length ? modes : [['', raw] as const]) {
        const table = row(mode.video_lengths_and_costs ?? raw.video_lengths_and_costs)
        const rates = slider
          ? Array.from({ length: max - min + 1 }, (_, i) => min + i)
          : Object.keys(table)
              .map(Number)
              .filter((n) => Number.isInteger(n) && n > 0)
              .sort((a, b) => a - b)
        durations = durations ? durations.filter((n) => rates.includes(n)) : rates
        const perSecond = amount(mode.credit_cost_per_second ?? raw.credit_cost_per_second)
        const cost = slider && perSecond ? perSecond * min : amount(row(table[rates[0]]).cost_credits)
        if (cost !== undefined) costs.push(cost)
        const label =
          [str(mode.group_name), str(mode.mode_name) || key].filter(Boolean).join(' ') +
          (cost !== undefined ? ' · ' + cost + ' cr/' + rates[0] + 's' : '')
        for (const seconds of rates) {
          const credits = slider && perSecond ? perSecond * seconds : amount(row(table[seconds]).cost_credits)
          // A future video-required model with per-second input surcharges needs
          // a source-duration bound before we can quote it. No client-supplied duration is trusted.
          const refRate = amount(mode.cost_per_ref_vid_s ?? raw.cost_per_ref_vid_s)
          const canExtend =
            h3 &&
            key.startsWith('enhanced/') &&
            strings(mode.extra_custom_rules).includes('can_extend_video') &&
            refRate !== undefined
          if (credits !== undefined && (!model.videoReference || refRate === 0))
            (model.estimates ??= []).push({
              tier: key ? label : '',
              seconds,
              credits,
              ...(canExtend && { extension: refRate! * 2 }),
            })
        }
        if (!key) continue
        tiers.set(label, { mode: key })
        if (h3 ? key === 'enhanced/768p' : mode.is_default === true || defaults.mode === key)
          preferred = label
      }
      if (costs.length) model.price = (model.videoReference ? '' : 'From ') + Math.min(...costs) + ' credits'
      add('mode', 'Resolution', tiers, preferred)
      if (!durations?.length) model.disabledReason = 'Katana did not publish available durations.'
      else
        add(
          'duration_seconds',
          model.videoReference ? 'Maximum seconds' : 'Seconds',
          new Map(durations.map((n) => [String(n), { duration_seconds: n }])),
          h3 ? '15' : undefined,
        )
    }
  }
  return { model, choices, firstFrame: raw.supports_first_frame === true }
}

let cached: { entries: Entry[]; expires: number } | undefined
let loading: Promise<Entry[]> | undefined
async function loadCatalog() {
  const raw = await request('models')
  const entries: Entry[] = []
  for (const [key, kind] of [
    ['images', 'image'],
    ['videos', 'video'],
    ['text', 'text'],
  ] as const) {
    for (const item of rows(raw[key])) {
      const entry = discover(kind, item)
      if (entry) entries.push(entry)
    }
  }
  if (!entries.length) throw new KatanaError('Katana returned no usable models.', 502)
  cached = { entries, expires: Date.now() + 5 * 60_000 }
  return entries
}
async function entries() {
  if (cached && cached.expires > Date.now()) return cached.entries
  loading ??= loadCatalog().finally(() => {
    loading = undefined
  })
  return loading
}
export async function catalog(): Promise<Model[]> {
  return (await entries()).map((entry) => entry.model)
}

function media(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 8192 || !/^https:\/\//i.test(value) || /[\s\\]/.test(value))
    return false
  try {
    const url = new URL(value)
    return (
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname === 'imgnai.com' || url.hostname.endsWith('.imgnai.com'))
    )
  } catch {
    return false
  }
}
function validImage(source: string) {
  if (media(source)) return true
  if (source.length > 11200000) return false
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(source)
  if (!match) return false
  const data = Buffer.from(match[2], 'base64')
  if (data.length > 8 * 1024 * 1024 || data.length < 16 || data.toString('base64') !== match[2]) return false
  if (match[1] === 'png')
    return (
      data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && data.toString('ascii', 12, 16) === 'IHDR'
    )
  if (match[1] === 'jpeg')
    return data[0] === 255 && data[1] === 216 && data[2] === 255 && data.at(-2) === 255 && data.at(-1) === 217
  return data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
}

export async function balance(auth: KatanaAuth) {
  const raw = await request('me/balance', auth)
  const credits = str(raw.credits)
  if (!/^\d{1,18}(?:\.\d{1,18})?$/.test(credits))
    throw new KatanaError('Katana did not return a valid balance.', 502)
  return credits
}

const validId = (v: string) => /^[a-zA-Z0-9_-]{1,200}$/.test(v)
function result(raw: Row, knownId?: string): Output {
  const id = str(raw.request_id)
  if (knownId && id && id !== knownId) throw new KatanaError('Katana returned a different request ID.', 502)
  const requestId = knownId || (validId(id) ? id : undefined)
  const items = rows(raw.responses)
  const assets = items.flatMap((item) => rows(item.output_assets))
  const urls = assets
    .map((a) => [a.original_data_url, a.url].find(media))
    .filter((v): v is string => typeof v === 'string')
  const chat = row(rows(raw.choices)[0]?.message).content
  const content =
    typeof chat === 'string'
      ? chat
      : assets.map((a) => (typeof a.content === 'string' ? a.content : '')).join('')
  const usage = row(raw.usage ?? row(assets[0]?.metadata).usage)
  // This adapter sends exactly one item per request. The envelope and item
  // can repeat the same settlement. Never release a hold from credits_reserved.
  const charged = [row(usage.imgnai), row(raw.metadata), row(items[0]?.metadata)]
    .flatMap((m) => [amount(m.credits_charged), amount(m.credits_spent)])
    .filter((n): n is number => n !== undefined)
  const rejected =
    raw.status === 'rejected' || (items.length > 0 && items.every((item) => item.status === 'rejected'))
  const credits = charged.length ? Math.max(...charged) : rejected ? 0 : undefined
  const base = { ...(requestId ? { requestId } : {}), ...(credits !== undefined ? { credits } : {}) }
  const failed = (v: Row) =>
    ['failed', 'rejected', 'cancelled', 'canceled', 'expired'].includes(str(v.status)) || !!v.error
  if (failed(raw) || (items.length && items.every(failed))) {
    const timeout = items.some((item) => row(item.error).code === 'generation_timed_out')
    return {
      ...base,
      status: 'failed',
      error: timeout
        ? 'Katana timed out while processing the request.'
        : 'Katana declined or could not finish this generation. Check the model and inputs.',
    }
  }
  if (urls.length || content.trim())
    return {
      ...base,
      status: 'complete',
      ...(urls.length ? { urls } : {}),
      ...(content.trim() ? { text: content } : {}),
    }
  if (['completed', 'partial_failure', 'complete', 'succeeded'].includes(str(raw.status)) || raw.choices)
    return {
      ...base,
      status: 'failed',
      error: 'Katana returned no usable output. Check your imgnAI history before resubmitting.',
    }
  if (!requestId) throw new KatanaError(ambiguous, 502, true)
  const delay = amount(raw.poll_after_seconds)
  return { status: 'pending', requestId, pollAfterSeconds: delay && delay <= 86400 ? Math.ceil(delay) : 3 }
}

export function validateH3(model: Model, task: Generate) {
  const { h3References: refs, h3Continuation: continuation, reference } = task
  if (model.kind !== 'video' || model.id !== 'imgn-h3') {
    if (refs !== undefined || continuation !== undefined)
      throw new KatanaError('Use IMGN H3 for named images or clip continuation.')
    return
  }
  if (reference !== undefined && (refs !== undefined || continuation !== undefined))
    throw new KatanaError('Use a first frame on its own, or switch to ordered H3 references.')
  if (reference !== undefined && (!model.reference || !validImage(reference)))
    throw new KatanaError('Choose a supported first frame.')
  if (refs !== undefined && (!model.reference || !Array.isArray(refs) || !refs.length || refs.length > 8))
    throw new KatanaError('Select one to eight ordered reference images.')
  const issue = h3PromptIssue(task.prompt, refs?.length ?? 0)
  if (issue) throw new KatanaError(issue)
  let bytes = 0
  for (const { name, role, source } of refs ?? []) {
    const problem = h3ReferenceIssue(name, role)
    if (problem) throw new KatanaError(problem)
    if (!validImage(source)) throw new KatanaError('Use a PNG, JPEG or WebP for each named reference.')
    if (source.startsWith('data:'))
      bytes += Buffer.byteLength(source.slice(source.indexOf(',') + 1), 'base64')
  }
  if (bytes > 8 * 1024 * 1024) throw new KatanaError('Keep H3 image uploads under 8 MiB combined.')
  if (continuation !== undefined) {
    if (!media(continuation) || /\.(?:png|jpe?g|webp|gif|avif)$/i.test(new URL(continuation).pathname))
      throw new KatanaError('Choose a video generated by your imgnAI account.')
    if (!creditBound(model, task))
      throw new KatanaError('Select an enhanced H3 mode with a known continuation price.')
  }
  if (
    /@audio\d+/i.test(task.prompt) ||
    [...task.prompt.matchAll(/@video[\w]*/gi)].some((m) => !continuation || m[0] !== '@Video1')
  )
    throw new KatanaError('Only the continuation clip can be referenced as @Video1.')
}

export async function generate(
  auth: KatanaAuth,
  task: Generate,
  active?: () => boolean,
  maxCredits?: number,
): Promise<Output> {
  if (task.paid !== true || !str(task.prompt) || task.prompt.length > 32000)
    throw new KatanaError('Confirm billing and enter a prompt up to 32,000 characters.')
  const entry = (await entries()).find(({ model }) => model.kind === task.kind && model.id === task.model)
  if (active && !active()) throw new KatanaError('This Katana session ended before submission.', 409)
  if (!entry) throw new KatanaError('Refresh the catalog and choose an available Katana model.')
  const { model, choices } = entry
  if (model.disabledReason) throw new KatanaError(model.disabledReason)
  validateH3(model, task)
  const ref = task.reference
  if (
    model.videoReference &&
    (!ref || !media(ref) || /\.(?:png|jpg|jpeg|webp|gif)$/i.test(new URL(ref).pathname))
  )
    throw new KatanaError('Use an HTTPS video link hosted by imgnAI for this model.')
  if (model.requiresReference && !ref) throw new KatanaError('Attach a reference image for this model.')
  if (ref && !model.videoReference && (!model.reference || !validImage(ref)))
    throw new KatanaError('Choose a supported model and a PNG, JPEG or WebP image up to 8 MiB.')
  const fields: Fields = {}
  if (Object.keys(task.options ?? {}).some((k) => !choices.has(k)))
    throw new KatanaError('Unknown model option. Refresh the model list.')
  for (const option of model.options ?? []) {
    const value = task.options?.[option.key] ?? option.default
    const chosen = value && choices.get(option.key)?.get(value)
    if (!chosen) throw new KatanaError('This option is unavailable. Refresh the model list.')
    Object.assign(fields, chosen)
  }
  if (maxCredits !== undefined) {
    const bound = creditBound(model, task)
    if (!bound || !Number.isFinite(maxCredits) || bound.credits > maxCredits)
      throw new KatanaError(
        'The current price cannot be covered by this credit limit. Refresh the model and review your budget.',
        409,
      )
    if (bound.maxContextTokens !== undefined) fields.max_context_tokens = bound.maxContextTokens
  }
  // All models support durable submissions. Never replay a paid POST after a disconnect.
  if (task.kind === 'text') {
    const history = task.history ?? []
    if (
      history.length > 40 ||
      history.some((m) => !['user', 'assistant'].includes(m.role) || !str(m.content)) ||
      history.reduce((n, m) => n + m.content.length, 0) > 128000
    )
      throw new KatanaError('Shorten the text conversation before continuing.')
    const messages: Row[] = history.map(({ role, content }) => ({ role, content }))
    messages.push({
      role: 'user',
      content: ref
        ? [
            { type: 'text', text: task.prompt },
            { type: 'image_url', image_url: { url: ref } },
          ]
        : task.prompt,
    })
    return result(
      await request('chat/completions?wait=false', auth, {
        model: model.id,
        messages,
        stream: false,
        ...fields,
      }),
    )
  }
  const item: Row = { type: task.kind, model: model.id, prompt: task.prompt, ...fields }
  if (task.kind === 'image') {
    item.output_format = 'png'
    if (ref) item.image_urls = [ref]
  } else if (task.h3References || task.h3Continuation) {
    if (task.h3Continuation) item.use_video_extension_mode = true
    item.video_image_data = {
      ...(task.h3References && { reference_image_urls: task.h3References.map((r) => r.source) }),
      ...(task.h3Continuation && { video_list: [task.h3Continuation] }),
    }
  } else if (model.videoReference) item.video_image_data = { video_list: [ref] }
  else if (ref)
    item.video_image_data = entry.firstFrame
      ? { first_frame_image_url: ref }
      : { reference_image_urls: [ref] }
  return result(await request('generation-requests?wait=false', auth, { requests: [item] }))
}

export async function poll(auth: KatanaAuth, requestId: string): Promise<Output> {
  if (typeof requestId !== 'string' || !validId(requestId))
    throw new KatanaError('Invalid Katana request ID.')
  return result(await request('generation-requests/' + requestId, auth), requestId)
}
