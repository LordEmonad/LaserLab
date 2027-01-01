import { createHash, createHmac } from 'node:crypto'
import type { Conversation } from '../chat'
import express from 'express'
import { z } from 'zod'
import {
  initialModels,
  type Generate,
  type ImgnJob,
  type H3Recipe,
  type Model,
  type ImgnSettings,
  type KatanaAuth,
  type Output,
} from '../imgn'
import { isLocalChat } from '../chatRouting'
import { hasProviderSecret, registerProviderSecrets } from './providerPrivacy'
import { isLocalOnly } from './providers'
import { ImgnKeys, keyField, secretField } from './imgnKeys'
import * as katana from './katana'
import { sensitiveText } from './repoSource'
import { targetSchema } from './mediaDirector'
import { ImgnProblem as Problem, prepareChat, trackChat, recordChat } from './imgnChat'
import { db, data, readChat, writeChat, studioConfig, saveStudioConfig, stream } from './store'
import { CHAT_MODELS } from './model'
import { maxWebSearches } from '../shared'
import { estimateCredits } from '../imgnQuote'
import { media, mountGallery, type OpenGallerySource } from './imgnGallery'
export { isImgnActive, refreshImgnChat } from './imgnChat'

const limit = z
  .number()
  .min(0)
  .max(1_000_000_000)
  .refine((n) => Number(n.toFixed(6)) === n)
  .nullable()

