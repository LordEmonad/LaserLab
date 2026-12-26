import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import express from 'express'
import { testWorkspace } from './testWorkspace'
import { chatProvider, exemptChat, isLocalChat } from '../chatRouting'
import { primeNaturalRoutine } from '../src/routineIntent'
import { takeRoutineDraft } from '../src/routineDraft'

test('routine drafts respect private routing and distinguish account usage from local', () => {
  for (const [model, local] of [
    ['ollama/local', true],
    ['lmstudio/local', true],
    ['codex/chatgpt', false],
    ['openai/gpt-4.1', false],
  ] as const) {
    assert.equal(isLocalChat(model), local)
    assert.equal(exemptChat(model), local || model === 'codex/chatgpt')
    primeNaturalRoutine('Schedule a private offline summary every day at noon', { model })
    const request = takeRoutineDraft()
    assert(request && 'action' in request && request.action === 'create')
    assert.equal(request.fields.model, model)
    assert.equal(!!request.fields.prompt, local)
    assert.equal('paid' in request.fields || 'approved' in request.fields, false)
    primeNaturalRoutine('Run local checks every day at 8am and summarize any failures offline', { model })
    const review = takeRoutineDraft()
    assert(review && 'action' in review && review.action === 'create')
    assert.equal(!!review.fields.failureReview, local)
    assert.equal(review.fields.budget, local ? 0 : undefined)
  }
})

test('chat aliases persist in preferences and routines with provider-specific approvals and local-only enforcement', async (t) => {
  process.env.LASERLAB_TEST = '1'
  for (const key of [
    'IMGN_API_KEY',
    'IMGN_API_SECRET',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'FORTYTWO_API_KEY',
  ])
    delete process.env[key]
  const request = globalThis.fetch
  const external = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected request'))
  const store = await import('../server/store')
  testWorkspace(store.data)
  t.after(() => store.close())
  const { CHAT_CATALOG, CHAT_MODELS, MODELS } = await import('../server/model')
  const { mountRoutines, tick } = await import('../server/routines')
  const { routineReview } = await import('../server/routineReview')
  const { mountProviders } = await import('../server/providers')
  const { mountImgn } = await import('../server/imgn')
  const { item, put } = await import('../server/desk')
  assert.deepEqual(
    CHAT_CATALOG.map((c) => c.id),
    [...CHAT_MODELS],
  )
  assert.equal(MODELS.length, 3)
  const app = express()
  app.use(express.json())
  mountProviders(app, store)
  mountImgn(app)
  mountRoutines(app, () => assert.fail('Never dispatch on save'))
  app.use(((_e, _req, res, _next) =>
    res.status(400).json({ error: 'invalid' })) as express.ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const post = async (path: string, body: object, status = 200) => {
    const response = await request('http://127.0.0.1:' + address.port + '/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, status, path)
    return response.json()
  }
  const project = randomUUID()
  store.saveProject({
    id: project,
    name: 'QA',
    kind: 'repository',
    adapter: 'web',
    target: 'private-test-folder',
    environment: 'test',
    goals: '',
  })
  const prefs = (chat: string) => {
    const { revision, values } = store.studioConfig()
    return { revision, values: { ...values, chat } }
  }
  const routine = {
    mode: 'prompt',
    title: 'Daily brief',
    prompt: 'Write a checklist.',
    rate: 'daily',
    next: Date.now() + 3600000,
    remaining: 3,
  }
  const paid = { paid: true, budget: 5 }
  const exempt = { approved: true, budget: 0 }
  const prefPath = 'api/imgn/preferences'
  for (const model of CHAT_MODELS) {
    assert.equal(
      chatProvider(model) === 'Fortytwo',
      MODELS.some((m) => model === m),
    )
    const previous = prefs(model)
    await post(prefPath, previous)
    await post(prefPath, previous, 409)
    assert.equal(store.studioConfig().values.chat, model)
    const approval = exemptChat(model) ? exempt : paid
    const base = { ...routine, model }
    await post('routine', { ...base, ...(exemptChat(model) ? paid : exempt) }, 400)
    await post('routine', { ...base, ...approval, paid: true, approved: true }, 400)
    await post('routine', { ...base, ...approval, budget: exemptChat(model) ? 0.01 : 0 }, 400)
    const saved = await post('routine', { ...base, ...approval })
    assert.equal(saved.model, model)
    assert.equal(saved.budget, approval.budget)
    assert(!('paid' in saved) && !('approved' in saved))
    assert.equal(item('routine', saved.id).model, model)
    const review = await post('routine', {
      ...base,
      mode: 'verify',
      project,
      failureReview: true,
      prompt: undefined,
      ...approval,
    })
    const sent = routineReview(review, {
      findings: [],
      checks: [{ name: 'private-check', status: 'failed', detail: 'private-log' }],
    })
    assert.equal(sent?.model, model)
    assert.equal(sent?.budget, approval.budget)
    assert.doesNotMatch(JSON.stringify(sent), /private-/)
    const { revision } = await post('routine-action', {
      id: review.id,
      revision: review.revision,
      action: 'pause',
    })
    const resume = { id: review.id, revision, action: 'resume' }
    await post('routine-action', resume, 400)
    await post(
      'routine-action',
      { ...resume, ...(exemptChat(model) ? { paid: true } : { approved: true }) },
      400,
    )
    await post('routine-action', { ...resume, ...(exemptChat(model) ? { approved: true } : { paid: true }) })
  }
  await post(prefPath, prefs('ollama/forged'), 400)
  await post('routine', { ...routine, ...exempt, model: 'ollama/forged' }, 400)
  const codexPrompt = { ...routine, ...exempt, model: 'codex/chatgpt', project }
  await post('routine', { ...codexPrompt, approved: undefined }, 400)
  await post('routine', { ...codexPrompt, project: randomUUID() }, 400)
  await post('routine', { ...codexPrompt, target: 'untrusted-folder' }, 400)
  const codex = await post('routine', codexPrompt)
  assert.equal(codex.project, project)
  assert.equal(codex.target, 'private-test-folder')
  assert.equal(codex.budget, 0)
  assert.equal(item('routine', codex.id).model, 'codex/chatgpt')
  assert(!('approved' in codex) && !('paid' in codex))
  const hosted = await post('routine', { ...routine, ...paid, model: 'openai/gpt-4.1' })
  await post('api/providers', { action: 'privacy', localOnly: true })
  await post('routine', codexPrompt, 400)
  await post('routine-action', { id: codex.id, revision: codex.revision, action: 'run' }, 400)
  await post('routine-action', { id: hosted.id, revision: hosted.revision, action: 'run' }, 400)
  put('routine', { ...hosted, next: Date.now() - 100 })
  let dispatched = false
  tick(() => {
    dispatched = true
    throw Error('unexpected dispatch')
  })
  assert(!dispatched)
  const paused = item('routine', hosted.id)
  assert.equal(paused.remaining, hosted.remaining)
  assert.equal(paused.enabled, false)
  assert.match(paused.reason!, /Local-only/)
  await post(prefPath, prefs('ollama/local'))
  await post(prefPath, prefs('codex/chatgpt'), 403)
  await post('routine', { ...routine, ...exempt, model: 'codex/chatgpt' }, 400)
  await post('routine', { ...routine, ...paid, model: 'anthropic/claude-sonnet-4-6' }, 400)
  await post('routine', { ...routine, ...exempt, model: 'lmstudio/local' })
  assert.deepEqual(store.spending(), { spent: 0, reserved: 0 })
  assert.equal(external.mock.callCount(), 0)
})
