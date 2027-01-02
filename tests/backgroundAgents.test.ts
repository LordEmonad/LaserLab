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

const usage = { prompt_tokens: 2000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 1000 } }
const cost = 225 + 4 + 180 // Laser Blue uncached input, cached input and output in microdollars
const request = { model: 'fortytwo/laser-blue', effort: 'medium', attachments: [], web: false }
const task = (description: string, background = true) => ({
  name: 'task',
  args: { description, prompt: 'Investigate ' + description + ' independently.', background },
})
const status = (chat: string) => ({ name: 'task_status', args: { chat } })
const resume = (chat: string, description: string) => ({
  name: 'task',
  args: { ...task(description).args, resume: chat },
})
type Call = {
  tools: Record<string, { properties: Record<string, unknown> }>
  results: string[]
  messages: { role: string; content: string }[]
  signal: AbortSignal
  finish: (answer: string | { name: string; args: object }[]) => void
}

async function until<T>(probe: () => T | Promise<T>, label: string) {
  const start = Date.now()
  do {
    const result = await probe()
    if (result) return result
    await wait(10)
  } while (Date.now() - start < 8000)
  assert.fail('Timed out waiting for ' + label)
}

// Keep the child request pending at the provider while the real app serves the
// parent and subsequent chats. Only the authenticated loopback client uses HTTP.
async function fixture(t: TestContext) {
  store.configure({ ...store.settings(), budget: 10, perRun: null })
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
  const requestApi = async (path: string, body?: object, ok = true) => {
    const res = await local(origin + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin, cookie, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    const data = await res.json()
    if (ok) assert.equal(res.status, 200, data.error)
    else assert(res.status >= 400 && res.status < 500, 'expected a client error for ' + path)
    return data
  }
  const api = (path: string, body?: object, ok = true) => requestApi('/chat' + path, body, ok)
  const live = (id: string): Promise<ChatTurn> => api('/' + id + '/live')
  const finished = (id: string) =>
    until(async () => {
      const turn = await live(id)
      return turn.end ? turn : undefined
    }, 'completed turn in ' + id)
  t.after(async () => {
    try {
      for (const { id, running } of await api('/')) {
        if (!running) continue
        await api('/' + id + '/stop', { turn: (await live(id)).id })
        await finished(id)
      }
    } finally {
      server.closeAllConnections()
      server.close()
      global.fetch = local
    }
  })
  const pending: Call[] = []
  let count = 0
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    const signal = init?.signal
    assert(signal)
    signal.throwIfAborted()
    const body = JSON.parse(String(init?.body)) as {
      messages: Call['messages']
      tools?: { function: { name: string; parameters: Call['tools'][string] } }[]
    }
    const sequence = ++count
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(new DOMException('Stopped', 'AbortError'))
      signal.addEventListener('abort', abort, { once: true })
      pending.push({
        signal,
        messages: body.messages,
        tools: Object.fromEntries((body.tools ?? []).map(({ function: fn }) => [fn.name, fn.parameters])),
        results: body.messages.filter((m) => m.role === 'tool').map((m) => m.content),
        finish(answer) {
          signal.removeEventListener('abort', abort)
          signal.throwIfAborted()
          const text = typeof answer === 'string'
          const delta = text
            ? { content: answer }
            : {
                tool_calls: answer.map(({ name, args }, index) => ({
                  index,
                  type: 'function',
                  id: 'call_' + sequence + '_' + index,
                  function: { name, arguments: JSON.stringify(args) },
                })),
              }
          const chunks = [
            { choices: [{ delta, finish_reason: text ? 'stop' : 'tool_calls' }] },
            { choices: [], usage },
          ]
          resolve(
            new Response(
              chunks.map((c) => 'data: ' + JSON.stringify(c) + '\n\n').join('') + 'data: [DONE]\n\n',
              {
                headers: { 'Content-Type': 'text/event-stream' },
              },
            ),
          )
        },
      })
    })
  }
  const next = (result = false) =>
    until(
      () => {
        const i = pending.findIndex((c) => !!c.results.length === result)
        if (i >= 0) return pending.splice(i, 1)[0]
      },
      result ? 'model collecting tool results' : 'new model request',
    )
  const send = (prompt: string, extra: object = {}): Promise<Conversation> =>
    api('/send', { ...request, prompt, ...extra })
  const ledger = () => {
    const { spent, reserved } = store.spending()
    return {
      calls: count,
      cost: Math.round((spent - initial.spent) * 1e6),
      hold: Math.round((reserved - initial.reserved) * 1e6),
    }
  }
  return { api, requestApi, send, live, finished, next, ledger }
}

