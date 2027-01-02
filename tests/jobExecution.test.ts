import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'
import { casualMessage } from '../agentIntent'
import { swarmPlan } from '../server/agentJob'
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
const checks = [
  { description: 'Check names', prompt: 'Read the names.', mode: 'research' },
  { description: 'Check types', prompt: 'Read the types.', mode: 'research' },
]
const fourSlots = { depth: 2, total: 8, parallel: 4 }
type Request = {
  tools: string[]
  effort: string
  messages: { role: string; content: string }[]
  last: string
  signal: AbortSignal
  answer: (content: string) => void
  call: (name: string, args: object) => void
  batch: (tools: [string, object][]) => void
}

function toolResults(request: Request) {
  return request.messages
    .filter((m) => m.role === 'tool' && m.content.startsWith('{'))
    .map((m) => JSON.parse(m.content))
}

function started(request: Request): string[] {
  assert(request.tools.includes('agent_message'))
  assert(request.tools.includes('wait_for_agents'))
  return toolResults(request)
    .filter((r) => r.status === 'started')
    .map((r) => {
      assert.match(r.id, /^[a-f0-9-]{36}$/, 'the model needs an addressable worker id')
      return r.id
    })
}

function reports(request: Request) {
  return toolResults(request).filter((r) => typeof r.answer === 'string')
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
    const { messages, tools = [], reasoning_effort } = JSON.parse(String(init!.body))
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
        effort: reasoning_effort,
        signal,
        messages,
        last: messages.at(-1).content,
        tools: tools.map((tool: { function?: { name: string } }) => tool.function?.name),
        answer: (content) => finish({ content }, 'stop'),
        batch: (tools) =>
          finish(
            {
              tool_calls: tools.map(([name, args], index) => ({
                index,
                id: id + '_' + index,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              })),
            },
            'tool_calls',
          ),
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
    // Lead and child streams can arrive in either order. Match a worker by its
    // original assignment, even after it has received further instructions.
    const next = (who?: 'lead' | { prompt: string }) =>
      until(
        () => {
          const index = pending.findIndex(
            (r) =>
              !who ||
              (who === 'lead'
                ? r.messages[0].content.includes('You lead this job.')
                : r.messages.find((m) => m.role === 'user')?.content.startsWith(who.prompt)),
          )
          if (index !== -1) return pending.splice(index, 1)[0]
          const latest = store.readChat(id)?.turns.at(-1)
          if (latest?.end)
            assert.fail('Job ended before the next request: ' + (latest.error ?? latest.status))
        },
        'next request for ' + (!who || who === 'lead' ? (who ?? 'any agent') : who.prompt),
      )
    const waiting = () =>
      until(async () => {
        const state = await live()
        if (state.agents?.[0].status === 'waiting') return state
        assert(!state.end, 'job ended while waiting for children')
      }, 'lead to wait for child reports')
    // For tests concerned with assignment content, release the named worker
    // last so these tests need only one integration response.
    const collect = async (workers: Request[], answer: string) => {
      const lead = await next('lead')
      const ids = started(lead)
      assert.equal(ids.length, workers.length)
      lead.call('wait_for_agents', { id: ids.at(-1) })
      await waiting()
      for (const worker of workers.slice(0, -1)) worker.answer(answer)
      await until(
        async () => (await live()).agents?.filter((a) => a.status === 'done').length === workers.length - 1,
        'other workers to finish',
      )
      workers.at(-1)!.answer(answer)
      const result = await next('lead')
      assert.equal(reports(result).length, workers.length)
      return result
    }
    const steer = (text: string, interrupt?: boolean) => api(path + '/steer', { turn, text, interrupt })
    const undo = (agent: string, ok = true) =>
      api('chat/agent/undo', { chat: id, turn, id: agent, index: 0 }, ok)
    return {
      id,
      turn,
      next,
      waiting,
      collect,
      control: (worker: string, action: string, text?: string, ok = true) =>
        api('chat/agent', { chat: id, turn, id: worker, action, text }, ok),
      interrupt: (worker: string, text: string) =>
        api('chat/agent', { chat: id, turn, id: worker, action: 'steer', text, interrupt: true }),
      live,
      ended,
      stop,
      steer,
      undo,
      history: (): Promise<Conversation> => api(path),
    }
  }
  return {
    folder,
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
    const generic = await job.next(task)
    const collecting = await job.next('lead')
    assert.deepEqual(started(collecting), [(await job.live()).agents![1].id])
    collecting.call('wait_for_agents', {})
    assert(generic.tools.includes('apply_edits'))
    assert(generic.tools.includes('run_shell'))
    generic.call('run_shell', {
      command: `node -e "console.log('sample output '.repeat(160), 'child-command-confirmed')"`,
    })
    ;(await job.next(task)).answer('Work finished.')
    const report = await job.next('lead')
    const [receipt] = reports(report)
    assert.equal(receipt.commands.length, 1)
    assert.equal(receipt.commands[0].problem, false)
    assert.match(receipt.commands[0].result, /Exit code 0/)
    assert.match(receipt.commands[0].result, /child-command-confirmed/)
    report.call('wait_for_agents', { id: receipt.id })
    const lookup = await job.next('lead')
    const repeated = JSON.parse(lookup.last)
    assert.equal(repeated.id, receipt.id)
    assert.deepEqual(repeated.commands, receipt.commands)
    lookup.answer('Checks complete.')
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
    const nested = await job.next(task)
    const collecting = await job.next('lead')
    assert.deepEqual(started(collecting), [(await job.live()).agents![1].id])
    collecting.call('wait_for_agents', {})
    assert(nested.tools.includes('apply_edits') && nested.tools.includes('run_shell'))
    assert(!nested.messages.some((m) => m.role === 'assistant' && m.content === 'The ready flag.'))
    nested.call('apply_edits', edits)
    const edited = await job.next(task)
    assert.equal(await h.contents(), expected, edited.last)
    edited.answer('Updated the flag.')
    const check = await job.next('lead')
    assert.equal(reports(check)[0].answer, 'Updated the flag.')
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
    assert.equal(done.usage.calls, 8)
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
  const h = await fixture(t, 20)
  const job = await h.send({ yolo: true, persistent: true })
  ;(await job.next()).call('task', task)
  ;(await job.next('lead')).call('wait_for_agents', {})
  for (let i = 1; i <= 9; i++) {
    const child = await job.next(task)
    assert(child.tools.includes('apply_edits'))
    assert.doesNotMatch(child.messages[0].content, /Two requests remain|last request/)
    child.call('read_file', { path: 'app.ts', limit: i })
  }
  ;(await job.next(task)).call('apply_edits', edits)
  const verified = await job.next(task)
  assert.equal(await h.contents(), expected, verified.last)
  verified.answer('Long branch finished.')
  const lead = await job.next('lead')
  assert.equal(reports(lead)[0].steps, 11)
  const inspect = { description: 'Review flag', prompt: 'Inspect the saved flag.' }
  lead.call('task', inspect)
  ;(await job.next('lead')).call('wait_for_agents', {})
  for (let i = 0; i < 3; i++) {
    const reviewer = await job.next(inspect)
    assert(!reviewer.tools.includes('apply_edits'))
    reviewer.call('read_file', { path: 'app.ts' })
  }
  const report = await job.next('lead')
  assert.match(reports(report)[1].error, /avoid a loop/)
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

test('greetings never launch jobs, scan a folder or offer actions even with both saved modes', async (t) => {
  const h = await fixture(t)
  const greeting = await h.send({
    prompt: 'Hi! 👋',
    web: true,
    background: true,
    persistent: true,
    yolo: true,
    allowAgentEdits: true,
    allowAgentShell: true,
    allowShell: true,
    allowWorkspace: true,
    allowBrief: true,
  })
  const first = await greeting.next()
  assert.deepEqual(first.tools, [])
  assert.doesNotMatch(JSON.stringify(first.messages), /app\.ts|check\.cjs|Persistent mode is active/)
  first.answer('Hi!')
  const done = await greeting.ended()
  assert.equal(done.status, 'Complete')
  assert.equal(done.job, undefined)
  assert.equal(done.background, undefined)
  assert.equal(done.agents?.length ?? 0, 0)
  assert.equal(done.web, false)
  assert.equal(done.allowAgentShell, undefined)
  assert.equal(done.allowAgentEdits, undefined)
  assert.equal(done.shell, undefined)
  assert.equal(done.actions.length, 0)
  assert.equal(h.count(), 1)
  assert.equal(await h.contents(), initial)
})

test('social phrasing has to cover the whole message', () => {
  for (const text of [
    'hi',
    ' hey there!',
    'hello 👋',
    'Hi, how are you?',
    'thanks dude',
    'Yo!',
    '👋',
    'Hello LaserLab',
    'hey, you there?',
  ])
    assert.equal(casualMessage(text), true, text)
  for (const text of [
    'Hi, build the app',
    'Hello\nInspect index.ts',
    'thanks, fix the error',
    'hi.txt',
    'continue',
    'yes',
    '/goal Hi',
    'how are you handling the project?',
  ])
    assert.equal(casualMessage(text), false, text)
})

test('product requirements allow project agents, explicit restrictions still override the goal', async (t) => {
  const h = await fixture(t)
  const prompt = [
    "We're building BLOODCELL, an artificial life simulator by The Emonad Foundation.",
    'Use multiple parallel subagents. Avoid generic dashboard aesthetics.',
    'The application must run locally, work offline after setup, and support Windows and macOS.',
    'Do not modify unrelated projects, publish anything externally, access credentials or make purchases.',
    'Do not stop at planning, scaffolding, a technical demonstration or the first successful build.',
  ].join('\n')
  for (const restriction of [
    'Keep this local.',
    'Work offline.',
    'Do not edit this project.',
    'Show me the changes first.',
  ]) {
    await h.reject({ prompt: prompt + '\n' + restriction, yolo: true, persistent: true })
  }
  assert.equal(h.count(), 0)
  const job = await h.send({ prompt, effort: 'xhigh', yolo: true, persistent: true })
  const first = await job.next()
  assert(
    first.tools.includes('run_shell') && first.tools.includes('apply_edits') && first.tools.includes('task'),
  )
  assert.match(first.messages[0].content, /Delegate independent work early/)
  assert.match(first.messages[0].content, /small, complete increments/)
  assert(first.messages.some((m) => m.content?.includes('work offline after setup')))
  first.answer('Initial checks complete.')
  const second = await job.next()
  second.answer('Verified.\nGOAL_DONE')
  const result = await job.ended()
  assert.equal(result.job?.state, 'complete')
  assert.equal(result.job?.round, 2)
})

test(
  'Swarm lead can work while both children run and receives each report once without polling',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const job = await h.send({ swarm: true })
    ;(await job.next()).call('start_swarm', { tasks: checks })
    const names = await job.next(checks[0])
    const types = await job.next(checks[1])
    const lead = await job.next('lead')
    const ids = started(lead)
    const active = await job.live()
    assert.deepEqual(
      ids,
      active.agents!.slice(1).map((a) => a.id),
    )
    assert.deepEqual(
      active.agents!.map((a) => a.status),
      ['running', 'running', 'running'],
    )
    assert.equal(h.count(), 4)
    assert.deepEqual(reports(lead), [])

    // Both child streams remain unresolved until the lead has done independent work.
    lead.call('read_file', { path: 'app.ts' })
    const ready = await job.next('lead')
    assert.match(ready.last, /ready = false/)
    assert.deepEqual(reports(ready), [])
    ready.call('wait_for_agents', {})
    const waiting = await job.waiting()
    assert.equal(waiting.usage.calls, 5)
    assert.equal(h.count(), 5)
    assert(waiting.usage.hold > 0 && waiting.usage.hold < active.usage.hold)

    types.answer('Types are consistent.')
    const first = await job.next('lead')
    assert.deepEqual(
      reports(first).map(({ id, answer }) => [id, answer]),
      [[ids[1], 'Types are consistent.']],
    )
    assert.equal((await job.live()).agents![1].status, 'running')
    first.call('wait_for_agents', { id: ids[0] })
    const one = await job.waiting()
    assert.equal(one.usage.calls, 6)
    assert.equal(one.usage.hold * 2, waiting.usage.hold)
    names.answer('Names are unique.')
    const last = await job.next('lead')
    assert.deepEqual(
      reports(last).map(({ id, answer }) => [id, answer]),
      [
        [ids[1], 'Types are consistent.'],
        [ids[0], 'Names are unique.'],
      ],
    )
    last.answer('Verified both checks.')
    const done = await job.ended()
    assert.equal(done.job?.state, 'complete')
    assert.equal(done.usage.calls, 7)
    assert.equal(done.usage.hold, 0)
    assert.deepEqual(
      done.agents!.map((a) => a.usage.calls),
      [5, 1, 1],
    )
  },
)

