import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

const timeout = { timeout: 30_000 }
const oldCap = 8192
const goal = 'Check the BLOODCELL build and verify the result.'
const check = (id: string) => ({
  index: 0,
  id,
  type: 'function',
  function: { name: 'run_shell', arguments: JSON.stringify({ command: 'node check.cjs' }) },
})
type Request = {
  messages: { role: string; content: string; tool_call_id?: string }[]
  reasoning_effort: string
  max_tokens: number
}
type Pending = {
  body: Request
  signal: AbortSignal
  finish: (reason: string, delta: object, output?: number | null) => void
}
// Laser Blue pricing, in microdollars. Each successful response reports
// 1,000 ordinary input tokens and another 1,000 cached tokens.
const charge = (output: number) => Math.round(225 + 4 + output * 0.9)
const hold = (max: number) => Math.ceil((1_048_576 * 225 + max * 900) / 1000)
const micros = (value: number) => Math.round(value * 1e6)
const tokens = (available: number) => Math.floor((available * 1000 - 1_048_576 * 225) / 900)

async function until<T>(probe: () => T | Promise<T>, label: string) {
  const start = performance.now()
  do {
    const result = await probe()
    if (result) return result
    await wait(10)
  } while (performance.now() - start < 10000)
  assert.fail('Timed out waiting for ' + label)
}

// The provider is simulated, but the coordinator, controls, local command,
// streamed completions, SQLite checkpoints and spending ledger are real.
async function fixture(t: TestContext, perRun: number | null = null) {
  store.configure({ ...store.settings(), budget: 10, perRun })
  const initial = store.spending()
  const dir = await mkdtemp(resolve('tests/fixtures', 'truncation-'))
  const local = global.fetch
  const server = createApp().listen(0, '127.0.0.1')
  let cancel: (() => Promise<void>) | undefined
  t.after(async () => {
    try {
      await cancel?.()
    } finally {
      server.closeAllConnections()
      server.close()
      global.fetch = local
      await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const login = await local(origin + '/session', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: pass() }),
  })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const api = async (path: string, data?: object) => {
    const response = await local(origin + '/api/' + path, {
      headers: { origin, cookie, 'Content-Type': 'application/json' },
      method: data ? 'POST' : 'GET',
      body: data && JSON.stringify(data),
    })
    const body = await response.json()
    assert.equal(response.status, 200, body.error)
    return body
  }
  await writeFile(
    resolve(dir, 'check.cjs'),
    "require('node:fs').appendFileSync('runs.txt', 'x')\nconsole.log('CHECK_RAN')\n",
  )
  await writeFile(resolve(dir, 'app.ts'), 'export const ready = true\n')
  const project = await api('project', {
    kind: 'repository',
    name: 'BLOODCELL',
    target: dir,
    adapter: 'web',
    goals: '',
    environment: 'test',
    authorized: true,
  })
  const pending: Pending[] = []
  let requests = 0
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    assert(++requests <= 8, 'unexpected request beyond the test script')
    const signal = init?.signal
    assert(signal)
    signal.throwIfAborted()
    const body = JSON.parse(String(init?.body))
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      pending.push({
        body,
        signal,
        finish(reason, delta, output = 200) {
          signal.removeEventListener('abort', abort)
          signal.throwIfAborted()
          const frames: object[] = [{ choices: [{ delta, finish_reason: reason }] }]
          if (output !== null)
            frames.push({
              choices: [],
              usage: {
                prompt_tokens: 2000,
                completion_tokens: output,
                prompt_tokens_details: { cached_tokens: 1000 },
              },
            })
          const data = frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('')
          resolve(
            new Response(data + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
          )
        },
      })
    })
  }
  const chat: Conversation = await api('chat/send', {
    model: 'fortytwo/laser-blue',
    effort: 'xhigh',
    prompt: goal,
    web: false,
    attachments: [],
    project: project.id,
    persistent: true,
    yolo: true,
  })
  const turn = chat.turns[0].id
  const path = 'chat/' + chat.id
  const live = (): Promise<ChatTurn> => api(path + '/live')
  const ended = () =>
    until(async () => {
      const current = await live()
      if (current.end) return current
      assert(!pending.length, 'job made an unexpected provider request')
    }, 'the job to end')
  const stop = () => api(path + '/stop', { turn })
  cancel = async () => {
    if (store.readChat(chat.id)?.turns[0].end) return
    await stop()
    await until(async () => (await live()).end, 'cancelled request')
  }
  const next = () =>
    until(() => {
      const request = pending.shift()
      if (!request) {
        const saved = store.readChat(chat.id)?.turns[0]
        if (saved?.end) assert.fail('Job ended before expected request. ' + (saved.error ?? saved.status))
      }
      return request
    }, 'the next model request')
  function ledger(last: ChatTurn, outputs: number[], pendingHold = 0) {
    const spent = outputs.reduce((total, output) => total + charge(output), 0)
    assert.equal(last.usage.calls, requests)
    assert.equal(last.usage.input, outputs.length * 2000)
    assert.equal(last.usage.cached, outputs.length * 1000)
    assert.equal(
      last.usage.output,
      outputs.reduce((a, b) => a + b, 0),
    )
    assert.equal(micros(last.usage.cost), spent)
    assert.equal(micros(last.usage.hold), pendingHold)
    assert.equal(micros(store.spending().spent - initial.spent), spent)
    assert.equal(micros(store.spending().reserved - initial.reserved), pendingHold)
    assert.deepEqual(store.readChat(chat.id)?.turns[0].usage, last.usage)
  }
  return {
    live,
    next,
    ended,
    stop,
    ledger,
    count: () => requests,
    steer: (text: string) => api(path + '/steer', { turn, text }),
    checks: () => readFile(resolve(dir, 'runs.txt'), 'utf8'),
  }
}