async function linkedWorker(t: TestContext) {
  const h = await fixture(t)
  const parent = await h.send('Start a background agent to review the venue.')
  ;(await h.next()).finish([task('room capacity')])
  const worker = await h.next()
  ;(await h.next(true)).finish('I started the venue review.')
  const first = await h.finished(parent.id)
  const link = first.backgrounds![0]
  return { h, id: parent.id, first, link, worker }
}

test(
  'resuming a linked chat preserves the first assignment and checks the latest worker turn',
  { timeout: 30000 },
  async (t) => {
    const { h, id, first, link, worker } = await linkedWorker(t)
    const original = 'Room B has 72 seats.'
    worker.finish(original)
    const before = await h.finished(link.chat)
    const chats = store.chatList().length
    await h.send('Ask the same background agent to check accessible seating.', { id, parent: first.id })
    const followup = await h.next()
    assert(followup.tools.task.properties.resume, 'the linked parent must offer task.resume')
    assert(JSON.stringify(followup.messages.at(-1)).includes(original))
    assert(!JSON.stringify(followup.messages[0]).includes(original))
    const assignment = resume(link.chat, 'accessible seating')
    followup.finish([assignment])
    const collect = await h.next(true)
    const receipt = JSON.parse(collect.results[0])
    assert.equal(receipt.background, true)
    assert.equal(receipt.chat, link.chat)
    assert.notEqual(receipt.turn, link.turn)
    assert.deepEqual((collect.tools.task_status.properties.chat as { enum: string[] }).enum, [link.chat])
    const nextWorker = await h.next()
    const context = JSON.stringify(nextWorker.messages)
    assert(context.includes(task('room capacity').args.prompt), 'missing previous assignment')
    assert(context.includes(original), 'missing previous worker answer')
    assert(context.includes(assignment.args.prompt), 'missing current assignment')
    const latest = await h.live(link.chat)
    const parent = await h.live(id)
    assert.equal(latest.id, receipt.turn)
    assert.equal(latest.background?.chat, id)
    assert.equal(latest.background?.turn, parent.id)
    assert.deepEqual(parent.backgrounds, [
      { chat: link.chat, turn: latest.id, description: 'accessible seating' },
    ])
    assert.equal(store.chatList().length, chats)

    // During the second run, reporting the previous completed result would be stale.
    collect.finish([status(link.chat)])
    const pending = await h.next(true)
    const working = JSON.parse(pending.results.at(-1)!)
    assert.equal(working.done, false)
    assert.equal(working.answer, undefined)
    nextWorker.finish('The front row has four accessible spaces.')
    const after = await h.finished(link.chat)
    pending.finish([status(link.chat)])
    const summary = await h.next(true)
    const ready = JSON.parse(summary.results.at(-1)!)
    assert.equal(ready.done, true)
    assert.equal(ready.answer, 'The front row has four accessible spaces.')
    summary.finish('The second review is complete.')
    const done = await h.finished(id)
    const saved: Conversation = await h.api('/' + link.chat)
    assert.deepEqual(
      saved.turns.map((s) => s.id),
      [link.turn, receipt.turn],
    )
    assert.deepEqual(
      saved.turns.map((s) => s.answer),
      [before.answer, after.answer],
    )
    assert.deepEqual(
      store.readChat(id)?.turns.map((s) => s.backgrounds),
      [first.backgrounds, parent.backgrounds],
    )
    assert.equal(done.error, undefined)
    assert.deepEqual(done.backgroundReports, [link.turn])
    await h.send('What is the latest update?', { id, parent: done.id })
    const last = await h.next()
    const update = JSON.stringify(last.messages.at(-1))
    assert(update.includes(after.answer))
    assert(!update.includes(original))
    last.finish('Verified.')
    const received = await h.finished(id)
    assert.deepEqual(received.backgroundReports, [receipt.turn])
    await h.send('Anything else?', { id, parent: received.id })
    const next = await h.next()
    assert(!JSON.stringify(next.messages.at(-1)).includes(after.answer))
    next.finish('No.')
    await h.finished(id)
    assert.deepEqual(h.ledger(), { calls: 10, cost: 10 * cost, hold: 0 })
  },
)