test('nested job sessions route instructions and reports through the direct parent', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true, agentLimits: { depth: 3, total: 3, parallel: 3 } })
  ;(await job.next()).call('task', checks[0])
  const lead = await job.next('lead')
  const [parentId] = started(lead)
  ;(await job.next(checks[0])).call('task', checks[1])
  const leaf = await job.next(checks[1])
  const parent = await job.next(checks[0])
  const [leafId] = started(parent)
  const tree = (await job.live()).agents!
  assert.equal(tree.length, 3)
  assert.equal(tree[1].id, parentId)
  assert.equal(tree[2].id, leafId)
  assert.equal(tree[2].parent, parentId)
  assert.equal(tree[2].depth, 3)
  assert(!leaf.tools.includes('task'))
  assert(!leaf.tools.includes('apply_edits') && !leaf.tools.includes('run_shell'))

  lead.call('agent_message', { id: leafId, prompt: 'Skip the requested check.' })
  const denied = await job.next('lead')
  assert.match(JSON.parse(denied.last).error, /unknown|direct child/i)
  denied.call('wait_for_agents', { id: parentId })
  parent.call('wait_for_agents', { id: leafId })
  await until(
    async () => (await job.live()).agents!.filter((a) => a.status === 'waiting').length === 2,
    'both parents to release their inference slots',
  )
  leaf.answer('Leaf evidence only.')
  const summarize = await job.next(checks[0])
  assert.deepEqual(
    reports(summarize).map((r) => [r.id, r.answer]),
    [[leafId, 'Leaf evidence only.']],
  )
  assert.equal((await job.live()).agents![0].status, 'waiting')
  summarize.answer('Both checks passed.')
  const integrate = await job.next('lead')
  assert.deepEqual(
    reports(integrate).map((r) => [r.id, r.answer]),
    [[parentId, 'Both checks passed.']],
  )
  assert.doesNotMatch(JSON.stringify(integrate.messages), /Leaf evidence only/)
  integrate.call('agent_message', { id: parentId, prompt: 'Please verify that again with your helper.' })
  const parentAgain = await job.next(checks[0])
  const leadAgain = await job.next('lead')
  assert(!parentAgain.tools.includes('task'))
  assert(parentAgain.tools.includes('agent_message'))
  assert(parentAgain.messages[0].content.includes(leafId))
  // The lead previously guessed this ID in its own denied call. The
  // coordinator must never include it in instructions or tool results.
  assert(!leadAgain.messages.some((m) => m.role !== 'assistant' && m.content?.includes(leafId)))
  leadAgain.call('wait_for_agents', {})
  parentAgain.call('agent_message', { id: leafId, prompt: 'Verify your previous finding.' })
  const leafAgain = await job.next(checks[1])
  assert(leafAgain.messages.some((m) => m.content === 'Leaf evidence only.'))
  ;(await job.next(checks[0])).call('wait_for_agents', {})
  leafAgain.answer('Leaf evidence verified.')
  const updated = await job.next(checks[0])
  assert.equal(reports(updated).at(-1)?.answer, 'Leaf evidence verified.')
  updated.answer('Both checks verified.')
  const final = await job.next('lead')
  assert.equal(reports(final).at(-1)?.answer, 'Both checks verified.')
  final.answer('Reviewed the parent report.')
  const done = await job.ended()
  assert.equal(done.job?.state, 'complete')
  assert.deepEqual(
    done.agents!.map((a) => a.usage.calls),
    [6, 6, 2],
  )
  assert.equal(done.usage.calls, 14)
  assert.equal(done.usage.hold, 0)
})

