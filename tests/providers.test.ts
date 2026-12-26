import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import express from 'express'
import { testWorkspace } from './testWorkspace'

test('extra provider connections, privacy and credential boundaries', async (t) => {
  process.env.LASERLAB_TEST = '1'
  for (const name of [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'FORTYTWO_API_KEY',
    'IMGN_API_KEY',
    'IMGN_API_SECRET',
    'CODEX_API_KEY',
  ])
    delete process.env[name]
  const store = await import('../server/store')
  const directory = testWorkspace(store.data)
  const file = join(directory, 'providers', 'connections.json')
  const providers = await import('../server/providers')
  const { providerConfig, isLocalOnly, providerSecrets } = providers
  const { hasProviderSecret } = await import('../server/providerPrivacy')
  const fresh = async () => {
    const restored: typeof providers = await import('../server/providers.ts?test=' + randomUUID())
    restored.mountProviders(express(), store)
    return restored
  }
  const { createApp, pass } = await import('../server/app')
  const server = createApp().listen(0, '127.0.0.1')
  t.after(() => {
    server.closeAllConnections()
    server.close()
    store.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const url = origin + '/api/providers'
  const client = globalThis.fetch.bind(globalThis)
  for (const urlPath of [url, url + '/codex/login'])
    assert.equal(
      (
        await client(urlPath, {
          method: 'POST',
          headers: { origin, 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
      401,
    )
  assert.equal((await client(url)).status, 401)
  const unlock = await client(origin + '/session', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: pass() }),
  })
  assert(unlock.ok)
  const cookie = unlock.headers.get('set-cookie')!.split(';')[0]
  const secret = randomUUID(),
    env = randomUUID(),
    protectedKey = randomUUID()
  const secrets = [secret, env, protectedKey]
  type Row = {
    kind: string
    enabled: boolean
    model: string
    models: string[]
    storage: string
    ready: boolean
    configured: boolean
    message: string
  }
  async function call(body?: object, status = 200, suffix = '') {
    const r = await client(
      url + suffix,
      body
        ? {
            method: 'POST',
            headers: { origin, cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : { headers: { cookie } },
    )
    assert.equal(r.status, status)
    const text = await r.text()
    for (const key of secrets) assert.equal(text.includes(key), false, 'Unexpected secret in response')
    return JSON.parse(text) as { providers: Row[]; localOnly: boolean }
  }
  const row = (data: Awaited<ReturnType<typeof call>>, kind: string) =>
    data.providers.find((p) => p.kind === kind)!
  const calls: { url: string; headers: Headers; redirect?: RequestRedirect }[] = []
  const tags = 'http://127.0.0.1:11434/api/tags'
  const show = 'http://127.0.0.1:11434/api/show'
  const lm = 'http://127.0.0.1:1234/v1/models'
  const openai = 'https://api.openai.com/v1/models'
  const anthropic = 'https://api.anthropic.com/v1/models'
  let response = (url: string): Promise<Response> =>
    Promise.resolve(
      Response.json(
        url === tags
          ? {
              models: [
                { name: 'qwen3:8b' },
                { model: 'qwen3:8b' },
                { name: 'local/test:latest' },
                { name: 'abc:cloud' },
                { name: 'custom-cloud:latest' },
                { name: 'neutral', model: 'cloud:latest' },
                { name: 'remote', remote_host: 'remote' },
                { name: 'hidden', remote_model: 'abc' },
                { name: 'remote-alias', details: { family: 'cloud' } },
                { name: 'bad\nid' },
                { name: '../file' },
                { name: 'https://example.com' },
                { name: 'sk-secret-value' },
                { name: env },
              ],
            }
          : { data: [{ id: 'lmstudio-community/qwen-test' }, { id: '../bad' }] },
      ),
    )
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), redirect: init.redirect })
    return response(String(url))
  })
  await t.test('no automatic probes or arbitrary destinations', async () => {
    const initial = await call()
    assert.equal(initial.providers.length, 5)
    assert(initial.providers.every((p) => !p.enabled && !p.configured))
    assert.equal(isLocalOnly(), false)
    for (const id of ['ollama/local', 'openai/gpt-4.1', 'codex/chatgpt', 'fortytwo/laser-blue', 'random'])
      assert.equal(providerConfig(id), undefined)
    for (const body of [
      { kind: 'ollama', action: 'save', url: 'http://example.org' },
      { kind: 'ollama', action: 'save', model: 'qwen:cloud', enabled: true },
      { kind: 'lmstudio', action: 'save', key: secret },
      { kind: 'openai', action: 'save', key: 'bad\r\nvalue' },
      { kind: 'openai', action: 'save', model: 'gpt-random' },
      { kind: 'openai', action: 'test', key: secret },
      { kind: 'unknown', action: 'test' },
      { action: 'privacy', localOnly: 'false' },
    ])
      await call(body, 400)
    await call({ url: 'https://example.org/' }, 400, '/codex/login')
    await call({}, 503, '/codex/login')
    assert.equal(row(await call({ kind: 'codex', action: 'test' }), 'codex').ready, false)
    assert.equal(calls.length, 0)
  })
  await t.test(
    'detects fixed loopback servers, removes cloud tags and validates selections against fresh results',
    async () => {
      process.env.OPENAI_API_KEY = env
      const detected = await call({ kind: 'ollama', action: 'test' })
      assert.deepEqual(row(detected, 'ollama').models, ['local/test:latest', 'qwen3:8b'])
      assert.equal(providerConfig('ollama/local'), undefined)
      await call({ kind: 'ollama', action: 'save', enabled: true, model: 'unknown:1' }, 400)
      await call({ kind: 'ollama', action: 'save', enabled: true, model: 'qwen3:8b' })
      assert.deepEqual(providerConfig('ollama/local'), { kind: 'ollama', model: 'qwen3:8b' })
      assert.equal(providerConfig('ollama/qwen3:8b'), undefined)
      await call({ kind: 'lmstudio', action: 'save', enabled: true, model: 'lmstudio-community/qwen-test' })
      assert.deepEqual(providerConfig('lmstudio/local'), {
        kind: 'lmstudio',
        model: 'lmstudio-community/qwen-test',
      })
      assert.deepEqual(
        calls.map((c) => c.url),
        [tags, tags, tags, show, lm],
      )
      assert(
        calls.every(
          (c) => c.redirect === 'error' && !c.headers.has('Authorization') && !c.headers.has('x-api-key'),
        ),
      )
      await call({ kind: 'lmstudio', action: 'save', enabled: false })
      assert.equal(providerConfig('lmstudio/local'), undefined)
      assert.equal(row(await call(), 'lmstudio').model, 'lmstudio-community/qwen-test')
      calls.length = 0
    },
  )
  await t.test(
    'environment keys win, tests only list models, and local-only blocks hosted operations',
    async () => {
      await call({ action: 'save', kind: 'openai', key: secret, enabled: true }, 400)
      const enabled = await call({ action: 'save', kind: 'openai', enabled: true })
      assert.equal(row(enabled, 'openai').storage, 'environment')
      assert.equal(providerConfig('openai/gpt-4.1-mini')?.key === env, true)
      assert.equal(providerConfig('openai/gpt-4.1')?.model, 'gpt-4.1')
      assert.equal(providerConfig('openai/gpt-5'), undefined)
      const saved = await call({ action: 'save', kind: 'anthropic', enabled: true, key: secret })
      assert.equal(row(saved, 'anthropic').storage, 'session')
      assert.equal(providerConfig('anthropic/claude-sonnet-4-6')?.model, 'claude-sonnet-4-6')
      assert.equal(providerConfig('anthropic/claude-haiku-4-5')?.key === secret, true)
      assert(providerSecrets().includes(secret) && hasProviderSecret('sensitive ' + secret))
      assert.equal(calls.length, 0)
      for (const kind of ['openai', 'anthropic'])
        assert.equal(row(await call({ action: 'test', kind }), kind).ready, true)
      assert.equal(calls[0].url, openai)
      assert(calls[0].headers.get('Authorization') === 'Bearer ' + env)
      assert.equal(calls[1].url, anthropic)
      assert(calls[1].headers.get('x-api-key') === secret)
      assert.equal(calls[1].headers.get('anthropic-version'), '2023-06-01')
      assert.equal(calls[1].headers.has('Authorization'), false)
      await call({ action: 'save', kind: 'anthropic', enabled: false })
      assert.equal(providerConfig('anthropic/claude-haiku-4-5'), undefined)
      await call({ action: 'save', kind: 'anthropic', enabled: true, key: '' })
      assert.equal(providerConfig('anthropic/claude-haiku-4-5')?.key === secret, true)
      await call({ action: 'save', kind: 'codex', enabled: true })
      assert.deepEqual(providerConfig('codex/chatgpt'), { kind: 'codex', model: 'chatgpt' })
      const locked = await call({ action: 'privacy', localOnly: true })
      assert(locked.localOnly && isLocalOnly())
      const state = await (await client(origin + '/api/state', { headers: { cookie } })).json()
      assert.equal(state.localOnly, true)
      assert.deepEqual(
        state.chatCatalog.map((item: { id: string }) => item.id),
        ['ollama/local'],
      )
      for (const key of secrets) assert(!JSON.stringify(state).includes(key))
      assert(providerConfig('ollama/local'))
      for (const kind of ['openai', 'anthropic', 'codex']) {
        assert.equal(row(locked, kind).ready, false)
        await call({ action: 'test', kind }, 403)
        await call({ action: 'save', kind, enabled: true }, 403)
      }
      for (const id of ['openai/gpt-4.1', 'anthropic/claude-sonnet-4-6', 'codex/chatgpt'])
        assert.equal(providerConfig(id), undefined)
      await call({}, 403, '/codex/login')
      assert.equal(calls.length, 2)
      for (const key of secrets) assert(!readFileSync(file, 'utf8').includes(key))
      const restored = await fresh()
      assert.equal(restored.isLocalOnly(), true)
      assert.equal(restored.providerConfig('ollama/local')?.model, 'qwen3:8b')
      assert.equal(restored.providerSecrets().includes(secret), false)
      await call({ action: 'remove', kind: 'anthropic' })
      assert(!providerSecrets().includes(secret))
      await call({ action: 'privacy', localOnly: false })
      assert.equal(providerConfig('anthropic/claude-sonnet-4-6'), undefined)
    },
  )
  await t.test(
    'Ollama requires a positive vision report for the saved model, never a matching name',
    async () => {
      const { canInspectImages, chatCatalog } = await import('../server/model')
      const local = 'ollama/local'
      let metadata: unknown = { capabilities: ['vision', 'tools'] }
      response = async (url) =>
        url === show
          ? Response.json(metadata)
          : Response.json({ models: [{ name: 'qwen3:8b' }, { name: 'vision:1' }] })
      const test = () => call({ kind: 'ollama', action: 'test' })
      await test()
      assert.equal(providerConfig(local)?.vision, true)
      assert.equal(canInspectImages(local), true)
      assert.equal(canInspectImages('lmstudio/local'), false)
      assert.equal(chatCatalog().find((m) => m.id === local)?.vision, true)
      assert.equal((await fresh()).providerConfig(local)?.vision, undefined)
      metadata = { remote_model: 'hosted', capabilities: ['vision'] }
      await call({ kind: 'ollama', action: 'save', enabled: true, model: 'vision:1' }, 400)
      assert.equal(canInspectImages(local), true)
      await call({ kind: 'ollama', action: 'save', enabled: true, model: 'qwen3:8b' }, 400)
      assert.equal(canInspectImages(local), false)
      metadata = { capabilities: ['completion', 'tools'] }
      await call({ kind: 'ollama', action: 'save', enabled: true, model: 'vision:1' })
      assert.equal(canInspectImages(local), false)
      for (metadata of [
        { capabilities: 'vision' },
        { capabilities: ['vision', 1] },
        { model: 'wrong', capabilities: ['vision'] },
        {},
      ]) {
        await test()
        assert.equal(canInspectImages(local), false)
        assert.equal(providerConfig(local)?.model, 'vision:1')
      }
      metadata = { remote_host: 'cloud', capabilities: ['vision'] }
      await test()
      assert.equal(providerConfig(local), undefined)
      metadata = {}
      await call({ kind: 'ollama', action: 'save', enabled: true, model: 'qwen3:8b' })
    },
  )
  await t.test(
    'private diagnostics, redirects, failed status and oversized responses never leak provider data',
    async () => {
      response = async () => new Response(secret, { status: 401 })
      const failed = await call({ action: 'test', kind: 'openai' })
      assert.equal(row(failed, 'openai').ready, false)
      assert.equal(providerConfig('openai/gpt-4.1'), undefined)
      response = async () => {
        throw Error(secret)
      }
      await call({ action: 'test', kind: 'openai' })
      response = async () => new Response('x'.repeat(524289))
      const invalid = await call({ action: 'test', kind: 'ollama' })
      assert.equal(row(invalid, 'ollama').ready, false)
      assert.equal(providerConfig('ollama/local'), undefined)
      assert(calls.every((c) => c.redirect === 'error'))
    },
  )
  await t.test('late discovery cannot overwrite a privacy change', async () => {
    let started!: () => void, release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = new Promise<void>((resolve) => {
      started = resolve
    })
    response = async () => {
      started()
      await gate
      return Response.json({ models: [{ name: 'replacement' }] })
    }
    const update = call({ kind: 'ollama', action: 'save', enabled: true, model: 'replacement' }, 409)
    await pending
    try {
      await call({ action: 'privacy', localOnly: true })
    } finally {
      release()
    }
    await update
    assert.equal(isLocalOnly(), true)
    assert.equal(row(await call(), 'ollama').model, 'qwen3:8b')
    await call({ action: 'privacy', localOnly: false })
  })
  await t.test('remember uses Windows current-user protection or refuses persistence', async () => {
    const save = { action: 'save', kind: 'anthropic', enabled: true, key: protectedKey, remember: true }
    if (process.platform !== 'win32') {
      await call(save, 400)
      return
    }
    await call({ ...save, key: protectedKey + '\n' + protectedKey }, 400)
    const persisted = await call(save)
    assert.match(JSON.parse(readFileSync(file, 'utf8')).anthropic.encrypted, /^[a-f0-9]{64,}$/i)
    assert.equal(row(persisted, 'anthropic').storage, 'windows')
    assert(!readFileSync(file, 'utf8').includes(protectedKey))
    const restored = await fresh()
    assert(restored.providerConfig('anthropic/claude-haiku-4-5')?.key === protectedKey)
    await call({ action: 'remove', kind: 'anthropic' })
    assert.equal((await fresh()).providerSecrets().includes(protectedKey), false)
  })
  await t.test('standalone privacy check reads only the workspace policy without the store', async () => {
    const root = process.cwd()
    const cli: typeof providers = await import('../server/providers.ts?test=' + randomUUID())
    const base = join(directory, 'cli')
    const destination = join(base, '.data', 'workspace', 'providers')
    mkdirSync(destination, { recursive: true })
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    try {
      process.chdir(base)
      delete process.env.LASERLAB_TEST
      assert.equal(cli.isLocalOnly(), false)
      for (const localOnly of [true, false]) {
        writeFileSync(join(destination, 'connections.json'), JSON.stringify({ ...stored, localOnly }))
        assert.equal(cli.isLocalOnly(), localOnly)
      }
      writeFileSync(join(destination, 'connections.json'), '{')
      assert.equal(cli.isLocalOnly(), true)
    } finally {
      process.env.LASERLAB_TEST = '1'
      process.chdir(root)
    }
  })
  await t.test('invalid private settings leave hosted access blocked', async () => {
    writeFileSync(file, '{')
    const restored = await fresh()
    assert.equal(restored.isLocalOnly(), true)
    assert.equal(restored.providerConfig('openai/gpt-4.1'), undefined)
  })
})
