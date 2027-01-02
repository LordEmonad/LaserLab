import assert from 'node:assert/strict'
import { once } from 'node:events'
import { resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'
import { testWorkspace } from './testWorkspace'

process.env.LASERLAB_TEST = '1'
process.env.FORTYTWO_API_KEY = 'test-only-never-send'
const { createApp, pass } = await import('../server/app')
const store = await import('../server/store')
testWorkspace(store.data)

const testTimeout = { timeout: 30_000 }
const usage = { prompt_tokens: 2000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 1000 } }
const cost = 225 + 4 + 180 // Laser Blue microdollars per successful response
type Call = { number: number; tools: string[]; messages: { role: string; content: string }[] }
type Reply = string | Response | { name: string; args: object }[]
const read = (offset: number) => ({ name: 'read_file', args: { path: 'index.html', offset, limit: 1 } })
const task = (description: string) => ({
  name: 'task',
  args: { description, prompt: 'Inspect ' + description },
})

function stream(reply: Reply, n: number) {
  if (reply instanceof Response) return reply
  const text = typeof reply === 'string'
  const delta = text
    ? { content: reply }
    : {
        tool_calls: reply.map(({ name, args }, index) => ({
          index,
          type: 'function',
          id: 'call_' + n + '_' + index,
          function: { name, arguments: JSON.stringify(args) },
        })),
      }
  const chunks = [
    { choices: [{ delta, finish_reason: text ? 'stop' : 'tool_calls' }] },
    { choices: [], usage },
  ]
  return new Response(
    chunks.map((c) => 'data: ' + JSON.stringify(c) + '\n\n').join('') + 'data: [DONE]\n\n',
    {
      headers: { 'Content-Type': 'text/event-stream' },
    },
  )
}

// Keep the request ceiling and timer in the fixture, outside the job's options.
async function run(
  t: TestContext,
  reply: (call: Call) => Reply | Promise<Reply>,
  {
    maxFixtureCalls = 12,
    perRun = null,
    extra = {},
  }: { maxFixtureCalls?: number; perRun?: number | null; extra?: object } = {},
) {
  store.configure({ ...store.settings(), budget: 10, perRun })
  const initial = store.spending()
  const server = createApp().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const local = global.fetch
  const login = await local(origin + '/session', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: pass() }),
  })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const api = async (path: string, body?: object) => {
    const r = await local(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin, cookie, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    const result = await r.json()
    assert.equal(r.status, 200, result.error)
    return result
  }
  let chat: Conversation | undefined
  t.after(async () => {
    try {
      if (chat && !store.readChat(chat.id)?.turns.at(-1)?.end)
        await api('chat/' + chat.id + '/stop', { turn: chat.turns[0].id })
    } finally {
      server.closeAllConnections()
      server.close()
      global.fetch = local
    }
  })
  const calls: Call[] = []
  let active = 0,
    peak = 0
  let problem: unknown
  global.fetch = async (url, init) => {
    peak = Math.max(peak, ++active)
    try {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const body = JSON.parse(String(init?.body))
      const call: Call = {
        number: calls.length + 1,
        tools: (body.tools ?? []).map((d: { function: { name: string } }) => d.function.name),
        messages: body.messages,
      }
      calls.push(call)
      assert(calls.length <= maxFixtureCalls, 'unexpected provider calls beyond the scripted test')
      return stream(await reply(call), call.number)
    } catch (e) {
      problem ??= e
      throw e
    } finally {
      active--
    }
  }
  const project = await api('project', {
    kind: 'repository',
    name: 'Persistent job',
    target: resolve('tests/fixtures/signal'),
    adapter: 'web',
    goals: '',
    environment: 'test',
    authorized: true,
  })
  chat = (await api('chat/send', {
    model: 'fortytwo/laser-blue',
    effort: 'medium',
    prompt: 'Inspect the library and verify the controls.',
    project: project.id,
    web: false,
    attachments: [],
    persistent: true,
    ...extra,
  })) as Conversation
  // Keep the test timeout independent of the simulated job clock.
  const start = performance.now()
  for (;;) {
    if (problem) throw problem
    const turn: ChatTurn = await api('chat/' + chat.id + '/live')
    if (turn.end) {
      if (problem) throw problem
      const saved = store.readChat(chat.id)
      assert.equal(saved?.turns.length, 1)
      assert.deepEqual(saved?.turns[0].job, turn.job)
      assert.equal(turn.usage.calls, calls.length)
      assert.equal(turn.job?.persistent, true)
      assert(turn.job.round >= 1)
      const final = store.spending()
      assert.equal(Math.round((final.spent - initial.spent) * 1e6), Math.round(turn.usage.cost * 1e6))
      assert.equal(Math.round((final.reserved - initial.reserved) * 1e6), Math.round(turn.usage.hold * 1e6))
      return { turn, calls, peak }
    }
    assert(performance.now() - start < 12000, 'persistent job did not stop')
    await wait(10)
  }
}