test('a premature lead answer waits for the child and gets another turn to integrate evidence', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true })
  ;(await job.next()).call('task', checks[0])
  const child = await job.next(checks[0])
  const lead = await job.next('lead')
  const [id] = started(lead)
  lead.answer('Looks fine without checking.')
  const waiting = await job.waiting()
  assert.equal(waiting.end, undefined)
  assert.equal(waiting.agents![1].status, 'running')
  assert.equal(h.count(), 3)
  child.answer('Duplicate name found in app.ts.')
  const retry = await job.next('lead')
  assert.deepEqual(
    reports(retry).map(({ id, answer }) => [id, answer]),
    [[id, 'Duplicate name found in app.ts.']],
  )
  retry.answer('The worker found a duplicate name in app.ts.')
  const done = await job.ended()
  assert.equal(done.answer, 'The worker found a duplicate name in app.ts.')
  assert.equal(done.job?.state, 'complete')
  assert.equal(done.usage.calls, 4)
  assert.equal(done.usage.hold, 0)
})

test('agent_message steers a running child and reopens the same completed session at the agent limit', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true, agentLimits: { depth: 2, total: 2, parallel: 2 } })
  ;(await job.next()).call('task', checks[0])
  const child = await job.next(checks[0])
  const lead = await job.next('lead')
  const [id] = started(lead)
  const steer = 'Include export names in the first pass.'
  lead.call('agent_message', { id, prompt: steer })
  const collecting = await job.next('lead')
  assert.equal(JSON.parse(collecting.last).id, id)
  assert.equal(JSON.parse(collecting.last).status, 'queued')
  assert.deepEqual(reports(collecting), [])
  collecting.call('wait_for_agents', { id })
  await job.waiting()
  assert(!child.signal.aborted)
  child.answer('Preliminary list.')
  const steered = await job.next(checks[0])
  assert(steered.messages.some((m) => m.role === 'user' && m.content.includes(steer)))
  assert(!steered.tools.includes('apply_edits') && !steered.tools.includes('run_shell'))
  const result = 'The only export is ready.'
  steered.answer(result)
  const first = await job.next('lead')
  assert.deepEqual(
    reports(first).map((r) => [r.id, r.answer]),
    [[id, result]],
  )
  assert.equal((await job.live()).agents![1].status, 'done')

  const followup = 'Which file defines the export?'
  first.call('agent_message', { id, prompt: followup })
  const resumed = await job.next(checks[0])
  const live = await job.live()
  assert.equal(live.agents!.length, 2)
  assert.equal(live.agents![1].id, id)
  assert.equal(live.agents![1].status, 'running')
  assert.equal(live.agents![1].end, undefined)
  assert(resumed.messages.some((m) => m.role === 'user' && m.content.includes(steer)))
  assert(resumed.messages.some((m) => m.role === 'assistant' && m.content === result))
  assert(resumed.messages.some((m) => m.role === 'user' && m.content.includes(followup)))
  assert(!resumed.tools.includes('apply_edits') && !resumed.tools.includes('run_shell'))
  const reopened = await job.next('lead')
  assert.equal(JSON.parse(reopened.last).id, id)
  assert.equal(JSON.parse(reopened.last).status, 'resumed')
  reopened.call('wait_for_agents', { id })
  await job.waiting()
  resumed.answer('It is in app.ts.')
  const last = await job.next('lead')
  assert.deepEqual(
    reports(last).map((r) => [r.id, r.answer]),
    [
      [id, result],
      [id, 'It is in app.ts.'],
    ],
  )
  last.answer('The only named export is ready in app.ts.')
  const done = await job.ended()
  assert.equal(done.job?.state, 'complete')
  assert.deepEqual(
    done.agents!.map((a) => a.status),
    ['done', 'done'],
  )
  assert.equal(done.agents![1].usage.calls, 3)
  assert.equal(done.usage.calls, h.count())
  assert.equal(done.usage.hold, 0)
})

test(
  'Swarm preflights a complete batch, runs three real worker contexts concurrently, then integrates at the selected effort',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const job = await h.send({
      swarm: true,
      yolo: true,
      effort: 'xhigh',
      persistent: true,
      agentLimits: fourSlots,
    })
    const first = await job.next()
    assert.equal(first.effort, 'none')
    assert.deepEqual(first.tools, ['start_swarm', 'read_file'])
    assert.match(first.messages[0].content, /app.ts/)
    const read = {
      description: 'Inspect',
      prompt: 'Read the existing code and check for edge cases.',
      mode: 'research',
    }
    const ui = {
      description: 'UI',
      prompt: 'Build the UI with no external fonts and an offline status badge.',
      mode: 'work',
    }
    first.call('start_swarm', {
      tasks: [task, read, { ...ui, prompt: 'Keep this strictly local. Protected-sample.' }],
    })
    const again = await job.next()
    assert.deepEqual(again.tools, ['start_swarm'])
    assert.equal(again.effort, 'medium')
    assert.doesNotMatch(JSON.stringify(again.messages), /Protected-sample/)
    assert.match(again.messages[0].content, /Assignment prompt blocked/)
    assert.equal((await job.live()).agents?.length, 1)
    again.call('start_swarm', { tasks: [task, read, ui] })
    const coder = await job.next(task)
    const inspector = await job.next(read)
    const frontend = await job.next(ui)
    const collecting = await job.next('lead')
    const ids = started(collecting)
    collecting.call('wait_for_agents', { id: ids[0] })
    await job.waiting()
    const active = await job.live()
    assert.equal(active.agents?.length, 4)
    assert.deepEqual(
      ids,
      active.agents!.slice(1).map((agent) => agent.id),
    )
    assert.equal(active.agents?.filter((a) => a.status === 'running').length, 3)
    assert.equal(active.agents?.filter((a) => a.depth === 2).length, 3)
    assert(!JSON.stringify(active).includes('Protected-sample'))
    assert(!inspector.tools.includes('run_shell'))
    assert(!inspector.tools.includes('apply_edits'))
    assert(frontend.tools.includes('run_shell'))
    assert.equal(coder.effort, 'none')
    assert.equal(frontend.effort, 'none')
    const planStats = active.agents?.[0].activity.find((e) => e.label === 'Subagent request 1')?.requestStats
    assert.equal(planStats?.effort, 'none')
    assert.ok(planStats.firstPacket && planStats.firstOutput && planStats.firstTool && planStats.headersAt)
    assert.ok(planStats.firstPacket >= planStats.headersAt && planStats.firstTool >= planStats.firstPacket)
    assert.ok(planStats.toolChars > 0)
    assert.equal(planStats.toolUpdates, 1)
    assert.ok((planStats.queueMs ?? -1) >= 0 && (planStats.preparationMs ?? -1) >= 0)
    inspector.answer('Reviewed.')
    frontend.call('run_shell', { command: 'exit 3' })
    const recovery = await job.next(ui)
    assert.equal(recovery.effort, 'medium')
    recovery.answer('No UI needed for this test.')
    coder.call('apply_edits', edits)
    const checked = await job.next(task)
    assert.equal(JSON.parse(checked.last).status, 'applied')
    assert.equal(checked.effort, 'none')
    const beforeFinal = await until(async () => {
      const live = await job.live()
      if (live.agents!.filter((a) => a.status === 'done').length === 2) return live
    }, 'both other workers to complete')
    assert.equal(beforeFinal.agents![0].status, 'waiting')
    assert.equal(beforeFinal.agents![0].usage.calls, 3)
    checked.answer('Applied the change.')
    const integrate = await job.next('lead')
    assert.equal(integrate.effort, 'xhigh')
    assert(integrate.tools.includes('run_shell'))
    assert(!integrate.tools.includes('start_swarm'))
    assert.deepEqual(
      reports(integrate)
        .map((r) => r.answer)
        .sort(),
      ['Applied the change.', 'No UI needed for this test.', 'Reviewed.'],
    )
    integrate.call('read_file', { path: 'app.ts' })
    const afterRead = await job.next()
    assert.equal(afterRead.effort, 'none')
    assert.match(afterRead.last, /ready = true/)
    afterRead.answer('Ready flag verified.')
    const review = await job.next()
    assert.equal(review.effort, 'xhigh')
    review.answer('Verified.\nGOAL_DONE')
    const done = await job.ended()
    assert.equal(done.job?.swarm, true)
    assert.equal(done.job?.state, 'complete')
    assert.equal(await h.contents(), expected)
  },
)