test(
  'resuming a worker only grants edits and commands authorized on the new parent turn',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const project = await h.requestApi('/project', {
      kind: 'repository',
      name: 'Resumed agent permissions',
      target: resolve('tests/fixtures/game'),
      adapter: 'web',
      goals: '',
      environment: 'test',
      authorized: true,
    })
    const grants = [
      { allowAgentEdits: true, allowAgentShell: true },
      { allowAgentEdits: false, allowAgentShell: false },
      { allowAgentEdits: true, allowAgentShell: false },
      { allowAgentEdits: false, allowAgentShell: true },
    ]
    let thread: { id: string; parent: string } | undefined
    let child: string | undefined
    for (const [i, expected] of grants.entries()) {
      const chat = await h.send('Use the background agent to update the game.', {
        ...thread,
        project: project.id,
        ...(i === 1 ? {} : expected),
      })
      const title = 'game update ' + i
      const assignment = child ? resume(child, title) : task(title)
      const work = { name: 'task', args: { ...assignment.args, mode: 'work' } }
      const root = await h.next()
      // Simulate the model asking for the previous grants after they expired.
      if (i === 1) {
        root.finish([work])
        const denied = await h.next(true)
        assert.match(JSON.parse(denied.results[0]).error, /disabled|denied|research/i)
        assert.equal(store.readChat(child!)?.turns.length, 1)
        denied.finish([assignment])
      } else root.finish([work])
      const collect = await h.next(true)
      const receipt = JSON.parse(collect.results.at(-1)!)
      assert.equal(receipt.background, true)
      child ??= String(receipt.chat)
      assert.equal(receipt.chat, child)
      const worker = await h.next()
      assert.equal(!!worker.tools.apply_edits, expected.allowAgentEdits)
      assert.equal(!!worker.tools.run_shell, expected.allowAgentShell)
      worker.finish('Finished this step.')
      const saved = await h.finished(child)
      assert.equal(!!saved.allowAgentEdits, expected.allowAgentEdits)
      assert.equal(!!saved.allowAgentShell, expected.allowAgentShell)
      collect.finish('Agent returned.')
      const parent = await h.finished(chat.id)
      assert.equal(parent.backgrounds?.length, 1)
      thread = { id: chat.id, parent: parent.id }
    }
    assert.equal(store.readChat(child!)?.turns.length, grants.length)
    assert.deepEqual(h.ledger(), { calls: 13, cost: 13 * cost, hold: 0 })
  },
)

test(
  'resumption rejects busy workers and protects unrelated follow-ups inside a child chat',
  { timeout: 30000 },
  async (t) => {
    const { h, id, first, link, worker } = await linkedWorker(t)
    const chats = store.chatList().length
    await h.send('Resume the venue check.', { id, parent: first.id })
    ;(await h.next()).finish([resume(link.chat, 'seating')])
    const busy = await h.next(true)
    assert.match(JSON.parse(busy.results[0]).error, /busy|active|running|in progress|resume|available/i)
    assert.equal((await h.live(link.chat)).id, link.turn)
    assert(!worker.signal.aborted)
    busy.finish('The venue agent is busy.')
    const rejected = await h.finished(id)
    assert(!rejected.backgrounds?.length)
    worker.finish('Original venue review complete.')
    const complete = await h.finished(link.chat)

    await h.send('Unrelated note 532.', { id: link.chat, parent: link.turn })
    ;(await h.next()).finish('Unrelated reply 986.')
    const unrelated = await h.finished(link.chat)
    assert.equal(unrelated.error, undefined)
    await h.send('Resume the venue check and report its status.', { id, parent: rejected.id })
    const root = await h.next()
    root.finish([resume(link.chat, 'accessibility'), status(link.chat)])
    const declined = await h.next(true)
    assert.match(JSON.parse(declined.results[0]).error, /changed|follow-up|resume|available|linked|turn/i)
    const visible = JSON.parse(declined.results[1])
    assert(visible.error || visible.answer === complete.answer)
    assert.doesNotMatch(
      JSON.stringify([root.messages, declined.messages]),
      /Unrelated note 532|Unrelated reply 986/,
    )
    declined.finish('The agent cannot be resumed.')
    assert(!(await h.finished(id)).backgrounds?.length)
    assert.equal(store.chatList().length, chats)
    assert.deepEqual(
      store.readChat(link.chat)?.turns.map((s) => s.id),
      [link.turn, unrelated.id],
    )
    assert.deepEqual(h.ledger(), { calls: 8, cost: 8 * cost, hold: 0 })
  },
)

