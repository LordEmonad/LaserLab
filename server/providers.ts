import { Dpapi, isPlatformSupported } from '@primno/dpapi'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Express, Response as HttpResponse } from 'express'
import { z } from 'zod'
import { hasProviderSecret, registerProviderSecrets } from './providerPrivacy'

const kinds = ['ollama', 'lmstudio', 'openai', 'anthropic', 'codex'] as const
type Kind = (typeof kinds)[number]
type Hosted = 'openai' | 'anthropic'
type Local = 'ollama' | 'lmstudio'
const local = (kind: Kind): kind is Local => kind === 'ollama' || kind === 'lmstudio'
const keyed = (kind: Kind): kind is Hosted => kind === 'openai' || kind === 'anthropic'
const aliases: Record<Kind, string[]> = {
  ollama: ['ollama/local'],
  lmstudio: ['lmstudio/local'],
  openai: ['openai/gpt-4.1-mini', 'openai/gpt-4.1'],
  anthropic: ['anthropic/claude-sonnet-4-6', 'anthropic/claude-haiku-4-5'],
  codex: ['codex/chatgpt'],
}
const endpoints = {
  ollama: 'http://127.0.0.1:11434/api/tags',
  lmstudio: 'http://127.0.0.1:1234/v1/models',
  openai: 'https://api.openai.com/v1/models',
  anthropic: 'https://api.anthropic.com/v1/models',
}
const keyField = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_+./=-]{12,1024}$/)
const nameField = z
  .string()
  .max(192)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_+.-]*(?:[/:][A-Za-z0-9][A-Za-z0-9_+.-]*)*$/)
  .refine((value) => !/(?:^|[-./_:])cloud(?:$|[-./_:])|\.\.|^sk-/i.test(value))
const localSetting = z.strictObject({ enabled: z.boolean(), model: z.union([z.literal(''), nameField]) })
const hostedSetting = z.strictObject({
  enabled: z.boolean(),
  encrypted: z
    .string()
    .max(32768)
    .regex(/^[\da-f]{64,}$/i)
    .optional(),
})
const settings = z.strictObject({
  localOnly: z.boolean(),
  ollama: localSetting,
  lmstudio: localSetting,
  openai: hostedSetting,
  anthropic: hostedSetting,
  codex: z.strictObject({ enabled: z.boolean() }),
})
type Settings = z.infer<typeof settings>
type Result = { ready: boolean; message: string; models?: string[]; visionModel?: string }
// Model utilities are also imported by command-line tools and pure tests.
// Bind workspace state at app startup, never as an import side effect.
type Workspace = Pick<typeof import('./store'), 'data' | 'stream'>
let workspace: Workspace | undefined
let folder: string
let file: string
function bind(store: Workspace) {
  if (workspace && workspace.data !== store.data) throw Error('Provider workspace mismatch.')
  workspace = store
  folder = join(store.data, 'providers')
  file = join(folder, 'connections.json')
}
const windows = process.platform === 'win32' && isPlatformSupported
let current: Settings | undefined
let damaged = false
const keys: Partial<Record<Hosted, string>> = {}
const sessions = new Set<Hosted>()
const observations: Partial<Record<Kind, Result>> = {}
let cancelLogin: (() => void) | undefined
const env = (kind: Hosted) =>
  keyField.safeParse(process.env[kind === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY']).data
const credential = (kind: Hosted) => env(kind) ?? keys[kind]

// Match the existing Windows SecureString format. Keep secrets out of child
// processes and avoid starting a shell on the server's request path.
function protect(value: string, save: boolean) {
  if (!windows || /[\r\n]/.test(value)) throw Error('Invalid credential record.')
  const input = Buffer.from(value, save ? 'utf16le' : 'hex')
  let result: Uint8Array | undefined
  try {
    result = save
      ? Dpapi.protectData(input, null, 'CurrentUser')
      : Dpapi.unprotectData(input, null, 'CurrentUser')
    return Buffer.from(result.buffer, result.byteOffset, result.byteLength).toString(save ? 'hex' : 'utf16le')
  } finally {
    input.fill(0)
    result?.fill(0)
  }
}

function checkFiles(directory = folder, path = file) {
  const dir = lstatSync(directory, { throwIfNoEntry: false })
  if (dir && !dir.isDirectory()) throw Error()
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > 70000)) throw Error()
  return !!stat
}
function load() {
  if (current) return current
  const initial: Settings = {
    localOnly: false,
    ollama: { enabled: false, model: '' },
    lmstudio: { enabled: false, model: '' },
    openai: { enabled: false },
    anthropic: { enabled: false },
    codex: { enabled: false },
  }
  if (!workspace) return initial
  try {
    const saved = checkFiles() ? settings.parse(JSON.parse(readFileSync(file, 'utf8'))) : initial
    if (windows)
      for (const kind of ['openai', 'anthropic'] as const) {
        const cipher = saved[kind].encrypted
        if (cipher)
          try {
            keys[kind] = keyField.parse(protect(cipher, false))
          } catch {
            // Keep other providers usable. Replacement or removal requires an explicit save.
          }
      }
    current = saved
  } catch {
    // Never silently clear a privacy preference on a malformed or inaccessible file.
    current = { ...initial, localOnly: true }
    damaged = true
  }
  return current
}
function persist(next: Settings) {
  const clean = settings.parse(next)
  if (!workspace || damaged) throw Error()
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  checkFiles()
  const tmp = join(folder, randomUUID() + '.tmp')
  writeFileSync(tmp, JSON.stringify(clean), { flag: 'wx', mode: 0o600 })
  try {
    renameSync(tmp, file)
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {}
    throw e
  }
  current = clean
}