test(
  'a current-chat BLOODCELL xhigh job recovers from a billed reasoning-only length stop',
  timeout,
  async (t) => {
    const h = await fixture(t)
    const first = await h.next()
    assert.equal(first.body.reasoning_effort, 'xhigh')
    assert.equal(first.body.max_tokens, 65536)
    const initial = await h.live()
    assert(initial.job?.yolo && initial.job.persistent)
    assert.equal(initial.background, undefined)
    h.ledger(initial, [], hold(first.body.max_tokens))
    first.finish('length', { reasoning_content: 'PRIVATE_REASONING_MARKER' }, oldCap)
    const retry = await h.next()
    assert.equal(retry.body.max_tokens, 98304)
    assert.equal(retry.body.reasoning_effort, 'xhigh')
    assert.match(retry.body.messages[0].content, /output limit|smaller|complete tool/i)
    assert.match(JSON.stringify(retry.body.messages), /BLOODCELL/)
    assert.doesNotMatch(JSON.stringify(retry.body.messages), /PRIVATE_REASONING_MARKER/)
    const current = await h.live()
    assert.equal(current.job?.round, 1)
    assert(
      current.agents?.[0].activity.some(
        (e) => e.label === 'Output limit reached' && /retry/i.test(e.detail ?? ''),
      ),
    )
    h.ledger(current, [oldCap], hold(retry.body.max_tokens))
    retry.finish('stop', { content: 'Initial checks finished.' }, 12000)
    const review = await h.next()
    assert.equal(review.body.max_tokens, first.body.max_tokens)
    assert.equal(review.body.messages[0].content, first.body.messages[0].content)
    review.finish('stop', { content: 'BLOODCELL verified.\nGOAL_DONE' })
    const done = await h.ended()
    assert.equal(done.job?.state, 'complete')
    assert.equal(done.job.round, 2)
    assert.equal(done.answer, 'BLOODCELL verified.')
    assert.equal(h.count(), 3)
    assert.doesNotMatch(JSON.stringify(done), /PRIVATE_REASONING_MARKER/)
    h.ledger(done, [oldCap, 12000, 200])
  },
)

test(
  'a nested research worker recovers independently and reports both charges to the lead',
  timeout,
  async (t) => {
    const h = await fixture(t)
    ;(await h.next()).finish('tool_calls', {
      tool_calls: [
        {
          index: 0,
          id: 'child',
          type: 'function',
          function: {
            name: 'task',
            arguments: JSON.stringify({ description: 'Inspect build', prompt: goal }),
          },
        },
      ],
    })
    const pair = [await h.next(), await h.next()]
    const worker = pair.find((x) => x.body.messages.at(-1)?.role === 'user')!
    const lead = pair.find((x) => x !== worker)!
    assert.match(lead.body.messages.at(-1)!.content, /started/)
    lead.finish('tool_calls', {
      tool_calls: [
        { index: 0, id: 'wait', type: 'function', function: { name: 'wait_for_agents', arguments: '{}' } },
      ],
    })
    assert.equal(worker.body.max_tokens, 32768)
    worker.finish('length', { content: 'UNFINISHED_WORKER_MARKER' }, oldCap)
    const retry = await h.next()
    assert.equal(retry.body.max_tokens, 49152)
    assert.doesNotMatch(JSON.stringify(retry.body.messages), /UNFINISHED_WORKER_MARKER/)
    retry.finish('stop', { content: 'Worker completed the check.' })
    const collect = await h.next()
    assert.equal(collect.body.max_tokens, 65536)
    assert.match(collect.body.messages.at(-1)!.content, /Worker completed the check/)
    assert.doesNotMatch(JSON.stringify(collect.body.messages), /UNFINISHED_WORKER_MARKER/)
    collect.finish('stop', { content: 'Build report received.' })
    ;(await h.next()).finish('stop', { content: 'Build verified.\nGOAL_DONE' })
    const done = await h.ended()
    assert.equal(done.job?.state, 'complete')
    const child = done.agents?.find((a) => a.parent)
    assert.equal(child?.status, 'done')
    assert.equal(child.usage.calls, 2)
    assert.equal(micros(child.usage.cost), charge(oldCap) + charge(200))
    h.ledger(done, [200, 200, oldCap, 200, 200, 200])
  },
)

