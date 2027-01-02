import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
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

const initial = 'export const ready = false\n'
const expected = initial.replace('false', 'true')
const edits = { edits: [{ file: 'app.ts', before: 'ready = false', after: 'ready = true' }] }
const model = 'fortytwo/laser-blue'
const task = { description: 'Update flag', prompt: 'Set ready to true in app.ts.', mode: 'work' }
type Request = {
  tools: string[]
  messages: { role: string; content: string }[]
  last: string
  signal: AbortSignal
  answer: (content: string) => void
  call: (name: string, args: object) => void
}

async function until<T>(check: () => T | Promise<T>, label: string) {
  const start = performance.now()
  do {
    const value = await check()
    if (value) return value
    await wait(15)
  } while (performance.now() - start < 12000)
  assert.fail('Timed out waiting for ' + label)
}

// Hold each model request until the test inspects the live job and chooses
// a reply. The command and edit tools run against real disposable files.
async function fixture(t: TestContext, maxFixtureCalls = 16) {
  store.configure({ ...store.settings(), budget: 10, perRun: null })
  const folder = await mkdtemp(resolve('tests/fixtures', 'job-execution-'))
  const file = resolve(folder, 'app.ts')
  const server = createApp().listen(0, '127.0.0.1')
  const real = global.fetch
  const active = new Set<() => Promise<void>>()
  t.after(async () => {
    try {
      for (const stop of active) await stop()
    } finally {
      server.closeAllConnections()
      server.close()
      global.fetch = real
      await rm(folder, { recursive: true, force: true })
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
  const api = async (path: string, data?: object, ok = true) => {
    const response = await real(origin + '/api/' + path, {
      headers,
      method: data ? 'POST' : 'GET',
      body: data && JSON.stringify(data),
    })
    const body = await response.json()
    if (ok) assert.equal(response.status, 200, body.error)
    else assert(response.status >= 400 && response.status < 500, 'expected a client-side rejection')
    return body
  }

  await writeFile(file, initial)
  await writeFile(
    resolve(folder, 'check.cjs'),
    [
      "const text = require('node:fs').readFileSync('app.ts', 'utf8')",
      "if (!text.includes('ready = true')) process.exit(1)",
      "console.log('flag check passed')",
    ].join('\n'),
  )
  const { id: project } = await api('project', {
    kind: 'repository',
    name: 'Jobs',
    target: folder,
    adapter: 'web',
    goals: '',
    environment: 'test',
    authorized: true,
  })
  const defaults = {
    model,
    web: false,
    attachments: [],
    effort: 'medium',
    project,
    prompt: 'Update the ready flag in app.ts and run the check.',
  }
  const pending: Request[] = []
  let requests = 0
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    assert(requests < maxFixtureCalls, 'unexpected provider calls beyond the scripted test')
    const { messages, tools = [] } = JSON.parse(String(init!.body))
    const signal = init!.signal!
    signal.throwIfAborted()
    const id = 'call_' + ++requests
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      function finish(delta: object, finish_reason: string) {
        signal.removeEventListener('abort', abort)
        signal.throwIfAborted()
        const frames = [
          { choices: [{ delta, finish_reason }] },
          { choices: [], usage: { prompt_tokens: 100, completion_tokens: 25 } },
        ].map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n')
        resolve(
          new Response(frames.join('') + 'data: [DONE]\n\n', {
            headers: { 'Content-Type': 'text/event-stream' },
          }),
        )
      }
      pending.push({
        signal,
        messages,
        last: messages.at(-1).content,
        tools: tools.map((tool: { function?: { name: string } }) => tool.function?.name),
        answer: (content) => finish({ content }, 'stop'),
        call: (name, args) =>
          finish(
            {
              tool_calls: [
                { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
              ],
            },
            'tool_calls',
          ),
      })
    })
  }
  const send = async (options: object) => {
    const chat: Conversation = await api('chat/send', { ...defaults, ...options })
    const id = chat.id
    const turn = chat.turns.at(-1)!.id
    const path = 'chat/' + id
    const live = (): Promise<ChatTurn> => api(path + '/live')
    const ended = () =>
      until(async () => {
        const current = await live()
        if (current.end) {
          active.delete(stop)
          return current
        }
      }, 'job completion')
    const stop = async () => {
      await api(path + '/stop', { turn })
      await ended()
    }
    active.add(stop)
    const next = () =>
      until(() => {
        const request = pending.shift()
        if (!request) {
          const latest = store.readChat(id)?.turns.at(-1)
          if (latest?.end)
            assert.fail('Job ended before the next request: ' + (latest.error ?? latest.status))
        }
        return request
      }, 'next request')
    const steer = (text: string) => api(path + '/steer', { turn, text })
    const undo = (agent: string) => api('chat/agent/undo', { chat: id, turn, id: agent, index: 0 })
    return { id, turn, next, live, ended, stop, steer, undo, history: (): Promise<Conversation> => api(path) }
  }
  return {
    send,
    reject: (options: object) => api('chat/send', { ...defaults, ...options }, false),
    count: () => requests,
    contents: () => readFile(file, 'utf8'),
  }
}

test(
  'a read-only reviewer stays restricted when the job permits general workers',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const job = await h.send({ yolo: true, background: true })
    const first = await job.next()
    first.call('task', { ...task, agent: 'reviewer' })
    const denied = await job.next()
    assert.match(denied.last, /specialist is read-only/i)
    assert.equal((await job.live()).agents?.length, 1)
    denied.call('task', task)
    const generic = await job.next()
    assert(generic.tools.includes('apply_edits'))
    assert(generic.tools.includes('run_shell'))
    generic.call('run_shell', { command: 'echo child-command-confirmed' })
    ;(await job.next()).answer('Work finished.')
    const report = await job.next()
    const receipt = JSON.parse(report.last)
    assert.equal(receipt.commands.length, 1)
    assert.equal(receipt.commands[0].problem, false)
    assert.match(receipt.commands[0].result, /Exit code 0/)
    assert.match(receipt.commands[0].result, /child-command-confirmed/)
    report.answer('Checks complete.')
    const done = await job.ended()
    assert.equal(done.agents?.length, 2)
    assert.equal(done.job?.state, 'complete')
    assert.equal(await h.contents(), initial)
  },
)