export function isLocalOnly() {
  // Standalone CLI checks run without createApp(). Read only the current
  // privacy policy there. Never open SQLite or decrypt a key just to check it.
  if (!workspace) {
    if (process.env.LASERLAB_TEST === '1') return false
    const directory = resolve('.data', 'workspace', 'providers')
    const path = join(directory, 'connections.json')
    try {
      return checkFiles(directory, path) && settings.parse(JSON.parse(readFileSync(path, 'utf8'))).localOnly
    } catch {
      return true
    }
  }
  return load().localOnly
}
export function providerSecrets(): string[] {
  load()
  return [
    ...new Set(
      [env('openai'), env('anthropic'), keys.openai, keys.anthropic].filter((s): s is string => !!s),
    ),
  ]
}
registerProviderSecrets(providerSecrets)
function safeName(value: unknown): value is string {
  return typeof value === 'string' && nameField.safeParse(value).success && !hasProviderSecret(value)
}
export function providerConfig(
  modelId: string,
): { kind: Kind; model: string; key?: string; vision?: true } | undefined {
  const kind = kinds.find((k) => aliases[k].includes(modelId))
  const cfg = load()
  if (!kind || !cfg[kind].enabled || (!local(kind) && cfg.localOnly)) return
  const model = modelId.slice(kind.length + 1)
  if (kind === 'codex') return { kind, model }
  if (observations[kind]?.ready === false) return
  if (local(kind)) {
    const id = cfg[kind].model
    if (id && safeName(id))
      return {
        kind,
        model: id,
        ...(kind === 'ollama' && observations.ollama?.visionModel === id && { vision: true as const }),
      }
    return
  }
  const key = credential(kind)
  if (key) return { kind, model, key }
}

