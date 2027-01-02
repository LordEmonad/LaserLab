import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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

const monitor = 'Monitor the project every second until I say stop.'
const listen = 'Wait for new input and report.'
const tool = 'wait_for_update'
type Request = {
  tools: string[]
  messages: { role: string; content: string }[]
  last: string
  call: (name: string, args: object) => void
  answer: (text: string) => void
}

async function until<T>(check: () => T | Promise<T>, label: string) {
  const start = Date.now()
  do {
    const result = await check()
    if (result) return result
    await wait(10)
  } while (Date.now() - start < 8000)
  assert.fail('Timed out waiting for ' + label)
}

// Check real timer and cancellation behavior through the authenticated app.
// Only the upstream model is simulated. No network call is needed during rest.
async function fixture(
  t: TestContext,
  prompt = listen,
  options: { attached?: boolean; yolo?: boolean; persistent?: boolean; background?: boolean } = {},
) {
  store.configure({ ...store.settings(), budget: 10, perRun: null })
  const initial = store.spending()
  const { attached, ...flags } = options
  const real = global.fetch
  const server = createApp().listen(0, '127.0.0.1')
  let folder: string | undefined
  let cleanup: (() => Promise<void>) | undefined
  t.after(async () => {
    try {
      await cleanup?.()
    } finally {
      server.closeAllConnections()
      server.close()
      global.fetch = real
      if (folder) await rm(folder, { recursive: true, force: true })
    }
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const session = await real(origin + '/session', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: pass() }),
  })
  const headers = {
    origin,
    cookie: session.headers.get('set-cookie')!.split(';')[0],
    'Content-Type': 'application/json',
  }
  const api = async (path: string, data?: object) => {
    const r = await real(origin + '/api/' + path, {
      headers,
      method: data ? 'POST' : 'GET',
      body: data && JSON.stringify(data),
    })
    const body = await r.json()
    assert.equal(r.status, 200, body.error)
    return body
  }
  let project: string | undefined
  if (attached) {
    folder = await mkdtemp(resolve('tests/fixtures', 'monitor-'))
    await writeFile(resolve(folder, 'project.ts'), 'export const active = true\n')
    project = (
      await api('project', {
        kind: 'repository',
        name: 'Monitoring',
        target: folder,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
    ).id
  }
  let count = 0
  const requests: Request[] = []
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    const { messages, tools = [] } = JSON.parse(String(init!.body))
    const signal = init!.signal!
    signal.throwIfAborted()
    const id = 'call_' + ++count
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      function send(delta: object, finish_reason: string) {
        signal.removeEventListener('abort', abort)
        signal.throwIfAborted()
        const frames = [
          { choices: [{ delta, finish_reason }] },
          { choices: [], usage: { prompt_tokens: 100, completion_tokens: 25 } },
        ]
        resolve(
          new Response(
            frames.map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n',
            { headers: { 'Content-Type': 'text/event-stream' } },
          ),
        )
      }
      requests.push({
        tools: tools.map((d: { function?: { name: string } }) => d.function?.name),
        messages,
        last: messages.at(-1).content,
        answer: (content) => send({ content }, 'stop'),
        call: (name, args) =>
          send(
            {
              tool_calls: [
                { type: 'function', index: 0, id, function: { name, arguments: JSON.stringify(args) } },
              ],
            },
            'tool_calls',
          ),
      })
    })
  }
  const chat: Conversation = await api('chat/send', {
    model: 'fortytwo/laser-blue',
    effort: 'medium',
    web: false,
    attachments: [],
    project,
    prompt,
    persistent: true,
    ...flags,
  })
  const path = 'chat/' + chat.id
  const turn = chat.turns[0].id
  const live = (): Promise<ChatTurn> => api(path + '/live')
  const snapshot = async (check: (value: ChatTurn) => boolean, label: string) =>
    until(async () => {
      const current = await live()
      if (check(current)) return current
      if (current.end) assert.fail('Unexpected job end: ' + (current.error ?? current.status))
    }, label)
  const ended = () => snapshot((current) => !!current.end, 'job completion')
  const stop = async () => {
    await api(path + '/stop', { turn })
    return ended()
  }
  cleanup = async () => {
    if (!store.readChat(chat.id)?.turns[0].end) await stop()
  }
  const next = () =>
    until(() => {
      const call = requests.shift()
      if (!call && store.readChat(chat.id)?.turns[0].end) assert.fail('Job ended before next request')
      return call
    }, 'next request')
  const resting = async () => {
    const state = await snapshot((current) => current.job?.state === 'resting', 'resting job')
    assert.equal(state.usage.hold, 0)
    assert.equal(store.spending().reserved, initial.reserved)
    assert.equal(state.usage.calls, count)
    assert.equal(
      Math.round((store.spending().spent - initial.spent) * 1e6),
      Math.round(state.usage.cost * 1e6),
    )
    assert(state.job?.wakeAt)
    return { lead: state.agents![0], wakeAt: state.job.wakeAt }
  }
  const steer = (text: string) => api(path + '/steer', { turn, text })
  const control = (id: string, action: string) => api('chat/agent', { chat: chat.id, turn, id, action })
  const updateProject = async () => {
    assert(folder)
    await writeFile(resolve(folder, 'project.ts'), 'export const active = false\n')
  }
  return { next, live, ended, stop, control, steer, resting, updateProject, count: () => count }
}

