import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import type { RepoScan } from '../repository'
import type { Routine } from '../work'

process.env.LASERLAB_TEST = '1'
delete process.env.FORTYTWO_API_KEY
const store = await import('../server/store')
const { put, item, recoverJobs } = await import('../server/desk')
const { routineReview } = await import('../server/routineReview')
const { mountRoutines, tick } = await import('../server/routines')
const target = 'private/unshared-machine-folder'
const project = randomUUID()
const model = 'qwen/qwen4-35b-a3b'
const routine = (): Routine => ({
  title: 'Private title',
  project,
  target,
  id: randomUUID(),
  mode: 'verify',
  failureReview: true,
  model,
  budget: 0.09,
  enabled: true,
  rate: 'hourly',
  next: Date.now() + 3600000,
  remaining: 2,
  missed: 0,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
})
const failed: RepoScan = {
  checks: [{ name: 'Private test name', status: 'failed', detail: 'Private log' }],
  findings: ['TS2322', 'import-case', 'unit-failed', 'unit-failed', 'private text'].map((code) => ({
    file: 'private-source.ts',
    line: 7,
    code,
    severity: 'high',
    title: 'Private title',
    detail: 'Private source',
  })),
}

test('failure review transmits only fixed categories and counts in a new folderless prompt', () => {
  const original = routine()
  const r = routineReview(original, failed)
  assert(r)
  assert.equal(r.mode, 'prompt')
  assert.equal(r.model, model)
  assert.equal(r.budget, 0.09)
  assert(!r.project && !r.target && !r.failureReview)
  assert(!JSON.stringify(r).includes(project))
  assert.doesNotMatch(JSON.stringify(r), /private/i)
  assert.match(r.prompt!, /TS2322 × 1/)
  assert.match(r.prompt!, /failed QuickJS unit test × 2/)
  assert.match(r.prompt!, /relative import casing × 1/)
  assert.match(r.prompt!, /other diagnostic × 1/)
  assert.equal(original.target, target)
  assert.equal(original.mode, 'verify')
})

test('assertions and runtime exceptions are distinguished without passing through test names', () => {
  const finding = failed.findings[2]
  const review = routineReview(routine(), {
    ...failed,
    findings: [
      { ...finding, title: 'Unit test 1 failed an assertion' },
      { ...finding, title: 'Unit test 2 raised an exception' },
      { ...finding, title: 'Unit test 3 failed an assertion private' },
    ],
  })
  assert.match(review!.prompt!, /failed assertion × 1/)
  assert.match(review!.prompt!, /does not show assertion values or diffs/)
  assert.match(review!.prompt!, /unit test exception × 1/)
  assert.match(review!.prompt!, /failed QuickJS unit test × 1/)
  assert.doesNotMatch(review!.prompt!, /private/)
})

test('no review for ordinary checks, clean or inconclusive runs, or malformed approvals', () => {
  for (const status of ['passed', 'skipped'] as const)
    assert.equal(
      routineReview(routine(), { checks: [{ name: 'x', status, detail: '' }], findings: [] }),
      undefined,
    )
  assert.equal(routineReview({ ...routine(), failureReview: undefined }, failed), undefined)
  const bad: Partial<Routine>[] = [
    { prompt: 'send source' },
    { mode: 'replay' },
    { budget: 0 },
    { budget: 10.01 },
    { budget: NaN },
    { model: 'not available' },
    { target: undefined },
    { project: undefined },
    { allowGpu: true },
  ]
  for (const patch of bad)
    assert.throws(() => routineReview({ ...routine(), ...patch }, failed), /permissions/)
})

test('new, edited, resumed and manual reviews require explicit paid authorization and fresh revisions', async () => {
  store.saveProject({
    id: project,
    name: 'Synthetic',
    kind: 'repository',
    adapter: 'web',
    target,
    environment: 'test',
    goals: '',
  })
  const api = express.Router()
  let dispatched = 0
  mountRoutines(api, (input) => {
    dispatched++
    return { ...input, id: randomUUID(), status: 'queued', created: Date.now(), log: '', attempt: 1 }
  })
  const app = express()
  app.use(express.json())
  app.use(api)
  app.use(((_err, _req, res, _next) =>
    res.status(400).json({ error: 'refused' })) as express.ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  const post = async (path: string, body: object, expected = 200) => {
    const response = await fetch('http://127.0.0.1:' + addr.port + '/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, expected)
    return response.json()
  }
  try {
    const input = {
      title: 'Review',
      mode: 'verify',
      rate: 'once',
      next: Date.now() + 600000,
      remaining: 1,
      project,
      model,
      budget: 0.09,
      failureReview: true,
      paid: true,
    }
    for (const patch of [
      { paid: undefined },
      { mode: 'prompt', prompt: 'include everything' },
      { mode: 'replay' },
      { prompt: 'extra instructions' },
      { failureReview: undefined },
      { project: undefined },
      { model: undefined },
      { budget: 0 },
    ])
      await post('routine', { ...input, ...patch }, 400)
    const saved = await post('routine', input)
    const { id, revision } = saved
    await post('routine', { ...input, id, revision, paid: undefined }, 400)
    const act = (revision: string, action: string, paid?: boolean, expected = 200) =>
      post('routine-action', { id, revision, action, paid }, expected)
    await act(revision, 'run', undefined, 400)
    const paused = await act(revision, 'pause')
    await act(paused.revision, 'resume', undefined, 400)
    const resumed = await act(paused.revision, 'resume', true)
    await act(paused.revision, 'run', true, 400)
    await act(resumed.revision, 'run', true)
    await act(resumed.revision, 'run', true, 400)
    assert.equal(dispatched, 1)
    const current = item('routine', id).revision
    assert(current)
    await act(current, 'remove')
    assert.deepEqual(store.spending(), { spent: 0, reserved: 0 })
    assert.equal(store.chatList().length, 0)
  } finally {
    server.close()
    server.closeAllConnections()
  }
})

test('missed and interrupted workflows require human review instead of an automatic catch-up', () => {
  const now = Date.now()
  const late = put('routine', { ...routine(), rate: 'once', next: now - 300001, remaining: 1 })
  const active = put('routine', { ...routine(), next: now })
  const job = put('job', {
    id: randomUUID(),
    title: 'Review',
    status: 'running',
    routine: active.id,
    created: now,
    attempt: 1,
    log: '',
  })
  const unexpected = () => assert.fail('no duplicate run')
  tick(unexpected, now)
  const missed = item('routine', late.id)
  assert.equal(missed.missedAt, late.next)
  assert.equal(missed.missed, 1)
  assert.equal(missed.enabled, false)
  assert.match(missed.reason!, /late/)
  assert.match(item('routine', active.id).reason!, /another was active/)
  recoverJobs()
  assert.equal(item('job', job.id).status, 'interrupted')
  const paused = item('routine', active.id)
  assert.equal(paused.enabled, false)
  assert.equal(paused.remaining, 2)
  assert.match(paused.reason!, /restart/)
  tick(unexpected, now + 3600000)
  assert.equal(store.chatList().length, 0)
})