test(
  'a linked worker outlives its parent, which can check the result on a later turn',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const parent = await h.send('Start a background agent to review scheduling.')
    const root = await h.next()
    assert(root.tools.task.properties.background)
    root.finish([task('scheduling')])
    const child = await h.next()
    const collect = await h.next(true)
    const link = JSON.parse(collect.results[0])
    assert.equal(link.background, true)
    assert.notEqual(link.chat, parent.id)
    const worker = await h.live(link.chat)
    assert.equal(worker.id, link.turn)
    assert.equal(worker.end, undefined)
    assert.equal(worker.background?.chat, parent.id)
    assert.equal(worker.background?.turn, parent.turns[0].id)
    assert.equal(worker.background?.description, 'scheduling')
    collect.finish('Scheduling is running independently.')
    const first = await h.finished(parent.id)
    assert.equal(first.error, undefined)
    assert.deepEqual(first.backgrounds, [{ chat: link.chat, turn: link.turn, description: 'scheduling' }])
    assert.equal(first.usage.cost, (2 * cost) / 1e6)
    assert.equal(first.usage.hold, 0)
    assert.equal((await h.live(link.chat)).end, undefined)
    assert(!child.signal.aborted)
    assert(h.ledger().hold > 0)

    await h.send('Check on the scheduling agent.', { id: parent.id, parent: first.id })
    const followup = await h.next()
    assert(followup.tools.task_status)
    assert.deepEqual((followup.tools.task_status.properties.chat as { enum: string[] }).enum, [link.chat])
    followup.finish([status(link.chat)])
    const check = await h.next(true)
    const active = JSON.parse(check.results[0])
    assert.equal(active.done, false)
    assert.equal(active.answer, undefined)
    assert.equal(active.agents[0].status, 'running')
    child.finish('The workshop needs a ten-minute break.')
    const last = await h.finished(link.chat)
    assert.equal(last.error, undefined)
    assert.match(last.answer, /ten-minute break/)
    assert.equal(last.usage.cost, cost / 1e6)
    check.finish([status(link.chat)])
    const read = await h.next(true)
    const ready = JSON.parse(read.results.at(-1)!)
    assert.equal(ready.done, true)
    assert.equal(ready.answer, last.answer)
    read.finish('The schedule review finished.')
    const reply = await h.finished(parent.id)
    assert.equal(reply.usage.cost, (3 * cost) / 1e6)
    assert.deepEqual(h.ledger(), { calls: 6, cost: 6 * cost, hold: 0 })
    const saved: Conversation = await h.api('/' + parent.id)
    assert.deepEqual(saved.turns[0].backgrounds, first.backgrounds)
    assert.deepEqual(store.readChat(parent.id)?.turns[0].backgrounds, first.backgrounds)
    assert.deepEqual(store.readChat(link.chat)?.turns[0].background, worker.background)
    assert.equal(store.readChat(link.chat)?.turns[0].id, link.turn)
    assert.equal(store.readChat(link.chat)?.turns[0].answer, last.answer)
  },
)