test(
  'a persistent monitor releases its hold, sleeps and resumes on the requested timer',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t, monitor, { attached: true })
    const lead = await h.next()
    assert(lead.tools.includes(tool), 'persistent monitoring should offer the wait tool')
    const started = Date.now()
    lead.call(tool, { seconds: 1, reason: 'Waiting for project updates.' })
    const { lead: run, wakeAt } = await h.resting()
    assert(wakeAt >= started + 1000)
    assert.equal(run.status, 'waiting')
    assert(run.activity.some((e) => e.tool === tool && !e.end))
    const previous = store.spending()
    await h.updateProject()
    await wait(120)
    assert.deepEqual(store.spending(), previous)
    assert.equal(h.count(), 1)
    const resumed = await h.next()
    assert(Date.now() >= wakeAt - 50, 'monitor resumed early')
    assert(resumed.messages.some((m) => m.role === 'user' && m.content === monitor))
    assert.match(resumed.last, /wait|recheck/i)
    const running = await h.live()
    assert.equal(running.job?.state, 'working')
    assert.equal(running.job.wakeAt, undefined)
    assert(running.agents?.[0].activity.some((e) => e.tool === tool && e.end && !e.problem))
    resumed.call('read_source', { file: 'project.ts', line: 1 })
    const refreshed = await h.next()
    assert.match(refreshed.last, /active = false/, 'stale project snapshot after waiting')
    refreshed.answer('The flag changed.\nGOAL_DONE')
    const review = await h.next()
    assert.equal((await h.live()).job?.round, 2)
    review.answer('Verified the condition.\nGOAL_DONE')
    const last = await h.ended()
    assert.equal(last.job?.state, 'complete')
    assert.equal(last.job.wakeAt, undefined)
    assert.equal(last.usage.calls, 4)
  },
)

test(
  'steering interrupts a full-day background wait and preserves both goal and update through review',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t, listen, { background: true })
    const lead = await h.next()
    assert(lead.tools.includes(tool), 'a request for new input should enable waiting')
    const started = Date.now()
    lead.call(tool, { seconds: 86400 })
    const { wakeAt } = await h.resting()
    assert(wakeAt >= started + 86400000)
    const update = 'The release candidate arrived. Report the result now.'
    await h.steer(update)
    const awake = await h.next()
    assert.equal((await h.live()).job?.wakeAt, undefined)
    awake.answer('The release candidate arrived.')
    const verify = await h.next()
    for (const request of [awake, verify]) {
      const messages = request.messages.filter((m) => m.role === 'user').map((m) => m.content)
      assert(messages.includes(listen), 'lost the original monitoring request')
      assert(
        messages.some((m) => m.includes(update)),
        'lost the new user instruction',
      )
    }
    verify.answer('Release candidate received and checked.\nGOAL_DONE')
    const done = await h.ended()
    assert.equal(done.job?.state, 'complete')
    assert.equal(done.usage.calls, 3)
    assert.equal(h.count(), 3)
  },
)

test(
  'review waits restore the current round and a late wait cannot swallow queued input',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    ;(await h.next()).answer('No initial updates.')
    const review = await h.next()
    review.call(tool, { seconds: 86400 })
    await h.resting()
    await h.steer('The first update arrived.')
    const resumed = await h.next()
    const state = await h.live()
    assert.equal(state.job?.state, 'reviewing')
    assert.equal(state.job.round, 2)
    assert.equal(state.job.wakeAt, undefined)
    // The next update arrives while the model is still generating a wait.
    await h.steer('The final update arrived.')
    resumed.call(tool, { seconds: 86400 })
    const latest = await h.next()
    const messages = latest.messages.filter((m) => m.role === 'user').map((m) => m.content)
    for (const text of [listen, 'The first update arrived.', 'The final update arrived.'])
      assert.equal(messages.filter((m) => m.includes(text)).length, 1)
    latest.answer('Both updates checked.\nGOAL_DONE')
    const done = await h.ended()
    assert.equal(done.job?.state, 'complete')
    assert.equal(done.job.wakeAt, undefined)
    assert.equal(done.usage.calls, 4)
  },
)