test(
  'YOLO and Persistent share one foreground job, verify a nested edit, then expire',
  { timeout: 45000 },
  async (t) => {
    const h = await fixture(t)
    const prior = await h.send({ prompt: 'Which flag is relevant?' })
    ;(await prior.next()).answer('The ready flag.')
    await prior.ended()
    const job = await h.send({ id: prior.id, parent: prior.turn, yolo: true, persistent: true })
    assert.equal(job.id, prior.id)
    const lead = await job.next()
    assert(lead.messages.some((m) => m.role === 'assistant' && m.content === 'The ready flag.'))
    const live = await job.live()
    assert.equal(live.background, undefined)
    assert(live.job)
    assert.equal(live.job.state, 'working')
    assert.equal(live.job.round, 1)
    assert(live.job.persistent && live.job.yolo)
    for (const tool of ['task', 'apply_edits', 'run_shell'])
      assert(lead.tools.includes(tool), 'missing lead tool ' + tool)
    lead.call('task', task)
    const nested = await job.next()
    assert(nested.tools.includes('apply_edits') && nested.tools.includes('run_shell'))
    assert(!nested.messages.some((m) => m.role === 'assistant' && m.content === 'The ready flag.'))
    nested.call('apply_edits', edits)
    const edited = await job.next()
    assert.equal(await h.contents(), expected, edited.last)
    edited.answer('Updated the flag.')
    const check = await job.next()
    assert.match(check.last, /Updated the flag/)
    check.call('run_shell', { command: 'node check.cjs' })
    const tentative = await job.next()
    assert.match(tentative.last, /flag check passed/)
    tentative.answer('The change appears complete.\nGOAL_DONE')
    const review = await job.next()
    const reviewing = await job.live()
    assert.equal(reviewing.id, live.id)
    assert.equal(reviewing.end, undefined)
    assert.equal(reviewing.job?.round, 2)
    assert.equal(reviewing.job.state, 'reviewing')
    assert.match(JSON.stringify(review.messages), /change appears complete/)
    assert.match(review.last, /verify|check|review/i)
    review.call('read_source', { file: 'app.ts', line: 1 })
    const verified = await job.next()
    assert.match(verified.last, /ready = true/)
    verified.answer('Verified the flag and the check.\nGOAL_DONE')
    const done = await job.ended()
    assert.equal(done.job?.state, 'complete')
    assert.equal(done.job?.round, 2)
    assert.equal(done.error, undefined)
    assert.match(done.answer, /Verified the flag/)
    assert.doesNotMatch(done.answer, /GOAL_DONE/)
    assert.equal(done.usage.calls, 7)
    assert.equal(done.usage.hold, 0)
    const worker = done.agents!.find((a) => a.parent === done.agents![0].id)
    assert.equal(worker?.changes?.[0].state, 'applied')
    assert.equal(worker.changes[0].files, undefined)
    assert.equal(worker.changes[0].root, undefined)
    assert(
      done.agents!.some((a) =>
        a.activity.some((e) => e.tool === 'run_shell' && e.result?.includes('flag check passed')),
      ),
    )
    const saved = await job.history()
    assert.equal(saved.turns.length, 2)
    assert.equal(saved.turns[0].answer, 'The ready flag.')
    assert.deepEqual(saved.turns[1].job, done.job)

    // Reusing the chat or writing mode names in the prompt is not a fresh grant.
    const follow = await h.send({
      id: job.id,
      parent: job.turn,
      prompt: 'Continue with YOLO and persistent mode.',
    })
    assert.equal(follow.id, job.id)
    const normal = await follow.next()
    assert.equal(normal.tools.includes('apply_edits'), false)
    assert.equal(normal.tools.includes('run_shell'), false)
    normal.call('task', task)
    const refused = await follow.next()
    assert.match(refused.last, /denied|disabled/i)
    refused.answer('No further actions.')
    const later = await follow.ended()
    assert.equal(later.job, undefined)
    assert.equal(later.agents?.length ?? 0, 0)
    assert.equal(later.allowAgentEdits, undefined)
    assert.equal(later.allowAgentShell, undefined)
    assert.equal(await h.contents(), expected)
  },
)