test('a truncated batch cannot run any tools or replay an earlier completed command', timeout, async (t) => {
  const h = await fixture(t)
  ;(await h.next()).finish('tool_calls', { tool_calls: [check('completed')] })
  const second = await h.next()
  assert.equal(await h.checks(), 'x')
  const instruction = 'Use the earlier result without running it again.'
  await h.steer(instruction)
  second.finish(
    'length',
    {
      content: 'UNFINISHED_OUTPUT',
      tool_calls: [
        check('do_not_repeat'),
        {
          index: 1,
          id: 'unfinished',
          type: 'function',
          function: { name: 'run_shell', arguments: '{"command":"node ch' },
        },
      ],
    },
    oldCap,
  )
  const retry = await h.next()
  const messages = retry.body.messages
  const results = messages.filter((m) => m.role === 'tool')
  assert.equal(results.length, 1)
  assert.equal(results[0].tool_call_id, 'completed')
  assert.match(results[0].content, /CHECK_RAN/)
  assert(messages.some((m) => m.role === 'user' && m.content === instruction))
  assert.doesNotMatch(JSON.stringify(messages), /UNFINISHED_OUTPUT|do_not_repeat|unfinished"/)
  retry.finish('stop', { content: 'The check succeeded.' })
  ;(await h.next()).finish('stop', { content: 'Checked once.\nGOAL_DONE' })
  const done = await h.ended()
  assert.equal(done.job?.state, 'complete')
  assert.equal(await h.checks(), 'x')
  assert.equal(done.agents?.[0].activity.filter((e) => e.tool === 'run_shell').length, 1)
  assert.doesNotMatch(JSON.stringify(done), /UNFINISHED_OUTPUT|do_not_repeat/)
  h.ledger(done, [200, oldCap, 200, 200])
})

test('three consecutive billed truncations end the job and settle each attempt once', timeout, async (t) => {
  const h = await fixture(t)
  const outputs: number[] = []
  for (const [i, expected] of [65536, 98304, 131072].entries()) {
    const attempt = await h.next()
    const max = attempt.body.max_tokens
    assert.equal(max, expected)
    h.ledger(await h.live(), outputs, hold(max))
    outputs.push(max)
    attempt.finish('length', { content: 'PARTIAL_ANSWER_' + i }, max)
  }
  const done = await h.ended()
  assert.equal(h.count(), 3)
  assert.equal(done.job?.state, 'failed')
  assert.match(done.error ?? '', /output limit/i)
  assert.doesNotMatch(done.answer, /PARTIAL_ANSWER/)
  h.ledger(done, outputs)
})

for (const issue of ['missing', 'oversized']) {
  test('recovery keeps the reservation when reported usage is ' + issue, timeout, async (t) => {
    const h = await fixture(t)
    const first = await h.next()
    first.finish('length', {}, issue === 'missing' ? null : first.body.max_tokens + 1)
    const done = await h.ended()
    assert.equal(h.count(), 1)
    assert.equal(done.job?.state, 'failed')
    assert.match(done.error ?? '', /usage/i)
    h.ledger(done, [], hold(first.body.max_tokens))
  })
}

test(
  'stopping a live retry preserves the billed attempt and its separate unresolved hold',
  timeout,
  async (t) => {
    const h = await fixture(t)
    ;(await h.next()).finish('length', {}, oldCap)
    const retry = await h.next()
    await h.stop()
    const done = await h.ended()
    assert(retry.signal.aborted)
    assert.equal(h.count(), 2)
    assert.equal(done.job?.state, 'stopped')
    h.ledger(done, [oldCap], hold(retry.body.max_tokens))
  },
)

test('a tight per-run budget reduces retry tokens after the first billed attempt', timeout, async (t) => {
  const h = await fixture(t, 0.25)
  const first = await h.next()
  assert.equal(first.body.max_tokens, tokens(250000))
  first.finish('length', {}, oldCap)
  const retry = await h.next()
  const remaining = 250000 - charge(oldCap)
  assert(retry.body.max_tokens < first.body.max_tokens)
  assert(retry.body.max_tokens <= tokens(remaining))
  assert(hold(retry.body.max_tokens) <= remaining)
  h.ledger(await h.live(), [oldCap], hold(retry.body.max_tokens))
  retry.finish('stop', { content: 'More information required.\nGOAL_BLOCKED' })
  const done = await h.ended()
  assert.equal(done.job?.state, 'blocked')
  h.ledger(done, [oldCap, 200])
})

test('recovery cannot spend through a budget reduction', timeout, async (t) => {
  const h = await fixture(t)
  const first = await h.next()
  store.configure({ ...store.settings(), perRun: 0 })
  first.finish('length', {}, oldCap)
  const done = await h.ended()
  assert.equal(h.count(), 1)
  assert.equal(done.job?.state, 'failed')
  assert.match(done.error ?? '', /budget/i)
  h.ledger(done, [oldCap])
})