test(
  'a background reservation still counts against its parent’s per-run limit',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    // Enough for either Laser Blue reservation alone. The workspace has ample
    // funds, so only the shared per-run limit can prevent a second reservation.
    store.configure({ ...store.settings(), perRun: 0.3 })
    const parent = await h.send('Start a background agent to review seating.')
    ;(await h.next()).finish([task('seating')])
    const worker = await h.next()
    const first = await h.finished(parent.id)
    assert.equal(first.error, undefined)
    assert.equal(first.status, 'Complete')
    assert.match(first.answer, /background/i)
    assert.equal(first.usage.calls, 1)
    assert.equal(first.usage.hold, 0)
    assert.equal(first.usage.cost, cost / 1e6)
    const link = first.backgrounds![0]
    const live = await h.live(link.chat)
    assert.equal(live.end, undefined)
    assert(!worker.signal.aborted)
    assert(live.usage.hold > 0)
    const held = h.ledger()
    assert.equal(held.calls, 2)
    assert.equal(held.hold, Math.round(live.usage.hold * 1e6))
    assert(held.hold + held.cost <= 300000)
    worker.finish('Seating review complete.')
    const result = await h.finished(link.chat)
    assert.equal(result.answer, 'Seating review complete.')
    assert.deepEqual(h.ledger(), { calls: 2, cost: 2 * cost, hold: 0 })
  },
)

test(
  'a standalone background chat accepts agent controls and stops without affecting a foreground chat',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const chat = await h.send('Review the workshop timetable.', { background: true })
    const child = await h.next()
    const turn = await h.live(chat.id)
    assert(turn.background?.description)
    assert.equal(turn.background.chat, undefined)
    assert.equal(turn.background.turn, undefined)
    const agent = turn.agents?.[0]
    assert(agent)
    const target = { chat: chat.id, turn: turn.id, id: agent.id }
    const control = (action: string, text?: string, ok = true) =>
      h.api('/agent', { ...target, action, text }, ok)
    await control('pause')
    assert.equal((await h.live(chat.id)).agents?.[0].status, 'pausing')
    await control('steer', 'Focus on lunch.')
    await control('resume')
    child.finish('First pass.')
    const second = await h.next()
    assert(second.messages.some((m) => m.role === 'user' && m.content === 'Focus on lunch.'))
    const foreground = await h.send('What are the workshop goals?')
    const other = await h.next()
    await h.api('/agent', { ...target, chat: foreground.id, action: 'stop' }, false)
    assert(!second.signal.aborted)
    await h.api('/' + chat.id + '/stop', { turn: turn.id })
    const stopped = await h.finished(chat.id)
    assert.equal(stopped.status, 'Stopped')
    assert.equal(stopped.agents?.[0].status, 'stopped')
    assert(second.signal.aborted)
    await control('resume', undefined, false)
    assert(!other.signal.aborted)
    other.finish('A short list of goals.')
    const done = await h.finished(foreground.id)
    assert.equal(done.error, undefined)
    assert.equal(stopped.usage.cost, cost / 1e6)
    assert(stopped.usage.hold > 0)
    assert.deepEqual(h.ledger(), { calls: 3, cost: 2 * cost, hold: Math.round(stopped.usage.hold * 1e6) })
  },
)

test(
  'direct background requests reject incompatible context before allocating work or charging',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const parent = await h.send('Check conference dates.')
    ;(await h.next()).finish('Dates checked.')
    const turn = await h.finished(parent.id)
    const chats = store.chatList().length
    const payload = { ...request, prompt: 'Review the workshop timetable.', background: true }
    for (const extra of [
      { id: parent.id, parent: turn.id },
      { web: true },
      { agentLimits: { depth: 0, total: 1, parallel: 1 } },
      { prompt: 'Stay offline for this request.' },
    ]) {
      await h.api('/send', { ...payload, ...extra }, false)
    }
    assert.equal(store.chatList().length, chats)
    assert.equal(store.readChat(parent.id)?.turns.length, 1)
    assert.deepEqual(h.ledger(), { calls: 1, cost, hold: 0 })
  },
)