test('Persistent workers can progress beyond eight requests and a stuck sibling stops', async (t) => {
  const h = await fixture(t, 18)
  const job = await h.send({ yolo: true, persistent: true })
  ;(await job.next()).call('task', task)
  for (let i = 1; i <= 9; i++) {
    const child = await job.next()
    assert(child.tools.includes('apply_edits'))
    child.call('read_file', { path: 'app.ts', limit: i })
  }
  ;(await job.next()).call('apply_edits', edits)
  const verified = await job.next()
  assert.equal(await h.contents(), expected, verified.last)
  verified.answer('Long branch finished.')
  const lead = await job.next()
  assert.equal(JSON.parse(lead.last).steps, 11)
  lead.call('task', { description: 'Review flag', prompt: 'Inspect the saved flag.' })
  for (let i = 0; i < 3; i++) {
    const reviewer = await job.next()
    assert(!reviewer.tools.includes('apply_edits'))
    reviewer.call('read_file', { path: 'app.ts' })
  }
  const report = await job.next()
  assert.match(JSON.parse(report.last).error, /avoid a loop/)
  report.answer('Flag applied, reviewer repeated itself.')
  ;(await job.next()).answer('Flag verified. Reviewer stopped.\nGOAL_DONE')
  const done = await job.ended()
  assert.equal(done.job?.state, 'complete')
  assert.deepEqual(
    done.agents?.map((a) => a.status),
    ['done', 'done', 'failed'],
  )
})

test('YOLO alone allows a single work round in a fresh background chat', { timeout: 30000 }, async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true, background: true })
  const lead = await job.next()
  assert(lead.tools.includes('run_shell') && lead.tools.includes('apply_edits'))
  lead.call('run_shell', { command: 'echo single-round-check' })
  const result = await job.next()
  assert.match(result.last, /single-round-check/)
  result.answer('Completed one check.')
  const done = await job.ended()
  assert(done.background)
  assert.equal(done.job?.yolo, true)
  assert.equal(done.job.persistent, false)
  assert.equal(done.job.state, 'complete')
  assert.equal(done.job.round, 1)
  assert.equal(h.count(), 2)
  await h.reject({ id: job.id, parent: job.turn, yolo: true, background: true })
  assert.equal(h.count(), 2)
})

test(
  'Persistent alone stays read only, rejects forced actions and closes on a verified blocker',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const job = await h.send({ persistent: true })
    const lead = await job.next()
    assert.equal(lead.tools.includes('apply_edits'), false)
    assert.equal(lead.tools.includes('run_shell'), false)
    lead.call('task', task)
    const denied = await job.next()
    assert.match(denied.last, /denied|disabled|not available/i)
    denied.answer('I need permission.')
    const review = await job.next()
    assert.equal(review.tools.includes('apply_edits'), false)
    assert.equal(review.tools.includes('run_shell'), false)
    review.answer('Missing edit permission.\nGOAL_BLOCKED')
    const done = await job.ended()
    assert.equal(done.job?.state, 'blocked')
    assert.equal(done.job.yolo, false)
    assert.equal(done.job.round, 2)
    assert.match(done.answer, /Missing edit permission/)
    assert.doesNotMatch(done.answer, /GOAL_BLOCKED/)
    assert.equal(done.agents?.length, 1)
    assert.equal(await h.contents(), initial)
  },
)