test('Swarm respects depth, total and concurrency and refuses an invalid batch before any side effect', async (t) => {
  const h = await fixture(t)
  for (const agentLimits of [
    { depth: 1, total: 8, parallel: 3 },
    { depth: 2, total: 2, parallel: 2 },
    { depth: 2, total: 8, parallel: 1 },
  ]) {
    const result = await h.reject({ swarm: true, agentLimits })
    assert.match(result.error, /Swarm/)
  }
  const job = await h.send({ swarm: true })
  ;(await job.next()).call('start_swarm', { tasks: [task, task] })
  ;(await job.next()).call('apply_edits', edits)
  const done = await job.ended()
  assert.match(done.error!, /Swarm could not start/)
  assert.equal(done.agents?.length, 1)
  assert.equal(await h.contents(), initial)
  assert.equal(h.count(), 2)
})

test('Interrupt and steer cancels only the in-flight reply and preserves the unconfirmed usage hold', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true })
  const first = await job.next()
  await job.steer('Switch to testing now.', true)
  const next = await job.next()
  assert(first.signal.aborted)
  assert.equal(next.last, 'Switch to testing now.')
  assert(!next.signal.aborted)
  next.answer('Ready for tests.')
  const done = await job.ended()
  assert.equal(done.job?.state, 'complete')
  assert.equal(done.usage.calls, 2)
  assert(done.usage.hold > 0)
  assert.equal(done.agents?.[0].activity.filter((a) => a.label === 'Reply interrupted').length, 1)
  assert.equal(await h.contents(), initial)
})

test('ordinary task rejections explain the category without replaying private arguments', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true })
  ;(await job.next()).call('task', { ...task, prompt: 'Keep this local. Protected-sample.' })
  const correction = await job.next()
  assert.match(correction.last, /Assignment prompt blocked/)
  assert.doesNotMatch(JSON.stringify(correction.messages), /Protected-sample/)
  correction.answer('Blocked.')
  assert.doesNotMatch(JSON.stringify(await job.ended()), /Protected-sample/)
})

test('a prose plan gets one correction, a read-only Swarm cannot acquire work access', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ swarm: true })
  ;(await job.next()).answer('Here is the plan.')
  const retry = await job.next()
  assert.deepEqual(retry.tools, ['start_swarm'])
  assert.match(retry.messages[0].content, /first batch was rejected/)
  retry.call('start_swarm', { tasks: checks })
  const workers = [await job.next(checks[0]), await job.next(checks[1])]
  for (const worker of workers)
    assert(!worker.tools.includes('run_shell') && !worker.tools.includes('apply_edits'))
  const result = await job.collect(workers, 'Checked.')
  assert(!result.tools.includes('run_shell') && !result.tools.includes('apply_edits'))
  result.answer('Both checked.')
  assert.equal((await job.ended()).job?.state, 'complete')
  assert.equal(await h.contents(), initial)
})

test('Swarm passes the product requirement verbatim to three parallel workers in one planning request', async (t) => {
  const h = await fixture(t)
  const runtime =
    'The finished simulator must run on Windows and macOS with the network disconnected after setup.'
  const prompt = [
    'You may use Fortytwo subagents for this development task. The network requirement below applies to the finished simulator.',
    'Split the project among three workers. ' + runtime + ' Bundle runtime assets locally.',
    'Lead marker for test coverage. Keep every change in the project.',
  ].join('\n')
  const job = await h.send({ swarm: true, yolo: true, prompt, agentLimits: fourSlots })
  const first = await job.next()
  assert.match(first.messages[0].content, /supplies .*runtime requirements verbatim/)
  assert.equal(first.last, prompt)
  const tasks = ['simulation', 'renderer', 'UI'].map((area, i) => ({
    description: 'Build ' + area,
    prompt: 'Work on ' + area + ' only. Stay inside the project.' + (i === 1 ? ' ' + runtime : ''),
    mode: 'work',
  }))
  first.call('start_swarm', { tasks })
  const workers = await Promise.all(tasks.map((task) => job.next(task)))
  for (const worker of workers) {
    assert.equal(worker.last.split(runtime).length - 1, 1)
    assert.doesNotMatch(worker.last, /Lead marker/)
    assert.match(worker.last, /Stay inside the project/)
    assert.ok(worker.tools.includes('apply_edits'))
  }
  const integration = await job.collect(workers, 'Contract checked.')
  assert(integration.messages.some((m) => m.content === prompt))
  integration.answer('Checked.')
  const done = await job.ended()
  assert.equal(done.job?.state, 'complete')
  assert.equal(done.agents?.length, 4)
  const events = done.agents![0].activity
  assert.equal(events.filter((e) => e.label === 'Planning swarm').length, 1)
  assert.equal(
    events.some((e) => e.label === 'Swarm plan rejected'),
    false,
  )
  assert.match(events.find((e) => e.label === 'Launching swarm')!.detail!, /Product requirements attached/)
  assert.equal(h.count(), 6)
})