test(
  'the lead checks fresh evidence over six rounds until a standalone completion marker',
  testTimeout,
  async (t) => {
    const { turn, calls } = await run(t, ({ number }) => {
      if (number % 2) return [read((number + 1) / 2)]
      if (number === 12) return 'Verified all six lines.\nGOAL_DONE'
      return 'Checked line ' + number / 2 + '. Neither GOAL_DONE nor GOAL_BLOCKED has been established yet.'
    })
    assert.equal(calls.length, 12)
    assert.equal(turn.job?.round, 6)
    assert.equal(turn.job?.state, 'complete')
    assert.equal(turn.answer, 'Verified all six lines.')
    assert.equal(turn.job.yolo, false)
    assert.equal(turn.usage.cost, (12 * cost) / 1e6)
    assert.equal(turn.usage.hold, 0)
  },
)

test('identical conclusions without intervening work stop a loop', testTimeout, async (t) => {
  const { turn, calls } = await run(t, () => 'The controls require more investigation.')
  assert.equal(calls.length, 2)
  assert.equal(turn.job?.state, 'limited')
  assert.match(turn.error ?? '', /repeat|loop/i)
  assert.equal(turn.usage.hold, 0)
})

test('a busy loop of identical reads with unchanged results stops', testTimeout, async (t) => {
  const { turn, calls } = await run(t, () => [read(1)])
  assert.equal(calls.length, 3)
  assert.match(turn.error ?? '', /identical results/)
  assert.equal(turn.usage.hold, 0)
})
test('an empty response never spins up a paid retry', testTimeout, async (t) => {
  const { turn, calls } = await run(t, () => '   ')
  assert.equal(calls.length, 1)
  assert(turn.error)
  assert.equal(turn.usage.hold, 0)
})

test('a new tool result allows another review even when the wording matches', testTimeout, async (t) => {
  const { turn, calls } = await run(t, ({ number }) => {
    if (number === 2) return [read(1)]
    if (number === 4) return 'Checked the file.\nGOAL_DONE'
    return 'The controls require more investigation.'
  })
  assert.equal(calls.length, 4)
  assert.equal(turn.job?.round, 3)
  assert.equal(turn.job.state, 'complete')
  assert.equal(turn.answer, 'Checked the file.')
})

test(
  'an explicit blocker on the first request ends the job without paid verification',
  testTimeout,
  async (t) => {
    const { turn, calls } = await run(t, () => 'The requested controller is unavailable.\nGOAL_BLOCKED')
    assert.equal(calls.length, 1)
    assert.equal(turn.job?.state, 'blocked')
    assert.match(turn.answer, /controller is unavailable/)
    assert.doesNotMatch(turn.answer, /GOAL_BLOCKED/)
    assert.equal(turn.usage.hold, 0)
  },
)

test('a first-round success marker still requires a second assessment', testTimeout, async (t) => {
  const { turn, calls } = await run(t, ({ number }) =>
    number === 1 ? 'Everything looks good.\nGOAL_DONE' : 'Missing controller evidence.\nGOAL_BLOCKED',
  )
  assert.equal(calls.length, 2)
  assert.equal(turn.job?.state, 'blocked')
  assert.match(turn.answer, /Missing controller evidence/)
  assert.doesNotMatch(turn.answer, /GOAL_DONE|GOAL_BLOCKED/)
})

test('a lead completes a long sequence of distinct reads before verification', testTimeout, async (t) => {
  const { turn, calls } = await run(
    t,
    ({ number, messages }) => {
      if (number > 1 && number <= 33) {
        const result = JSON.parse(messages.at(-1)!.content)
        assert.equal(result.startLine, number - 1)
        assert.equal(result.endLine, number - 1)
      }
      if (number <= 32) return [read(number)]
      if (number === 33) return 'I have checked 32 lines.'
      return 'Verified the library controls.\nGOAL_DONE'
    },
    { maxFixtureCalls: 36 },
  )
  assert.equal(calls.length, 34)
  assert.equal(turn.job?.state, 'complete')
  assert.equal(turn.answer, 'Verified the library controls.')
  assert.equal(turn.usage.cost, (34 * cost) / 1e6)
  assert.equal(turn.usage.hold, 0)
})