// Round fractional provider costs up to a millionth of a credit. Avoid
// accumulating floating point error in spent + outstanding reservations.
const scale = 1_000_000
function units(n: number) {
  const exact = n * scale
  if (n < 0 || !Number.isSafeInteger(Math.ceil(exact))) throw new Problem('Credit value out of range.')
  return Number(n.toFixed(6)) === n ? Math.round(exact) : Math.ceil(exact)
}
function ledger() {
  const sums = db.prepare('SELECT total(spent) AS spent, total(held) AS reserved FROM imgn_costs').get()!
  return { spent: Number(sums.spent) / scale, reserved: Number(sums.reserved) / scale }
}
function account(auth: KatanaAuth) {
  return createHmac('sha256', auth.secret)
    .update('LaserLab imgnAI job owner\0' + auth.key)
    .digest('hex')
}
function reserve(
  id: string,
  quote: number | undefined,
  cap: number | null,
  chat: Conversation | undefined,
  auth: KatanaAuth,
  video: boolean,
  recipe?: H3Recipe,
) {
  db.exec('BEGIN IMMEDIATE')
  try {
    if (!db.prepare('INSERT OR IGNORE INTO imgn_submissions VALUES(?)').run(id).changes)
      throw new Problem('Already submitted. Check the provider history before starting a new job.', 409)
    const held = units(quote ?? 0)
    if (cap !== null) {
      if (quote === undefined)
        throw new Problem(
          'No safe credit estimate for this model and options. Choose a priced configuration.',
        )
      const { spent, reserved } = ledger()
      if (units(spent) + units(reserved) + held > units(cap) || cap === 0)
        throw new Problem('This request exceeds your remaining imgnAI credit limit.', 409)
    }
    db.prepare('INSERT INTO imgn_costs(id,held,chatId,owner) VALUES(?,?,?,?)').run(
      id,
      held,
      chat?.id ?? null,
      chat ? account(auth) : null,
    )
    if (video)
      db.prepare('INSERT INTO imgn_videos(id,owner,recipe) VALUES(?,?,?)').run(
        id,
        account(auth),
        recipe ? JSON.stringify(recipe) : null,
      )
    if (chat) writeChat(chat)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
function settle(id: string, credits?: number) {
  // A missing charge is ambiguous. Keep any hold and never send another POST.
  const amount = credits !== undefined && Number.isFinite(credits) && credits >= 0 ? units(credits) : null
  db.prepare(
    'UPDATE imgn_costs SET spent=?,held=CASE WHEN ? IS NULL THEN held ELSE 0 END,chatId=NULL,owner=NULL WHERE id=? AND spent IS NULL',
  ).run(amount, amount, id)
}

const model = z.string().trim().min(1).max(256)
const defaults = z.strictObject({ image: model, video: model, text: model })
const providerChoice = z.enum(['auto', 'local', 'imgn', 'ask'])
const studioInput = z.strictObject({
  revision: z.number().int().nonnegative(),
  values: z.strictObject({
    image: providerChoice,
    video: providerChoice,
    chat: z.union([z.literal('last'), z.literal('imgn'), z.enum(CHAT_MODELS)]),
    effort: z.enum(['none', 'low', 'medium', 'high', 'xhigh']),
    webDefault: z.boolean().optional(),
    webLimit: z.number().int().min(1).max(maxWebSearches).optional(),
    seconds: z.union([z.literal(5), z.literal(10)]),
    music: z.boolean(),
    consistency: z.boolean(),
    montage: z.boolean(),
  }),
  models: defaults.partial().optional(),
})
const configure = z.strictObject({
  revision: z.number().int().nonnegative().optional(),
  creditLimit: limit.optional(),
  enabled: z.boolean(),
  key: keyField.optional(),
  secret: secretField.optional(),
  forget: z.boolean().optional(),
  remember: z.boolean().optional(),
  defaults: defaults.optional(),
})
const id = z.uuid().transform((s) => s.toLowerCase())
const generate = z.strictObject({
  revision: z.number().int().nonnegative().optional(),
  chat: z
    .strictObject({
      id: id.optional(),
      parent: id.optional(),
      direction: z
        .strictObject({
          request: z.string().trim().min(1).max(32000),
          target: targetSchema.refine((t) => t.via !== 'codex'),
        })
        .optional(),
    })
    .optional(),
  id,
  paid: z.literal(true),
  autoCredits: z.number().positive().max(10000).optional(),
  kind: z.enum(['image', 'video', 'text']),
  model,
  prompt: z.string().trim().min(1).max(32000),
  history: z
    .array(z.strictObject({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(128000) }))
    .max(40)
    .optional(),
  reference: z.string().max(11200000).optional(),
  h3References: z
    .array(
      z.strictObject({
        source: z.string().min(1).max(11200000),
        name: z.string().trim().min(1).max(100),
        role: z.string().trim().min(1).max(160),
      }),
    )
    .min(1)
    .max(8)
    .optional(),
  h3Continuation: z.string().min(1).max(8192).optional(),
  options: z.record(z.string().min(1).max(100), z.string().max(1024)).optional(),
})

function exposed(text: string, auth?: KatanaAuth) {
  if (hasProviderSecret(text)) return true
  if (!auth) return false
  // Check the original submission credentials too, even after account rotation.
  const values = [auth.key, auth.secret, Buffer.from(auth.key + ':' + auth.secret).toString('base64')]
  return values.some(
    (v) =>
      v &&
      (text.includes(v) ||
        text.includes(encodeURIComponent(v)) ||
        text.includes(JSON.stringify(v).slice(1, -1))),
  )
}

function requireHostedChat() {
  if (isLocalOnly()) throw new Problem('Local-only mode is on. Choose a local chat model.', 403)
}

function sourceHash(source: string) {
  if (source.startsWith('data:'))
    return createHash('sha256')
      .update(Buffer.from(source.slice(source.indexOf(',') + 1), 'base64'))
      .digest('hex')
  const u = new URL(source)
  return createHash('sha256')
    .update(u.origin + u.pathname)
    .digest('hex')
}
function h3Recipe(model: Model, task: Generate): H3Recipe {
  const options: Record<string, string> = {}
  for (const field of model.options ?? []) {
    const value = task.options?.[field.key] ?? field.default
    if (
      !['duration_seconds', 'aspect_ratio', 'mode'].includes(field.key) ||
      !value ||
      !field.choices.includes(value) ||
      sensitiveText(value) ||
      /data:|:\/\//i.test(value)
    )
      throw new Problem('Review the published H3 options before continuing.')
    options[field.key] = value
  }
  if (Object.keys(task.options ?? {}).some((k) => !Object.hasOwn(options, k)))
    throw new Problem('Unknown H3 option.')
  return {
    options,
    references: (task.h3References ?? []).map((entry, i) => ({
      slot: '@Image' + (i + 1),
      name: entry.name,
      role: entry.role,
      hash: sourceHash(entry.source),
    })),
    ...(task.reference && { firstFrame: sourceHash(task.reference) }),
    ...(task.h3Continuation && { continuation: sourceHash(task.h3Continuation) }),
  }
}
function storedRecipe(id: string): H3Recipe | undefined {
  const data = db.prepare('SELECT recipe FROM imgn_videos WHERE id=?').get(id)
  return data?.recipe ? JSON.parse(String(data.recipe)) : undefined
}

function clean(value: Output, auth: KatanaAuth): Output {
  if (exposed(JSON.stringify(value), auth))
    return { status: 'failed', error: 'The provider returned private information. The response was hidden.' }
  const { status, requestId, text, urls, credits, pollAfterSeconds, error } = value
  const usage = {
    ...(requestId && { requestId }),
    ...(typeof credits === 'number' && Number.isFinite(credits) && credits >= 0 && { credits }),
  }
  if (status === 'pending' && requestId)
    return { status, requestId, ...usage, pollAfterSeconds: Math.max(3, Math.ceil(pollAfterSeconds || 3)) }
  if (status === 'failed')
    return { status, ...usage, error: error || 'The provider could not complete this job.' }
  if (status === 'complete') {
    const links = urls?.filter(media)
    if (text || links?.length)
      return { status, ...usage, ...(text && { text }), ...(links?.length && { urls: links }) }
  }
  return {
    status: 'failed',
    ...usage,
    error: 'No usable output was returned. Check your provider history before submitting again.',
  }
}

type Job = { prompt: string; current: ImgnJob; next: number; checking?: Promise<void> }
type Provider = Pick<typeof katana, 'catalog' | 'poll'> &
  Partial<Pick<typeof katana, 'balance'>> & {
    generate(auth: KatanaAuth, task: Generate, active?: () => boolean, maxCredits?: number): Promise<Output>
  }

// Mounted behind the workspace session and loopback origin checks.
export function mountImgn(app: express.Express, provider: Provider = katana, source?: OpenGallerySource) {
  const router = express.Router()
  router.use(express.json({ limit: '13mb' }))
  const keys = new ImgnKeys(data)
  registerProviderSecrets(() => {
    const pair = keys.read()
    return pair ? [pair.key, pair.secret, Buffer.from(pair.key + ':' + pair.secret).toString('base64')] : []
  }, 'imgn')
  const jobs = new Map<string, Job>()
  // Persist client IDs and a separate credit ledger. An ambiguous timeout or restart
  // must never turn a browser retry into a second paid submission.
  db.exec(
    'CREATE TABLE IF NOT EXISTS imgn_submissions(id TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS imgn_settings(id INTEGER PRIMARY KEY, body TEXT NOT NULL)',
  )
  db.exec(
    'CREATE TABLE IF NOT EXISTS imgn_costs(id TEXT PRIMARY KEY, held INTEGER NOT NULL, spent INTEGER, chatId TEXT, owner TEXT, next INTEGER)',
  )
  const entry = db.prepare('SELECT body FROM imgn_settings WHERE id=1').get()
  let preferences = entry
    ? z
        .strictObject({ enabled: z.boolean(), defaults, creditLimit: limit.default(null) })
        .parse(JSON.parse(String(entry.body)))
    : { enabled: false, defaults: initialModels, creditLimit: null }
  const gallery = mountGallery(
    router,
    () => preferences.enabled,
    (value) => exposed(value, keys.read()),
    source,
  )
  // Ownership comes only from a job submitted by this account and saved in
  // its gallery. A pasted URL alone never establishes ownership. The recipe
  // contains reference fingerprints, not uploaded bytes or signed links.
  db.exec(
    'CREATE TABLE IF NOT EXISTS imgn_videos(id TEXT PRIMARY KEY, owner TEXT NOT NULL, recipe TEXT);' +
      'CREATE TRIGGER IF NOT EXISTS imgn_video_cleanup AFTER DELETE ON imgn_gallery BEGIN DELETE FROM imgn_videos WHERE id=OLD.id; END;' +
      'DELETE FROM imgn_videos WHERE id NOT IN (SELECT id FROM imgn_gallery) AND id NOT IN (SELECT id FROM imgn_costs WHERE chatId IS NOT NULL)',
  )
  const settings = (): ImgnSettings => ({
    ...preferences,
    revision: studioConfig().revision,
    ...keys.status(),
    ...ledger(),
  })
  function enabled() {
    if (!preferences.enabled) throw new Problem('Enable Katana in settings first.', 403)
  }
  function auth() {
    enabled()
    const value = keys.read()
    if (!value) throw new Problem('Configure both Katana credentials first.', 403)
    return value
  }
  function publicJob(job: Job) {
    if (!preferences.enabled || jobs.get(job.current.id) !== job)
      throw new Problem('This Katana session ended.', 409)
    return job.current
  }

  function update(job: Job, value: Output, credentials: KatanaAuth) {
    const { id, model, kind, chatId } = job.current
    const output = clean(value, credentials)
    // Store the result and its final charge together. A crash must never leave
    // a paid, unfinished chat without a corresponding recovery record.
    if (jobs.get(id) !== job) {
      if (output.status !== 'pending') settle(id, value.credits)
      return
    }
    const current = { id, kind, model, chatId, h3: job.current.h3, ...output }
    const next = Date.now() + (output.pollAfterSeconds ?? 3) * 1000
    db.exec('BEGIN IMMEDIATE')
    try {
      if (output.status !== 'pending') settle(id, value.credits)
      else if (chatId) db.prepare('UPDATE imgn_costs SET next=? WHERE id=?').run(next, id)
      recordChat(current)
      if (output.status === 'complete') gallery.record(current, job.prompt)
      if (output.status === 'failed') db.prepare('DELETE FROM imgn_videos WHERE id=?').run(id)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    job.current = current
    job.next = next
  }
  async function refresh(job: Job) {
    const { status, requestId, id } = job.current
    if (status !== 'pending' || !requestId || jobs.get(id) !== job || Date.now() < job.next) return
    if (job.current.kind === 'text' && isLocalOnly()) return
    const credentials = auth()
    job.checking ??= provider
      .poll(credentials, requestId)
      .then((output) => update(job, output, credentials))
      .catch(() => {
        job.next = Date.now() + Math.max(5, job.current.pollAfterSeconds ?? 0) * 1000
      })
      .finally(() => {
        job.checking = undefined
      })
    await job.checking
  }
  function track(job: Job) {
    jobs.set(job.current.id, job)
    trackChat(job.current, () => refresh(job))
  }
  function disconnect() {
    gallery.cancel()
    for (const { current } of jobs.values()) {
      if (current.status === 'pending') db.prepare('DELETE FROM imgn_videos WHERE id=?').run(current.id)
      if (!current.chatId || current.status !== 'pending') continue
      recordChat(current, true)
      settle(current.id)
    }
    jobs.clear()
  }
  // Restore polling only. Never replay the original paid submission, or
  // retrieve a job with a different account's credentials.
  for (const row of db
    .prepare('SELECT id,chatId,owner,next FROM imgn_costs WHERE chatId IS NOT NULL')
    .all()) {
    const chatId = String(row.chatId)
    const turn = readChat(chatId)?.turns.at(-1)
    if (!turn?.imgn || turn.end || turn.id !== row.id || turn.imgn.job !== row.id) {
      settle(String(row.id))
      continue
    }
    const { kind, requestId } = turn.imgn
    const current: ImgnJob = {
      id: turn.id,
      h3: storedRecipe(turn.id),
      kind,
      model: turn.model.slice('imgnai/'.length),
      chatId,
      status: 'pending',
      requestId,
    }
    const credentials = keys.read()
    if (!requestId || !preferences.enabled || !credentials || account(credentials) !== row.owner) {
      recordChat(current, true)
      settle(current.id)
    } else track({ current, prompt: turn.prompt, next: Number(row.next) })
  }
  router.get('/settings', (_, res) => res.json(settings()))
  // Only routing and public model IDs. This route cannot enable a provider,
  // change credit limits or replace credentials.
  router.post('/preferences', async (req, res) => {
    const parsed = studioInput.safeParse(req.body)
    if (!parsed.success) throw new Problem('Check the model and generation preferences.')
    const { revision, models = {} } = parsed.data
    const values = { ...studioConfig().values, ...parsed.data.values }
    const assertCurrent = () => {
      if (studioConfig().revision !== revision)
        throw new Problem('Defaults changed on another device. Reload settings before saving.', 409)
      if (
        (values.chat !== studioConfig().values.chat && values.chat !== 'last' && !isLocalChat(values.chat)) ||
        (models.text !== undefined && models.text !== preferences.defaults.text)
      )
        requireHostedChat()
    }
    assertCurrent()
    const next = { ...preferences, defaults: { ...preferences.defaults, ...models } }
    const previous = studioConfig().values
    if (
      !preferences.enabled &&
      (['image', 'video', 'chat'] as const).some((k) => values[k] === 'imgn' && previous[k] !== 'imgn')
    )
      throw new Problem('Enable imgnAI first, or choose a local model.')
    const verify = { ...models }
    for (const k of ['image', 'video', 'chat'] as const) {
      if (values[k] !== 'imgn' || previous[k] === 'imgn') continue
      const kind = k === 'chat' ? 'text' : k
      verify[kind] = next.defaults[kind]
    }
    if (Object.keys(verify).length) {
      enabled()
      const available = await provider.catalog()
      assertCurrent()
      enabled()
      for (const [kind, id] of Object.entries(verify)) {
        if (
          !available.some(
            (m) =>
              m.kind === kind &&
              m.id === id &&
              !m.disabledReason &&
              !m.requiresReference &&
              !m.videoReference,
          )
        )
          throw new Problem('Choose an available model that accepts a text prompt.')
      }
      if (exposed(JSON.stringify(models), keys.read())) throw new Problem('Choose public model identifiers.')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      if (Object.keys(models).length)
        db.prepare('INSERT OR REPLACE INTO imgn_settings VALUES(1,?)').run(JSON.stringify(next))
      saveStudioConfig(values)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    preferences = next
    stream.emit('update')
    res.json({ studio: studioConfig(), imgn: settings() })
  })
  router.post('/settings', (req, res) => {
    const s = configure.parse(req.body)
    // A saved model, limit or account change invalidates open editors on all devices.
    if (s.revision !== studioConfig().revision)
      throw new Problem('imgnAI settings changed. Refresh the Katana catalog before saving.', 409)
    if (s.defaults && s.defaults.text !== preferences.defaults.text) requireHostedChat()
    if (!!s.key !== !!s.secret || (s.forget && (s.key || s.remember)) || (s.remember && !s.key))
      throw new Problem('Provide both credentials together or leave both blank.')
    const replacement = s.key && s.secret ? { key: s.key, secret: s.secret } : undefined
    const next = {
      enabled: s.enabled,
      defaults: s.defaults ?? preferences.defaults,
      creditLimit: s.creditLimit === undefined ? preferences.creditLimit : s.creditLimit,
    }
    if (
      exposed(JSON.stringify(next.defaults), replacement) ||
      exposed(JSON.stringify(next.defaults), keys.read())
    )
      throw new Problem('Choose public model identifiers.')
    if (replacement && keys.status().storage === 'environment')
      throw new Problem('Update the Katana environment variables and restart to change credentials.')
    if (replacement || s.forget) {
      try {
        keys.replace(replacement, s.remember)
      } catch {
        throw new Problem('Could not update protected storage. Try a session-only connection.')
      }
    }
    if (!s.enabled || replacement || s.forget) disconnect()
    db.prepare('INSERT OR REPLACE INTO imgn_settings VALUES(1,?)').run(JSON.stringify(next))
    preferences = next
    const prior = studioConfig()
    saveStudioConfig(prior.values, !!prior.customized)
    stream.emit('update')
    res.json(settings())
  })
  router.get('/balance', async (_, res) => {
    const credentials = auth()
    if (!provider.balance) throw new Problem('Balance is unavailable.', 503)
    try {
      const credits = await provider.balance(credentials)
      if (auth() !== credentials || exposed(credits, credentials))
        throw new Problem('Connection changed.', 409)
      res.json({ credits })
    } catch (error) {
      if (error instanceof katana.KatanaError && !exposed(error.message, credentials))
        throw new Problem(error.message, error.status)
      throw new Problem('Cannot verify your imgnAI balance. Check credentials and connection.', 502)
    }
  })
  router.get('/models', async (_, res) => {
    enabled()
    const models = await provider.catalog()
    enabled()
    if (exposed(JSON.stringify(models), keys.read()))
      throw new Problem('Could not display this model list.', 502)
    res.json(models)
  })
  router.post('/generate', async (req, res) => {
    const credentials = auth()
    const { chat: target, revision, autoCredits, ...task } = generate.parse(req.body)
    const cached = jobs.get(task.id)
    if (cached) return res.json(publicJob(cached))
    if (revision !== studioConfig().revision)
      throw new Problem('imgnAI settings changed. Close and review this request again.', 409)
    const { reference, history, kind } = task
    if (kind === 'text') requireHostedChat()
    if (
      history?.length &&
      (kind !== 'text' || history.reduce((n, h) => n + h.content.length, task.prompt.length) > 128000)
    )
      throw new Problem('Use a shorter history for text generation only.')
    if (
      sensitiveText(task.prompt) ||
      history?.some((h) => sensitiveText(h.content)) ||
      task.h3References?.some((r) => sensitiveText(r.name + ' ' + r.role)) ||
      exposed(
        JSON.stringify({
          ...task,
          reference: undefined,
          h3References: task.h3References?.map(({ name, role }) => ({ name, role })),
        }),
        credentials,
      )
    )
      throw new Problem('Remove private credentials before generating.')
    if (req.aborted || res.destroyed) return
    const before = preferences
    const catalog = await provider.catalog()
    // A privacy change on another device may have happened during discovery.
    if (kind === 'text') requireHostedChat()
    if (before !== preferences || auth() !== credentials || req.aborted || res.destroyed)
      throw new Problem('Katana settings changed. Review this request again.', 409)
    const modelInfo = catalog.find((m) => m.kind === kind && m.id === task.model)
    if (target && (!modelInfo || modelInfo.disabledReason))
      throw new Problem('Choose an available imgnAI model and review its options.')
    if (modelInfo && exposed(modelInfo.name, credentials))
      throw new Problem('Cannot display this model.', 502)
    let recipe: H3Recipe | undefined
    const isH3 = kind === 'video' && task.model === 'imgn-h3'
    if (!isH3 && (task.h3References || task.h3Continuation))
      throw new Problem('Use IMGN H3 for named references and clip continuation.')
    if (isH3) {
      if (!modelInfo || modelInfo.disabledReason) throw new Problem('Refresh the IMGN H3 catalog.')
      try {
        katana.validateH3(modelInfo, task)
      } catch (e) {
        if (e instanceof katana.KatanaError) throw new Problem(e.message)
        throw new Problem('Review the H3 request.')
      }
      if (task.h3Continuation) {
        const owned =
          media(task.h3Continuation) &&
          db
            .prepare(
              "SELECT 1 FROM imgn_videos v JOIN imgn_gallery g ON v.id=g.id, json_each(g.urls) u WHERE v.owner=? AND g.kind='video' AND u.value=? LIMIT 1",
            )
            .get(account(credentials), task.h3Continuation)
        if (!owned)
          throw new Problem('Choose a video generated with this imgnAI account and kept in this gallery.')
      }
      recipe = h3Recipe(modelInfo, task)
      if (exposed(JSON.stringify(recipe), credentials))
        throw new Problem('Remove private details from this H3 request.')
    }
    const quote = modelInfo && estimateCredits(modelInfo, task)
    if (
      autoCredits !== undefined &&
      (!target?.parent ||
        !target.id ||
        kind === 'text' ||
        task.reference ||
        task.h3References?.length ||
        task.h3Continuation ||
        !modelInfo ||
        modelInfo.id !== preferences.defaults[kind] ||
        quote === undefined ||
        !Number.isFinite(quote) ||
        quote > autoCredits ||
        revision !== studioConfig().revision)
    )
      throw new Problem('Review the current imgnAI model, credit estimate and inputs before submitting.', 409)
    const existing = jobs.get(task.id)
    if (existing) return res.json(publicJob(existing))
    const chat = target && prepareChat(task, target, modelInfo?.name || task.model)
    if (kind === 'video' && task.model === 'gemini-omni-v2v') {
      if (!reference || !media(reference) || exposed(reference, credentials))
        throw new Problem('Use an HTTPS video link hosted by imgnAI for this model.')
    } else
      for (const reference of [
        ...(task.reference !== undefined ? [task.reference] : []),
        ...(task.h3References ?? []).map((r) => r.source),
      ]) {
        const upload =
          /^data:image\/(?:png|jpeg|webp);base64,/.test(reference) &&
          Buffer.byteLength(reference.slice(reference.indexOf(',') + 1), 'base64') <= 8 * 1024 * 1024
        const generated =
          media(reference) &&
          !exposed(reference, credentials) &&
          (chat
            ? chat.turns.some(
                (t) => t.imgn?.kind === 'image' && t.end && !t.error && t.imgn.urls?.includes(reference),
              )
            : gallery.hasImage(reference) ||
              [...jobs.values()].some(
                (j) => j.current.kind === 'image' && j.current.urls?.includes(reference),
              ))
        if (!upload && !generated)
          throw new Problem('Use a generated image from here or a PNG, JPEG or WebP up to 8 MiB.')
      }
    if (jobs.size >= 100) {
      const done = [...jobs.values()].find((j) => j.current.status !== 'pending')
      if (!done) throw new Problem('Too many pending jobs. Check their status before generating again.', 429)
      jobs.delete(done.current.id)
    }
    const cap = preferences.creditLimit
    reserve(task.id, quote, cap, chat, credentials, kind === 'video', recipe)
    const job: Job = {
      prompt: task.prompt,
      current: { id: task.id, model: task.model, kind, status: 'pending', chatId: chat?.id, h3: recipe },
      next: 0,
    }
    track(job)
    let response: Output
    try {
      const active = () =>
        jobs.get(task.id) === job &&
        (kind !== 'text' || !isLocalOnly()) &&
        preferences === before &&
        preferences.enabled &&
        !req.aborted &&
        !res.destroyed
      response = await provider.generate(
        credentials,
        task,
        active,
        cap === null && !task.h3Continuation ? undefined : quote,
      )
    } catch (e) {
      const error =
        e instanceof katana.KatanaError && !exposed(e.message, credentials)
          ? e.message
          : 'Submission could not be confirmed. Check the provider history before trying again.'
      response = {
        status: 'failed',
        error,
        ...(e instanceof katana.KatanaError && !e.mayBeBilled && { credits: 0 }),
      }
    }
    update(job, response, credentials)
    res.json(publicJob(job))
  })
  router.get('/jobs/:id/h3', (req, res) => {
    const job = id.parse(req.params.id)
    const recipe = storedRecipe(job)
    if (!recipe) throw new Problem('H3 settings are unavailable for this result.', 404)
    res.json(recipe)
  })
  router.get('/jobs/:id', async (req, res) => {
    auth()
    const job = jobs.get(id.parse(req.params.id))
    if (!job) throw new Problem('This job is unavailable in this session. Check your provider history.', 404)
    await refresh(job)
    res.json(publicJob(job))
  })
  router.use(((err, _req, res, next) => {
    if (res.headersSent) return next(err)
    if (err instanceof Problem) return res.status(err.status).json({ error: err.message })
    if (err instanceof z.ZodError)
      return res.status(400).json({ error: 'Check the Katana fields and confirm paid generation.' })
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'The request is too large.' })
    res.status(502).json({ error: 'Could not complete the Katana request. Check your connection.' })
  }) as express.ErrorRequestHandler)
  app.use('/api/imgn', router)
}