const failure = (message: string): Result => ({ ready: false, message })
const offline = 'Local-only mode is on. Hosted providers are paused.'
function status(kind: Kind) {
  const cfg = load()
  const model =
    local(kind) && safeName(cfg[kind].model) ? cfg[kind].model : local(kind) ? '' : aliases[kind][0]
  const storage = keyed(kind)
    ? env(kind)
      ? 'environment'
      : sessions.has(kind)
        ? 'session'
        : cfg[kind].encrypted
          ? 'windows'
          : 'none'
    : 'none'
  const result = observations[kind]
  const blocked = !local(kind) && cfg.localOnly
  const models = local(kind) ? (result?.models ?? (model ? [model] : [])).filter(safeName) : aliases[kind]
  const configured = local(kind) ? !!model : keyed(kind) ? !!credential(kind) : !!result?.ready
  const ready = !blocked && configured && (result?.ready ?? true)
  const message = blocked
    ? offline
    : (result?.message ??
      (local(kind)
        ? model
          ? 'Saved local model. Test to refresh.'
          : 'Test to find available local models.'
        : kind === 'codex'
          ? 'Test your Codex CLI sign-in.'
          : configured
            ? 'Key configured. Test to verify access.'
            : storage === 'windows'
              ? 'Re-enter the protected key on this Windows account.'
              : 'Add an API key to connect.'))
  return {
    kind,
    enabled: cfg[kind].enabled,
    ready,
    configured,
    storage,
    model,
    models,
    message,
    canRemember: windows && keyed(kind) && storage !== 'environment',
  }
}
const snapshot = () => ({ localOnly: isLocalOnly(), providers: kinds.map(status) })

async function boundedJson(response: Response) {
  const max = 512 * 1024
  if (!response.body || Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel()
    throw Error()
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const item = await reader.read()
      if (item.done) break
      if ((size += item.value.byteLength) > max) throw Error()
      chunks.push(Buffer.from(item.value))
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } finally {
    await reader.cancel().catch(() => {})
  }
}

const discovered = z.object({
  name: z.string().optional(),
  id: z.string().optional(),
  model: z.string().optional(),
  remote_model: z.unknown().optional(),
  remote_host: z.unknown().optional(),
  remote: z.unknown().optional(),
  cloud: z.unknown().optional(),
  details: z.object({ family: z.string().optional(), families: z.array(z.string()).nullish() }).nullish(),
})

function isRemote(row: z.infer<typeof discovered>) {
  return !!(
    row.remote_host ||
    row.remote_model ||
    row.remote ||
    row.cloud ||
    [row.details?.family, ...(row.details?.families ?? [])].some(
      (value) => value && /^(cloud|remote)$/i.test(value),
    )
  )
}