test('a lead can finish a long parallel investigation with nested workers', testTimeout, async (t) => {
  const assignments = ['mobile', 'keyboard', 'mouse', 'controller', 'touch']
  const { turn, calls, peak } = await run(
    t,
    async ({ number, messages, tools }) => {
      if (number === 1) {
        assert(tools.includes('task'))
        return assignments.slice(0, 4).map(task)
      }
      const first = messages.find((m) => m.role === 'user')?.content
      const worker = assignments.findIndex((name) => first === 'Inspect ' + name)
      const results = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content))
      const receipts = results.filter((r) => r.status === 'started')
      const reports = results.filter((r) => r.status === 'done')
      if (worker === -1) {
        assert.equal(receipts.length, 4)
        if (reports.length < 4) return [{ name: 'wait_for_agents', args: {} }]
        assert.deepEqual(reports.map((r) => r.id).sort(), receipts.map((r) => r.id).sort())
        return messages.at(-1)?.role === 'tool' ? 'All workers reported.' : 'Verified all results.\nGOAL_DONE'
      }
      await wait(10)
      if (worker === 0 && !receipts.length) return [task('touch')]
      const reads = results.filter((r) => r.startLine).length
      if (reads < 5) return [read(worker * 5 + reads + 1)]
      return 'Checked ' + assignments[worker] + '.'
    },
    { maxFixtureCalls: 40, extra: { agentLimits: { total: 6, depth: 3, parallel: 4 } } },
  )
  assert(peak > 1 && peak <= 4)
  // Each child must still perform all five reads. The lead can now wake
  // separately for each worker, and the nested parent for its own child.
  assert.ok(calls.length >= 34 && calls.length <= 39)
  assert.equal(
    turn
      .agents!.slice(1)
      .flatMap((a) => a.activity)
      .filter((e) => e.tool === 'read_file').length,
    25,
  )
  assert.equal(turn.job?.state, 'complete')
  assert.equal(turn.usage.cost, (calls.length * cost) / 1e6)
  assert.equal(turn.usage.hold, 0)
  assert.equal(turn.agents?.length, 6)
  assert(turn.agents?.some((a) => a.description === 'touch' && a.parent))
  assert(turn.agents?.every((a) => a.end && a.status === 'done'))
  assert.equal(
    turn.agents!.reduce((sum, a) => sum + a.usage.calls, 0),
    calls.length,
  )
})

test('work continues after 20 simulated minutes until the lead confirms the goal', testTimeout, async (t) => {
  const clock = Date.now
  let offset = 0
  t.mock.method(Date, 'now', () => clock() + offset)
  const { turn, calls } = await run(t, ({ number }) => {
    if (number === 1) {
      offset = 20 * 60_000
      return 'The first check is finished.'
    }
    if (number === 2) return [read(1)]
    return 'Verified the first line.\nGOAL_DONE'
  })
  assert.equal(calls.length, 3)
  assert.equal(turn.job?.state, 'complete')
  assert(turn.end! - turn.start >= offset)
  assert.equal(turn.usage.hold, 0)
})

test(
  'parallel workers queue when the shared per-run budget can fund only one reservation',
  testTimeout,
  async (t) => {
    const { turn, calls, peak } = await run(
      t,
      async ({ number, messages }) => {
        if (number === 1) return [task('keyboard'), task('mouse')]
        await wait(15)
        if (
          messages.find((m) => m.role === 'user')?.content.startsWith('Inspect ') &&
          !messages[0].content.includes('You lead this job.')
        )
          return 'Worker ' + number + ' finished.'
        const done = messages.filter((m) => m.role === 'tool' && JSON.parse(m.content).status === 'done')
        if (done.length < 2) return [{ name: 'wait_for_agents', args: {} }]
        return messages.at(-1)?.role === 'tool'
          ? 'Both workers returned.'
          : 'Verified both checks.\nGOAL_DONE'
      },
      { perRun: 0.3 },
    )
    assert.equal(peak, 1)
    assert.ok(calls.length >= 5 && calls.length <= 7)
    assert.equal(turn.job?.state, 'complete')
    assert.equal(turn.agents?.length, 3)
    assert(turn.agents?.every((a) => a.status === 'done'))
    assert.equal(turn.usage.cost, (calls.length * cost) / 1e6)
    assert.equal(turn.usage.hold, 0)
  },
)

for (const status of [429, 504]) {
  test('verification stops on a provider ' + status + ' without retrying the job', testTimeout, async (t) => {
    const { turn, calls } = await run(t, ({ number }) =>
      number === 1 ? 'The controls appear correct.' : new Response(null, { status }),
    )
    assert.equal(calls.length, 2)
    assert.equal(turn.job?.state, 'failed')
    assert.match(turn.error ?? '', new RegExp(String(status)))
    assert.equal(turn.usage.cost, cost / 1e6)
    if (status === 504) assert(turn.usage.hold > 0, 'unknown charges must stay reserved')
    else assert.equal(turn.usage.hold, 0)
  })
}

test('a budget reduction during a request blocks verification before dispatch', testTimeout, async (t) => {
  const { turn, calls } = await run(t, () => {
    store.configure({ ...store.settings(), perRun: 0 })
    return 'The first check is finished.'
  })
  assert.equal(calls.length, 1)
  assert.equal(turn.job?.state, 'failed')
  assert.match(turn.error ?? '', /budget|spending limit|request hold/i)
  assert.equal(turn.usage.cost, cost / 1e6)
  assert.equal(turn.usage.hold, 0)
})