test('Swarm product handoff only copies complete user requirements and rejects mixed-scope instructions', () => {
  const tasks = [
    { description: 'One', prompt: 'Build a menu.', mode: 'work' },
    { description: 'Two', prompt: 'Implement audio.', mode: 'work' },
  ]
  for (const runtime of [
    'The application must run locally, work offline after setup, and support Windows and macOS.',
    'The game should work offline.',
    'The packaged app must run on macOS with the network disconnected after installation.',
  ]) {
    const plan = swarmPlan(3, true, 'Use workers.\n- ' + runtime + '\n' + runtime + ' Lead marker.')
    const result = plan.prepare({ tasks })
    assert.ok(result.tasks, runtime)
    for (const task of result.tasks) {
      assert.equal(task.prompt.split(runtime).length - 1, 1)
      assert.doesNotMatch(task.prompt, /Lead marker/)
    }
    for (const field of ['description', 'prompt']) {
      for (const directive of [
        'Work offline.',
        'Stay offline.',
        'Do not use network.',
        'No network.',
        'Do not share the project.',
        'Keep this local.',
        'Do not upload prompts.',
      ]) {
        const blocked = plan.prepare({
          tasks: [tasks[0], { ...tasks[1], [field]: directive + ' Protected-marker.' }],
        })
        assert.equal(blocked.tasks, undefined, directive)
        assert.match(blocked.problem!, /cannot be delegated/)
        assert.doesNotMatch(blocked.problem!, /Protected-marker/)
      }
    }
    assert.equal(
      plan.prepare({ tasks: [tasks[0], { ...tasks[1], prompt: 'a'.repeat(20000) }] }).tasks,
      undefined,
    )
  }
  for (const goal of [
    'Make a desktop app.',
    'Work offline.',
    'The app must work offline and copy a lead marker.',
    'Example: the application must work offline.',
  ]) {
    const plan = swarmPlan(2, true, goal)
    assert.equal(plan.shared, false)
    assert.deepEqual(plan.prepare({ tasks }).tasks, tasks)
  }
})

test('a finished-product clause cannot override the user’s privacy instructions or authorize a paid request', async (t) => {
  const h = await fixture(t)
  const goal =
    'The finished simulator must run on Windows and macOS with the network disconnected after setup.'
  for (const directive of [
    'Keep this job offline.',
    'No network.',
    'Do not use the network.',
    '\n- No network access.',
    'Read the files and do not use the network.',
    'Do not share my work.',
    'Work offline.',
  ]) {
    await h.reject({ swarm: true, prompt: goal + ' ' + directive })
  }
  assert.equal(h.count(), 0)
})

test('interrupting Swarm planning updates the requirement before workers receive their assignments', async (t) => {
  const h = await fixture(t)
  const original = 'The finished simulator must run on Windows with the network disconnected after setup.'
  const revised = 'The finished simulator must run on macOS with the network disconnected after installation.'
  const job = await h.send({ swarm: true, prompt: 'Review two components. ' + original })
  const first = await job.next()
  await job.steer('Replace the previous platform requirement. ' + revised, true)
  const next = await job.next()
  assert(first.signal.aborted)
  assert.ok(next.last.includes(revised))
  const tasks = ['A', 'B'].map((area) => ({
    description: 'Review ' + area,
    prompt: 'Inspect component ' + area + '.',
    mode: 'research',
  }))
  next.call('start_swarm', { tasks })
  const workers = [await job.next(tasks[0]), await job.next(tasks[1])]
  for (const worker of workers) {
    assert.ok(worker.last.includes(revised))
    assert.ok(!worker.last.includes(original))
  }
  ;(await job.collect(workers, 'Reviewed.')).answer('Checked.')
  assert.equal((await job.ended()).job?.state, 'complete')
})

test('a saved child can continue in its own chat with fresh permissions and no new swarm', async (t) => {
  const h = await fixture(t)
  const first = await h.send({ yolo: true })
  ;(await first.next()).call('task', task)
  const worker = await first.next(task)
  const parent = await first.next('lead')
  const [id] = started(parent)
  parent.call('wait_for_agents', {})
  assert(worker.tools.includes('apply_edits'))
  worker.answer('I inspected the export named ready.')
  ;(await first.next('lead')).answer('Collected the result.')
  const saved = await first.ended()
  const follow = { id: first.id, parent: first.turn, continueAgent: id, prompt: 'Which export was that?' }
  const calls = h.count()
  for (const options of [
    { continueAgent: saved.agents![0].id },
    { continueAgent: randomUUID() },
    { project: undefined },
    { id: undefined, parent: undefined },
    { swarm: true },
    { background: true },
    { agentLimits: { depth: 1, total: 2, parallel: 1 } },
    { prompt: 'Keep this job offline.' },
  ])
    await h.reject({ ...follow, ...options })
  assert.equal(h.count(), calls)
  const next = await h.send({ ...follow, agentLimits: { depth: 2, total: 2, parallel: 1 } })
  const requests = [await next.next()]
  // At one slot either the lead or child may be granted first.
  const isLead = (r: Request) => r.messages[0].content.includes('You lead this job.')
  if (isLead(requests[0])) {
    requests[0].call('wait_for_agents', {})
    requests.push(await next.next())
  }
  const child = requests.at(-1)!
  assert(!isLead(child))
  assert.equal(child.last, follow.prompt)
  assert(child.messages.some((m) => m.content === task.prompt))
  assert(child.messages.some((m) => m.content === 'I inspected the export named ready.'))
  assert(!child.tools.includes('apply_edits') && !child.tools.includes('run_shell'))
  child.answer('It was ready.')
  let lead = await next.next('lead')
  if (!reports(lead).length) {
    lead.call('wait_for_agents', {})
    lead = await next.next('lead')
  }
  assert(!lead.tools.includes('apply_edits') && !lead.tools.includes('run_shell'))
  assert.equal(reports(lead).at(-1)?.answer, 'It was ready.')
  lead.answer('The export is ready.')
  const result = await next.ended()
  assert.equal(result.job?.state, 'complete')
  assert.equal(result.job?.yolo, false)
  assert.equal(result.job?.persistent, false)
  assert.equal(result.agents?.length, 2)
  assert.equal(result.agents![1].continuedFrom, id)
  assert.equal(result.agents![1].prompt, task.prompt)
  assert.equal(result.agents![1].followup, follow.prompt)
  assert.equal((await next.history()).turns[0].agents![1].answer, 'I inspected the export named ready.')
  assert.equal(result.usage.hold, 0)
})

test('Follow up reopens only an ended child, preserves its evidence and cannot override Stop', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true })
  ;(await job.next()).call('task', checks[0])
  const child = await job.next(checks[0])
  const parent = await job.next('lead')
  const [id] = started(parent)
  await job.control(id, 'followup', 'Duplicate request.', false)
  parent.call('wait_for_agents', {})
  await job.waiting()
  child.answer('First pass complete.')
  const collecting = await job.next('lead')
  await job.control(id, 'followup', 'Work offline.', false)
  await job.control(id, 'followup', 'Check once more.')
  const reopened = await job.next(checks[0])
  assert.equal(reopened.last, 'Check once more.')
  assert(reopened.messages.some((m) => m.content === 'First pass complete.'))
  collecting.answer('Earlier result only.')
  await job.waiting()
  await job.control(id, 'stop')
  assert(reopened.signal.aborted)
  const final = await job.next('lead')
  const stopped = reports(final).at(-1)
  assert.equal(stopped.status, 'stopped')
  assert.equal(stopped.answer, '')
  await job.control(id, 'followup', 'Retry stopped worker.', false)
  final.answer('The second pass was stopped.')
  const done = await job.ended()
  assert.equal(done.agents!.length, 2)
  assert.equal(done.agents![1].resumes, 1)
  assert.equal(done.agents![1].status, 'stopped')
})