// Only query a selected name already present in the loopback tags list. Never
// load a model, follow a redirect, or infer image support from its name. An old
// server or incomplete metadata leaves the chat on its text-only fallback.
async function ollamaInput(model: string) {
  try {
    const response = await fetch('http://127.0.0.1:11434/api/show', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return 'text'
    }
    const body = await boundedJson(response)
    const metadata = discovered.parse(body)
    if (isRemote(metadata)) return 'remote'
    if ([metadata.name, metadata.model].some((name) => name && name !== model)) return 'text'
    const { capabilities } = z.object({ capabilities: z.array(z.string()).max(64) }).parse(body)
    if (capabilities.includes('vision')) return 'vision'
  } catch {}
  return 'text'
}
async function probe(kind: Kind, selected = ''): Promise<Result> {
  if (!local(kind) && isLocalOnly()) return failure(offline)
  if (kind === 'codex') {
    try {
      const { codexStatus } = await import('./codexProvider')
      if (isLocalOnly()) return failure(offline)
      const { ready, message } = await codexStatus()
      return ready
        ? { ready: true, message: 'Signed in with ChatGPT.' }
        : failure(
            message === 'Sign in with ChatGPT to use Codex.'
              ? message
              : 'Install or update the official Codex CLI on the host.',
          )
    } catch {
      return failure('Codex CLI unavailable. Check your installation and sign-in.')
    }
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (keyed(kind)) {
    const key = credential(kind)
    if (!key) return failure('Save a key before testing this connection.')
    if (kind === 'openai') headers.Authorization = 'Bearer ' + key
    else Object.assign(headers, { 'x-api-key': key, 'anthropic-version': '2023-06-01' })
  }
  try {
    const response = await fetch(endpoints[kind], {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(local(kind) ? 4000 : 12000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return failure(
        response.status === 401 || response.status === 403
          ? 'Authorization failed. Check your provider access.'
          : 'Could not list models. Check the connection and retry.',
      )
    }
    const body = await boundedJson(response)
    const list =
      kind === 'ollama'
        ? z.object({ models: z.array(z.unknown()) }).parse(body).models
        : z.object({ data: z.array(z.unknown()) }).parse(body).data
    if (!local(kind)) return { ready: true, message: 'Provider accepted the key. Model access can vary.' }
    const ids = new Set<string>()
    for (const item of list) {
      const row = discovered.safeParse(item).data
      if (!row || isRemote(row)) continue
      const name = kind === 'ollama' ? (row.name ?? row.model) : row.id
      if (!safeName(name) || (row.model && !safeName(row.model))) continue
      ids.add(name)
      if (ids.size >= 512) break
    }
    const input = kind === 'ollama' && ids.has(selected) ? await ollamaInput(selected) : 'text'
    if (input === 'remote') ids.delete(selected)
    const models = [...ids].sort()
    const ready = ids.has(selected)
    return {
      ready,
      models,
      ...(input === 'vision' && { visionModel: selected }),
      message: ready
        ? input === 'vision'
          ? 'Local model available. Image input confirmed.'
          : 'Local model available.'
        : !ids.size
          ? 'No usable local models found.'
          : selected
            ? 'Saved model unavailable. Select a listed model.'
            : 'Choose a local model and save.',
    }
  } catch {
    return failure(
      local(kind)
        ? 'Local service unavailable. Start it and test again.'
        : 'Connection failed. Check the provider and try again.',
    )
  }
}

const kindField = z.enum(kinds)
const actions = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('privacy'), localOnly: z.boolean() }),
  z.strictObject({ action: z.literal('test'), kind: kindField }),
  z.strictObject({ action: z.literal('remove'), kind: kindField }),
  z.strictObject({
    action: z.literal('save'),
    kind: kindField,
    enabled: z.boolean().optional(),
    model: z.string().max(192).optional(),
    key: z.union([keyField, z.literal('')]).optional(),
    remember: z.boolean().optional(),
  }),
])
const fail = (res: HttpResponse, message: string, status = 400) => res.status(status).json({ error: message })
const changed = (res: HttpResponse) => fail(res, 'Provider settings changed. Refresh and try again.', 409)