test(
  'pause spans the timer deadline without starting a paid request until resumed',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    ;(await h.next()).call(tool, { seconds: 1 })
    const { lead, wakeAt } = await h.resting()
    await h.control(lead.id, 'pause')
    await wait(Math.max(0, wakeAt - Date.now()) + 120)
    const paused = await h.live()
    assert.equal(paused.agents?.[0].status, 'paused')
    assert.equal(paused.usage.hold, 0)
    assert.equal(h.count(), 1)
    await h.control(lead.id, 'resume')
    const resumed = await h.next()
    assert.equal((await h.live()).job?.wakeAt, undefined)
    resumed.answer('I need an input file.\nGOAL_BLOCKED')
    const done = await h.ended()
    assert.equal(done.job?.state, 'blocked')
    assert.equal(h.count(), 2)
  },
)

test(
  'stop cancels a resting lead and leaves no outstanding hold, timer or follow-up request',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    ;(await h.next()).call(tool, { seconds: 3600 })
    await h.resting()
    const done = await h.stop()
    assert.equal(done.job?.state, 'stopped')
    assert.equal(done.job.wakeAt, undefined)
    assert.equal(done.agents?.[0].status, 'stopped')
    assert.equal(done.usage.hold, 0)
    assert.equal(h.count(), 1)
  },
)

test(
  'wait arguments reject invalid durations, unknown fields and non-string reasons without resting',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    let request = await h.next()
    assert(request.tools.includes(tool), 'waiting must be enabled before testing invalid inputs')
    const invalid = [
      {},
      { seconds: 0 },
      { seconds: 0.5 },
      { seconds: 86401 },
      { seconds: '1' },
      { seconds: 1, other: true },
      { seconds: 1, reason: 3 },
    ]
    for (const args of invalid) {
      request.call(tool, args)
      request = await h.next()
      assert.match(request.last, /error|invalid/i)
      assert.equal((await h.live()).job?.wakeAt, undefined)
    }
    request.answer('A valid interval is needed.\nGOAL_BLOCKED')
    assert.equal((await h.ended()).job?.state, 'blocked')
    assert.equal(h.count(), invalid.length + 1)
  },
)

test(
  'only the persistent lead can wait even when a child is assigned an explicit monitoring task',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const lead = await h.next()
    assert(lead.tools.includes(tool))
    lead.call('task', { description: 'Analyze updates', prompt: listen })
    const pair = [await h.next(), await h.next()]
    const child = pair.find((r) => !r.tools.includes(tool))!
    const leadWhileRunning = pair.find((r) => r.tools.includes(tool))!
    assert.match(leadWhileRunning.last, /started/)
    leadWhileRunning.call('wait_for_agents', {})
    assert.equal(child.tools.includes(tool), false)
    child.call(tool, { seconds: 86400 })
    const retry = await h.next()
    assert.match(retry.last, /not available|denied/i)
    retry.answer('No updates available.')
    const parent = await h.next()
    assert(parent.tools.includes(tool))
    parent.answer('Input is missing.\nGOAL_BLOCKED')
    assert.equal((await h.ended()).job?.state, 'blocked')
  },
)

for (const [label, prompt, options] of [
  ['ordinary persistent work', 'Explain how the code works.', {}],
  ['hardware question', 'Which monitor should I buy?', {}],
  ['descriptive polling question', 'Explain polling and webhooks.', {}],
  ['negated monitoring', 'Do not monitor this project. Explain it once.', {}],
  ['nonpersistent work', monitor, { yolo: true, persistent: false, attached: true }],
] as const) {
  test(label + ' cannot request a wait', { timeout: 30000 }, async (t) => {
    const h = await fixture(t, prompt, options)
    const lead = await h.next()
    assert.equal(lead.tools.includes(tool), false)
    lead.call(tool, { seconds: 86400 })
    const retry = await h.next()
    assert.match(retry.last, /not available|denied/i)
    retry.answer('No extra action.' + ('yolo' in options ? '' : '\nGOAL_BLOCKED'))
    const done = await h.ended()
    assert.equal(done.job?.wakeAt, undefined)
    assert.equal(h.count(), 2)
  })
}