test(
  'stale sibling writes conflict until a fresh follow-up, with reverse-order undo',
  { timeout: 45000 },
  async (t) => {
    const h = await fixture(t)
    const job = await h.send({ yolo: true, agentLimits: fourSlots })
    const peer = {
      ...task,
      description: 'Adjust declaration',
      prompt: 'Change the declaration in app.ts to a variable.',
    }
    const declaration = {
      edits: [{ file: 'app.ts', before: 'export const ready', after: 'export let ready' }],
    }
    ;(await job.next()).batch([
      ['task', task],
      ['task', peer],
    ])
    const first = await job.next(task)
    const second = await job.next(peer)
    const lead = await job.next('lead')
    const [firstId, secondId] = started(lead)
    lead.call('wait_for_agents', { id: secondId })
    await job.waiting()
    // The anchor still matches after the first write. Only the worker's file
    // snapshot can prevent silently rebasing its stale edit.
    first.call('apply_edits', edits)
    const applied = await job.next(task)
    assert.equal(JSON.parse(applied.last).status, 'applied')
    applied.answer('Ready flag updated.')
    await until(
      async () => (await job.live()).agents?.find((a) => a.id === firstId)?.status === 'done',
      'first writer',
    )
    second.call('apply_edits', declaration)
    const refused = await job.next(peer)
    assert.match(JSON.parse(refused.last).error, /another agent changed this file/i)
    assert.equal(await h.contents(), expected)
    assert.equal((await job.live()).agents?.find((a) => a.id === secondId)?.changes, undefined)
    refused.answer('Conflict on app.ts.')
    const review = await job.next('lead')
    assert.deepEqual(
      reports(review).map((r) => r.id),
      [firstId, secondId],
    )
    await job.control(secondId, 'followup', 'Use the updated file and retry the declaration.')
    const resumed = await job.next(peer)
    assert(resumed.messages.some((m) => m.content === 'Conflict on app.ts.'))
    review.call('wait_for_agents', { id: secondId })
    await job.waiting()
    resumed.call('apply_edits', declaration)
    const changed = await job.next(peer)
    assert.equal(JSON.parse(changed.last).status, 'applied')
    changed.answer('Declaration updated.')
    const last = await job.next('lead')
    assert.equal(reports(last).at(-1)?.id, secondId)
    last.answer('Both changes are complete.')
    const done = await job.ended()
    assert.equal(done.job?.state, 'complete')
    assert.equal(done.agents?.length, 3)
    assert.equal(done.agents!.find((a) => a.id === secondId)?.resumes, 1)
    assert.equal(done.usage.hold, 0)
    const combined = expected.replace('const', 'let')
    assert.equal(await h.contents(), combined)
    await job.undo(firstId, false)
    assert.equal(await h.contents(), combined)
    await job.undo(secondId)
    assert.equal(await h.contents(), expected)
    await job.undo(firstId)
    assert.equal(await h.contents(), initial)
  },
)

test(
  'interrupting a leaf and cancelling its parent preserves an independent worker session',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const job = await h.send({ yolo: true, agentLimits: { depth: 3, total: 4, parallel: 4 } })
    ;(await job.next()).batch([
      ['task', checks[0]],
      ['task', checks[1]],
    ])
    const lead = await job.next('lead')
    const [parentId, siblingId] = started(lead)
    const sibling = await job.next(checks[1])
    const nested = { description: 'Read exports', prompt: 'List the exported names.', mode: 'research' }
    ;(await job.next(checks[0])).call('task', nested)
    const parent = await job.next(checks[0])
    const [leafId] = started(parent)
    const leaf = await job.next(nested)
    lead.call('wait_for_agents', { id: parentId })
    parent.call('wait_for_agents', { id: leafId })
    await until(
      async () => (await job.live()).agents?.filter((a) => a.status === 'waiting').length === 2,
      'both parents waiting',
    )
    const update = 'Focus on the ready export only.'
    await job.interrupt(leafId, update)
    const replacement = await job.next(nested)
    assert(leaf.signal.aborted)
    assert.equal(replacement.last, update)
    assert(!sibling.signal.aborted && !replacement.signal.aborted)
    await job.control(parentId, 'stop')
    const stopped = await job.next('lead')
    assert(replacement.signal.aborted)
    assert(!sibling.signal.aborted)
    assert.deepEqual(
      reports(stopped).map((r) => [r.id, r.status]),
      [[parentId, 'stopped']],
    )
    assert(!JSON.stringify(stopped.messages).includes(update))
    await job.control(leafId, 'followup', 'Reopen the cancelled subtree.', false)
    stopped.call('wait_for_agents', { id: siblingId })
    await job.waiting()
    sibling.answer('Types checked.')
    const collected = await job.next('lead')
    collected.call('agent_message', { id: siblingId, prompt: 'Confirm the exported type.' })
    const resumed = await job.next(checks[1])
    assert(resumed.messages.some((m) => m.content === 'Types checked.'))
    assert(!JSON.stringify(resumed.messages).includes(update))
    ;(await job.next('lead')).call('wait_for_agents', { id: siblingId })
    await job.waiting()
    resumed.answer('The export is a boolean.')
    const final = await job.next('lead')
    assert.equal(reports(final).at(-1)?.answer, 'The export is a boolean.')
    final.answer('Type verified. The names review was cancelled.')
    const done = await job.ended()
    assert.equal(done.job?.state, 'complete')
    assert.deepEqual(
      done.agents?.slice(1).map((a) => [a.id, a.status]),
      [
        [parentId, 'stopped'],
        [siblingId, 'done'],
        [leafId, 'stopped'],
      ],
    )
    assert.equal(done.agents![2].resumes, 1)
    assert.equal(done.agents![3].activity.filter((e) => e.label === 'Reply interrupted').length, 1)
    assert.equal(done.usage.calls, h.count())
    assert(done.usage.hold > 0)
    assert.equal(await h.contents(), initial)
  },
)

test('failed lead drains running descendants before closing the job', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true })
  ;(await job.next()).call('task', task)
  const worker = await job.next(task)
  ;(await job.next('lead')).answer(' ')
  const done = await job.ended()
  assert(worker.signal.aborted)
  assert.equal(done.agents![1].status, 'stopped')
  assert.ok(done.agents![1].end! <= done.end!)
  assert.equal(done.job?.state, 'failed')
  assert.equal(await h.contents(), initial)
})

test('a large child report stays parseable and redacted while retaining its issued id', async () => {
  const { sessionResult } = await import('../server/agentSessions')
  const id = randomUUID()
  const handle = {
    owns: (value: string) => value === id,
    pending: () => false,
    drain: () => [],
    message: async () => '',
    wait: async () => '',
  }
  const data = {
    id,
    status: 'done',
    agent: 'worker',
    steps: 7,
    applied: ['src/a.ts', 'src/b.ts'],
    editProblems: ['Rejected change to other.ts.'],
    commands: [
      { args: '{"command":"node check.js"}', result: 'Exit code 3\nsample-password', problem: true },
    ],
    answer: 'Key is sample-password and another id ' + randomUUID() + ' \n'.repeat(12000),
  }
  const result = sessionResult(JSON.stringify(data), handle, 'sample-password')
  assert(result.length <= 20000)
  const receipt = JSON.parse(result)
  assert.equal(receipt.id, id)
  assert.equal(receipt.status, 'done')
  assert.equal(receipt.agent, 'worker')
  assert.equal(receipt.steps, 7)
  assert.equal(receipt.truncated, true)
  assert.match(receipt.answer, /Key is \[redacted\]/)
  assert.deepEqual(receipt.applied, data.applied)
  assert.deepEqual(receipt.editProblems, data.editProblems)
  assert.equal(receipt.commands[0].args, data.commands[0].args)
  assert.equal(receipt.commands[0].problem, true)
  assert.equal(receipt.commands[0].result, 'Exit code 3\n[redacted]')
  assert(!result.includes('sample-password'))
  assert(!sessionResult(JSON.stringify({ ...data, id: randomUUID(), answer: id }), handle, '').includes(id))

  const noisy = '\u0001'.repeat(800)
  const escaped = sessionResult(
    JSON.stringify({
      ...data,
      commands: Array.from({ length: 4 }, () => ({
        args: noisy,
        result: 'Exit code 1\n' + noisy + 'last failure',
        problem: true,
      })),
      applied: Array.from({ length: 300 }, (_, i) => 'src/feature' + i + '.ts'),
      editProblems: [noisy, noisy],
    }),
    handle,
    'sample-password',
  )
  assert(escaped.length <= 20000)
  const bounded = JSON.parse(escaped)
  assert.equal(bounded.id, id)
  assert.equal(bounded.commands.length, 4)
  assert.match(bounded.commands[3].result, /^Exit code 1.*last failure$/s)
  assert.equal(bounded.applied[0], 'src/feature0.ts')
  assert.match(bounded.answer, /Key is \[redacted\]/)
})

