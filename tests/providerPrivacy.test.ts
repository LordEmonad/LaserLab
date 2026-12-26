import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import express from 'express'
import type { ControlSession } from '../control'
import { mediaProcessEnv } from '../server/mediaProcessEnv'
import { testWorkspace } from './testWorkspace'

process.env.LASERLAB_TEST = '1'
process.env.FORTYTWO_API_KEY = randomUUID()
process.env.IMGN_API_KEY = randomUUID()
process.env.IMGN_API_SECRET = randomUUID()
process.env.ANTHROPIC_API_KEY = randomUUID()
process.env.CODEX_API_KEY = randomUUID()
delete process.env.OPENAI_API_KEY

test('offline speech and video workers receive only the environment they need', () => {
  const previous = ['OPENAI_API_KEY', 'HF_TOKEN', 'HF_HUB_CACHE'].map(
    (name) => [name, process.env[name]] as const,
  )
  try {
    process.env.OPENAI_API_KEY = randomUUID()
    process.env.HF_TOKEN = randomUUID()
    process.env.HF_HUB_CACHE = 'custom-cache'
    for (const tool of ['ffmpeg', 'speech'] as const) {
      const child = spawnSync(
        process.execPath,
        ['-e', 'console.log(JSON.stringify(Object.keys(process.env)))'],
        {
          windowsHide: true,
          encoding: 'utf8',
          env: mediaProcessEnv(tool),
        },
      )
      assert.equal(child.status, 0)
      const names: string[] = JSON.parse(child.stdout)
      assert(!names.some((n) => /API_KEY|API_SECRET|TOKEN|PROXY|LASERLAB/i.test(n)))
      assert.equal(names.includes('HF_HUB_CACHE'), tool === 'speech')
    }
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('credentials and local-only rules reach audits, actions, creative briefs and Katana', async (t) => {
  const request = globalThis.fetch
  let outbound = 0
  globalThis.fetch = async () => {
    outbound++
    throw Error('No external transport in this test')
  }
  const store = await import('../server/store')
  testWorkspace(store.data)
  t.after(async () => {
    globalThis.fetch = request
    store.close()
    await rm(testWorkspace(store.data), { recursive: true, force: true })
  })
  const { mountProviders } = await import('../server/providers')
  const { mountImgn } = await import('../server/imgn')
  const { planControl } = await import('../server/controlPlan')
  const { enqueue } = await import('../server/jobs')
  const { analyze, modelReady } = await import('../server/model')
  const { sensitiveText } = await import('../server/repoSource')
  const { redact, excerpt } = await import('../server/modelPrivacy')
  const { pinOrigin } = await import('../server/engineNet')
  const { createLocalDraft } = await import('../server/localDraft')
  const { acceptBrief } = await import('../server/mediaDirector')
  const { hasProviderSecret } = await import('../server/providerPrivacy')

  const key = 'violet+' + randomUUID().slice(0, 12) + '/29='
  const app = express()
  app.use(express.json())
  mountProviders(app, store)
  let catalogs = 0,
    submits = 0
  let duringCatalog: (() => Promise<void>) | undefined
  mountImgn(app, {
    async catalog() {
      catalogs++
      await duringCatalog?.()
      return [
        { id: 'paint', name: 'Paint', kind: 'image' },
        { id: 'write', name: 'Write', kind: 'text' },
      ]
    },
    async generate(_credentials, task) {
      submits++
      if (task.kind === 'image')
        return { status: 'complete', urls: ['https://cdn.imgnai.com/image.png'], credits: 0 }
      return { status: 'complete', text: 'Hidden ' + key, credits: 0 }
    },
    async poll() {
      throw Error('Unexpected polling')
    },
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const base = 'http://127.0.0.1:' + addr.port + '/api/'
  async function post(path: string, payload: object, status = 200) {
    const response = await request(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const raw = await response.text()
    assert(!raw.includes(key))
    assert.equal(response.status, status, path)
    return JSON.parse(raw)
  }
  const privacy = async (localOnly: boolean) => {
    await post('providers', { action: 'privacy', localOnly })
  }
  const generate = (kind = 'text', prompt = 'A bright noon') => ({
    id: randomUUID(),
    kind,
    model: kind === 'image' ? 'paint' : 'write',
    paid: true,
    prompt,
    revision: store.studioConfig().revision,
  })
  const session: ControlSession = {
    id: randomUUID(),
    revision: 1,
    target: { kind: 'demo', value: '' },
    log: [],
    view: { title: 'Test', text: 'Play', controls: [{ role: 'button', id: 'a1', label: 'Play' }] },
  }
  const ask = (goal: string) => planControl(session, goal, false, AbortSignal.timeout(1000))
  const count = () => store.db.prepare('SELECT count(*) AS n FROM imgn_submissions').get()?.n
  await post('providers', { action: 'save', kind: 'openai', enabled: true, key })
  await post('imgn/settings', { enabled: true, revision: store.studioConfig().revision })
  await post('imgn/preferences', {
    revision: store.studioConfig().revision,
    values: { ...store.studioConfig().values, chat: 'fortytwo/laser-blue' },
  })
  await t.test('session, environment and URL-encoded keys do not reach other tools', async () => {
    for (const value of [
      key,
      encodeURIComponent(key),
      process.env.ANTHROPIC_API_KEY!,
      process.env.IMGN_API_KEY!,
    ]) {
      assert(sensitiveText('file ' + value))
      assert(!redact('log ' + value, '').includes(value))
      assert(!excerpt('<p>' + value + '</p>', '').includes(value))
      assert.throws(
        () =>
          createLocalDraft({
            prompt: 'Make a video prompt locally about ' + value,
            consistency: true,
            montage: false,
          }),
        /credentials/,
      )
      await post('imgn/generate', generate('image', 'Sky ' + value), 400)
    }
    const draft = createLocalDraft({
      prompt: 'Make me a video prompt for a lighthouse locally',
      consistency: true,
      montage: false,
    })
    const chat = { id: randomUUID(), title: 'Example', turns: [draft], updated: Date.now() }
    assert.throws(
      () =>
        acceptBrief(
          chat,
          JSON.stringify({
            kind: 'video',
            brief: 'A lighthouse shines out through the gathering winter fog over the reef. ' + key,
          }),
        ),
      /usable creative brief/,
    )
    await assert.rejects(
      pinOrigin('https://example.invalid/' + encodeURIComponent(key), false),
      /credentials/,
    )
    await assert.rejects(ask('Play ' + key), /non-sensitive/)
    assert.equal(catalogs, 0)
    assert.equal(count(), 0)
  })
  await t.test('switching privacy during discovery blocks submission before a credit hold', async () => {
    duringCatalog = () => privacy(true)
    await post('imgn/generate', generate(), 403)
    duringCatalog = undefined
    await post('imgn/generate', generate(), 403)
    assert.equal(catalogs, 1)
    assert.equal(submits, 0)
    assert.equal(count(), 0)
  })
  await t.test('Fortytwo work is refused before any reservation or observed page is sent', async () => {
    assert(!modelReady())
    await assert.rejects(ask('Press Play'), /local-only/i)
    assert.throws(
      () =>
        enqueue(
          {
            id: randomUUID(),
            name: 'Test',
            adapter: 'web',
            environment: 'test',
            goals: 'Check',
            target: 'demo',
          },
          {
            models: ['fortytwo/laser-blue'],
            devices: ['desktop'],
            effort: 'low',
            repeats: 1,
            source: false,
            vision: false,
            optimize: false,
          },
        ),
      /local-only/i,
    )
    const audit = await analyze({ evidence: { samples: [] }, budgetUsd: 1 })
    assert(audit.error)
    assert.equal(audit.usage.calls, 0)
    assert.deepEqual(store.spending(), { spent: 0, reserved: 0 })
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM chat_usage').get()?.n, 0)
    assert.equal(store.history().length, 0)
  })
  await t.test('the standalone Fortytwo checker also honors persisted local-only mode', async () => {
    const cli = join(testWorkspace(store.data), 'cli')
    const directory = join(cli, '.data', 'workspace', 'providers')
    await mkdir(directory, { recursive: true })
    await copyFile(join(store.data, 'providers', 'connections.json'), join(directory, 'connections.json'))
    const script = new URL('../server/check-provider.ts', import.meta.url)
    const output = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        'globalThis.fetch = () => process.exit(2); await import(' + JSON.stringify(script.href) + ')',
      ],
      { cwd: cli, env: mediaProcessEnv('ffmpeg'), windowsHide: true, encoding: 'utf8', timeout: 10000 },
    )
    assert.equal(output.status, 1)
    assert.match(output.stderr, /local-only mode/i)
  })
  await t.test('local-only blocks new hosted defaults but permits reviewed image jobs', async () => {
    const prior = store.studioConfig()
    await post('imgn/preferences', { revision: prior.revision, values: { ...prior.values, seconds: 10 } })
    const { revision, values } = store.studioConfig()
    assert.equal(values.chat, 'fortytwo/laser-blue')
    assert.equal(values.seconds, 10)
    for (const chat of ['imgn', 'codex/chatgpt', 'openai/gpt-4.1'])
      await post('imgn/preferences', { revision, values: { ...values, chat } }, 403)
    await post('imgn/preferences', { revision, values: { ...values, chat: 'ollama/local' } })
    const image = await post('imgn/generate', generate('image'))
    assert.equal(image.status, 'complete')
    assert.equal(submits, 1)
  })
  await t.test('provider echoes are hidden and a removed session key is released', async () => {
    await privacy(false)
    const result = await post('imgn/generate', generate())
    assert.equal(result.status, 'failed')
    assert.match(result.error, /private information/)
    await post('providers', { action: 'remove', kind: 'openai' })
    assert(!hasProviderSecret(key))
  })
  assert.equal(outbound, 0)
})
