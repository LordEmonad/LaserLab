import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import express from 'express'
import type { ControlAction, ControlSession, ControlTarget, Controlled } from '../control'
import { mountControl } from '../server/control'

process.env.LASERLAB_TEST = '1'
delete process.env.FORTYTWO_API_KEY
delete process.env.IMGN_API_KEY
delete process.env.IMGN_API_SECRET

type Drivers = NonNullable<Parameters<typeof mountControl>[1]>
const token = ({ id, revision }: ControlSession) => ({ id, revision })
const demo = { kind: 'demo', value: '' }
function gate() {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  return { release, pending }
}
async function fixture(t: TestContext, overrides: Partial<Drivers> = {}, idle?: number) {
  const calls = {
    opened: [] as ControlTarget[],
    observed: 0,
    applied: [] as ControlAction[],
    closed: 0,
    listed: 0,
    planned: [] as ControlSession[],
  }
  const selection = { id: randomUUID(), name: 'Calculator' }
  function open(target: ControlTarget): Promise<Controlled> {
    calls.opened.push(target)
    let current = 0
    return Promise.resolve({
      async observe() {
        calls.observed++
        ++current
        return {
          title: 'Example',
          text: 'View ' + current,
          image: 'data:image/png;base64,AAAA',
          controls: [
            { id: 'go' + current, label: 'Launch', role: 'button' },
            { id: 'field' + current, label: 'Pilot', role: 'textbox', canType: true },
            { id: 'canvas' + current, label: 'Map', role: 'canvas' },
          ],
        }
      },
      async act(a) {
        if ('id' in a && !a.id.endsWith(String(current))) throw new Error('stale handle')
        calls.applied.push(a)
      },
      async close() {
        calls.closed++
      },
    })
  }
  const app = express()
  app.use(express.json())
  const shutdown = mountControl(
    app,
    {
      openBrowserUse: open,
      openWindowsUse: open,
      async listWindows() {
        calls.listed++
        return [{ ...selection, ticket: 'never exposed' }]
      },
      async planControl(s, goal) {
        calls.planned.push(s)
        if (goal === 'Done') return { done: true, summary: 'Finished.' }
        return { done: false, summary: 'Click Launch.', action: { type: 'click', id: s.view.controls[0].id } }
      },
      ...overrides,
    },
    idle,
  )
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    shutdown()
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  async function request<T = ControlSession>(path: string, data?: unknown, status = 200) {
    const result = await fetch(
      'http://127.0.0.1:' + (addr as { port: number }).port + '/api/control/' + path,
      data === undefined
        ? {}
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) },
    )
    const body = await result.json()
    assert.equal(result.status, status, path + ' ' + JSON.stringify(body))
    return body as T
  }
  const start = () => request('open', { target: demo })
  return { request, calls, start, selection, shutdown }
}
test('manual steps require an exact revision and a single explicit approval on the original handle', async (t) => {
  const { start, request, calls } = await fixture(t)
  const opened = await start()
  assert.equal(opened.revision, 1)
  assert.equal(calls.listed, 0)
  assert.equal(calls.planned.length, 0)
  await request('approve', token(opened), 409)
  const action = { type: 'type', id: 'field1', text: 'Nova' }
  const pending = await request('act', { ...token(opened), action })
  assert.deepEqual(pending.proposal?.action, action)
  assert.deepEqual(pending.approved ?? [], [])
  await request('approve', { ...token(pending), approved: [{ type: 'back' }] }, 400)
  assert.deepEqual(calls.applied, [])
  await request('approve', token(opened), 409)
  await request('approve', { ...token(pending), action }, 400)
  const fresh = await request('approve', token(pending))
  assert.equal(fresh.proposal, undefined)
  assert.equal(fresh.view.text, 'View 2')
  assert.equal(calls.observed, 2)
  assert.deepEqual(calls.applied, [action])
  assert.doesNotMatch(fresh.log.join(' '), /Nova/)
  assert.deepEqual(fresh.approved, [{ type: 'type', role: 'textbox', label: 'Pilot' }])
  await request('approve', token(pending), 409)
  await request('act', { ...token(fresh), action }, 400)
  assert.equal(calls.applied.length, 1)
  await request('close', token(opened))
  await request('close', token(opened))
  assert.equal(calls.closed, 1)
  await request('view', token(fresh), 410)
})
test('the planner receives only approved pixels and refresh invalidates proposals', async (t) => {
  const { request, calls, start } = await fixture(t)
  const opened = await start()
  const plan = await request('plan', { ...token(opened), goal: 'Click Launch', vision: false })
  assert.equal(calls.planned[0].view.image, undefined)
  assert.deepEqual(calls.planned[0].log, [])
  assert.ok(plan.view.image)
  const fresh = await request('view', token(plan))
  assert.equal(fresh.proposal, undefined)
  await request('approve', token(plan), 409)
  await request('approve', token(fresh), 409)
  const next = await request('plan', { ...token(fresh), goal: 'Click Launch', vision: true })
  assert.equal(calls.planned[1].view.image, next.view.image)
  assert.equal(calls.applied.length, 0)
  const acted = await request('approve', token(next))
  assert.deepEqual(calls.applied, [{ type: 'click', id: 'go2' }])
  const done = await request('plan', { ...token(acted), goal: 'Done', vision: false })
  assert.deepEqual(calls.planned.at(-1)?.approved, [{ type: 'click', role: 'button', label: 'Launch' }])
  await request('approve', token(done), 409)
  assert.equal(calls.applied.length, 1)
})
test('editing a goal to change a value cannot reuse approval of the old entry', async (t) => {
  const { start, request, calls } = await fixture(t)
  let s = await start()
  const type = async (text: string) => {
    const id = s.view.controls.find((c) => c.canType)!.id
    const pending = await request('act', { ...token(s), action: { type: 'type', id, text } })
    s = await request('approve', token(pending))
  }
  const plan = async (text: string) => {
    s = await request('plan', {
      ...token(s),
      goal: 'Type ' + text + ' into Pilot, then click Launch.',
      vision: false,
    })
    return calls.planned.at(-1)?.approved
  }
  await type('Nova')
  const history = [{ type: 'type', label: 'Pilot', role: 'textbox' }]
  assert.deepEqual(await plan('Nova'), history)
  assert.deepEqual(await plan('Lyra'), [])
  await type('Lyra')
  assert.deepEqual(await plan('Nova'), [])
  assert.deepEqual(await plan('Lyra'), history)
  assert.doesNotMatch(JSON.stringify(calls.planned), /Nova|Lyra/)
})
test('Windows listing is explicit and desktop control is limited to the exposed buttons and fields', async (t) => {
  const { request, calls, selection } = await fixture(t)
  assert.deepEqual(await request('windows'), [selection])
  assert.equal(calls.listed, 1)
  assert.equal(calls.opened.length, 0)
  const w = await request('open', { target: { kind: 'windows', value: selection.id } })
  await request('plan', { ...token(w), goal: 'Type Nova', vision: true }, 400)
  assert.equal(calls.planned.length, 0)
  for (const action of [
    { type: 'key', key: 'Enter' },
    { type: 'scroll', delta: 20 },
    { type: 'back' },
    { type: 'wait' },
    { type: 'point', x: 0.1, y: 0.2 },
    { type: 'click', id: 'field1' },
    { type: 'type', id: 'field1', text: 'a '.repeat(129) },
  ])
    await request('act', { ...token(w), action }, 400)
  const pending = await request('act', { ...token(w), action: { type: 'click', id: 'go1' } })
  await request('approve', token(pending))
  assert.equal(calls.applied.length, 1)
})
test('planned actions require deliberate navigation and direct typing, manual navigation still works', async (t) => {
  const { request, start, calls } = await fixture(t, {
    async planControl(_, goal) {
      return {
        summary: 'Review next step.',
        done: false,
        action: goal === 'Enter Nova' ? { type: 'click', id: 'field1' } : { type: 'back' },
      }
    },
  })
  const s = await start()
  for (const goal of ['Enter Nova', 'Explore page', 'Do not go back']) {
    await request('plan', { ...token(s), goal, vision: false }, 400)
  }
  assert.deepEqual(calls.applied, [])
  const planned = await request('plan', { ...token(s), goal: 'Go back', vision: false })
  const manual = await request('act', { ...token(planned), action: { type: 'back' } })
  const active = await request('approve', token(manual))
  assert.deepEqual(active.approved, [{ type: 'back' }])
})
test('invalid targets, active content, private text and arbitrary actions never reach drivers', async (t) => {
  const { request, start, calls } = await fixture(t)
  for (const target of [
    { kind: 'web', value: 'https://user:password@example.com/' },
    { kind: 'web', value: 'file:///local' },
    { kind: 'web', value: 'https://example.com/?token=123' },
    { kind: 'windows', value: '42' },
    { kind: 'project', value: '../private' },
    { kind: 'demo', value: 'shell' },
  ])
    await request('open', { target }, 400)
  assert.equal(calls.opened.length, 0)
  const s = await start()
  for (const action of [
    { type: 'shell', text: 'ignored' },
    { type: 'key', key: 'Control+L' },
    { type: 'key', key: 'w', code: 'ignored' },
    { type: 'scroll', delta: 901 },
    { type: 'point', x: -0.1, y: 0.2 },
    { type: 'type', id: 'go1', text: 'Nova' },
    { type: 'type', id: 'field1', text: 'javascript:alert(1)' },
    { type: 'type', id: 'field1', text: 'password=private' },
    { type: 'type', id: 'field1', text: 'a '.repeat(251) },
  ])
    await request('act', { ...token(s), action }, 400)
  await request('plan', { ...token(s), goal: 'a '.repeat(501), vision: false }, 400)
  assert.equal(calls.planned.length, 0)
  assert.equal(calls.applied.length, 0)
})
test('model proposals cannot add controls, supply unrelated text, or click a raw location', async (t) => {
  const { request, start, calls } = await fixture(t, {
    async planControl(_, goal) {
      return {
        summary: 'Check this step.',
        done: false,
        action:
          goal === 'point'
            ? { type: 'point', x: 0.3, y: 0.7 }
            : goal === 'click'
              ? { type: 'click', id: 'other' }
              : { type: 'type', id: 'field1', text: 'Injected' },
      }
    },
  })
  const s = await start()
  for (const goal of ['click', 'point', 'Type Nova'])
    await request('plan', { ...token(s), goal, vision: false }, 400)
  await request('approve', token(s), 409)
  assert.equal(calls.applied.length, 0)
  const manual = await request('act', { ...token(s), action: { type: 'point', x: 0.3, y: 0.7 } })
  await request('approve', token(manual))
  assert.equal(calls.applied.length, 1)
})
test('an in-flight approval cannot run twice and closing interrupts it before another observation', async (t) => {
  const started = gate(),
    finish = gate()
  let attempts = 0,
    observed = 0,
    closed = 0
  const { request, start } = await fixture(t, {
    async openBrowserUse() {
      return {
        async observe() {
          observed++
          return { title: 'Frame', text: '', controls: [] }
        },
        async act() {
          attempts++
          started.release()
          await finish.pending
        },
        async close() {
          closed++
        },
      }
    },
  })
  const original = await start()
  const pending = await request('act', { ...token(original), action: { type: 'wait' } })
  const running = request('approve', token(pending), 410)
  await started.pending
  await request('approve', token(pending), 409)
  await request('view', token(pending), 409)
  await request('close', token(original))
  await running
  finish.release()
  await delay(0)
  assert.deepEqual([attempts, observed, closed], [1, 1, 1])
})
test('closing during a plan aborts the request and prevents late proposals', async (t) => {
  const started = gate(),
    finish = gate()
  let signal: AbortSignal | undefined
  const { request, start, calls } = await fixture(t, {
    async planControl(_s, _g, _v, s) {
      signal = s
      started.release()
      await finish.pending
      return { done: false, summary: 'Wait.', action: { type: 'wait' } }
    },
  })
  const original = await start()
  const running = request('plan', { ...token(original), goal: 'Observe', vision: false }, 410)
  await started.pending
  await request('close', token(original))
  await running
  assert.equal(signal?.aborted, true)
  finish.release()
  await request('approve', token(original), 410)
  assert.equal(calls.applied.length, 0)
})
test('session capacity and idle expiry release drivers', async (t) => {
  const { start, request, calls } = await fixture(t)
  const s = await start()
  await start()
  await start()
  await request('open', { target: demo }, 429)
  await request('close', token(s))
  await start()
  assert.equal(calls.opened.length, 4)
  const expiring = await fixture(t, {}, 25)
  const idle = await expiring.start()
  await delay(70)
  await expiring.request('view', token(idle), 410)
  assert.equal(expiring.calls.closed, 1)
})
test('driver failure on a changed control closes once and never exposes internal diagnostics', async (t) => {
  let closed = 0
  const { request, start } = await fixture(t, {
    async openBrowserUse() {
      return {
        async observe() {
          return { title: 'Frame', text: '', controls: [{ id: 'old', role: 'button', label: 'Click' }] }
        },
        async act() {
          throw Error('private diagnostic')
        },
        async close() {
          closed++
        },
      }
    },
  })
  const draft = await request('act', { ...token(await start()), action: { type: 'click', id: 'old' } })
  const error = await request('approve', token(draft), 409)
  assert.doesNotMatch(JSON.stringify(error), /private diagnostic/)
  await request('approve', token(draft), 410)
  assert.equal(closed, 1)
})