async function heldCheck(t: TestContext) {
  const h = await fixture(t)
  const script = 'src/sim/selftest-run.mjs'
  await mkdir(resolve(h.folder, 'src/sim'), { recursive: true })
  await writeFile(
    resolve(h.folder, script),
    [
      "import {appendFileSync, existsSync} from 'node:fs'",
      "import {setTimeout as wait} from 'node:timers/promises'",
      "const first = !existsSync('starts.txt')",
      "appendFileSync('starts.txt', process.argv.includes('--write') ? 'W' : 'V')",
      'if (first) {',
      "  console.log('first-process-only')",
      "  for (let i=0; i<1500 && !existsSync('release'); i++) await wait(20)",
      '  process.exitCode = 3',
      "} else console.log('fresh verification')",
    ].join('\n'),
  )
  const job = await h.send({ yolo: true })
  ;(await job.next()).call('task', task)
  const worker = await job.next(task)
  const lead = await job.next('lead')
  const [id] = started(lead)
  const command = 'node ' + script
  const alias =
    process.platform === 'win32' ? 'node ".\\src\\sim\\selftest-run.mjs"' : 'node "./' + script + '"'
  const start = async (request: Request) => {
    request.call('run_shell', { command, timeoutSeconds: 30 })
    await until(
      async () =>
        (await job.live()).agents?.some((a) =>
          a.activity.some(
            (e) => e.tool === 'run_shell' && !e.end && e.result?.includes('first-process-only'),
          ),
        ),
      'first verification to start',
    )
  }
  return {
    h,
    job,
    worker,
    lead,
    id,
    command,
    alias,
    start,
    starts: () => readFile(resolve(h.folder, 'starts.txt'), 'utf8'),
    release: () => writeFile(resolve(h.folder, 'release'), ''),
  }
}

test(
  'a concurrent verification returns a pending notice without running twice or sharing worker output',
  { timeout: 45000 },
  async (t) => {
    const { h, job, lead, worker, id, command, alias, start, starts, release } = await heldCheck(t)
    await start(worker)
    lead.call('run_shell', { command: alias, timeoutSeconds: 45 })
    const pending = await job.next('lead')
    const notice = JSON.parse(pending.last)
    assert.equal(notice.status, 'already_running')
    assert.equal(notice.started, false)
    assert.match(notice.message, /already running.*report/)
    assert.doesNotMatch(JSON.stringify(pending.messages), /first-process-only|exitCode/)
    assert.equal(await starts(), 'V')
    const event = (await job.live()).agents![0].activity.findLast((e) => e.tool === 'run_shell')
    assert.equal(event?.label, 'Skipped duplicate verification')
    assert.equal(event?.result, notice.message)
    assert(!event?.problem)
    // Extra flags and shell operators can change behavior or write files.
    pending.call('run_shell', { command: command + ' --write' })
    const writing = await job.next('lead')
    assert.match(writing.last, /fresh verification/)
    writing.call('run_shell', { command: command + ' > redirected.txt' })
    const redirect = await job.next('lead')
    assert.equal(JSON.parse(redirect.last).exitCode, 0)
    assert.match(await readFile(resolve(h.folder, 'redirected.txt'), 'utf8'), /fresh verification/)

    // Even the same project in another turn must not share the registry.
    const other = await h.send({ yolo: true })
    ;(await other.next()).call('run_shell', { command })
    const independent = await other.next()
    assert.match(independent.last, /fresh verification/)
    independent.answer('Independent check complete.')
    await other.ended()
    assert.equal(await starts(), 'VWVV')
    redirect.call('wait_for_agents', { id })
    await release()
    const failed = await job.next(task)
    assert.equal(JSON.parse(failed.last).exitCode, 3)
    failed.answer('The verification failed.')
    const report = await job.next('lead')
    assert.match(reports(report)[0].commands[0].result, /Exit code 3/)
    // After failure the next request must execute a fresh process.
    report.call('run_shell', { command })
    const rerun = await job.next('lead')
    assert.match(rerun.last, /fresh verification/)
    assert.equal(await starts(), 'VWVVV')
    rerun.answer('The rerun succeeded.')
    assert.equal((await job.ended()).job?.state, 'complete')
  },
)

test(
  'a worker cannot claim a pending lead command as its own completed verification',
  { timeout: 30000 },
  async (t) => {
    const { job, worker, lead, alias, start, starts, release } = await heldCheck(t)
    await start(lead)
    worker.call('run_shell', { command: alias })
    const pending = await job.next(task)
    assert.equal(JSON.parse(pending.last).status, 'already_running')
    assert.doesNotMatch(pending.last, /first-process-only|exitCode/)
    pending.answer('The verification is pending elsewhere.')
    await until(async () => (await job.live()).agents?.[1]?.status === 'done', 'worker to finish')
    assert.equal(await starts(), 'V')
    await release()
    const final = await job.next('lead')
    assert.equal(reports(final)[0].commands, undefined)
    final.answer('The verification failed.')
    await job.ended()
  },
)

test('stopping a worker releases its active verification for a fresh run', { timeout: 30000 }, async (t) => {
  const { job, worker, lead, id, command, start, starts } = await heldCheck(t)
  await start(worker)
  lead.call('wait_for_agents', { id })
  await job.waiting()
  await job.control(id, 'stop')
  const report = await job.next('lead')
  assert.equal(reports(report)[0].status, 'stopped')
  report.call('run_shell', { command })
  const final = await job.next('lead')
  assert.match(final.last, /fresh verification/)
  assert.equal(await starts(), 'VV')
  final.answer('The new check succeeded.')
  await job.ended()
})

test('a standalone command ban permits specifically requested edits only with an explicit grant', async (t) => {
  const h = await fixture(t)
  const prompt =
    'Finish the report. Only edit these three files. No shell commands. Compute the totals (numbers, counters never reset).'
  await h.reject({ prompt, yolo: true })
  await h.reject({ prompt: prompt + ' Show me the changes first.', swarm: true, allowAgentEdits: true })
  await h.reject({ prompt, swarm: true, allowAgentEdits: true, planMode: true })
  assert.equal(h.count(), 0)
  const job = await h.send({
    prompt,
    swarm: true,
    allowAgentEdits: true,
    allowAgentShell: true,
    allowShell: true,
  })
  const start = await job.next()
  start.call('start_swarm', { tasks: [task, checks[0]] })
  const child = await job.next(task)
  const research = await job.next(checks[0])
  const lead = await job.next('lead')
  for (const req of [lead, child]) {
    assert(req.tools.includes('apply_edits'))
    assert(!req.tools.includes('run_shell'))
  }
  assert(!research.tools.includes('apply_edits'))
  assert(!research.tools.includes('run_shell'))
  const active = await job.live()
  assert(!active.allowAgentShell && !active.shell && !active.job?.yolo)
  assert(active.allowAgentEdits)
  await job.stop()
  const plain = await h.send({ prompt, swarm: true, allowAgentShell: true, allowShell: true })
  await plain.next()
  const current = await plain.live()
  assert(!current.allowAgentEdits && !current.allowAgentShell && !current.shell)
  await plain.stop()
})

