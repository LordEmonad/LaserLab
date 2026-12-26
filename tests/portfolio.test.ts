import { testWorkspace } from './testWorkspace'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import express from 'express'
import type { BatchView } from '../portfolio'
import type { Item } from '../server/portfolio'
import { packageRanges, sharedPackages } from '../server/sharedPackages'

test('cross-project libraries exclude private identifiers and registry addresses', () => {
  const root = new Map([
    [
      'package.json',
      JSON.stringify({
        dependencies: {
          three: '^0.181.0',
          '@local/studio': '1.0.1',
          react: 'https://example.org/secret',
          next: '16.1.0',
        },
      }),
    ],
  ])
  const packages = packageRanges(root)
  assert.deepEqual(packages, { three: '^0.181.0', next: '16.1.0' })
  assert.deepEqual(
    sharedPackages([
      { name: 'A', packages },
      { name: 'B', packages: { three: '~0.180.0' } },
    ]),
    [
      {
        name: 'three',
        targets: [
          { name: 'A', range: '^0.181.0' },
          { name: 'B', range: '~0.180.0' },
        ],
      },
    ],
  )
})

test('serial and adaptive portfolios preserve requests, synthesis, shared spending and cancellation', async (t) => {
  const project = resolve('tests/fixtures', 'suite-' + randomUUID())
  await mkdir(project)
  await writeFile(resolve(project, 'main.js'), 'export const label = "hello";\n')
  const before = { flag: process.env.LASERLAB_TEST, key: process.env.FORTYTWO_API_KEY }
  process.env.LASERLAB_TEST = '1'
  process.env.FORTYTWO_API_KEY = 'synthetic-key-for-local-test'
  const native = globalThis.fetch
  const db = await import('../server/store')
  const { mountPortfolio, activePortfolio } = await import('../server/portfolio')
  const { cancel } = await import('../server/jobs')
  const workspace = testWorkspace(db.data)
  const app = express()
  app.use(express.json())
  const items: Item[] = ['alpha', 'missing', 'beta'].map((key) => ({
    key,
    group: 'Testing',
    coverage: 'Synthetic fixture',
    project: {
      kind: 'repository',
      target: key === 'missing' ? resolve(workspace, 'absent') : project,
      id: randomUUID(),
      name: key,
      environment: 'test',
      adapter: 'web',
      goals: 'Review a label',
    },
  }))
  mountPortfolio(app, async () => items)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port + '/api/portfolio'
  const call = (path = '', data?: unknown) =>
    native(
      origin + path,
      data
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
        : {},
    )
  let mode = 'valid',
    calls = 0,
    rollups = 0
  const sent: string[] = []
  let together = 0
  let unlock!: () => void
  const both = new Promise<void>((r) => {
    unlock = r
  })
  const payload = {
    keys: items.map((x) => x.key),
    model: true,
    effort: 'xhigh',
    optimize: true,
    comprehensive: false,
  }
  globalThis.fetch = async (url, opts) => {
    assert.equal(url, 'https://api.fortytwo.network/v1/chat/completions')
    assert.ok(db.spending().reserved > 0)
    calls++
    sent.push(String(opts?.body))
    if (mode === 'refusal') {
      mode = 'ok'
      return Response.json(
        { error: { code: 'concurrency_limit_exceeded' } },
        { status: 429, headers: { 'Retry-After': '1' } },
      )
    }
    if (mode === 'wait')
      return new Promise<Response>((_, reject) =>
        opts?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }),
      )
    const req = JSON.parse(String(opts?.body))
    const tool = req.tool_choice === 'required'
    const rollup = req.messages[0].content.includes('synthesizing')
    if (mode === 'parallel' && !tool && !rollup) {
      together++
      if (together === 2) unlock()
      await Promise.race([both, wait(6000, undefined, { ref: false })])
    }
    if (rollup) {
      rollups++
      assert.match(String(opts?.body), /alpha/)
      assert.match(String(opts?.body), /beta/)
      assert.doesNotMatch(String(opts?.body), /main\.js|synthetic-key-for-local-test/)
    }
    const result = {
      summary: rollup ? 'Suite analysis' : 'Single review',
      hypotheses: [],
      tests: ['Review text'],
      ...(rollup ? { patch: null } : { edits: [] }),
    }
    const delta = tool
      ? {
          tool_calls: [
            { id: 'c', index: 0, function: { name: 'inspect_repo', arguments: '{"ids":["S1"]}' } },
          ],
        }
      : { content: JSON.stringify(result) }
    const frames = [
      { choices: [{ delta, finish_reason: tool ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } },
    ]
    return new Response(
      frames.map((x) => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
  }
  t.after(async () => {
    if (activePortfolio()) await call('/' + activePortfolio() + '/cancel', {})
    for (const r of db.history()) if (['running', 'queued'].includes(r.status)) cancel(r.id)
    for (let i = 0; i < 400 && activePortfolio(); i++) await wait(50)
    globalThis.fetch = native
    server.closeAllConnections()
    server.close()
    db.close()
    if (before.flag === undefined) delete process.env.LASERLAB_TEST
    else process.env.LASERLAB_TEST = before.flag
    if (before.key === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = before.key
    await rm(workspace, { recursive: true, force: true, maxRetries: 3 })
    await rm(project, { recursive: true, force: true, maxRetries: 3 })
  })
  async function finish(id: string): Promise<BatchView> {
    for (let i = 0; i < 600 && activePortfolio(); i++) await wait(100)
    assert.equal(activePortfolio(), undefined)
    return (await call('/' + id)).json()
  }
  assert.equal((await (await call()).json()).targets.length, 3)
  assert.equal((await call('', payload)).status, 400)
  assert.equal(calls, 0)
  db.configure({ ...db.settings(), budget: 200 })
  assert.equal((await call('', { ...payload, keys: ['outside'] })).status, 400)
  assert.equal((await call('', { ...payload, keys: ['alpha', 'alpha'] })).status, 400)
  const start = await call('', payload)
  assert.equal(start.status, 202)
  const { id } = await start.json()
  assert.equal((await call('', payload)).status, 409)
  const result = await finish(id)
  assert.equal(result.status, 'partial')
  assert.deepEqual(
    result.projects.map((p) => p.status),
    ['completed', 'failed', 'completed'],
  )
  assert.equal(result.synthesis?.summary, 'Suite analysis')
  assert.equal(result.tokens, 5500)
  assert.ok(Math.abs(result.cost - db.spending().spent) < 1e-8)
  assert.equal(result.reserved, 0)
  assert.equal(rollups, 1)
  assert.equal(calls, 5)
  const report = await call('/' + id + '/report')
  assert.match(report.headers.get('content-disposition') ?? '', /attachment/)
  assert.match(await report.text(), /Suite analysis/)
  const local = await call('', { ...payload, keys: ['beta'], model: false })
  const view = await finish((await local.json()).id)
  assert.equal(view.status, 'completed')
  assert.equal(view.cost, 0)
  assert.equal(calls, 5)
  mode = 'wait'
  const final = await call('', payload)
  const last = (await final.json()).id
  for (let i = 0; i < 300 && calls === 5; i++) await wait(50)
  assert.equal(calls, 6)
  assert.equal((await call('/' + last + '/cancel', {})).status, 202)
  const stopped = await finish(last)
  assert.equal(stopped.status, 'cancelled')
  assert.deepEqual(
    stopped.projects.map((p) => p.status),
    ['cancelled', 'pending', 'pending'],
  )
  assert.equal(stopped.synthesisRun, undefined)
  assert.equal(calls, 6)
  assert.ok(stopped.reserved > 0)
  const auto = { ...payload, parallel: 'auto' }
  assert.equal((await call('', { ...auto, parallel: 'unbounded' })).status, 400)
  mode = 'parallel'
  const pos = sent.length
  const simultaneous = await finish((await (await call('', auto)).json()).id)
  assert.equal(simultaneous.capacity?.peak, 2)
  assert.equal(simultaneous.capacity?.active, 0)
  assert.equal(simultaneous.status, result.status)
  assert.deepEqual(
    simultaneous.projects.map((p) => [p.name, p.checks, p.status, p.summary]),
    result.projects.map((p) => [p.name, p.checks, p.status, p.summary]),
  )
  assert.deepEqual(
    sent.slice(pos).sort(),
    sent.slice(0, 5).sort(),
    'Serial and auto must send identical evidence, model options and synthesis',
  )
  assert.equal(simultaneous.cost, result.cost)
  assert.equal(simultaneous.tokens, result.tokens)
  assert.equal(simultaneous.reserved, 0)
  assert.equal(rollups, 2)
  mode = 'refusal'
  const beforeRetry = sent.length
  const retryAt = Date.now()
  const retried = await finish((await (await call('', auto)).json()).id)
  assert.ok(Date.now() - retryAt >= 1000)
  assert.equal(retried.capacity?.throttles, 1)
  assert.equal(retried.capacity?.limit, 1)
  assert.equal(retried.cost, result.cost)
  assert.equal(retried.reserved, 0)
  assert.equal(sent.length - beforeRetry, 6)
  assert.deepEqual(sent.slice(beforeRetry + 1).sort(), sent.slice(0, 5).sort())
  mode = 'wait'
  const concurrentStop = (await (await call('', auto)).json()).id
  const numBefore = sent.length
  for (let i = 0; i < 300 && sent.length < numBefore + 2; i++) await wait(50)
  const live: BatchView = await (await call('/' + concurrentStop)).json()
  assert.equal(live.workers?.length, 2)
  assert.equal(live.capacity?.active, 2)
  assert.ok(live.reserved > 1.17)
  assert.equal(cancel(live.workers![1].runId), 'cancelling')
  const cancelled = await finish(concurrentStop)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.capacity?.active, 0)
  assert.deepEqual(
    cancelled.projects.map((p) => p.status),
    ['cancelled', 'failed', 'cancelled'],
  )
  assert.equal(cancelled.synthesisRun, undefined)
  assert.equal(cancelled.reserved, live.reserved)
  assert.equal(rollups, 3)
  const interrupted = { ...db.portfolios()[0], id: randomUUID(), status: 'running' as const, end: undefined }
  db.savePortfolio(interrupted)
  db.recover()
  assert.equal(db.portfolios()[0].status, 'interrupted')
  assert.throws(() => db.archiveCancelled(id))
  const ledgerBefore = db.spending(),
    startsBefore = db.recentRequests('fortytwo/laser-blue')
  assert.equal(db.archiveCancelled(concurrentStop), 2)
  assert.equal(
    db.portfolios().some((b) => b.id === concurrentStop),
    false,
  )
  assert.equal(
    db.history().some((r) => r.plan.portfolioId === concurrentStop),
    false,
  )
  assert.equal(db.read(live.workers![0].runId), undefined)
  assert.deepEqual(db.spending(), ledgerBefore)
  assert.deepEqual(db.recentRequests('fortytwo/laser-blue'), startsBefore)
  assert.equal(db.projects().length, 2)
})