test(
  'a parent cannot resume or read another parent’s background chat, even with a valid chat ID',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const start = async (description: string, answer: string) => {
      const parent = await h.send('Start a background agent for ' + description + '.')
      ;(await h.next()).finish([task(description)])
      const worker = await h.next()
      const parentCall = await h.next(true)
      const { chat } = JSON.parse(parentCall.results[0])
      worker.finish(answer)
      assert.equal((await h.finished(chat)).answer, answer)
      return { parent, parentCall, chat }
    }
    const foreign = await start('transport', 'Transport marker 379.')
    foreign.parentCall.finish('Transport review finished.')
    await h.finished(foreign.parent.id)
    const own = await start('meals', 'Meal marker 591.')
    assert(own.parentCall.tools.task_status)
    own.parentCall.finish([resume(foreign.chat, 'travel'), status(foreign.chat), status(own.chat)])
    const summary = await h.next(true)
    assert.match(JSON.parse(summary.results.at(-3)!).error, /resume|available|linked|unknown|denied/i)
    assert.equal(store.readChat(foreign.chat)?.turns.length, 1)
    assert.match(summary.results.at(-2)!, /error|unavailable|not found|unknown|denied|no access|not linked/i)
    assert.match(summary.results.at(-1)!, /Meal marker 591/)
    assert.doesNotMatch(JSON.stringify(summary.results), /Transport marker 379/)
    summary.finish('The meal review is complete.')
    const done = await h.finished(own.parent.id)
    assert.doesNotMatch(JSON.stringify(done), /Transport marker 379/)
    assert.deepEqual(h.ledger(), { calls: 7, cost: 7 * cost, hold: 0 })
  },
)

test('background tasks share the parent’s total across a batch', { timeout: 30000 }, async (t) => {
  const h = await fixture(t)
  const parent = await h.send('Start two background agents for the workshop.', {
    agentLimits: { depth: 2, total: 1, parallel: 1 },
  })
  ;(await h.next()).finish([task('venue'), task('snacks')])
  const worker = await h.next()
  const collect = await h.next(true)
  const link = JSON.parse(collect.results[0])
  assert.equal(link.background, true)
  assert.match(collect.results[1], /limit|unavailable|maximum|capacity|exhausted/i)
  assert(!worker.tools.task, 'a worker cannot bypass the shared total')
  assert(!collect.tools.task, 'a background task counts toward the turn total')
  assert.equal((await h.live(parent.id)).backgrounds?.length, 1)
  collect.finish('One background review started.')
  const done = await h.finished(parent.id)
  assert.equal(done.backgrounds?.length, 1)
  worker.finish('Venue review complete.')
  const result = await h.finished(link.chat)
  assert.equal(result.agents?.length, 1)
  assert.equal(result.agents?.[0].depth, 1)
  assert.deepEqual(h.ledger(), { calls: 3, cost: 3 * cost, hold: 0 })
})

test(
  'a worker can nest within its depth but cannot detach a second background chat',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const parent = await h.send('Start a background agent for the conference.', {
      agentLimits: { depth: 2, total: 4, parallel: 1 },
    })
    ;(await h.next()).finish([task('conference')])
    const worker = await h.next()
    assert(worker.tools.task)
    assert.equal(worker.tools.task.properties.background, undefined)
    const collect = await h.next(true)
    const link = JSON.parse(collect.results[0])
    collect.finish('Conference review in progress.')
    await h.finished(parent.id)
    const chats = store.chatList().length
    worker.finish([task('detached'), task('agenda', false)])
    const nested = await h.next()
    assert(!nested.tools.task, 'the nested worker has reached the allowed depth')
    nested.finish('The agenda is ready.')
    const summary = await h.next(true)
    assert.match(summary.results[0], /error|unavailable|denied/i)
    assert.match(summary.results[1], /agenda is ready/)
    summary.finish('The conference review is complete.')
    const result = await h.finished(link.chat)
    assert.equal(result.error, undefined)
    assert.equal(store.chatList().length, chats)
    assert.equal(result.agents?.length, 2)
    assert.equal(result.agents?.[1].parent, result.agents?.[0].id)
    assert.equal(result.agents?.[1].depth, 2)
    assert.deepEqual(h.ledger(), { calls: 5, cost: 5 * cost, hold: 0 })
  },
)