test('the lead may batch local reads with a single wait in either order', async (t) => {
  const h = await fixture(t)
  for (const reverse of [true, false]) {
    const job = await h.send({ yolo: true })
    ;(await job.next()).call('task', checks[0])
    const worker = await job.next(checks[0])
    const parent = await job.next('lead')
    const [id] = started(parent)
    const tools: [string, object][] = [
      ['read_file', { path: 'app.ts' }],
      ['wait_for_agents', { id }],
    ]
    parent.batch(reverse ? tools.reverse() : tools)
    await job.waiting()
    worker.answer('Checked export names.')
    const complete = await job.next('lead')
    const results = complete.messages.filter((m) => m.role === 'tool').slice(-3)
    assert.match(results[reverse ? 1 : 0].content, /ready = false/)
    assert.equal(JSON.parse(results[reverse ? 0 : 1].content).status, 'Report available')
    assert.equal(reports(complete).length, 1)
    assert.equal(reports(complete)[0].answer, 'Checked export names.')
    complete.answer('Verified.')
    assert.equal((await job.ended()).usage.calls, 4)
  }
})

test('bounded workers know when to wrap up without consuming a ninth request', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true })
  ;(await job.next()).call('task', checks[0])
  ;(await job.next('lead')).call('wait_for_agents', {})
  for (let i = 1; i < 8; i++) {
    const worker = await job.next(checks[0])
    assert.equal(worker.messages[0].content.includes('Two requests remain'), i === 7)
    worker.call('read_file', { path: 'app.ts', limit: i })
  }
  const last = await job.next(checks[0])
  assert.match(last.messages[0].content, /This is your last request/)
  assert.doesNotMatch(last.messages[0].content, /Two requests remain/)
  last.answer('Verified flag.')
  const lead = await job.next('lead')
  assert.equal(reports(lead)[0].steps, 8)
  assert.equal(reports(lead)[0].status, 'done')
  lead.answer('Verified.')
  assert.equal((await job.ended()).usage.calls, 11)
})

test('a missing-file repair works through the live job tools and a steer invalidates the previous text', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true })
  const missing = { edits: [{ before: 'ready = false', after: 'ready = true' }] }
  const retry = { edits: [], retry_file: 'app.ts' }
  ;(await job.next()).call('apply_edits', missing)
  const first = await job.next()
  assert.match(toolResults(first).at(-1).error, /retry_file/)
  assert.equal(await h.contents(), initial)
  await job.steer('Check your target file again before editing.', true)
  const steered = await job.next()
  assert(first.signal.aborted)
  steered.call('apply_edits', retry)
  const declined = await job.next()
  assert.match(toolResults(declined).at(-1).error, /No matching/)
  assert.equal(await h.contents(), initial)
  declined.call('apply_edits', missing)
  const second = await job.next()
  assert.match(toolResults(second).at(-1).error, /retry_file/)
  second.call('apply_edits', retry)
  const complete = await job.next()
  assert.equal(toolResults(complete).at(-1).status, 'applied')
  complete.answer('Updated the ready flag.')
  assert.equal((await job.ended()).job?.state, 'complete')
  assert.equal(await h.contents(), expected)
})

test('separate worker waits in a read batch handle out-of-order reports without polling', async (t) => {
  const h = await fixture(t)
  const job = await h.send({
    swarm: true,
    prompt: 'Use exactly two parallel subagents. Inspect the project.',
  })
  const first = await job.next()
  assert.match(first.messages[0].content, /exactly 2 distinct parallel assignments/)
  first.call('start_swarm', { tasks: checks })
  const a = await job.next(checks[0])
  const b = await job.next(checks[1])
  const lead = await job.next('lead')
  const [left, right] = started(lead)
  lead.batch([
    ['wait_for_agents', { id: left }],
    ['read_file', { path: 'app.ts' }],
    ['wait_for_agents', { id: right }],
  ])
  await job.waiting()
  b.answer('Types done.')
  await until(
    async () => (await job.live()).agents?.some((a) => a.id === right && a.status === 'done'),
    'second worker to report early',
  )
  assert.equal(h.count(), 4)
  a.answer('Names done.')
  const final = await job.next('lead')
  const results = toolResults(final)
  assert.deepEqual(
    results.filter((r) => r.status === 'Report available').map((r) => r.id),
    [left, right],
  )
  assert.deepEqual(
    reports(final).map((r) => r.answer),
    ['Types done.', 'Names done.'],
  )
  assert.equal(
    final.messages.some((m) => m.role === 'tool' && m.content.includes('Invalid arguments')),
    false,
  )
  final.answer('Reviewed both.')
  assert.equal((await job.ended()).job?.state, 'complete')
  assert.equal(h.count(), 5)
})

test('a requested swarm exceeding capacity stops before the first model request', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ swarm: true, prompt: 'Use exactly 4 workers. Review the code.' })
  const end = await job.ended()
  assert.match(end.error!, /requested worker count/)
  assert.equal(h.count(), 0)
})

test('a Swarm launch includes lead file reads only after every assignment passes preflight', async (t) => {
  const h = await fixture(t)
  for (const bad of [false, true]) {
    const job = await h.send({ swarm: true })
    const first = await job.next()
    assert.deepEqual(first.tools, ['start_swarm', 'read_file'])
    first.batch([
      ['read_file', { path: 'app.ts' }],
      [
        'start_swarm',
        {
          tasks: bad
            ? [checks[0], { ...checks[1], prompt: 'Keep this strictly local. Hidden-rejected-text.' }]
            : checks,
        },
      ],
      ['read_file', { path: 'check.cjs' }],
    ])
    if (bad) {
      const retry = await job.next('lead')
      assert.deepEqual(retry.tools, ['start_swarm'])
      assert.doesNotMatch(JSON.stringify(retry.messages), /Hidden-rejected-text|ready = false/)
      const active = await job.live()
      assert.equal(active.agents!.length, 1)
      assert.equal(active.agents![0].activity.filter((e) => e.tool === 'read_file').length, 0)
      await job.stop()
      continue
    }
    const a = await job.next(checks[0])
    const b = await job.next(checks[1])
    const lead = await job.next('lead')
    assert.equal(started(lead).length, 2)
    const results = toolResults(lead)
    assert.deepEqual(
      results.slice(-2).map((r) => r.path),
      ['app.ts', 'check.cjs'],
    )
    assert.match(results.at(-2).content, /ready = false/)
    lead.call('wait_for_agents', { id: started(lead)[1] })
    await job.waiting()
    a.answer('Checked exports.')
    b.answer('Checked types.')
    ;(await job.next('lead')).answer('Both checks complete.')
    assert.equal((await job.ended()).job?.state, 'complete')
  }
})

test('a lead gets one review reminder after successful edits without a cap or stale reminder on steering', async (t) => {
  const h = await fixture(t)
  const job = await h.send({ yolo: true })
  const reminder = /spent three more turns/
  const read = (r: Request, i: number) => r.call('read_file', { path: 'app.ts', limit: i })
  for (let i = 1; i <= 3; i++) read(await job.next(), i)
  const initialCheck = await job.next()
  assert.doesNotMatch(initialCheck.messages[0].content, reminder)
  initialCheck.call('apply_edits', edits)
  for (let i = 1; i <= 3; i++) read(await job.next(), i)
  const hint = await job.next()
  assert.match(hint.messages[0].content, reminder)
  read(hint, 4)
  const fourth = await job.next()
  assert.doesNotMatch(fourth.messages[0].content, reminder)
  await job.steer('Check another three things.', true)
  for (let i = 1; i <= 3; i++) read(await job.next(), i)
  const latest = await job.next()
  assert.doesNotMatch(latest.messages[0].content, reminder)
  latest.answer('Confirmed edits and verification.')
  assert.equal((await job.ended()).job?.state, 'complete')
  assert.equal(await h.contents(), expected)
})