test('Persistent honors an explicit shell-only grant across verification', { timeout: 30000 }, async (t) => {
  const h = await fixture(t)
  const job = await h.send({ persistent: true, allowAgentShell: true })
  const lead = await job.next()
  assert(lead.tools.includes('run_shell'))
  assert.equal(lead.tools.includes('apply_edits'), false)
  lead.answer('One check remains.')
  const review = await job.next()
  assert(review.tools.includes('run_shell'))
  assert.equal(review.tools.includes('apply_edits'), false)
  await job.steer('Include the command result in the answer.')
  review.call('run_shell', { command: 'echo scoped-approval' })
  const answer = await job.next()
  assert(answer.messages.some((m) => m.role === 'user' && /command result/.test(m.content)))
  assert(answer.messages.some((m) => m.role === 'tool' && /scoped-approval/.test(m.content)))
  answer.answer('Confirmed shell access.\nGOAL_DONE')
  const done = await job.ended()
  assert.equal(done.job?.state, 'complete')
  assert.equal(done.job.yolo, false)
  assert.equal(await h.contents(), initial)
})

test(
  'manual stop interrupts verification without continuing or stopping another job',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const first = await h.send({ persistent: true, project: undefined, prompt: 'Explain the tradeoffs.' })
    ;(await first.next()).answer('Tentative answer.')
    const review = await first.next()
    const second = await h.send({
      background: true,
      persistent: true,
      project: undefined,
      prompt: 'Prepare a checklist.',
    })
    const other = await second.next()
    assert.notEqual(first.id, second.id)
    await first.stop()
    assert(review.signal.aborted)
    assert(!other.signal.aborted)
    const stopped = await first.live()
    assert.equal(stopped.job?.state, 'stopped')
    assert.equal(stopped.job.round, 2)
    assert.equal(stopped.usage.calls, 2)
    other.answer('Checklist drafted.')
    ;(await second.next()).answer('Checklist verified.\nGOAL_DONE')
    assert.equal((await second.ended()).job?.state, 'complete')
    assert.equal((await first.history()).turns[0].job?.state, 'stopped')
    assert.equal(h.count(), 4)
  },
)

test(
  'stopping after a live edit preserves its review history and undo handle',
  { timeout: 45000 },
  async (t) => {
    const h = await fixture(t)
    const job = await h.send({ yolo: true, persistent: true })
    ;(await job.next()).call('apply_edits', edits)
    const pending = await job.next()
    assert.equal(await h.contents(), expected, pending.last)
    await job.stop()
    assert(pending.signal.aborted)
    const saved = (await job.history()).turns[0]
    assert.equal(saved.job?.state, 'stopped')
    const lead = saved.agents![0]
    assert.equal(lead.status, 'stopped')
    assert.equal(lead.changes?.[0].state, 'applied')
    assert.equal(lead.changes[0].files, undefined)
    await job.undo(lead.id)
    assert.equal(await h.contents(), initial)
    assert.equal(h.count(), 2)
  },
)

test('incompatible job options are refused before dispatch or spending', { timeout: 30000 }, async (t) => {
  const h = await fixture(t)
  const before = store.spending()
  for (const flags of [{ yolo: true }, { persistent: true }]) {
    for (const conflict of [
      { web: true },
      { attachments: [{ name: 'report.txt', text: 'Check the report.' }] },
      { notes: [randomUUID()], noteModel: model },
      { agent: 'reviewer' },
      { auto: 'edit' },
      { voice: true },
      { playMode: 'measure' },
      { agentLimits: { depth: 0, total: 1, parallel: 1 } },
      { prompt: 'X'.repeat(20001) },
      { prompt: 'Inspect ' + process.env.FORTYTWO_API_KEY },
    ])
      await h.reject({ ...flags, ...conflict })
  }
  await h.reject({ yolo: true, project: undefined })
  await h.reject({ yolo: true, planMode: true })
  await h.reject({ yolo: true, persistent: true, prompt: 'Show me the changes first.' })
  await h.reject({ persistent: true, prompt: 'Stay offline.' })
  assert.equal(h.count(), 0)
  assert.deepEqual(store.spending(), before)
  assert.equal(await h.contents(), initial)
})