// Mount after the workspace session and origin checks in createApp().
export function mountProviders(app: Express, store?: Workspace) {
  if (store) bind(store)
  else
    app.use('/api/providers', async (_req, _res, next) => {
      if (!workspace) bind(await import('./store'))
      next()
    })
  app.get('/api/providers', (_req, res) => {
    load()
    if (damaged) return fail(res, 'Provider settings could not be read. Hosted access is paused.', 503)
    res.json(snapshot())
  })
  app.post('/api/providers', async (req, res) => {
    const input = actions.safeParse(req.body).data
    if (!input) return fail(res, 'Check the provider settings and try again.')
    const before = load()
    const next = structuredClone(before)
    try {
      if (input.action === 'privacy') {
        next.localOnly = input.localOnly
        persist(next)
      } else {
        const { kind } = input
        if (input.action === 'test') {
          if (before.localOnly && !local(kind)) return fail(res, offline, 403)
          const result = await probe(kind, local(kind) ? before[kind].model : '')
          if (load() !== before) return changed(res)
          observations[kind] = result
        } else if (input.action === 'remove') {
          if (local(kind)) next[kind] = { enabled: false, model: '' }
          else next[kind] = { enabled: false }
          persist(next)
          delete observations[kind]
          if (keyed(kind)) {
            delete keys[kind]
            sessions.delete(kind)
          }
        } else {
          if (before.localOnly && !local(kind) && (input.enabled !== false || input.key))
            return fail(res, offline, 403)
          next[kind].enabled = input.enabled ?? before[kind].enabled
          if (!keyed(kind) && (input.key || input.remember))
            return fail(res, 'This provider does not use a saved key.')
          if (!local(kind) && input.model && !aliases[kind].includes(input.model))
            return fail(res, 'Choose a supported model.')
          if (local(kind)) {
            const model = input.model ?? before[kind].model
            if (model && !safeName(model)) return fail(res, 'Choose a supported local model.')
            next[kind].model = model
            if (next[kind].enabled || model !== before[kind].model) {
              const result = await probe(kind, model)
              if (load() !== before) return changed(res)
              if (model && !result.ready) {
                // A failed refresh of the active model invalidates earlier evidence.
                // A failed attempt to switch models leaves the old one untouched.
                if (before[kind].model === model) {
                  observations[kind] = result
                  workspace?.stream.emit('update')
                }
                return fail(res, result.message)
              }
              observations[kind] = result
            }
          }
          if (keyed(kind) && input.key) {
            if (env(kind)) return fail(res, 'Environment credentials take priority. Change them on the host.')
            if (input.remember && !windows)
              return fail(res, 'Use session storage or a server environment key on this host.')
            next[kind] = {
              enabled: next[kind].enabled,
              ...(input.remember ? { encrypted: protect(input.key, true) } : {}),
            }
          }
          persist(next)
          if (keyed(kind) && input.key) {
            keys[kind] = input.key
            if (input.remember) sessions.delete(kind)
            else sessions.add(kind)
            delete observations[kind]
          }
        }
      }
      if (
        isLocalOnly() ||
        (!load().codex.enabled &&
          (input.action === 'remove' || input.action === 'save') &&
          input.kind === 'codex')
      ) {
        cancelLogin?.()
        cancelLogin = undefined
      }
      workspace?.stream.emit('update')
      return res.json(snapshot())
    } catch {
      return fail(res, 'Could not save provider settings. Check local storage and try again.', 503)
    }
  })
  app.get('/api/providers/codex/models', async (_, res) => {
    const before = load()
    if (before.localOnly || !before.codex.enabled)
      return fail(res, 'Enable Codex in Providers to list models.', 403)
    try {
      const { codexModels } = await import('./codexProvider')
      if (load() !== before) return changed(res)
      const models = (await codexModels()).filter((m) => safeName(m.id))
      if (load() !== before) return changed(res)
      return res.set('Cache-Control', 'no-store').json({ models })
    } catch {
      return fail(res, 'Could not list ChatGPT models. Test the Codex connection in Providers.', 503)
    }
  })
  app.post('/api/providers/codex/login', async (req, res) => {
    if (!z.strictObject({}).safeParse(req.body).success) return fail(res, 'Invalid sign-in request.')
    const before = load()
    if (before.localOnly) return fail(res, offline, 403)
    try {
      const { codexLogin, codexCancelLogin } = await import('./codexProvider')
      if (load() !== before) return changed(res)
      cancelLogin = codexCancelLogin
      const login = await codexLogin()
      if (load() !== before) return changed(res)
      if (
        login.url !== 'https://auth.openai.com/codex/device' ||
        (login.code !== undefined && !/^(?=.{4,24}$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(login.code))
      )
        throw Error()
      persist({ ...before, codex: { enabled: true } })
      delete observations.codex
      workspace?.stream.emit('update')
      return res.json({ url: login.url, code: login.code })
    } catch (error) {
      if (error instanceof Error && error.message === 'Already signed in with ChatGPT.') {
        if (load() !== before) return changed(res)
        // account/read already verified the sign-in. Keep enabling the provider a separate choice.
        observations.codex = { ready: true, message: 'Signed in with ChatGPT.' }
        workspace?.stream.emit('update')
        return res.json({ signedIn: true })
      }
      if (error instanceof Error && error.message === 'Switch to ChatGPT in the Codex CLI first.')
        return fail(res, 'Switch to ChatGPT in the Codex CLI first.', 409)
      return fail(
        res,
        'Could not start Codex sign-in. Install the official CLI on the host and try again.',
        503,
      )
    }
  })
}
