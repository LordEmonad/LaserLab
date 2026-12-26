import { testWorkspace } from './testWorkspace'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import type { Run, State } from '../shared.ts'

// One intentionally absent lang attribute. The page never contacts an external origin.
const fixture = [
  '<!doctype html>',
  '<html>',
  '<head><meta charset="utf-8"><title>Audit fixture</title></head>',
  '<body><!-- omit-private-comment --><main><h1>Test page</h1></main></body>',
  '</html>',
].join('\n')
const mockKey = 'test-only-provider-key'
const models = ['fortytwo/laser-blue', 'deepseek/deepseek-v4.1-flash-1214']
type Call = { model: string; messages: unknown[]; tool_choice: string }

// Substitute only the external provider. The browser, storage, job runner, model
// client, data streaming, patching, approval and reports are the production code.
function providerReply(call: Call) {
  const analyzing = call.tool_choice !== 'required'
  const patch =
    call.model === models[0]
      ? {
          target: 'T1',
          attribute: 'lang',
          value: 'en',
          benefit: 'Declare English',
          risk: 'Check translated pages',
        }
      : null
  const delta = analyzing
    ? {
        reasoning: 'omit-private-reasoning',
        content: JSON.stringify({
          summary: 'Mock analysis of document language',
          hypotheses: [],
          tests: ['Check language'],
          patch,
        }),
      }
    : {
        tool_calls: [
          {
            index: 0,
            id: 'fixture',
            type: 'function',
            function: { name: 'inspect_index', arguments: '{"file":"index.html"}' },
          },
        ],
      }
  const frames = [
    { model: call.model, choices: [{ delta, finish_reason: analyzing ? 'stop' : 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } },
  ]
  return new Response(
    frames.map((x) => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )
}

test('private API · real browser verification and two-model benchmark with simulated Fortytwo responses', async (t) => {
  const nativeFetch = globalThis.fetch
  const oldKey = process.env.FORTYTWO_API_KEY
  const oldMode = process.env.LASERLAB_TEST
  const target = resolve('tests/fixtures', 'api-' + randomUUID())
  await mkdir(target)
  const calls: Call[] = []
  process.env.LASERLAB_TEST = '1'
  delete process.env.FORTYTWO_API_KEY
  const db = await import('../server/store.ts')
  const workspace = testWorkspace(db.data)
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.fortytwo.network/v1/chat/completions')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + mockKey)
    assert.ok(db.spending().reserved > 0, 'Persist a reservation before calling the provider')
    const call: Call = JSON.parse(String(init?.body))
    calls.push(call)
    return providerReply(call)
  }
  const { createApp } = await import('../server/app.ts')
  const { cancel } = await import('../server/jobs.ts')
  const server = createApp().listen(0, '127.0.0.1')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>((end) => server.close(() => end()))
    const busy = () => db.history().filter((r) => ['queued', 'running'].includes(r.status))
    for (const run of busy()) cancel(run.id)
    for (let i = 0; i < 400 && busy().length; i++) await wait(100)
    db.close()
    globalThis.fetch = nativeFetch
    if (oldKey === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = oldKey
    if (oldMode === undefined) delete process.env.LASERLAB_TEST
    else process.env.LASERLAB_TEST = oldMode
    await rm(target, { recursive: true, force: true, maxRetries: 3 })
    await rm(workspace, { recursive: true, force: true, maxRetries: 3 })
  })

  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  let cookie = ''
  async function request(path: string, body?: object, auth = true) {
    assert.ok(path.startsWith('/'))
    const headers = new Headers()
    if (body !== undefined) {
      headers.set('origin', origin)
      headers.set('content-type', 'application/json')
    }
    if (auth && cookie) headers.set('cookie', cookie)
    return nativeFetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
  }
  async function json<T = { id: string }>(path: string, body?: object): Promise<T> {
    const response = await request(path, body)
    assert.equal(response.status, 200, path)
    return response.json()
  }
  async function finished(path: string): Promise<Run> {
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      const run = await json<Run>(path)
      if (!['running', 'queued'].includes(run.status)) return run
      await wait(100)
    }
    throw Error('Timed out waiting for a job')
  }
  const file = join(target, 'index.html')
  await writeFile(file, fixture)
  const key = (await readFile(join(workspace, 'access.txt'), 'utf8')).trim()
  assert.equal((await request('/api/state')).status, 401)
  assert.equal((await request('/session', { key: 'x'.repeat(64) })).status, 401)
  const login = await request('/session', { key })
  assert.equal(login.status, 200)
  const setCookie = login.headers.get('set-cookie')!
  assert.match(setCookie, /HttpOnly/i)
  assert.match(setCookie, /SameSite=Strict/i)
  cookie = setCookie.split(';')[0]
  for (const source of ['', 'https://unauthorized.example']) {
    const headers = new Headers({ cookie, 'content-type': 'application/json' })
    if (source) headers.set('origin', source)
    const result = await nativeFetch(origin + '/api/settings', { method: 'POST', headers, body: '{}' })
    assert.equal(result.status, 403)
  }

  const events = await request('/api/events')
  assert.match(events.headers.get('content-type')!, /text\/event-stream/)
  const updates = events.body!.getReader()
  const readUpdate = async () => {
    let payload = ''
    while (!payload.includes('\n\n')) {
      const { value, done } = await updates.read()
      assert.equal(done, false)
      payload += new TextDecoder().decode(value)
    }
    assert.match(payload, /data: update/)
  }
  await readUpdate()
  const project = {
    name: 'Audit fixture',
    environment: 'Isolated test',
    target,
    goals: 'private test goal',
    adapter: 'web',
    authorized: true,
  }
  assert.equal((await request('/api/project', { ...project, authorized: false })).status, 400)
  const p = await json('/api/project', project)
  await readUpdate()
  await updates.cancel()

  const plan = {
    project: p.id,
    devices: ['desktop'],
    repeats: 1,
    models,
    effort: 'medium',
    source: true,
    vision: true,
    optimize: true,
  }
  assert.equal((await request('/api/run', plan)).status, 400)
  process.env.FORTYTWO_API_KEY = mockKey
  const initial = await json<State>('/api/state')
  assert.equal(initial.ready, true)
  assert.equal(initial.spent, 0)
  assert.equal((await request('/api/run', plan)).status, 400, 'No spending before budget is enabled')
  await json('/api/settings', { ...initial.settings, budget: null, perRun: null })
  const unlimited = (await json<State>('/api/state')).settings
  assert.equal(unlimited.budget, null)
  await json('/api/settings', { ...unlimited, budget: 1, perRun: 0 })
  assert.equal(
    (await request('/api/settings', unlimited)).status,
    409,
    'An old tab cannot restore unlimited spending',
  )
  assert.equal((await request('/api/settings', { ...unlimited, revision: undefined })).status, 409)
  assert.equal((await request('/api/run', plan)).status, 400, 'A legacy zero limit still disables paid runs')
  await json('/api/settings', { ...(await json<State>('/api/state')).settings, budget: 1, perRun: null })
  assert.equal((await json<State>('/api/state')).settings.perRun, null)
  assert.equal((await request('/api/run', { ...plan, models: [models[1]] })).status, 400)

  const runPath = '/api/runs/' + (await json('/api/run', plan)).id
  const queued = '/api/runs/' + (await json('/api/run', plan)).id
  assert.equal((await json<Run>(queued)).status, 'queued')
  await json(queued + '/cancel', {})
  assert.equal((await finished(queued)).status, 'cancelled')
  assert.equal((await request(runPath + '/review', { index: 0, decision: 'accepted' })).status, 409)
  const run = await finished(runPath)
  assert.equal(run.status, 'completed', run.error)
  await assert.rejects(stat(join(workspace, run.id, 'copies')), { code: 'ENOENT' })
  assert.equal(run.baseline.length, 1)
  assert.equal(run.results.length, 2)
  assert.deepEqual(
    run.results.map((r) => r.error),
    [undefined, undefined],
  )
  assert.deepEqual(
    calls.map((c) => c.model),
    [models[0], models[0], models[1], models[1]],
  )
  assert.deepEqual(calls[0].messages, calls[2].messages)
  assert.deepEqual(calls[1].messages, calls[3].messages)
  const observation = calls[1].messages.at(-1) as { content: { text: string }[] }
  assert.match(
    observation.content[0].text,
    /"coverage":\{"sampleCount":1,"samplesPerDevice":\{"desktop":1\}\}/,
  )
  assert.match(JSON.stringify(calls[1].messages), /data:image\/png;base64,/)
  assert.doesNotMatch(JSON.stringify(calls), /omit-private-comment|test-only-provider-key/)
  assert.deepEqual(
    run.results.map((r) => r.usage.calls),
    [2, 2],
  )
  assert.deepEqual(
    run.results.map((r) => [r.usage.input, r.usage.output]),
    [
      [2000, 200],
      [2000, 200],
    ],
  )
  assert.deepEqual(
    run.results.map((r) => r.usage.costUsd),
    [0.00063, 0.00042],
  )
  assert.equal(run.results[1].analysis?.patch, null)
  assert.equal(run.results[1].patchNote, 'Model returned no proposed change.')
  const state = await json<State>('/api/state')
  assert.equal(state.reserved, 0)
  assert.equal(state.spent.toFixed(6), '0.001050')
  const privateData = JSON.stringify([state, run])
  assert.ok(!privateData.includes(key))
  assert.doesNotMatch(privateData, /test-only-provider-key|omit-private-reasoning|omit-private-comment/)
  assert.equal(run.proposals.length, 1)
  const trial = run.proposals[0]
  assert.equal(trial.author, models[0])
  assert.ok(trial.verdict, trial.error)
  assert.ok(run.baseline[0].findings.some((f) => f.code === 'axe-html-has-lang'))
  assert.ok(!trial.samples[0].findings.some((f) => f.code === 'axe-html-has-lang'))
  assert.ok(trial.verdict.improvements.some((text) => text.includes('html-has-lang')))
  assert.equal(trial.verdict.pixels.desktop, 0)
  assert.equal(trial.verdict.verified, trial.verdict.regressions.length === 0)
  assert.equal(trial.decision, 'pending')
  assert.equal((await request(runPath + '/patch/0')).status, 404)
  const accept = { index: 0, decision: 'accepted' }
  const reject = { index: 0, decision: 'rejected' }
  // A busy test machine can trip timing guards. Test the actual browser
  // verdict and a separate test-only record for the opposite review gate.
  const other = structuredClone(run)
  other.id = randomUUID()
  other.results = []
  other.proposals[0].verdict!.verified = !trial.verdict.verified
  db.save(other)
  for (const review of [run, other]) {
    const path = '/api/runs/' + review.id
    const verified = review.proposals[0].verdict!.verified
    const result = await request(path + '/review', accept)
    assert.equal(result.status, verified ? 200 : 409)
    if (verified) {
      const patch = await request(path + '/patch/0')
      assert.equal(patch.status, 200)
      assert.match(await patch.text(), /\+<html lang="en">/)
    }
    await json(path + '/review', reject)
    assert.equal((await json<Run>(path)).proposals[0].decision, 'rejected')
    assert.equal((await request(path + '/patch/0')).status, 404)
  }
  assert.deepEqual(await readFile(file), Buffer.from(fixture))
  for (const name of [run.baseline[0].screenshot, run.baseline[0].trace]) {
    const path = runPath + '/evidence/' + name
    assert.equal((await request(path, undefined, false)).status, 401)
    const capture = await request(path)
    assert.equal(capture.status, 200)
    assert.ok((await capture.arrayBuffer()).byteLength > 100)
  }
  assert.equal((await request(runPath + '/evidence/not-collected.png')).status, 404)
  const report = await request(runPath + '/report?download=1')
  assert.match(report.headers.get('content-disposition')!, /attachment/)
  const full = await report.text()
  assert.match(full, /data:image\/png;base64,/)
  assert.match(full, /Mock analysis of document language/)
  assert.match(full, /Model returned no proposed change/)
  assert.doesNotMatch(full, /test-only-provider-key|omit-private-reasoning/)
  const { path } = await json<{ path: string }>(runPath + '/share', {})
  const shared = await request(path, undefined, false)
  assert.equal(shared.status, 200)
  assert.match(shared.headers.get('content-security-policy')!, /sandbox/)
  const summary = await shared.text()
  assert.match(summary, /Shared summary/)
  assert.doesNotMatch(
    summary,
    /data:image|private test goal|Mock analysis|test-only-provider-key|Model returned no proposed change/,
  )
  await json(runPath + '/share', { revoke: true })
  assert.equal((await request(path, undefined, false)).status, 404)

  const stop = '/api/runs/' + (await json('/api/run', { ...plan, models: [] })).id
  assert.equal((await json<Run>(stop)).status, 'running')
  const accepted = await request(stop + '/cancel', {})
  assert.equal(accepted.status, 202)
  assert.equal((await accepted.json()).status, 'cancelling')
  const cancelled = await finished(stop)
  assert.equal(cancelled.status, 'cancelled')
  assert.ok(cancelled.cancelRequestedAt)
  assert.equal((await json<{ status: string }>(stop + '/cancel', {})).status, 'cancelled')
  assert.equal((await request(runPath + '/cancel', {})).status, 409)
  assert.equal(cancelled.plan.source, false)
  assert.equal(cancelled.plan.vision, false)
  assert.equal(calls.length, 4)
  // Simulate a process exit after reserving a call, before settlement.
  const interrupted = {
    ...run,
    id: randomUUID(),
    status: 'running' as const,
    end: undefined,
    results: [
      {
        model: models[0],
        elapsedMs: 0,
        usage: { input: 0, cached: 0, output: 0, calls: 1, costUsd: 0, reservedUsd: 0.25 },
      },
    ],
  }
  db.save(interrupted)
  db.recover()
  const recovered = await json<Run>('/api/runs/' + interrupted.id)
  assert.equal(recovered.status, 'interrupted')
  assert.equal((await json<State>('/api/state')).reserved, 0.25)
  assert.deepEqual(recovered.baseline, run.baseline)
  assert.equal((await json<Run>(runPath)).status, 'completed')
})
